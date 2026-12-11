# Submission video tooling

The edit is 160 seconds at 1920 ? 1080, 30 fps. It combines genuine hosted browser captures, actual downloaded subtitles, confirmed testnet receipts, Cartesia narration, and aligned captions.

Secrets belong in ignored `.env.video`; never save browser authentication cookies. `VIDEO_RUNTIME` points to an existing Remotion installation. The optional capture hooks in `scripts/e2e/wallet-flow.ts` record the separate wallet-owned revocation job when `VIDEO_CAPTURE_DIR` is set.

1. From `scripts`, run `npx tsx video/capture.ts --live` with `VIDEO_CAPTURE_DIR` set to the capture destination. This spends sponsored test tokens and requires a healthy deployment. Keep the original capture files.
2. From the repository root, run `python scripts/video/narration.py <capture-directory>` and `python scripts/video/captions.py`.
3. Run `python scripts/video/prepare.py <capture-directory>`. It refuses historical substitutions and requires confirmed owner revocation footage in `tmp/video/owner`.
4. Run `node scripts/video/render.mjs --stills`, inspect the previews, then run `node scripts/video/render.mjs`.
5. Run `python scripts/video/verify.py`, inspect its contact sheet and the MP4, captions, proof links, and audio before sharing `out/video/cuewright-demo.mp4`.

All generated media and credentials are ignored. The two jobs are labeled separately throughout the edit. Processing waits are shortened; test tokens have no real monetary value.
