"""EIP-712 typed data and commitments, mirroring packages/aevum/src/typedData.ts and CuewrightTypes.sol."""
from __future__ import annotations

import json
import os
from pathlib import Path

from eth_abi import encode as abi_encode
from eth_account import Account
from eth_utils import keccak, to_checksum_address

TYPES: dict[str, list[dict[str, str]]] = {
    "ProviderQuote": [
        {"name": "jobId", "type": "bytes32"},
        {"name": "segmentIndex", "type": "uint32"},
        {"name": "segmentId", "type": "bytes32"},
        {"name": "attemptNonce", "type": "uint64"},
        {"name": "providerOwner", "type": "address"},
        {"name": "payout", "type": "address"},
        {"name": "resultSigner", "type": "address"},
        {"name": "amount", "type": "uint256"},
        {"name": "modelDigest", "type": "bytes32"},
        {"name": "termsHash", "type": "bytes32"},
        {"name": "assignmentDeadline", "type": "uint64"},
        {"name": "quoteExpiry", "type": "uint64"},
    ],
    "ProviderResult": [
        {"name": "jobId", "type": "bytes32"},
        {"name": "segmentIndex", "type": "uint32"},
        {"name": "segmentId", "type": "bytes32"},
        {"name": "attemptNonce", "type": "uint64"},
        {"name": "quoteDigest", "type": "bytes32"},
        {"name": "resultCommitment", "type": "bytes32"},
        {"name": "resultValidUntil", "type": "uint64"},
    ],
    "Acceptance": [
        {"name": "jobId", "type": "bytes32"},
        {"name": "segmentIndex", "type": "uint32"},
        {"name": "segmentId", "type": "bytes32"},
        {"name": "attemptNonce", "type": "uint64"},
        {"name": "quoteDigest", "type": "bytes32"},
        {"name": "resultCommitment", "type": "bytes32"},
        {"name": "policyHash", "type": "bytes32"},
        {"name": "amount", "type": "uint256"},
        {"name": "payout", "type": "address"},
        {"name": "sessionEpoch", "type": "uint64"},
        {"name": "validUntil", "type": "uint64"},
    ],
    "Release": [
        {"name": "jobId", "type": "bytes32"},
        {"name": "segmentIndex", "type": "uint32"},
        {"name": "attemptNonce", "type": "uint64"},
        {"name": "quoteDigest", "type": "bytes32"},
        {"name": "validUntil", "type": "uint64"},
    ],
}

_INT_TYPES = {"uint32", "uint64", "uint256", "uint16"}


def app_domain(chain_id: int, verifying_contract: str) -> dict:
    return {"name": "Cuewright", "version": "1", "chainId": chain_id, "verifyingContract": to_checksum_address(verifying_contract)}


def normalize(primary: str, message: dict) -> dict:
    """Coerce JSON values (decimal strings, hex) into the types eth_account expects."""
    out = {}
    for f in TYPES[primary]:
        v = message[f["name"]]
        if f["type"] in _INT_TYPES:
            out[f["name"]] = int(v)
        elif f["type"] == "address":
            out[f["name"]] = to_checksum_address(v)
        elif f["type"] == "bytes32":
            b = bytes.fromhex(v[2:] if v.startswith("0x") else v)
            if len(b) != 32:
                raise ValueError(f"{f['name']} is not 32 bytes")
            out[f["name"]] = b
        else:
            out[f["name"]] = v
    return out


def sign_typed(private_key: bytes, domain: dict, primary: str, message: dict) -> tuple[str, str]:
    """Returns (0x signature r||s||v, 0x digest)."""
    signed = Account.sign_typed_data(private_key, domain, {primary: TYPES[primary]}, normalize(primary, message))
    sig = signed.signature.hex()
    return (sig if sig.startswith("0x") else "0x" + sig), "0x" + signed.message_hash.hex().removeprefix("0x")


def result_commitment(result_salt: bytes, result_sha256: bytes, job_id: bytes, index: int, nonce: int) -> str:
    return "0x" + keccak(abi_encode(["bytes32", "bytes32", "bytes32", "uint32", "uint64"], [result_salt, result_sha256, job_id, index, nonce])).hex()


def hx(b: bytes) -> str:
    return "0x" + b.hex()


def unhex(s: str) -> bytes:
    return bytes.fromhex(s[2:] if s.startswith("0x") else s)


def load_key(role_env: str) -> tuple[bytes, str]:
    """Load a role key from an encrypted V3 keystore (path in <ROLE>_KEYSTORE, password file in
    KEYSTORE_PASSWORD_FILE) or, for hosted deployments, from a secret-manager injected <ROLE>_PRIVATE_KEY."""
    raw = os.environ.get(f"{role_env}_PRIVATE_KEY")
    if raw:
        key = unhex(raw)
    else:
        ks_path = os.environ.get(f"{role_env}_KEYSTORE")
        pw_file = os.environ.get("KEYSTORE_PASSWORD_FILE")
        if not ks_path or not pw_file:
            raise RuntimeError(f"No key configured for {role_env}: set {role_env}_KEYSTORE and KEYSTORE_PASSWORD_FILE")
        key = bytes(Account.decrypt(json.loads(Path(ks_path).read_text()), Path(pw_file).read_text().strip()))
    return key, Account.from_key(key).address
