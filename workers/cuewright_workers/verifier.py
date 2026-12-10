"""Designated verifier: independent checks of each delivered result, then an EIP-712 Acceptance signature.

Run: python -m cuewright_workers.verifier
Env: CUEWRIGHT_API_URL, VERIFIER_API_KEY, VERIFIER role key (VERIFIER_KEYSTORE + KEYSTORE_PASSWORD_FILE or
VERIFIER_PRIVATE_KEY), AEVUM_RPC_URL, VERIFIER_MODEL (tiny).

Checks (the policy document the buyer signed; its hash must match the mandate or nothing is signed):
  structural: binding to job/segment/attempt/audio, timestamps inside the clip, ordering, text sanity;
  chain: the attempt is still the active reserved attempt on JobSettlement and the payout/amount match;
  semantic: a second transcript from a different pinned model must broadly agree (word error rate),
            speech present in the clip must be covered by words.
Text from providers is data; nothing in it is executed or followed.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.request
from pathlib import Path

from eth_utils import keccak

from . import asr, chain
from .api_client import Api, ApiError

# Only for jobs signed under cuewright.policy.v1, which didn't state its thresholds.
V1_THRESHOLDS = {"acceptMaxWer": 0.35, "rejectMinWer": 0.75, "maxCharsPerSec": 35}


def policy_hash(policy: dict) -> str:
    """keccak256 of the policy's canonical JSON, as signed by the buyer (packages/shared canonicalJson + textDigest)."""
    return "0x" + keccak(json.dumps(policy, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hex()


def thresholds(policy: dict) -> tuple[float, float, float]:
    src = V1_THRESHOLDS if policy.get("version") == "cuewright.policy.v1" else policy
    return float(src["acceptMaxWer"]), float(src["rejectMinWer"]), float(src["maxCharsPerSec"])


def log(msg: str, **kw) -> None:
    print(json.dumps({"t": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "svc": "verifier", "msg": msg, **kw}), flush=True)


def norm_words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text).lower()
    text = re.sub(r"[^\w\s']", " ", text)
    return [w for w in text.split() if w]


def wer(ref: list[str], hyp: list[str]) -> float:
    if not ref:
        return 0.0 if not hyp else 1.0
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        cur = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r != h))
        prev = cur
    return prev[-1] / len(ref)


def judge(hyp: list[dict], ref: list[dict], clip_seconds: float, limits: tuple[float, float, float], review_approved: bool = False) -> tuple[str, str, dict]:
    """Compare a worker's words with the verifier's own transcript of the same audio: (decision, reason, metrics)."""
    accept_wer, reject_wer, max_cps = limits
    hyp_words = norm_words(" ".join(w.get("text", "") for w in hyp))
    ref_words = norm_words(" ".join(w["text"] for w in ref))
    score = wer(ref_words, hyp_words)
    cps = sum(len(w.get("text", "")) for w in hyp) / clip_seconds
    metrics = {"wer": round(score, 4), "refWords": len(ref_words), "hypWords": len(hyp_words), "charsPerSec": round(cps, 2)}
    if len(ref_words) >= 5 and len(hyp_words) == 0:
        return "REJECT", "speech in the clip has no transcript", metrics
    if cps > max_cps:
        return "REJECT", "implausibly dense text for the audio length", metrics
    if score > reject_wer:
        return "REJECT", "transcript does not match the audio", metrics
    if score > accept_wer and not review_approved:
        return "REVIEW", "The two transcripts disagree.", metrics
    return "ACCEPT", "approved by the owner after review" if score > accept_wer else "passed structural, chain and transcript-agreement checks", metrics


class Rpc:
    def __init__(self, url: str):
        self.url = url

    def call(self, to: str, data: str) -> bytes:
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_call", "params": [{"to": to, "data": data}, "latest"]}).encode()
        # Public RPC gateways refuse the default Python-urllib User-Agent (HTTP 403); identify the client generically.
        req = urllib.request.Request(self.url, data=body, headers={"content-type": "application/json", "user-agent": "cuewright-verifier/0.1"})
        with urllib.request.urlopen(req, timeout=20) as r:
            out = json.loads(r.read())
        if "error" in out:
            raise RuntimeError(out["error"].get("message", "rpc error"))
        return chain.unhex(out["result"])


def selector(sig: str) -> str:
    return keccak(text=sig)[:4].hex()


def word(b: bytes, i: int) -> int:
    return int.from_bytes(b[32 * i : 32 * (i + 1)], "big")


class Verifier:
    def __init__(self) -> None:
        self.api = Api(os.environ["CUEWRIGHT_API_URL"], os.environ["VERIFIER_API_KEY"])
        self.rpc = Rpc(os.environ.get("AEVUM_RPC_URL", "https://rpc-test.qday.info"))
        self.key, self.address = chain.load_key("VERIFIER")
        self.model = asr.load_model(os.environ.get("VERIFIER_MODEL", "tiny"))
        log("verifier ready", address=self.address, model=f"{self.model.repo}@{self.model.revision}")

    def chain_state(self, settlement: str, job_id: str, index: int) -> tuple[dict, int]:
        jid = chain.unhex(job_id).hex()
        seg = self.rpc.call(settlement, "0x" + selector("getSegment(bytes32,uint32)") + jid + index.to_bytes(32, "big").hex())
        job = self.rpc.call(settlement, "0x" + selector("getJob(bytes32)") + jid)
        s = {
            "nonce": word(seg, 0),
            "deadline": word(seg, 2),
            "payout": "0x" + seg[32 * 4 + 12 : 32 * 5].hex(),
            "amount": word(seg, 6),
            "quoteDigest": "0x" + seg[32 * 8 : 32 * 9].hex(),
            "state": word(seg, 10),
        }
        return s, word(job, 16)  # Job.epoch

    def decide(self, t: dict) -> dict:
        exp = t["expected"]
        policy = t.get("policy") or {}
        if policy_hash(policy) != str(exp["policyHash"]).lower():
            return {"decision": "REJECT", "reason": "the acceptance policy differs from the one the buyer signed", "metrics": {}, "structuralErrors": ["policy hash mismatch"]}
        limits = thresholds(policy)
        clip = self.api.download(t["clip"]["url"])
        raw = self.api.download(t["result"]["url"])
        errors: list[str] = []
        metrics: dict = {}
        if "0x" + hashlib.sha256(clip).hexdigest() != t["clipSha256"].lower():
            return {"decision": "REJECT", "reason": "audio digest mismatch", "metrics": metrics, "structuralErrors": ["clip digest mismatch"]}
        # The file checked here must be the very one the worker signed and the acceptance will name.
        digest = hashlib.sha256(raw).digest()
        commitment = chain.result_commitment(chain.unhex(exp["resultSalt"]), digest, chain.unhex(exp["jobId"]), int(exp["segmentIndex"]), int(exp["attemptNonce"]))
        if chain.hx(digest) != str(exp["resultSha256"]).lower() or commitment.lower() != str(exp["resultCommitment"]).lower():
            return {"decision": "REJECT", "reason": "the stored result is not the one the worker signed", "metrics": metrics, "structuralErrors": ["result commitment mismatch"]}
        try:
            res = json.loads(raw.decode("utf-8"))
        except ValueError:
            return {"decision": "REJECT", "reason": "result is not valid JSON", "metrics": metrics, "structuralErrors": ["invalid JSON"]}
        if (res.get("jobId") != exp["jobId"] or int(res.get("segmentIndex", -1)) != exp["segmentIndex"]
                or res.get("segmentId") != exp["segmentId"] or str(res.get("attemptNonce")) != exp["attemptNonce"]):
            errors.append("result is bound to a different job, segment or attempt")

        # Chain: the attempt must still be the reserved, active attempt with the same terms.
        s, epoch = self.chain_state(t["settlement"], exp["jobId"], exp["segmentIndex"])
        metrics["chainNonce"] = str(s["nonce"])
        if s["state"] != 1 or str(s["nonce"]) != exp["attemptNonce"]:
            errors.append("attempt is no longer active on chain")
        if s["quoteDigest"].lower() != exp["quoteDigest"].lower() or str(s["amount"]) != exp["amount"] or s["payout"].lower() != exp["payout"].lower():
            errors.append("on-chain assignment terms differ")
        if errors:
            return {"decision": "REJECT", "reason": errors[0], "metrics": metrics, "structuralErrors": errors}

        words = res.get("words") or []
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "clip.wav"
            p.write_bytes(clip)
            t0 = time.perf_counter()
            ref = asr.transcribe(self.model, p, t.get("language") or None)
            metrics["verifierInferenceMs"] = int((time.perf_counter() - t0) * 1000)
        decision, reason, scores = judge(words, ref["words"], max(0.001, (len(clip) - 44) / 32000), limits, bool(t.get("reviewApproved")))
        metrics.update(scores)
        if decision != "ACCEPT":
            return {"decision": decision, "reason": reason, "metrics": metrics, "structuralErrors": []}

        valid_until = min(int(exp["chainDeadline"]), int(time.time()) + 120)
        msg = {
            "jobId": exp["jobId"],
            "segmentIndex": exp["segmentIndex"],
            "segmentId": exp["segmentId"],
            "attemptNonce": exp["attemptNonce"],
            "quoteDigest": exp["quoteDigest"],
            "resultCommitment": exp["resultCommitment"],
            "policyHash": exp["policyHash"],
            "amount": exp["amount"],
            "payout": exp["payout"],
            "sessionEpoch": str(epoch),
            "validUntil": str(valid_until),
        }
        sig, _ = chain.sign_typed(self.key, chain.app_domain(int(t["chainId"]), t["settlement"]), "Acceptance", msg)
        return {"decision": "ACCEPT", "reason": reason, "metrics": metrics,
                "structuralErrors": [], "acceptance": {"message": msg, "signature": sig}}

    def decide_with_retry(self, t: dict) -> dict:
        """Retry transient failures (RPC or API timeouts) while the assignment still has time; a network blip is
        not a verdict. Only if the check still cannot complete does the result go to human review."""
        deadline = int(t.get("expected", {}).get("chainDeadline") or 0)
        attempt = 0
        while True:
            attempt += 1
            try:
                return self.decide(t)
            except Exception as e:
                log("check failed", result=t["resultId"], attempt=attempt, err=str(e)[:200])
                time_left = deadline - time.time() if deadline else 0
                if attempt >= 4 or time_left < 15:
                    return {"decision": "REVIEW", "reason": "automatic check could not complete", "metrics": {}, "structuralErrors": []}
                time.sleep(min(2 ** (attempt - 1), 4))

    def run(self) -> None:
        while True:
            try:
                status, r = self.api.post("/v1/verifier/claim")
                if status == 204 or not r:
                    time.sleep(1)
                    continue
                t = r["data"]
                out = self.decide_with_retry(t)
                self.api.post(f"/v1/verifier/results/{t['resultId']}/decision", out)
                log("decided", result=t["resultId"], decision=out["decision"], metrics=out["metrics"])
            except ApiError as e:
                log("api error", code=e.code, status=e.status)
                time.sleep(3)
            except Exception as e:
                log("verifier error", err=str(e)[:300])
                time.sleep(3)


if __name__ == "__main__":
    try:
        Verifier().run()
    except KeyboardInterrupt:
        sys.exit(0)
