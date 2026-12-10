"""Provider worker: autoquote at the published price, claim assigned segments, transcribe, sign and deliver.

Run: python -m cuewright_workers.provider
Env: CUEWRIGHT_API_URL, PROVIDER_API_KEY, WORKER_ID, PROVIDER_ROLE (e.g. PROVIDER_A_SIGNER, whose key is read from
<ROLE>_KEYSTORE + KEYSTORE_PASSWORD_FILE or <ROLE>_PRIVATE_KEY), ASR_MODEL (base), PRICE_ATOMIC_PER_MIN, MIN_ATOMIC.

A demo interruption (requested only by Cuewright's own demo for its own workers) makes this worker stop answering
for the assignment, exactly like a stalled machine. It keeps the finished result and submits it after the chain
deadline, so the API's refusal of the late, stale attempt is real and observable.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import platform
import secrets
import sys
import tempfile
import threading
import time
from pathlib import Path

from . import asr, chain
from .api_client import Api, ApiError

VERSION = "0.1.0"


def log(msg: str, **kw) -> None:
    print(json.dumps({"t": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "svc": "provider-worker", "msg": msg, **kw}), flush=True)


def price_for(duration_ms: int, per_min: int, minimum: int) -> int:
    ceil = (per_min * duration_ms + 59_999) // 60_000
    return max(ceil, minimum)


class Worker:
    def __init__(self) -> None:
        self.api = Api(os.environ["CUEWRIGHT_API_URL"], os.environ["PROVIDER_API_KEY"])
        self.worker_id = os.environ.get("WORKER_ID", platform.node())[:64]
        self.key, self.address = chain.load_key(os.environ.get("PROVIDER_ROLE", "PROVIDER_A_SIGNER"))
        self.per_min = int(os.environ["PRICE_ATOMIC_PER_MIN"])
        self.minimum = int(os.environ["MIN_ATOMIC"])
        self.model = asr.load_model(os.environ.get("ASR_MODEL", "base"))
        self.hardware = f"{platform.machine()} {platform.processor() or platform.system()} cpu x{os.environ.get('ASR_THREADS', '2')}"[:200]
        self.interrupt: str | None = None
        self.working: str | None = None  # the assignment being transcribed or delivered right now
        self.lock = threading.Lock()
        log("worker ready", worker=self.worker_id, signer=self.address, model=f"{self.model.repo}@{self.model.revision}")

    # ---- heartbeat (separate thread so a long inference never looks like a stall) ----
    def heartbeat_loop(self) -> None:
        while True:
            try:
                _, r = self.api.post(f"/v1/provider/workers/{self.worker_id}/heartbeat", {
                    "modelDigest": f"{self.model.repo}@{self.model.revision}",
                    "hardware": self.hardware,
                    "softwareVersion": VERSION,
                    "capacity": 1,
                })
                intr = (r or {}).get("data", {}).get("interrupt")
                with self.lock:
                    self.interrupt = intr["assignmentId"] if intr else None
                for rel in (r or {}).get("data", {}).get("releasable", []):
                    self.hand_back(rel)
            except Exception as e:  # network errors: keep trying, never crash the worker
                log("heartbeat failed", err=str(e)[:200])
            time.sleep(5)

    def hand_back(self, rel: dict) -> None:
        """Sign a rejected attempt back so its section can be redone now instead of when the assignment expires."""
        aid = rel["assignmentId"]
        with self.lock:
            if aid == self.working:  # never give up something still being worked on
                return
        sig, _ = chain.sign_typed(self.key, chain.app_domain(int(rel["chainId"]), rel["settlement"]), "Release", rel["message"])
        try:
            self.api.post(f"/v1/provider/assignments/{aid}/release", {"signature": sig, "validUntil": str(rel["message"]["validUntil"])})
            log("handed back a rejected section", assignment=aid, segment=rel["message"]["segmentIndex"])
        except ApiError as e:
            log("hand-back refused", assignment=aid, code=e.code)

    def interrupted(self, assignment_id: str) -> bool:
        with self.lock:
            return self.interrupt == assignment_id

    # ---- quoting ----
    def quote_pending(self) -> None:
        _, r = self.api.get("/v1/provider/quote-requests")
        for q in (r or {}).get("data", []):
            m = q["message"]
            expected = price_for(int(q["segmentDurationMs"]), self.per_min, self.minimum)
            if int(m["amount"]) < expected or chain.normalize("ProviderQuote", m)["resultSigner"] != self.address:
                log("declined quote", id=q["id"], amount=m["amount"], expected=expected)
                continue
            sig, _ = chain.sign_typed(self.key, q["domain"], "ProviderQuote", m)
            try:
                self.api.post(f"/v1/provider/quote-requests/{q['id']}/quote", {"signature": sig})
                log("quoted", id=q["id"], segment=m["segmentIndex"], amount=m["amount"])
            except ApiError as e:
                log("quote refused", id=q["id"], code=e.code)

    # ---- work ----
    def work_once(self) -> bool:
        status, r = self.api.post(f"/v1/provider/workers/{self.worker_id}/claim")
        if status == 204 or not r:
            return False
        a = r["data"]
        aid = a["assignmentId"]
        with self.lock:
            self.working = aid
            if a.get("interrupt"):
                self.interrupt = aid
        log("claimed", assignment=aid, segment=a["segmentIndex"], nonce=a["attemptNonce"], deadline=a["chainDeadline"])
        clip = self.api.download(a["clip"]["url"])
        if "0x" + hashlib.sha256(clip).hexdigest() != a["clipSha256"].lower():
            log("clip digest mismatch; not working on it", assignment=aid)
            return True

        stop = threading.Event()
        lost = threading.Event()

        def lease_keeper() -> None:
            while not stop.wait(5):
                if self.interrupted(aid):
                    lost.set()
                    return
                try:
                    self.api.post(f"/v1/provider/assignments/{aid}/heartbeat", {"leaseId": a["leaseId"]})
                except ApiError as e:
                    if e.code == "STALE_ASSIGNMENT":
                        lost.set()
                        return

        keeper = threading.Thread(target=lease_keeper, daemon=True)
        keeper.start()
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "clip.wav"
            p.write_bytes(clip)
            out = asr.transcribe(self.model, p, a.get("language") or None)
        stop.set()
        keeper.join(timeout=1)

        result = {
            "schemaVersion": 1,
            "jobId": a["jobId"],
            "segmentIndex": a["segmentIndex"],
            "segmentId": a["segmentId"],
            "attemptNonce": a["attemptNonce"],
            "clipSha256": a["clipSha256"].lower(),
            "language": out["language"],
            "words": out["words"],
            "cues": out["cues"],
            "model": out["model"],
            "workerTimings": out["workerTimings"],
        }
        body = asr.canonical_bytes(result)
        digest = hashlib.sha256(body).digest()
        salt = secrets.token_bytes(32)
        commitment = chain.result_commitment(salt, digest, chain.unhex(a["jobId"]), int(a["segmentIndex"]), int(a["attemptNonce"]))
        msg = {
            "jobId": a["jobId"],
            "segmentIndex": a["segmentIndex"],
            "segmentId": a["segmentId"],
            "attemptNonce": a["attemptNonce"],
            "quoteDigest": a["quoteDigest"],
            "resultCommitment": commitment,
            "resultValidUntil": a["chainDeadline"],
        }
        domain = chain.app_domain(int(a["chainId"]), a["settlement"])
        sig, _ = chain.sign_typed(self.key, domain, "ProviderResult", msg)
        payload = {
            "leaseId": a["leaseId"],
            "attemptNonce": str(a["attemptNonce"]),
            "resultBase64": base64.b64encode(body).decode(),
            "resultSha256": chain.hx(digest),
            "resultSalt": chain.hx(salt),
            "resultCommitment": commitment,
            "resultValidUntil": str(a["chainDeadline"]),
            "signature": sig,
        }

        if lost.is_set() or self.interrupted(aid):
            # Behave like a stalled machine: go silent for this assignment, then deliver late.
            wait = max(0, int(a["chainDeadline"]) - int(time.time())) + 20
            log("interrupted; holding result until after the chain deadline", assignment=aid, wait_s=wait)
            time.sleep(wait)
        try:
            _, r = self.api.post(f"/v1/provider/assignments/{aid}/result", payload)
            log("delivered", assignment=aid, accepted=(r or {}).get("data", {}).get("accepted"), inference_ms=out["workerTimings"]["inferenceMs"])
        except ApiError as e:
            log("delivery refused", assignment=aid, code=e.code, details=e.body)
        return True

    def run(self) -> None:
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        time.sleep(1)
        while True:
            try:
                self.quote_pending()
                try:
                    busy = self.work_once()
                finally:
                    with self.lock:
                        self.working = None
                if not busy:
                    time.sleep(1.5)
            except ApiError as e:
                log("api error", code=e.code, status=e.status)
                time.sleep(3)
            except Exception as e:
                log("worker error", err=str(e)[:300])
                time.sleep(3)


if __name__ == "__main__":
    try:
        Worker().run()
    except KeyboardInterrupt:
        sys.exit(0)
