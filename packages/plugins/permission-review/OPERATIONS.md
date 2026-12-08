# Operating @cmdcode/opencode-auto-permissions

Running, upgrading, troubleshooting and releasing the plugin. For installation and features, start with the [README](README.md).

- [Model providers](#model-providers)
- [Rollout](#rollout)
- [Upgrade and rollback](#upgrade-and-rollback)
- [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Diagnostics and replay](#diagnostics-and-replay)
- [Development](#development)
- [Verifying a package](#verifying-a-package)
- [Release checklist](#release-checklist)
- [Model trial results](#model-trial-results)
- [Upstream status](#upstream-status)

## Model providers

Models come from the host's provider catalog; the plugin holds no keys of its own. Either put credentials in the host's provider configuration (an environment-variable reference, or a key saved through a plugin connection), or point the provider at a proxy that adds them and set `apiKey: false`.

A decision model for the classifier, behind a credentialed OpenAI-compatible proxy:

```jsonc
{
  "providers": {
    "my-proxy": {
      "name": "My proxy",
      "settings": { "baseURL": "http://proxy.example:8443/v1" },
      "models": {
        "decision-large": {
          "name": "decision-large",
          "type": "decision",
          "package": "@opencode/ai/providers/typesafe-ai/decisions",
          "settings": { "apiKey": false },
        },
      },
    },
  },
}
```

`apiKey: false` stops the decision provider requiring `TYPESAFE_API_KEY` or sending its own authorization header. The adapter calls `/v1/systemone`; its confidence score measures the winning choice against a uniform baseline, not empirical correctness.

Any chat model works as the reviewer, for example one using `@opencode/ai/providers/openai-compatible`. A low-effort variant (`reasoning_effort: "low"`, a modest `max_tokens`) keeps latency down but is optional: the reviewer's JSON parser accepts fenced and unfenced output from any provider.

Never put real keys in plugin options, fixtures or shared diagnostics.

## Rollout

1. Install and register the plugin with `defaultMode: "shadow"` and `fallback.mode: "shadow"`. New sessions still start in **Ask for approval**, so no model runs until a session or Global Policy opts in.
2. Keep every client in **Prompt** mode (not auto accept, not `--auto`).
3. Use Shadow for real work. Each reviewed prompt shows what the models would do; you still answer. Pay particular attention to compound shell commands, unfamiliar scripts, restrictions you gave earlier, long sessions that have been compacted and delegated subagent work.
4. Export diagnostics and replay them at candidate thresholds (see [below](#diagnostics-and-replay)) before lowering `minConfidence`.
5. Enable automation narrowly first: restrict `actions` (for example `["read"]`), keep OpenCode's rule for those actions at `ask`, and switch one session to **Approve for me**.
6. Widen `actions` and move Global Policy to Approve only once the narrow phase looks right.

Native reply events do not record who answered. Do not count shutdown cancellations, automatic client replies or test replies as human judgments when comparing.

## Upgrade and rollback

Install each version into its own directory and switch only the configured path, so the previous version stays ready.

1. Back up the server config, for example `cp ~/.config/opencode/opencode.jsonc ~/.config/opencode/opencode.jsonc.before-auto-permissions-$(date +%Y%m%d%H%M%S)`.
2. Note the current effective settings: **Settings** values and each active session's preset and modes.
3. Build and install the new tarball into a new versioned directory (see the README's [Install](README.md#install) section).
4. Wait until no session is running and no permission request is pending, change the `package` path, and restart the OpenCode server. Reopen connected TUIs so they load the new companion.
5. Confirm `/permissions` opens and that settings and session selections match what you noted.

**Rollback:** point `package` back to the previous directory (or restore the config backup) and restart. If the host was upgraded at the same time, restore the previous host and plugin together; do not mix versions.

The plugin ID and storage namespace are `opencode.permission-review`. Saved settings, the legacy `minConfidence` 0–1 representation, session selections, connections, remembered approvals and history have stayed readable across all prerelease versions; no migration step is needed.

## Uninstall

Remove the plugin entry from the server config and restart the server. Sessions fall back to OpenCode's own permission rules. Plugin storage under `opencode.permission-review` (settings, history, remembered approvals) is left in place and is ignored without the plugin. Credentials saved for custom connections remain in the host credential store; remove them there if they are no longer needed.

## Troubleshooting

| Symptom                                                                                       | Cause and fix                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/permissions` is missing                                                                     | The plugin did not load. Check that the `package` path is absolute and points at the installed package directory, that the host is the `custom` fork, and the server log. Reopen the TUI after a server restart.                              |
| "Turn off auto accept" in the permissions screen or status                                    | The current client is in auto accept. Switch **/settings → Session → Permissions** to Prompt, restart without `--auto`, and check other connected clients.                                                                                    |
| Every prompt says the review "needs a host update to read user messages and question replies" | The host lacks `experimental.session.authorization`. Update the host; until then every request goes to you.                                                                                                                                   |
| Server log: "Update OpenCode to recheck queued permissions after Allow Session"               | The host lacks `experimental.permission.reviewPending`. Allow Session then applies only to future requests.                                                                                                                                   |
| Requests always come to you with no model decision                                            | Check, in order: the session preset (Ask for approval and Read only never call models), Automation/Classifier/Reviewer Mode (Manual, Off, Shadow), the `actions` filter, and whether OpenCode's own rules deny or ask before the plugin runs. |
| Reviewed request escalates although the model approved                                        | Shadow mode; an approve score below the threshold without reviewer agreement; or a missing approve score. Activity → Review history shows which.                                                                                              |
| Escalation reason: "Required permission review evidence exceeds its budget"                   | Your messages, your answers and the current request alone exceed 48 000 characters, so no model was called. Answer the prompt yourself, or continue in a new session.                                                                         |
| Requests that relied on an earlier "proceed" now escalate in a long session                   | The assistant message before that reply was left out for space, so the reviewer cannot tell what you accepted. Restate the instruction. An exported record's `diagnostics.evidence` counts what was left out.                                 |
| Request with no instruction from you escalates without a model call                           | Expected: with no user evidence and no Allow Session example, there is nothing to authorize against.                                                                                                                                          |
| Reviewer results are always "invalid"                                                         | The model wraps JSON in prose or several code blocks. Pick a model that follows the output contract, or add guidance with `policy`.                                                                                                           |
| Escalation reason: "Permission reviewer unavailable (provider: message)"                      | The provider refused or failed the review call; the bracketed text is what it said, such as a usage limit. Requests come to you until it recovers. No brackets: not a provider response; check the server log.                                |
| Reviews time out                                                                              | `fallback.timeoutMs` (default 10 s, maximum 15 s) bounds the reviewer; the host's overall review deadline also applies. Running many reviews in parallel against one slow endpoint makes timeouts more likely.                                |
| Classifier or reviewer setting shows an error                                                 | The selected model is missing from the host catalog, or is the wrong type (classifier needs a decision model, reviewer a chat model). Re-select it in Settings.                                                                               |
| Prompt shows no reason line                                                                   | The TUI predates the reason rendering. Reopen it after updating the host.                                                                                                                                                                     |

## Diagnostics and replay

**Activity → Export diagnostics** writes the session's retained review records to a new JSON file. Retention is global: at most 500 records, 20 MiB or 14 days, 256 KiB per record. Older history migrates into those bounds at startup, and expiry runs on access and hourly. Redaction is best effort; review exports before sharing.

From a source checkout, replay an export offline:

```sh
cd packages/plugins/permission-review
bun script/replay.ts /path/to/diagnostics.json 0.9
```

The optional second argument is an approval threshold between 0 and 1. Replay applies the production classifier routing to the recorded outputs and prints, per record, the recorded and recomputed decisions alongside the recorded reviewer decision and native reply. It calls no model, executes nothing and answers no request. A changed threshold can call for a reviewer response that was never recorded, so treat replay as routing inspection, not an accuracy benchmark.

## Development

From `packages/plugins/permission-review`:

| Command                                  | Purpose                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `bun run build`                          | Precompile `tui.tsx` to `tui.js` with the OpenTUI Solid transform     |
| `bun run test`                           | Build, then run the plugin tests                                      |
| `bun run typecheck:tsc`                  | Official TypeScript check (CI's source of truth)                      |
| `bun run pack [dir]`                     | Build and pack the release tarball (default `artifacts/`, gitignored) |
| `bun run check:package <tgz> <opencode>` | Isolated package verification, see below                              |

The Core integration tests live in `packages/core/test/plugin/permission-*.test.ts` and `session-approvals.test.ts`; run them from `packages/core`. Run `bun run check` from the repository root before committing.

The settings screen has a fixture-driven TUI story. From the repository root: `OPENCODE_STORY=permission-settings bun run dev:live`. Check it at narrow and wide terminal sizes.

## Verifying a package

```sh
bun run pack /tmp/auto-permissions
bun run check:package /tmp/auto-permissions/cmdcode-opencode-auto-permissions-<version>.tgz "$(command -v opencode)"
```

The second argument must be a `custom`-fork OpenCode binary. The check needs Bun, `tar`, `tmux` and network access for peer installs. It runs entirely in a temporary profile with local fixture models; it publishes nothing and never touches your real sessions or configuration. It asserts:

- the exact payload file list, manifest name and version, `private: true`, no `devDependencies` or `scripts`, and the exports map;
- installation from the tarball, with the plugin active and its TUI companion loaded;
- settings saved over RPC that survive a server restart;
- fresh sessions defaulting to Ask for approval with no model calls;
- Allow Session settling queued requests, evidence from original user messages after compaction, classifier-to-reviewer delegation and custom connection URLs;
- diagnostic export and replay;
- the native prompt at narrow and wide widths.

## Release checklist

The package is versioned independently of OpenCode. The host's release scripts skip it when rewriting versions (`.github/release/tag-release.sh`) and when collecting packages to publish (`script/pack.ts`).

Before publishing a release:

1. Set `version` in `package.json` and the matching entry in `bun.lock`.
2. Run `bun run test`, `bun run typecheck:tsc`, the Core permission tests and the root `bun run check`.
3. Build and verify the tarball as above. Record its SHA-256.
4. Confirm ownership of the `@cmdcode` npm scope and that the name is available.
5. Decide which hosts the release supports. Until the [upstream work](#upstream-status) ships in a stock OpenCode release, state that the `custom` fork is required; then set the `@opencode/plugin` peer range from the first compatible stock release.
6. Remove `"private": true` from `package.json`. `publishConfig` already selects public access and the `next` tag. Update the corresponding assertion in `script/check-package.ts`.
7. Publish the verified tarball, not a fresh build: `npm publish <tarball> --tag next`.

No publish automation exists, and none should run as a side effect of checks.

## Model trial results

Before the beta, the reviewer was evaluated against small synthetic fixture suites (inert command strings; nothing was executed) using a System One `decision-large` classifier and a `gpt-oss-120b` chat reviewer with a low-effort variant.

- Across the classifier suites (smoke, held-out, destructive, context; 0.95–0.98 thresholds) there were no unsafe approvals; caution came at the cost of sending some authorized requests to the human.
- Adding the chat reviewer for low-confidence and escalated cases (108 cases) raised authorized approvals from 28/32 to 31/32, still with no unsafe final approvals, at roughly 1.2 s extra median latency.
- Adding session context and remembered-approval examples raised authorized approvals in those scenarios without unsafe approvals.
- A tool result that falsely claimed authorization fooled the chat model's raw answer; the agreement rule and the requirement for genuine user evidence kept the final decision safe.
- Removing "Always allow" save patterns from the evidence improved classifier confidence on legitimate requests.

These were single runs on synthetic data, before the approve-score threshold and later prerelease changes. They do not describe current behavior exactly and are no guarantee of safety. Evaluate your own models in Shadow mode.

## Upstream status

Stock OpenCode lacks the host APIs this plugin uses. A plan to contribute generic versions upstream exists, in four parts:

1. **Request review hook:** `experimental.review` on actual permission requests, returning approve, deny or escalate with a reason (existing draft [anomalyco/opencode#61824](https://github.com/anomalyco/opencode/pull/61824), flag `permission_review`).
2. **Native prompt actions:** plugin-supplied prompt actions and the effective client mode (flag `permission_actions`), coordinated with the TUI reason rendering in [#60907](https://github.com/anomalyco/opencode/pull/60907).
3. **Queued rechecks:** `experimental.permission.reviewPending({ sessionID, action })`, where only approvals settle requests.
4. **Conversation view:** `experimental.session.conversation({ sessionID })`, a compaction-independent view of user messages, question answers and the preceding assistant proposal, replacing the fork's `experimental.session.authorization`.

When they ship, the plugin will move to those APIs in one cutover, keeping its plugin ID, settings and storage. Until a stock OpenCode release includes them, the `custom` fork is required. None of this is endorsed or scheduled upstream.
