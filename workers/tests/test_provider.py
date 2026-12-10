"""A rejected section is signed back with exactly the message the settlement contract checks."""
import threading

from eth_account import Account
from eth_account.messages import encode_typed_data

from cuewright_workers import chain
from cuewright_workers.provider import Worker

REL = {
    "assignmentId": "a1",
    "chainId": 44005,
    "settlement": "0x" + "11" * 20,
    "message": {"jobId": "0x" + "22" * 32, "segmentIndex": 3, "attemptNonce": "2", "quoteDigest": "0x" + "33" * 32, "validUntil": "1900000000"},
}


class FakeApi:
    def __init__(self):
        self.calls = []

    def post(self, path, body=None):
        self.calls.append((path, body))
        return 200, {}


def make_worker(working=None):
    w = Worker.__new__(Worker)  # no model, no network
    acct = Account.create()
    w.api, w.key, w.address, w.lock, w.working = FakeApi(), bytes(acct.key), acct.address, threading.Lock(), working
    return w


def test_hand_back_is_signed_by_the_worker():
    w = make_worker()
    w.hand_back(REL)
    (path, body), = w.api.calls
    assert path == "/v1/provider/assignments/a1/release"
    assert body["validUntil"] == "1900000000"
    msg = encode_typed_data(
        domain_data=chain.app_domain(44005, REL["settlement"]),
        message_types={"Release": chain.TYPES["Release"]},
        message_data=chain.normalize("Release", REL["message"]),
    )
    assert Account.recover_message(msg, signature=body["signature"]) == w.address


def test_never_hands_back_work_in_progress():
    w = make_worker(working="a1")
    w.hand_back(REL)
    assert w.api.calls == []


def test_controlled_demo_interruption_is_armed_before_fast_inference():
    w = make_worker()
    w.worker_id, w.interrupt = "w1", None
    claim = {"assignmentId": "a1", "segmentIndex": 0, "attemptNonce": "1", "chainDeadline": 1900000000,
             "interrupt": True, "clip": {"url": "/clip"}, "clipSha256": "mismatch"}
    w.api.post = lambda path: (200, {"data": claim})
    w.api.download = lambda url: b"audio"
    assert w.work_once() is True  # stop at the audio digest check; no model or network is needed
    assert w.interrupted("a1") is True
