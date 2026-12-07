# Model sync

An opt-in OpenCode plugin that keeps a provider's models in step with the provider's own catalog. It reads `GET {baseURL}/models` from any enabled OpenAI-compatible provider, and from OpenRouter, so models, context limits, capabilities, reasoning levels and prices need not be listed by hand in `opencode.jsonc`.

It works with the catalog shapes seen in practice:

- **OpenRouter and PPQ:** OpenRouter-style records with `context_length`, `architecture`, `supported_parameters` and `pricing`, in either per-token or per-million units.
- **Gateways with extras:** a vendor object beside the standard fields can carry `aliases` and `reasoning_effort` levels.
- **Task-tagged catalogs:** records with `tasks`, `display_name` and `capabilities` flags (`chat`, `tool_use`, `vision`). Embedding, transcription and speech models are skipped; only models that generate text are published.
- **Bare OpenAI servers:** `{ "data": [{ "id": "…" }] }` still works. A field the catalog omits keeps OpenCode's default instead of a guess.

## Install

On any machine, install straight from Git. There is no checkout, symlink or build step:

```sh
opencode plugin add 'git+https://github.com/cmdruid/opencode.git#custom::path:packages/plugins/model-sync'
```

This adds the plugin to your global configuration. It needs an OpenCode with the v2 plugin API (tested on v2.4.4), and it is not active until you have declared a provider to sync (see below). To keep a machine on a known version, put a commit hash in place of `custom` in the URL.

`plugin add` writes the plugin as a plain string. To pass options, change that entry to the object form:

```jsonc
{
  "plugins": [
    {
      "package": "git+https://github.com/cmdruid/opencode.git#custom::path:packages/plugins/model-sync",
      "options": { "exclude": ["some-provider"] },
    },
  ],
}
```

Options only apply when the plugin is listed in `plugins`.

## Set up a new machine

1. Install the plugin with the command above.
2. Declare each provider in `opencode.jsonc` with its base URL, and no model list (see [What it syncs](#what-it-syncs)).
3. Connect each provider's key as you would for any provider. The plugin reuses that connection, so a machine without the key gets a 401, reports it once, and keeps whatever models it had cached.
4. Run `opencode models | grep <provider>` twice. A fresh machine has no cached catalog, so the first run may list only configured models (see [Timing](#timing)).

Hand-written `models` entries are only needed for what a catalog cannot say, such as a custom variant or a model the catalog omits.

## What it syncs

With no options it syncs every **enabled** provider on the OpenAI-compatible or OpenRouter package, which in practice means the providers you declare in configuration:

```jsonc
{
  "providers": {
    "openrouter": { "name": "OpenRouter" },
    "ppq": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "https://api.ppq.ai/v1" },
    },
  },
}
```

- A provider is synced once it is available: it has a credential, or needs none. A provider you cannot call is skipped.
- The key comes from the provider's connection and is sent only to that provider's catalog URL. It never comes from configuration files.
- `opencode` is left to core, which lists its own models.

## How models combine with configuration

This plugin runs before the host applies configuration. Your `models` entries then override the synced model field by field, and configured models that the catalog lacks are kept. By default the synced catalog replaces the models that came from models.dev for that provider; set `keep` to retain the others.

## Timing

- The last catalog is stored and applied at startup, so models are present before any request returns.
- A fresh install has no stored catalog. The first fetch finishes within a few seconds of startup, so a very short command such as `opencode models` may not list synced models until the second run.
- Catalogs refresh every 10 minutes. A failing provider backs off, is reported once per streak, and keeps its last good catalog.
- Fetches use the process's certificate trust, the same as inference requests to that provider.

## Options

```jsonc
{
  "auto": true, // sync enabled providers without listing them; false syncs only `providers`
  "keep": false, // keep models.dev models the catalog omits
  "aliases": "replace", // "replace": publish a model's alias instead of its canonical id; "include": both; "ignore": canonical only
  "refreshSeconds": 600, // at least 30
  "exclude": ["some-provider"],
  "providers": {
    "my-gateway": {
      "baseURL": "https://gateway.example/v1", // when the provider sets none
      "catalog": "https://gateway.example/v1/models", // when the catalog lives elsewhere
      "integrationID": "my-gateway", // credential to send; defaults to the provider's own
      "include": ["^gpt-"], // regular expressions applied to model ids
      "exclude": ["-preview$"],
      "keep": true,
      "aliases": "include",
    },
  },
}
```

A provider listed under `providers` is synced even when its package is not OpenAI-compatible, as long as its catalog follows the same shape.

## Development

To run a working copy instead of the installed one, link the directory where OpenCode discovers plugins, or list its path in `plugins`:

```sh
ln -s "$PWD" ~/.config/opencode/plugins/model-sync
```

```sh
bun test
bun run typecheck:tsc
```

The tests cover the catalog parser against recorded OpenRouter and PPQ responses and provider selection. The fixtures hold public data only.
