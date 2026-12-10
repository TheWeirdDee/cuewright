# Local QA review — 10 December 2026

This review covers the current working tree. It does not establish that these changes have been deployed.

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

## Remaining release evidence

Deploy the migration and matching services, verify proxy configuration and readiness, and complete a fresh hosted recovery run with chain verification. Record and attach the real demonstration video and public repository link. Follow [the submission checklist](submission-checklist.md).

Real customer demand, third-party worker participation, audited security and production unit economics remain unproven. The verifier can accept small changes in meaning; the existing evaluation documents this rather than claiming those errors are solved.
