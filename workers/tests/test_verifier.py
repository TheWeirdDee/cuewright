"""Verifier rules that decide whether a worker is paid."""
import pytest

pytest.importorskip("eth_utils")
from cuewright_workers import verifier as v

POLICY = {
    "version": "cuewright.policy.v2",
    "profile": "standard",
    "verifier": "independent faster-whisper tiny re-transcription",
    "acceptMaxWer": 0.25,
    "rejectMinWer": 0.75,
    "maxCharsPerSec": 35,
    "assignmentTtlSec": 120,
}


def test_policy_hash_matches_what_the_buyer_signed():
    # Same vector as apps/api/src/api.test.ts.
    assert v.policy_hash(POLICY) == "0x4c8eb18d04caaa062183384a470de4060bf10107982e8257d3f6136051228769"
    assert v.policy_hash(dict(reversed(list(POLICY.items())))) == v.policy_hash(POLICY)


def test_any_change_to_the_policy_changes_its_hash():
    assert v.policy_hash({**POLICY, "acceptMaxWer": 0.36}) != v.policy_hash(POLICY)


def test_refuses_to_sign_under_a_policy_the_buyer_did_not_sign():
    t = {"expected": {"policyHash": v.policy_hash(POLICY)}, "policy": {**POLICY, "acceptMaxWer": 0.99}}
    out = v.Verifier.decide(object.__new__(v.Verifier), t)
    assert out["decision"] == "REJECT" and "acceptance" not in out


def test_thresholds_come_from_the_signed_policy():
    assert v.thresholds({**POLICY, "acceptMaxWer": 0.2}) == (0.2, 0.75, 35.0)
    assert v.thresholds({"version": "cuewright.policy.v1", "maxDisagreement": 0.25}) == (0.35, 0.75, 35.0)
    with pytest.raises(KeyError):
        v.thresholds({"version": "cuewright.policy.v3"})


@pytest.mark.parametrize("ref,hyp,want", [("a b c d", "a b c d", 0), ("a b c d", "a x c d", 0.25), ("a b", "", 1), ("", "", 0), ("", "x", 1)])
def test_word_error_rate(ref, hyp, want):
    assert v.wer(ref.split(), hyp.split()) == want


def test_comparison_ignores_case_and_punctuation():
    assert v.norm_words("Hello, WORLD! It's") == ["hello", "world", "it's"]


def test_never_accepts_a_file_other_than_the_one_the_worker_signed():
    # The API's store handed over different bytes than the worker's signed commitment names.
    import hashlib

    from cuewright_workers import chain

    clip, signed, swapped = b"RIFFclip", b'{"words": []}', b'{"words": [1]}'
    salt, job = bytes(32), bytes.fromhex("22" * 32)

    class Api:
        def __init__(self, stored):
            self.files = {"/clip": clip, "/result": stored}

        def download(self, url):
            return self.files[url]

    digest = hashlib.sha256(signed).digest()
    t = {
        "policy": POLICY,
        "clip": {"url": "/clip"},
        "result": {"url": "/result"},
        "clipSha256": "0x" + hashlib.sha256(clip).hexdigest(),
        "settlement": "0x" + "11" * 20,
        "expected": {
            "policyHash": v.policy_hash(POLICY), "jobId": "0x" + job.hex(), "segmentIndex": 0, "segmentId": "0x", "attemptNonce": "1",
            "quoteDigest": "0x", "amount": "1", "payout": "0x", "resultSha256": chain.hx(digest), "resultSalt": chain.hx(salt),
            "resultCommitment": chain.result_commitment(salt, digest, job, 0, 1),
        },
    }
    ver = object.__new__(v.Verifier)
    ver.chain_state = lambda *a: (_ for _ in ()).throw(RuntimeError("reached the chain check"))
    ver.api = Api(swapped)
    out = ver.decide(t)
    assert out["decision"] == "REJECT" and "acceptance" not in out and out["structuralErrors"] == ["result commitment mismatch"]
    ver.api = Api(signed)
    with pytest.raises(RuntimeError):  # the genuine file gets past this check
        ver.decide(t)
