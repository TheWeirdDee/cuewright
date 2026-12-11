"""Assemble an edit from genuine captures and verified metadata. Refuses historical substitutions."""
from pathlib import Path
import json, shutil, sys

ROOT = Path(__file__).resolve().parents[2]
main = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "tmp/video/main-good"
owner_dir = ROOT / "tmp/video/owner"
public = ROOT / "tmp/video/public"
proof = json.loads((main / "proof.json").read_text())
assert proof["mainRun"] == "fresh hosted capture", "The final must use a fresh live recovery run"
owner = json.loads((owner_dir / "owner.json").read_text())
revoked = json.loads((owner_dir / "revoked.json").read_text())["data"]
assert revoked.get("pauseReason") == "agent_revoked" or revoked.get("accounting", {}).get("state") == "REVOKED"
assert any(r["event"] == "AgentRevoked" for r in owner["snapshot"]["data"]["receipts"]), "No confirmed revocation receipt"
assert owner["snapshot"]["data"]["status"] == "CANCELLED"
assert owner["jobId"] != proof["jobId"]
for src, folder in [(main, "main"), (owner_dir, "owner")]:
    (public / folder).mkdir(parents=True, exist_ok=True)
    for p in src.glob("*.png"): shutil.copy2(p, public / folder / p.name)

states = []
for p in sorted(main.glob("state-*.json"), key=lambda p: int(p.stem.split("-")[1])):
    d = json.loads(p.read_text()); d["image"] = f"main/live-{int(p.stem.split('-')[1]) - 1:02}.png"; states.append(d)
def first(test, fallback):
    return next((s["image"] for s in states if test(s["job"])), fallback)
funded = first(lambda j: j.get("accounting") and int(j["accounting"]["funded"]) > 0, "main/live-01.png")
paid = first(lambda j: any(a["state"] == "ACCEPTED" for a in j["attempts"]), "main/sections.png")
stalled = first(lambda j: any((a.get("failureCode") or "").startswith("DEMO_STALL") and a["state"] != "EXPIRED" for a in j["attempts"]), "main/sections.png")
expired = first(lambda j: any(a["state"] == "EXPIRED" for a in j["attempts"]), "main/recovery-detail.png")
replacement = first(lambda j: any(a["state"] == "ACCEPTED" and int(a["nonce"]) > 1 for a in j["attempts"]), "main/recovery-detail.png")
def shot(image, at, until, **kw): return {"image": image, "at": at, "until": until, **kw}
shots = [
    [],
    [shot("owner/owner-approval.png", 0, 8, note="Separate wallet-owned job · actual cap review · signed with a test wallet", focus=[.58,.35], zoom=1.1, highlight=[.34,.225,.09,.035]), shot("main/demo-start.png", 8, 16, note="Sponsored testnet demo · no wallet required", focus=[.36,.48], zoom=1.13), shot(funded, 16, 26, note="Same recovery job from funding through refund", focus=[.58,.32], zoom=1.12)],
    [shot(paid, 0, 10, focus=[.58,.48], zoom=1.2, note="Accepted section · payment confirmed on Aevum"), shot("main/money.png", 10, 20, focus=[.73,.4], zoom=1.18, note="Each payment has its own receipt")],
    [shot(stalled, 0, 9, focus=[.59,.48], zoom=1.18, note=f"Controlled interruption of our own worker · section {proof['section']}"), shot(expired, 9, 16, focus=[.59,.48], zoom=1.22, note="Assignment deadline passed · expired attempt unpaid · wait shortened"), shot("main/recovery-detail.png", 16, 27, focus=[.82,.55], zoom=1.12, note=f"Same section {proof['section']} · replacement accepted and paid")],
    [],
    [shot("owner/owner-revoke-confirmation.png", 0, 8, focus=[.58,.65], zoom=1.08, note="Separate owner-control job · Revoke agent"), shot("owner/owner-revoked.png", 8, 17, focus=[.57,.32], zoom=1.1, highlight=[.60,.193,.085,.03], note="Revocation confirmed on Aevum · agent authority stopped"), shot("owner/owner-final.png", 17, 22, focus=[.57,.33], zoom=1.05, note="Cancellation is separate · remaining budget refunded")],
    [shot("main/replacement-explorer.png", 0, 10, focus=[.5,.62], zoom=1.08, label="explorer", note="Actual replacement payment receipt"), shot("main/refund-explorer.png", 10, 22, focus=[.5,.62], zoom=1.08, label="explorer", note="Actual close and refund receipt")],
    [],
]
scenes = json.loads((public / "narration.json").read_text())
for scene, ss in zip(scenes, shots): scene["shots"] = ss
props = {"scenes": scenes, "proof": proof, "owner": owner, "srt": (main / "subtitles.srt").read_text(), "captions": json.loads((public / "captions.json").read_text())}
(ROOT / "tmp/video/props.json").write_text(json.dumps(props, indent=2))
out = ROOT / "out/video"; out.mkdir(parents=True, exist_ok=True)
shutil.copy2(public / "narration.txt", out / "narration.txt")
shutil.copy2(main / "subtitles.srt", out / "delivered-subtitles.srt")
revocation = next(r["txHash"] for r in owner["snapshot"]["data"]["receipts"] if r["event"] == "AgentRevoked")
links = {**proof["links"], "revocation": "https://explorer-test.qday.info/tx/" + revocation, "repository": "https://github.com/TheWeirdDee/cuewright"}
(out / "proof-links.json").write_text(json.dumps({"main": proof, "ownerJob": owner["jobId"], "links": links}, indent=2))
(out / "submission-notes.txt").write_text("Cuewright — 2:40 demo\n\n00:00 Delivered subtitles\n00:13 Owner cap / sponsored demo\n00:39 Accepted work and payment\n00:59 Controlled stall and replacement\n01:26 Subtitle download and refund\n01:49 Separate owner revocation job\n02:11 Explorer proof\n02:33 Completed run\n\n" + "\n".join(k + ': ' + v for k,v in links.items()) + "\n\nAevum Testnet; test tokens only. Deliberate interruption of Cuewright's own worker. Processing waits are shortened. Wallet-owned insert uses a real signing test wallet. The verifier is operated by Cuewright. No external workers, customer demand or audit are claimed.\n")
print('Prepared 160-second edit from fresh run', proof['runId'], 'and owner job', owner['jobId'])
