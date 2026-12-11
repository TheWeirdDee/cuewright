# Local QA review — 10 December 2026

The reviewed fixes were deployed to the hosted app and services. A fresh recovery run was recorded and independently checked against Aevum chain data on 10 December 2026. Local regression results below describe the reviewed working tree.

## Verification

| Check | Result |
|---|---|
| Workspace TypeScript checks | Passed across all packages and applications |
| JavaScript/TypeScript regressions | 91 passed across suites, including four client error tests |
| Database integration | Passed against a separate local review database; API 41/41, orchestrator 12/12, retention 7/7, settlement 8/8 |
| Python workers | 60 passed |
| Foundry contracts | Passed; no contract code changed during this review |
| Production browser failure scenarios | 50/50 passed: 25 scenarios at phone and desktop widths |
| Mobile visual inspection | Demo unavailable and invalid-budget screenshots inspected; clear next steps and no horizontal overflow |
| Verifier evaluation artifact consistency | All published decision counts match the 73 stored per-utterance records; model inference was not rerun |
| Whitespace checks | `git diff --check` passed |

The browser suite intercepts API calls. It verifies failure presentation and recovery behavior without making payments. It is not evidence that a hosted live job succeeded. Screenshots from this review are under ignored `tmp/qa-shots/`.

## Changes completed or checked

- Plain-language errors, inline validation, wallet error explanations, retry controls, support references, offline feedback and page crash recovery.
- Financial errors distinguish a known refusal from an unknown outcome. An unreadable successful response also requires checking state before retrying.
- Uploads have cancellation and a time limit. Draft creation reuses its idempotency key when retrying the same request.
- Demo readiness refreshes, explains blockers, checks verifier/orchestrator health and funding resources, and resumes existing sessions. Capacity reservations use a database lock. Independent readiness RPC reads run concurrently.
- Results are content-addressed and published atomically without replacement. Only the winning delivery writes a file; failed-delivery cleanup cannot delete another transaction's file. The verifier checks the downloaded bytes against the signed commitment.
- Payment proof links, documented verifier limitations, illustrative economics, and a submission walkthrough are present. Owner review is explained alongside automatic acceptance.
- Client regressions run with workspace tests; browser failure scenarios are included in CI.

## Hosted release evidence

- Core deployment: `47e2d2f`; matching reviewed website and worker changes are deployed. The prepared licensed sample is packaged with the services.
- Fresh run: [run_665ecf39eb53](https://cuewright-six.vercel.app/evidence/run_665ecf39eb53), job `b5c2251c-cdd2-40b2-8346-f1101765e7a8`. All five sections completed. Section 3 attempt 1 expired unpaid; attempt 2 paid a different provider.
- Independent `judge-verify.ts` check passed: funded 0.150000 tUSD8, paid 0.070764, refunded 0.079236, zero escrow; all 15 published receipts matched chain events.
- Separate owner-control job `a9ad546d-7d41-42d7-b499-b35ecb5e4a55` has a confirmed revocation followed by separate cancellation and refund.
- Follow-up regression checks: API 42/42, three focused worker interruption tests, and scripts TypeScript checks passed.

- Final local demo: `out/video/cuewright-demo.mp4`, 160 seconds, 1920 x 1080 at 30 fps, H.264/AAC. Full decode succeeded; peak audio -4.5 dB. Encoded contact-sheet frames inspected. Captions, downloaded subtitles, and proof links are packaged alongside it.

## Remaining submission work

Migration, proxy configuration, readiness and fresh hosted recovery verification are complete. Attach the final demonstration video and [public repository](https://github.com/TheWeirdDee/cuewright) to the submission. Follow [the submission checklist](submission-checklist.md).

Real customer demand, third-party worker participation, audited security and production unit economics remain unproven. The verifier can accept small changes in meaning; the existing evaluation documents this rather than claiming those errors are solved.

## Navigation follow-up - 11 December 2026

- Workspace pages have a persistent return link. The demo-wallet agent-key screen has a heading and a direct return action.
- Navigation text is larger and bolder, with 44px or larger controls. Mobile menus fit the dynamic viewport and scroll independently, including in landscape.
- Touch devices use native page scrolling. The workspace menu, desktop sidebar, and segment drawer opt out of wheel smoothing.
- GSAP animates the public dropdown navigation with staggered large type, with cleanup on route changes and reduced-motion support. The dashboard keeps restrained typography and no cinematic entrances.
- Production build and web TypeScript checks passed. All 50 phone/desktop failure scenarios passed. Navigation checks passed at 320x568, 390x844, 844x390, and 1280x900; mobile screenshots were inspected. Touch-swipe scrolling and reduced-motion visibility also passed.
