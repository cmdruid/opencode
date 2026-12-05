# PPQ models

An opt-in OpenCode plugin that publishes the live [PPQ.ai](https://ppq.ai) chat-model catalog to the `ppq` provider, so models, context limits, capabilities, reasoning variants and prices need not be listed by hand in `opencode.jsonc`.

## Install

Place or link this directory under `~/.config/opencode/plugins/`, which OpenCode discovers automatically, or add it to `plugins` in your configuration:

```jsonc
{
  "plugins": ["/absolute/path/to/packages/plugins/ppq-models"],
}
```

The plugin is not activated merely by being present in the repository.

## Behavior

- Reads the key from the active `ppq` integration connection. It never reads keys from configuration files.
- Fetches `https://api.ppq.ai/v1/models` and keeps `chat` models, including their aliases.
- Maps supported parameters, modalities, context length, reasoning effort and pricing to OpenCode model metadata.
- Refreshes every 10 minutes (every 30 seconds until the first success) and reloads the provider only when the catalog changed.
- When the fetch fails or returns no models, the provider's configured models stay in place. A published catalog replaces them.
