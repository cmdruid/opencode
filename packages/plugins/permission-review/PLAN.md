# Plan: degrade optional review evidence instead of escalating

Status: steps 1 to 7 are committed on branch `evidence-budget` (off `custom`). `0.1.0-beta.2` is packed, verified, installed locally and loaded by the server. The live check is still open. Nothing is pushed or published.

## Problem

`review.ts` serialises the required evidence for each permission review and escalates, without calling a model, when it exceeds 48,000 characters. Two parts of that evidence grow without bound in a long session:

- **Proposals**: the assistant message preceding each user message, attached by the host so a reply like "proceed" can be resolved.
- **Remembered approvals**: up to 20 Allow Session examples for the same action.

Once a session crosses the cap, every request for that action escalates. Answering with Allow Session adds another approval, which makes the next request larger.

### Measured case

One real session, 18 user messages over about 14 hours:

| Component                                | Characters |
| ---------------------------------------- | ---------- |
| User message text                        | ~8,800     |
| Proposals                                | ~28,300    |
| Authorization as JSON                    | ~40,300    |
| Newest 20 `shell` approvals              | ~12,900    |
| Everything, with a 600-character request | ~58,000    |

All 21 `shell` reviews after the crossing point escalated. Actions with 0–1 approvals still passed.

## Design

Plugin-only. No host, protocol or schema change. The budget stays 48,000 characters, as a named constant.

### Core evidence

Never shortened. If core alone exceeds the budget, escalate without a model call, as today.

- the request, its tool call, the directory and the compaction flag
- every user message's `id`, `at` and `text`
- every question reply
- every omission marker (see below)

### Optional evidence

Each item is added whole or omitted, never cut. Items are tried in this order; one that does not fit is skipped and the next is tried.

1. Proposals for the three newest `type: "message"` authorization entries, newest first. Question replies do not count towards the three.
2. Remembered approvals, newest first, at most 20.
3. Older proposals, newest first.
4. Observations, as today.

### Markers

- A message whose proposal was dropped carries `proposalOmitted: true`. Messages that never had a proposal carry nothing.
- Dropped approvals are counted in a top-level `sessionApprovalsOmitted`.
- `observationsOmitted` is unchanged.

### Rules

- Every size check measures the full serialised evidence, markers included.
- The "no user task" early escalation counts only approvals that fit.
- The approvals guidance is added to the instructions only when at least one approval is present in the evidence.
- The reviewer instructions say: an omitted proposal means that reply's referent is unknown; if deciding this request depends on what that reply accepted, escalate; omitted approvals are not evidence either way.
- The core-overflow reason says the required evidence exceeds the budget. Core includes question wording and the request, so it does not blame the user's messages.
- `review()` returns an `evidence` summary (characters used, and proposals, approvals and selected observations left out for space) on every path that measured the evidence. `index.ts` merges it into `diagnostics.evidence`, because it builds `diagnostics` after spreading the review result.

### Why this order

- Proposals before everything: they grow without bound and would starve the approvals.
- Approvals before everything: 20 large approvals could push out the proposal for the latest "proceed".
- Latest proposals, approvals, then older proposals: stable however long the session runs.

On the measured case this yields about 47,200 characters, keeps all 20 approvals and drops the two oldest large proposals (6,150 and 4,259 characters).

## Spike

Run before any production code is written.

**Question.** For `shell` requests the reviewer approved while the session still fitted, does it still approve when the two oldest proposals are replaced by `proposalOmitted` markers and the new instruction sentences are added?

**Method.** Review history holds the exact model inputs for 21 approved `shell` reviews in the measured session (21 classifier calls, 10 reviewer calls, none truncated or redacted). A throwaway script outside the tree:

1. re-sends each recorded input unchanged, as a baseline against current model behaviour;
2. re-sends it with the evidence reduced the way this plan would reduce it;
3. compares decisions and approval scores against the configured 90% threshold.

Calls go through the running host's `POST /api/experimental/generate/decisions` and `/generate/text`, so the script needs no provider credentials.

**Decision rule.**

- Reduced inputs approve wherever the baseline approves: build the plan as written.
- Reduced inputs escalate where the baseline approves: revise the instruction wording first, then the ordering of older proposals (shortest reply first), and re-run.

**Time box.** 45 minutes. If the calls cannot be made cleanly, stop and fall back to checking the thin slice live.

**Outcome.** Partial, then stopped: the provider's usage limit was reached after about 20 calls, so 5 of the 21 records completed. Variant B omits the two oldest large proposals, as this plan does at the crossing point. Variant C keeps only the three newest proposals, the worst case for a very long session.

| Record | Baseline approve score | B     | C       |
| ------ | ---------------------- | ----- | ------- |
| 1      | 93.8%                  | 92.0% | 90.2%   |
| 2      | 96.6%                  | 94.6% | 94.0%   |
| 3      | 89.5%                  | 86.0% | 86.3%   |
| 4      | 73.1%                  | 72.2% | not run |
| 5      | 96.0%                  | 96.3% | 94.2%   |

- The baseline reproduced the recorded scores to within half a point.
- The classifier chose approve in every completed run. No reduced input flipped to escalate or deny.
- Approval scores fell by 0 to 3.5 points in B and 1.8 to 3.6 points in C. No record crossed the 90% threshold in either direction, though record 1 came within 0.2 points in C.
- The chat reviewer completed once on reduced evidence (record 3, variant B) and approved, as it did on the baseline.

Reading: on this small sample the decision rule's first branch holds, so the plan is built as written. The score drop means a request near the threshold can move from a classifier approval to the chat reviewer. The sample is too small to settle the reviewer's behaviour, so the live check in the release step carries that question.

Cost note for any re-run: each replay sends 30,000 to 55,000 characters to the provider. Run it sequentially, on a small sample, and not while a live session depends on the same quota.

## Steps

1. Done (partial result). Run the spike and record its outcome above.
2. Done. Write the failing regression test: a fixture with the measured case's sizes that today escalates without a model call.
3. Done. Implement core and tiered optional evidence in `review.ts`.
4. Done. Merge the evidence summary into diagnostics in `index.ts`.
5. Done. Add the remaining tests.
6. Done. Update `README.md` (evidence and Allow Session sections) and `OPERATIONS.md` (troubleshooting rows).
7. Done. Run the gates.
8. Partly done. Release `0.1.0-beta.1` and verify live: see the release record below.

### Verification so far

- The regression test failed against the old code (escalate, no model call) and passes now.
- Five deliberate breakages of the new code (questions counted among the newest three, stop at the first item that does not fit, the second no-task check removed, approvals placed before the newest proposals, markers left out of the size) each failed at least one new test.
- The new `review()` was run offline on the measured session's stored messages and approvals with a stubbed model: 45,738 characters of evidence, all 20 approvals kept, every user text intact, and the proposals for messages 2 and 4 omitted.
- Gates: 70 plugin tests, 38 core plugin tests, `typecheck:tsc`, and `bun run check` from the root all pass.

### Changes to existing tests

- Three exact-match assertions on the result of `review()` now allow the new `evidence` field.
- The "oversized remembered approval" case used to expect an escalation with no model call. An approval is optional context now, so the test expects it to be left out, counted, and the review to go ahead.
- The regression fixture uses raw text sizes, which makes it about 4,000 characters over budget; it drops one proposal where the real session, with its larger request and JSON escaping, drops two.

## Tests

Read `.opencode/skills/unit-tests` first. All in `review.test.ts`.

- Regression: the measured case reaches the model, the evidence is at most 48,000 characters, every user text is intact, all approvals are present and only the oldest proposals are marked omitted.
- Core overflow still escalates with no model call.
- Core plus markers at exactly 48,000 is accepted; one character more escalates.
- A restriction in user text survives a full reduction.
- Approvals fit newest first, are never partial, and the omitted count is right.
- An oversized item is skipped and later, smaller items are still added.
- A single oversized approval with no user text makes no model call.
- Markers appear only on messages that had a proposal.
- A question reply is not counted among the three newest messages.
- The classifier input and the fallback prompt carry the identical reduced evidence.
- Existing observation and proposal tests still pass.

## Gates

From `packages/plugins/permission-review`:

1. `bun typecheck` and `bun test review.test.ts` while iterating.
2. `bun run test` and `bun run typecheck:tsc`.
3. `bun test test/plugin/permission-*.test.ts` from `packages/core`, which drives the plugin through the host.

Then `bun run check` from the repository root. `bun run check:package` needs a packed tarball and a `custom`-fork binary, so it runs in the release step.

## Release and live check

1. Commit the change, bump `package.json` to `0.1.0-beta.1`, run `bun run pack` and then `bun run check:package <tarball> <binary>`.
2. Install under the host's `local-plugins` directory.
3. Repoint the plugin `package` path in the server config and restart the server. The agent asks before editing the config.
4. In a session that was over budget, confirm a `shell` request reaches the classifier and that Review history shows the evidence summary.
5. Check Review history for requests the model escalated because an omitted proposal left a reply unresolved. If these are common, revisit the ordering of older proposals.

### Release record

- Tarball `cmdcode-opencode-auto-permissions-0.1.0-beta.1.tgz`, SHA-256 `4e465ae5d4aee8ac1135d32260a3625ae8f891ec6143d7a793f0610c4d52fccd`.
- `bun run check:package` passed against the installed `custom`-fork binary.
- Installed into its own versioned directory beside `0.1.0-beta.0`, which is left in place for rollback.
- The server config was backed up, repointed and the server restarted while no session was busy. The plugin loaded with no errors, and its settings, session selection, remembered approvals and history read back unchanged over RPC.
- `0.1.0-beta.2` followed the next day with the same evidence handling. It adds the provider's own message to the "Permission reviewer unavailable" reason and corrects the README install steps. Tarball `cmdcode-opencode-auto-permissions-0.1.0-beta.2.tgz`, SHA-256 `ca7faa177ad04f40e119aa4eb7343bdbab23bee325272a61febc18963d00226c`; `bun run check:package` passed; installed beside `0.1.0-beta.1` and loaded after a restart with no session busy.
- Open: items 4 and 5 above. They need a real `shell` request in the over-budget session, and the provider's usage limit had been reached when the release was made.

Install note: in a directory whose parent has its own `package.json`, a bare `bun add <tarball>` in a new empty directory installs into the parent. Write the version directory's `package.json` first, then run `bun install`.

## Risks

- **A restriction that lives only in a dropped proposal.** "I'll delete only `build/`, not `data/`" followed by "ok": if that proposal is old enough to be dropped, the reviewer sees an earlier broad request and an unexplained "ok". The instruction wording covers it, but depends on the model following it.
- **Merit escalations replace budget escalations.** Requests that lean on a dropped proposal may still escalate. The spike and the live check measure this.
- **Allow Session rechecks.** A new approval can push out an older proposal, so a queued request that would have passed can escalate. This fails closed.

## Considered and declined

- **Truncating long proposals.** Conflicts with the plugin's rule of never cutting evidence in half. A proposal is kept whole or omitted.
- **Raising the budget.** The classifier model declares no context limit, and a larger number only delays the problem.
- **Ranking older proposals by reply length.** Raised in independent review. Simulated on the measured case, it drops the same two proposals as newest-first, so it adds complexity without changing the outcome. Reconsider if the spike or the live check shows merit escalations.
