"""Verifier rules that decide whether a worker is paid."""
import pytest

pytest.importorskip("eth_utils")
from cuewright_workers import verifier as v

POLICY = {
    "version": "cuewright.policy.v2",
    "profile": "standard",
    "verifier": "independent faster-whisper tiny re-transcription",
    "acceptMaxWer": 0.35,
    "rejectMinWer": 0.75,
    "maxCharsPerSec": 35,
    "assignmentTtlSec": 120,
}


def test_policy_hash_matches_what_the_buyer_signed():
    # Same vector as apps/api/src/api.test.ts.
    assert v.policy_hash(POLICY) == "0x2809f7543ea74a00487167fa83cb70f5c8d22a981e70a6a4e792ea165b481178"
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
