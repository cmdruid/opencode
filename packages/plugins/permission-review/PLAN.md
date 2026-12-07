# Upstream permission integration: hard-cut plan

Status: planned; implementation has not started. Written 2026-11-08.

This replaces the completed settings/package plan and its preliminary upstream appendix. The completed implementation is recorded in [VERIFICATION.md](./VERIFICATION.md) and Git through `c9c499b134`. Package: `@cmdcode/opencode-auto-permissions`. Local integration target: `custom`. Upstream contribution target: `anomalyco/opencode:dev`.

## Outcome

Run the plugin with its existing native permission experience on upstream OpenCode plus a small, independently useful set of experimental extensions. Submit those extensions as focused contributions. After they merge and ship, the plugin must work on the corresponding unmodified upstream release.

There will be one plugin implementation using the new contracts. Remove the superseded fork implementations when parity passes. Do not retain an old-host adapter, an alternate permission engine, a second prompt, or a listener that races the native prompt. An unsupported host must leave normal human approval available and explain why automatic review is unavailable.

Upstream acceptance is an external dependency, not an implementation guarantee. Until the required extensions ship upstream, describe compatibility as requiring the identified patch set; do not claim support for stock OpenCode.

## Fixed boundaries

Keep these behaviors throughout the cut:

- New sessions default to **Ask for approval** with zero model calls until explicit opt-in. Preserve saved, inherited and legacy selections. Keep **Approve for me** as the automatic preset label.
- Keep classifier-only, reviewer-only and combined operation; the 90% approval-score threshold; current routing, parsing, prompts, fast rules, settings and bounded diagnostics. This phase does not tune model policy.
- Preserve configured-deny precedence, native Allow once/Always/Reject, plugin Allow Session, and automatic rechecks of similar queued requests after a session approval.
- Preserve the compact classifier/reviewer status, short Reason line and optional highlighted code/quote detail. Do not require model-specific fields in the host protocol.
- Preserve original user messages, native question answers and the preceding completed assistant proposal across compaction. Assistant prose supplies context, not authority. Respect later restrictions and reverts.
- Keep model configuration, authorization interpretation, session examples, diagnostics and all persistence policy inside the plugin. Keep permission evaluation, request lifecycle, conversation provenance and native prompt interaction inside the host.

No npm publication, release tags, publishing automation, live provider replay, installed-client replacement or service restart belongs to this plan's implementation checks. Keep `private: true`. No new database, durable event, authorization cache, revision lease, sandbox guarantee or atomic execution-admission system is required.

## Baseline and preparation

The audited upstream base is `3bf90a2406b0883c304a0dc59b1a35fc08c072c5` from 2026-11-07. Refresh upstream and the following PR statuses before extracting patches; record the actual tested base in the verification report.

| Existing work                                                                               | Treatment                                                                         |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [#45003](https://github.com/anomalyco/opencode/pull/45003), merged evaluation hooks         | Reuse `permission.evaluate`; keep it suitable for deterministic probes.           |
| [#54930](https://github.com/anomalyco/opencode/pull/54930), merged in-process assertions    | Reuse the shared permission engine and native reply semantics.                    |
| [#61824](https://github.com/anomalyco/opencode/pull/61824), our open draft                  | Reconcile this contribution for unit 1; do not create a competing review-hook PR. |
| [#60907](https://github.com/anomalyco/opencode/pull/60907), open reason rendering           | Coordinate/reuse the TUI work; contribute only missing presentation behavior.     |
| [#60548](https://github.com/anomalyco/opencode/pull/60548), merged desktop reason rendering | Do not duplicate the desktop change.                                              |

These are recorded audit states, not maintainer approval. Existing generation, provider/credential access, RPC, storage, permission list/get/reply/assert and TUI commands/dialogs remain upstream dependencies, not new contributions.

Before code changes:

1. Preserve the completed plugin baseline, this plan and the `perm` checkpoint. Inventory host deltas by the four extension owners below and record unrelated custom changes separately.
2. Prepare upstream patches from a clean upstream base, never from the accumulated `custom` diff. Follow the workstream lifecycle sequentially; do not enter a second concurrent stream or reset the primary checkout. Keep `custom` as the local integration destination.
3. Use short branches such as `permission-review-hook`, `permission-actions`, `permission-recheck` and `session-conversation`. Each upstream diff must contain only its own change plus any explicitly identified prerequisite. Target `dev`.
4. Read the applicable `.opencode/skills/unit-tests` and `tui-tests` instructions before changing tests. Preserve existing regression fixtures and move them with their implementation owner.

## 1. Actual-request review

**Deliverable:** reconcile the existing hook-only draft against current upstream, with no plugin policy or TUI implementation mixed into it.

Retain the draft's concrete contract:

```ts
ctx.permission.hook("experimental.review", callback)
// callback receives { request: Permission.Request, agent?, result? }
// result: { decision: "approve" | "deny" | "escalate", reason: string }
```

Keep `decision/reason` at this review boundary. Map the validated result to the engine's existing effect/message handling internally. Do not introduce a second renamed result contract merely to match evaluation vocabulary.

- Allocate one request ID for the actual request. Invoke review only after rules, deterministic evaluation hooks and unattended policy still require human approval.
- Never invoke it from `allows`, `assertNotDenied`, or ordinary saved-grant rechecks. Explicit queued review is added in unit 3.
- Approval settles that request once and saves no grant. Denial affects that request and supplies normal tool feedback. Escalation opens the existing prompt with the reason.
- Validate once at the host boundary. Missing/invalid results, hook failures and the existing 30-second review deadline fall back to human handling. Caller cancellation interrupts review without queuing a prompt.
- Preserve upstream hook ordering and the draft's multiple-hook behavior; characterize it in a regression test before rebasing. Do not add a new hook arbitration framework.
- Retain the direct permission-handler activation wait, so a request cannot bypass configured plugin rules while activation is incomplete.

Primary files: `packages/core/src/permission.ts`, `packages/plugin/src/permission.ts`, Effect/Promise permission contracts and adapters, `packages/server/src/handlers/permission.ts`, plugin README and their focused tests.

Add `permission_review` to `packages/schema/src/config/flag.ts`; gate the new review stage with `Flag.enabled("permission_review")`. Disabled means ordinary upstream permission handling. Test enabled and disabled paths. Document the required release opt-in; a flag alone never enables the plugin's automatic session mode. Keep the hook experimental until graduation.

**Exit:** review contract, precedence, cancellation and activation tests pass on the clean base; the draft description and patch are prepared locally with fresh verification. Historical test counts are not evidence for the new diff.

## 2. Native prompt extensions

**Deliverable:** a generic plugin action extension inside the existing TUI permission prompt, with read-only access to effective prompt mode.

Use the existing fork's small public surface, made consistently experimental:

```ts
ui.experimental.permissions.mode(): "prompt" | "autoaccept"
ui.experimental.permissions.action({ id, title, description, enabled?, run }): () => void
// enabled(request): boolean; run(request): void | Promise<void>
```

- Resolve mode from actual client state including CLI overrides. The plugin must not change autoaccept mode through this API.
- Scope action IDs to the registering plugin. Duplicate registration within that owner is rejected clearly; different plugins may use the same local ID. Registration returns disposal and unload removes all owned actions.
- The host owns native row presentation, focus, keyboard/mouse handling, busy/error state and cleanup. A failed action keeps the prompt usable. A completed or removed request is not answered again by stale UI work.
- The plugin implements Allow Session through its existing RPC: verify the pending request, record the narrow example, answer it and invoke unit 3. No permission-review-specific RPC or label is added to the host.
- Keep standard native choices. Use `Permission.Request.message` for explanations and the existing markdown/code presentation primitives. Keep details unlabelled, visually distinct and bounded to the existing eight-row scroll area.
- Refresh #60907 before preparing presentation changes. If it has merged, build on it. If still open, prepare only the missing bounded detail/action diff and document its prerequisite; do not submit a duplicate reason-rendering PR. Custom desktop actions are outside the current TUI parity scope.

Primary files: `packages/plugin/src/tui/context.ts`, `packages/tui/src/plugin/api.tsx` and `context.tsx`, session prompt composition and `packages/tui/src/routes/session/permission.tsx` (resolve actual paths on the selected upstream base).

Use a separate `permission_actions` feature flag for new action execution/registration. Resolve it through existing host/client configuration plumbing; do not add a standalone flag endpoint or import Core into Client. Disabled means no custom action rows. The read-only mode query and reason-rendering fixes do not need a behavior flag.

**Exit:** the real prompt works at 44 and 112 columns in light/dark themes, with keyboard and mouse, long reason/detail text, action failure, pending action disposal and concurrent native reply. Theme tokens remain semantic. Add a fixture-driven story using the production prompt and local side effects; list controls in its footer.

## 3. Explicit queued rechecks

**Deliverable:** a small follow-up to unit 1, independent of the TUI implementation.

```ts
ctx.experimental.permission.reviewPending({ sessionID, action })
// Promise<void> / Effect<void> adapters
```

- Select only currently pending requests matching that session and action.
- Reevaluate current host rules and run the same request review path when still eligible. Reuse the existing request identity; do not manufacture a new prompt.
- Only an allow result settles a pending request, through the existing one-request reply operation. Deny, ask, invalid output, failure and timeout leave it pending for normal user handling.
- Preserve concurrency of four, duplicate in-flight request suppression and cancellation. Recheck pending identity before settling so an intervening human reply wins.
- Do not save rules, broaden Always Allow or turn session examples into host policy. Keep ordinary grant-triggered reevaluation free of model calls.
- Gate execution with `permission_review`; disabled is a no-op that leaves requests pending. Add no HTTP route.

Primary files: Core permission pending-request logic, Effect/Promise experimental permission contracts and adapter, focused permission tests.

**Exit:** multiple matching approvals drain once; unrelated actions/sessions remain untouched; current denies, repeated calls, cancellation and a human reply during review are covered. Tests establish these lifecycle properties, not a revision-bound execution guarantee.

## 4. Compaction-independent conversation view

**Deliverable:** one neutral, read-only in-process API, replacing the fork's policy-named evidence API.

Choose a compact host-owned conversation projection now, rather than first exposing raw paginated messages. The inspected raw endpoint includes staged-revert content and arbitrary tool/media payloads. Its existence does not establish the provenance and payload behavior this consumer needs. Avoid a general query language or another full-history cache.

```ts
ctx.experimental.session.conversation({ sessionID })
// Promise<ReadonlyArray<SessionConversation.Entry>> / Effect equivalent
```

Create `packages/schema/src/session-conversation.ts`. Preserve the current projection's two entry shapes so this is a contract/ownership cleanup, not a new evidence algorithm:

- `message`: original `id`, `at`, delivered user `text`, optional `proposal: { id, text }` for the preceding completed assistant message.
- `question`: original message `id`, `toolCallID`, answer `at`, and `responses` containing the structured question/options and selected/free-text answers.

Document this as a filtered conversation view, not a complete transcript or a host assertion of consent. Preserve chronological ordering, session isolation and the existing proposal-to-reply association. No parent-session history is added.

- Read persisted history independently of compaction, supporting inline and `part_rows` storage.
- Exclude queued/synthetic input, content beyond staged or committed reverts, unfinished/future assistant text, cancelled/incomplete/malformed questions, provider-executed questions and arbitrary tool claims of approval.
- Do not hydrate attachments or return unrelated tool output. Reuse the existing projection queries and boundary validation; do not load full messages just to filter them afterward.
- Keep the existing plugin evidence budget and human fallback for oversized evidence. Never silently discard earlier restrictions to fit the budget. Measure the projection with a large synthetic transcript containing large unrelated tool/media payloads; selected text must match the small equivalent fixture without loading unrelated bodies.
- Let the plugin construct authorization instructions from these typed facts. Preserve its current treatment of assistant context, question wording, later restrictions and reviewer observations.

Primary files: Schema conversation type, Core session/store projection and plugin host adapter, Effect/Promise session contracts and adapter. Move/rename `packages/core/test/plugin/session-authorization.test.ts` with the implementation. No Protocol route, database migration or new durable event is needed. This opt-in read-only API needs no separate behavior flag.

Remove the old `authorization` and `userMessages` implementations from the proposed upstream patch. In the custom integration, honor the repository's public SDK compatibility rule: retain deprecated exported names only where required, delegated to the single new implementation, marked with the replacement and “Removed in the next minor”. They are boundary aliases, not a plugin fallback. No new upstream aliases are needed for APIs never shipped there.

**Exit:** normalized facts match the existing implementation across compaction, both storage layouts, question answers, short replies, multiple assistant proposals, later restrictions, reverts and incomplete data. The plugin switches to `conversation` directly. If upstream requests a different shape, revise this contract and its one consumer together; do not ship a weaker evidence path.

## 5. Plugin cutover and fork reduction

**Deliverable:** one plugin artifact using all four extensions, with a reproducible compatibility record.

1. Integrate the generic extensions onto `custom` after their focused tests pass. Remove duplicated fork implementations in the same integration change. Preserve unrelated custom features.
2. Change the plugin directly to the selected contracts. Check required host extensions before enabling automatic review; show an update-needed explanation on missing capabilities and leave normal human prompts operational. Document feature-flag requirements. Do not interpret missing/disabled capabilities as approval.
3. Preserve plugin ID `opencode.permission-review`, RPC names, settings keys, saved provider/model choices, session selections, approval examples and diagnostic retention. This migration needs no settings reset or broad storage rewrite.
4. Remove the source import of the fork's extracted `SelectRow`. Place the small row implementation inside the plugin using public TUI/theme facilities and semantic tokens, or use an equivalent public primitive already available on the selected base. Do not create another host extension solely to avoid a small plugin component. Continue compiling the TUI companion into the tarball.
5. Inventory every remaining permission-related host diff. It must map to a proposed generic contribution, a required temporary public alias, or an unrelated custom feature. Delete obsolete helpers and branches; do not hide them behind version detection.
6. Build the plugin outside the custom source tree using the selected SDK packages and no imports from host source. Test its exact tarball on a clean upstream-based host containing only the identified contribution commits and required upstream prerequisites.
7. Record base SHA, patch SHAs, flags, package version/checksum, file list and verification results in `VERIFICATION.md`. Set peer/version requirements from the first actual compatible release; until then document the exact prerelease patch requirement rather than inventing a compatible upstream version.

**Exit:** all parity checks below pass without unrelated fork commits, source aliases or workspace symlinks. The package remains private and unpublished. Existing live alpha.10 and staged alpha.11 are outside this cutover's test environment.

## Execution order and contribution packaging

Execute sequentially: preparation → unit 1 → unit 2 → unit 3 → unit 4 → unit 5. Units 2 and 4 do not require the review implementation; keep their diffs independent. Unit 3 depends on unit 1. Plugin cutover depends on all four and the native presentation prerequisite.

Prepare these conventional titles and local descriptions with the completed diffs:

1. `feat(plugin): add request-scoped permission review hook` — update existing draft #61824.
2. `feat(tui): add plugin actions to native permission prompts` — reference the reason-rendering contribution; keep any missing presentation fix separately reviewable.
3. `feat(plugin): recheck pending permission requests` — explicitly depends on the review hook.
4. `feat(plugin): expose persisted conversation context` — generic facts and provenance, with permission review as one consumer.
5. `refactor(plugin): use upstream permission extensions` — local plugin integration, not an upstream copy of our plugin policy.

Each description explains the concrete behavior, public contract, flag decision, prerequisites and fresh checks. Include the required small looping SVG under `### Visual` for user-facing feature/fix PRs. No external posting or draft update happens while writing this plan. During implementation, finish the reviewable patch and description before the publication step; obey the workstream's no-force-push constraint.

## Verification without redundant work

| Owner            | Required coverage                                                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core/SDK review  | Actual ask vs probes; explicit allow/deny; unattended policy; valid decisions; missing/invalid output; failure/deadline; caller cancellation; multiple hooks; flags off/on; no saved grants.                   |
| Server           | Direct permission requests await activation; existing saved-rule and permission routes still work.                                                                                                             |
| TUI              | Real native prompt, reason/details, retained native choices, scoped/disposable actions, busy/error handling, keyboard/mouse, 44/112 columns, light/dark, CLI autoaccept and flags off/on.                      |
| Pending rechecks | Session/action isolation, matching queue drain, repeated refresh, concurrency bound, changed rules, cancellation and competing human reply.                                                                    |
| Conversation     | Original messages/question answers/proposals before and after compaction; reverts; both storage layouts; exclusion/provenance cases; large unrelated payload fixture.                                          |
| Plugin/artifact  | Fresh manual default; explicit automatic opt-in; classifier/reviewer/both; native Allow Session and queue drain; fast rules; restart persistence; diagnostics; unsupported host; unchanged effective settings. |

Use existing production tests and fixtures instead of copying engine logic or running the same exhaustive matrix at every layer. Read the matching test skill first. Run focused `bun test` commands from the owning package, never the repository root. Use the TUI preload/renderer setup prescribed by its skill. Run the complete plugin suite with `bun run test` from `packages/plugins/permission-review` after cutover.

During iteration, use `bun typecheck` in changed packages. At each contribution boundary run affected packages' `bun run typecheck:tsc` and root `bun run check`. Run the combined check again after final integration. Repeat a test only for a new change, failure or concrete unresolved timing concern; do not repeat suites ten times by default.

No public Protocol/HttpApi change is planned. If one becomes necessary, implement it at its owning layer, follow experimental naming and compatibility rules, then run `bun run generate` from `packages/client`; never hand-edit generated output.

After final source checks, run `bun run build`, `bun run pack`, then `bun run check:package <tarball> <clean-upstream-patched-binary>` in the plugin package. Use isolated configuration/storage and fixture providers. Exercise the real TUI story locally; use `bun run dev:live` only if a live-client check is explicitly needed, and never replace the elected server as a side effect of verification.

## Completion and rollout gates

- [ ] Four host extensions have focused, independently reviewable diffs and fresh tests against the recorded upstream base.
- [ ] Native explanation rendering is reconciled with upstream work rather than duplicated.
- [ ] Plugin has one implementation, unchanged user policy/settings, and no unsupported-host automatic approval.
- [ ] Exact artifact passes on clean upstream plus only the documented contributions; remaining custom diff is inventoried.
- [ ] Verification report and contribution descriptions are complete; publication status is explicit.

Local readiness ends at these gates. Upstream PR review/merge and a compatible upstream release are separate tracked gates. Remove temporary patches from the integration branch only when their upstream replacements are present and the artifact passes again. Remove feature flags only through the upstream graduation process.

Live migration is a later, coordinated host/plugin activation using the exact verified pair. Prepare rollback copies of the current executable, plugin selection and configuration; preserve existing state. Do not switch a running session to a partially compatible pair. If verification fails, restore the prior pair rather than retaining two runtime code paths. npm release remains on hold regardless of upstream merge status.

If upstream rejects a required extension or changes its semantics, stop that contribution and update this plan with the concrete conflict. Do not sacrifice native prompts, queued approvals or original conversation evidence just to declare the plugin fork-free.
