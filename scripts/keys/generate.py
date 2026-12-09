"""Generate fresh, role-isolated test keys into encrypted V3 keystores.

Writes only outside the repository (CUEWRIGHT_SECRETS_DIR, default ~/.cuewright-secrets).
Never overwrites an existing role. Prints public addresses only.
"""
import json
import os
import secrets
import sys
from pathlib import Path

from eth_account import Account

ROLES = [
    "deployer",          # contract deployment only
    "relayer",           # pays tQDAY gas for gasless funding and scoped actions
    "agent",             # session key of the scoped agent account
    "verifier",          # buyer-designated acceptance signer
    "provider-a-owner",  # provider A owner and payout wallet
    "provider-a-signer", # provider A quote/result signer
    "provider-b-owner",
    "provider-b-signer",
    "demo-pool",         # funds isolated demo sessions with test tUSD8
    "preview-provider",  # x402 paid preview payTo
    "facilitator",       # self-hosted x402 facilitator submitter
    "bundler",           # self-hosted ERC-4337 bundler executor
    "test-buyer",        # scripted browser-wallet, smart-account and x402 buyer for end-to-end tests
]


def main() -> int:
    root = Path(os.environ.get("CUEWRIGHT_SECRETS_DIR", Path.home() / ".cuewright-secrets"))
    ks_dir = root / "keystores"
    ks_dir.mkdir(parents=True, exist_ok=True)
    pw_file = root / "keystore-password"
    if not pw_file.exists():
        pw_file.write_text(secrets.token_urlsafe(32))
    password = pw_file.read_text().strip()
    out = {}
    for role in ROLES:
        path = ks_dir / f"{role}.json"
        if path.exists():
            out[role] = "0x" + json.loads(path.read_text())["address"]
            continue
        acct = Account.create(secrets.token_hex(32))
        path.write_text(json.dumps(Account.encrypt(acct.key, password)))
        out[role] = acct.address
    for role, addr in out.items():
        print(f"{role:18} {addr}")
    (root / "addresses.json").write_text(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
