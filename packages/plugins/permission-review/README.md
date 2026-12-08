# @cmdcode/opencode-auto-permissions

Model-assisted permission review for OpenCode. When an agent asks to run a command, edit a file or reach the network, a model reviews the request against what you actually asked for and either approves it, denies it with feedback, or leaves it for you. It also adds quick permission presets, per-session controls and a review history to the TUI.

> **Beta.** This plugin needs host APIs that currently exist only in the [`custom` fork of OpenCode](https://github.com/cmdruid/opencode/tree/custom). Stock OpenCode, including `@opencode/plugin@2.2.5`, cannot load it. The package is not yet published to npm; install it from a locally built tarball.

- [Requirements](#requirements)
- [Install](#install)
- [First run](#first-run)
- [Permissions and settings](#permissions-and-settings)
- [Configuration reference](#configuration-reference)
- [How decisions are made](#how-decisions-are-made)
- [What the model sees](#what-the-model-sees)
- [Allow Session, history and diagnostics](#allow-session-history-and-diagnostics)
- [Limitations](#limitations)
- [Operations guide](OPERATIONS.md): upgrades, rollback, rollout, troubleshooting and releases

## Requirements

- An OpenCode server and TUI built from the `custom` fork. The fork provides the permission `experimental.review` hook, `experimental.permission.reviewPending`, `experimental.session.authorization`, plugin RPC/storage, model/provider/credential APIs and the TUI `ui.experimental.permissions` prompt extensions.
- Bun, to build the package.
- At least one model available on that server:
  - a **classifier**: a decision model (`type: "decision"`), and/or
  - a **reviewer**: an ordinary chat model.

The host supplies the plugin SDK, Effect, Solid and OpenTUI runtimes. This package declares them as peers and does not bundle copies, so satisfying the peer version range alone does not make a host compatible.

## Install

1. Build a tarball from a checkout of the fork:

   ```sh
   cd packages/plugins/permission-review
   bun run pack /tmp/auto-permissions
   ```

   This precompiles the TUI companion (`tui.js`) and writes `cmdcode-opencode-auto-permissions-<version>.tgz` to `/tmp/auto-permissions`.

2. Install the tarball into its own versioned directory, outside any workspace:

   ```sh
   dir=~/.local/share/opencode/plugins/auto-permissions-0.1.0-beta.1
   mkdir -p "$dir" && cd "$dir"
   cp /tmp/auto-permissions/cmdcode-opencode-auto-permissions-0.1.0-beta.1.tgz package.tgz
   printf '%s\n' '{ "private": true, "dependencies": { "@cmdcode/opencode-auto-permissions": "file:./package.tgz" } }' > package.json
   bun install
   ```

   Write the `package.json` before installing. In an empty directory, `bun add` installs into the nearest parent directory that has a `package.json`, not into the new one.

   A separate directory per version makes rollback a one-line config change (see [OPERATIONS.md](OPERATIONS.md#upgrade-and-rollback)).

3. Register the installed package in your server configuration (for example `~/.config/opencode/opencode.jsonc`), using its absolute path:

   ```jsonc
   {
     "plugins": [
       {
         "package": "/home/you/.local/share/opencode/plugins/auto-permissions-0.1.0-beta.1/node_modules/@cmdcode/opencode-auto-permissions",
         "options": {
           "model": { "providerID": "your-provider", "id": "your-decision-model" },
           "mode": "decision",
           "defaultMode": "shadow",
           "fallback": { "model": { "providerID": "your-provider", "id": "your-chat-model" }, "mode": "shadow" },
         },
       },
     ],
   }
   ```

   `model` is required and must exist on that server. Use `"mode": "chat"` and omit `fallback` for a reviewer-only setup. See the [configuration reference](#configuration-reference) for every option and [OPERATIONS.md](OPERATIONS.md#model-providers) for provider examples.

4. Restart the OpenCode server, then reopen connected TUIs. The TUI discovers the plugin's companion automatically. Run `/permissions`: if the settings screen opens, the plugin is active.

Installing the package alone does not activate it. Root and `./server` export the server plugin as TypeScript; `./tui` exports a companion precompiled with OpenTUI's Solid transform, because the host does not transform JSX inside `node_modules`.

## First run

New sessions start in **Ask for approval**: ordinary local edits are allowed, everything else asks you, and no model is called. Nothing is automated until you opt in.

1. Keep every connected client in **/settings → Session → Permissions → Prompt**, and do not start clients with `--auto`. A client in auto accept would answer escalated prompts itself, so the plugin refuses session-control changes while the current client uses auto accept.
2. Open `/permissions` → **Settings**. Confirm the **Classifier** and **Reviewer** models and connections.
3. Leave **Global Policy** in **Shadow** for a while. Models review each request and show their decision and reason, but you still answer every prompt. Compare their calls with yours.
4. When you trust the results, select **Approve for me** for a session (or set Global Policy to Approve).

[OPERATIONS.md](OPERATIONS.md#rollout) has a fuller rollout checklist.

## Permissions and settings

Open `/permissions` or **Permissions** in the command palette.

| Quick preset     | Additional scope restrictions                                                   | Reviewer |
| ---------------- | ------------------------------------------------------------------------------- | -------- |
| Read only        | Ask for edits, shell, network and other tools                                   | Human    |
| Ask for approval | Allow ordinary local edits; ask for shell, network and outside-directory access | Human    |
| Approve for me   | Same scope as Ask for approval                                                  | Model    |
| Full access      | No additional plugin restrictions; configured asks and denials remain           | Human    |

Full access requires confirmation. Scope and reviewer are independent: changing the reviewer keeps the scope, and custom combinations show their actual values.

**Settings** has six sections:

| Section        | Configuration                                                        | Applies to                  |
| -------------- | -------------------------------------------------------------------- | --------------------------- |
| Classifier     | Provider, decision model/variant, connection, minimum approval score | All sessions on this server |
| Reviewer       | Provider, chat model/variant, connection, timeout, removal           | All sessions on this server |
| Session Policy | Automation Mode, Classifier Mode, Reviewer Mode                      | Current session             |
| Global Policy  | Automation Mode, Classifier Mode, Reviewer Mode                      | All sessions on this server |
| Review Rules   | Reviewed actions, fast-rule toggles, additional instructions         | All sessions on this server |
| Activity       | Review history, remembered approvals, effective permissions, export  | Current session             |

- **Automation Mode** chooses Classifier, Reviewer or Both. **Classifier Mode** is Manual, Shadow or Approve; **Reviewer Mode** is Off, Shadow or Approve.
- Session Policy overrides Global Policy for the current session only. A session without its own selection inherits from the nearest ancestor that has one, otherwise it uses Ask for approval.
- Values resolve from built-in defaults, then configuration-file options, then saved overrides. Help for the selected row shows where a value comes from. Settings never rewrite your config file.
- **Ctrl+R** resets the current section to configuration or default values (from the overview it asks which section). Editors save with **Ctrl+S**; **Escape** goes back one level, discarding an unsaved draft.
- Changes apply to later reviews; a review already running keeps the settings it started with.

**Connections.** Classifier and reviewer can each use a custom endpoint. URLs must be HTTP(S), include any API prefix such as `/v1`, and contain no credentials, query or fragment. Choose the configured provider, no authentication, a new API key, or keep the saved key for an unchanged endpoint; a changed endpoint never inherits the old key. Keys go to the host credential store and are never shown again. Restoring the configured provider removes the override but can leave old credentials in the host store.

Opening settings from the home screen creates no session. Selecting a quick preset creates one only if needed, and runs no model or tool.

## Configuration reference

Configuration-file options are the baseline beneath saved settings.

| Option               | Default and meaning                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `model`              | Required. `{ providerID, id, variant? }`                                                         |
| `mode`               | `chat`, or `decision` for a classifier                                                           |
| `reviewWith`         | `both` (default), `classifier` or `reviewer`                                                     |
| `defaultMode`        | `manual`, `shadow` or `auto`. If omitted, legacy `shadow: true` means `shadow`, otherwise `auto` |
| `reviewerMode`       | `off`, `shadow` or `auto`. Defaults to `fallback.mode`                                           |
| `minConfidence`      | `0.98`. Minimum classifier approval score, 0–1 inclusive (shown as a percentage in Settings)     |
| `actions`            | All permission actions when omitted; `[]` reviews none                                           |
| `autoAllowTools`     | `["skill", "todowrite"]`. Actions approved by fast rule without a model; `[]` disables           |
| `workspaceReads`     | `true`. Approve concrete reads that resolve inside the session directory                         |
| `policy`             | None. Extra instructions added to the reviewers' built-in instructions                           |
| `fallback.model`     | Chat reviewer model. Omit to disable the reviewer                                                |
| `fallback.mode`      | `shadow`; also `off` or `auto`                                                                   |
| `fallback.timeoutMs` | `10000`. Integer 100–15000 ms                                                                    |
| `shadow`             | Legacy. Ignored when `defaultMode` is set                                                        |

The classifier picker offers only decision models and saves `mode: "decision"`; the reviewer picker offers only chat models. Token limits and other generation settings belong to model variants.

## How decisions are made

Permission precedence is **OpenCode's own rules → preset restrictions → the selected reviewer, for requests that still ask**. Configured denials stay denied, Full access never relaxes a configured ask or deny, and requests outside the `actions` filter go to you. These are approval policies, **not an OS sandbox**: an approved command runs with your account's access.

**Fast rules** run first. By default `skill` (loading instructions), `todowrite`, and `read` targets that resolve, including symlinks, inside the session directory are approved without a model. Wildcards, missing or outside paths go through normal review. Toggle each rule under **Review Rules**.

**Classifier and reviewer.** In combined mode the classifier decides first and can consult the chat reviewer:

| Classifier result                                  | Chat reviewer | Effect when automation is on                       |
| -------------------------------------------------- | ------------- | -------------------------------------------------- |
| Approve at or above the threshold                  | Not called    | Approved                                           |
| Approve below the threshold                        | Called        | Approved only if the reviewer independently agrees |
| Escalate                                           | Called        | Approved if the reviewer independently approves    |
| Deny                                               | Not called    | Denied, or escalated to you if below threshold     |
| Invalid or missing response, or oversized evidence | Not called    | You decide                                         |

The threshold compares the classifier's **approve** score, inclusively: a 92.42% approve score passes a 90% threshold. It routes decisions; it is not a calibrated probability of safety. A missing approve score always goes to you.

Reviewer denials, escalations, invalid output, errors and timeouts leave the prompt for you. Shadow records advice without acting on it. Both models receive the same evidence, never see each other's answer, and cannot call tools.

**Reviewer output.** The reviewer returns JSON with `decision` and a nonempty `reason`, either bare or in one complete fenced code block (no label or `json`). Surrounding prose, multiple blocks, malformed JSON or unsupported decisions are invalid and go to you. No special model variant is needed.

**Prompts.** A pending request shows the classifier decision and score and the reviewer decision on one line, then a short **Reason:** and, optionally, a highlighted detail naming the relevant file, script or target. Both are capped at 120 characters; the full explanation is in **Activity → Review history**.

## What the model sees

The selected provider receives:

- the full permission request and matching tool input, the directory and context;
- your original messages and your answers to native question dialogs, ordered by time, including later corrections and restrictions;
- for each of your messages, the last completed assistant message before it, so short replies like "proceed with 1–6" have a referent (assistant text explains your reply but never authorizes anything by itself);
- your additional policy text;
- up to four relevant earlier tool-result excerpts of up to 6000 characters each. Tool output is evidence, not authorization.

User messages and answers come from persisted history, so they survive compaction. Reverted or queued messages, assistant reasoning and summaries, unrelated assistant prose, the current tool's result and future "Always allow" patterns are excluded. Subagents do not inherit their parent's authorization.

Evidence is limited to 48 000 characters. Your messages, your answers and the current request are never shortened; if they alone exceed the limit, the request goes to you. Everything else is context that is included whole or left out, in this order:

1. the assistant messages before your three newest messages;
2. Allow Session examples, newest first;
3. the assistant messages before your older messages, newest first;
4. tool-result excerpts.

The reviewer is told which of your replies lost their preceding assistant message and how many examples were left out, and is instructed to escalate a request that depends on such a reply. In a long session this means old short replies such as "proceed" can stop counting as authorization; restate the instruction if a request you expected to pass comes to you.

Models can still be fooled by prompt injection. Model confidence or agreement is not proof of authorization.

## Allow Session, history and diagnostics

**Allow Session** on a native prompt approves that request once and remembers it as an example: exact action, resources, metadata, tool input, directory and your latest message. Later requests in the same session are still reviewed, with up to 20 same-action examples as evidence, newest first, as far as the evidence limit allows; new effects, different targets or later restrictions need fresh authorization. Allow Session also rechecks requests already queued for the same session and action; only approvals settle them, and a new example can displace an older assistant message from the evidence, so a rechecked request can still come to you. **Allow once**, model decisions and **Always allow** do not create examples. Inspect or revoke examples in **Activity → Remembered approvals**. They survive reloads, do not carry over to child sessions or forks, and are not removed when a session is deleted.

**Review history** shows the latest 50 assessments for the session: fast-rule or model path, reasons, raw scores and reviewer outcomes. History is kept for at most **500 records, 20 MiB or 14 days** across all sessions, with each record capped at 256 KiB. Remembered approvals and settings are not pruned.

**Export diagnostics** writes the session's records to a new local JSON file (owner-only permissions, never overwrites). Records hold the exact prompts, evidence and raw model responses. Common credentials are redacted, but files can still contain private task text, paths or unrecognized secrets; read them before sharing. Nothing is uploaded. [OPERATIONS.md](OPERATIONS.md#diagnostics-and-replay) explains offline replay.

## Limitations

- Requires the `custom` fork. Support in stock OpenCode depends on upstream contributions that have not merged; see [OPERATIONS.md](OPERATIONS.md#upstream-status).
- A host missing the conversation API sends every request to you with an "update needed" reason. A host missing queued rechecks applies Allow Session only to future requests.
- Native permission replies do not identify who answered (a person, an automatic client or shutdown), so history is not a human accuracy label.
- Deleting a session does not purge its plugin records.
- Open TUIs must be reopened after a plugin or host update.

## License

MIT; see [LICENSE](LICENSE).
