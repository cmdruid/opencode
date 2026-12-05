import { Plugin } from "@opencode/plugin"
import { merge, parse, type Published } from "./catalog"
import { discover, readOptions, type Target } from "./targets"

const retryMs = 30 * 1000
const tickMs = 30 * 1000
const timeoutMs = 10 * 1000
const absentCycles = 3
const cacheVersion = 1

type Entry = {
  models: readonly Published[] | undefined
  hash: string
  nextAt: number
  failures: number
  warned: boolean
}

export default Plugin.define({
  id: "model.sync",
  async setup(ctx) {
    const options = readOptions(ctx.options)
    const entries = new Map<string, Entry>()
    const stop = new AbortController()
    let targets = new Map<string, Target>()
    const absent = new Map<string, number>()
    let timer: ReturnType<typeof setTimeout> | undefined

    // Last known catalogs go in first, so models exist before the first request returns. They come from storage and
    // not from the network, which keeps startup independent of slow or unreachable providers.
    const index = await ctx.storage.get(indexKey)
    for (const providerID of Array.isArray(index) ? index.filter((item) => typeof item === "string") : []) {
      const stored = await ctx.storage.get(cacheKey(providerID))
      if (isCache(stored) && stored.models.length > 0) entries.set(providerID, entryOf(stored.models))
    }

    // Runs before the host applies configuration, so configured settings override these models field by field and
    // configured models that the catalog lacks survive. It must not throw: the host disables a plugin that does.
    await ctx.provider.transform((editor) => {
      for (const [providerID, entry] of entries) {
        if (!entry.models) continue
        const current = editor.get(providerID)?.models.values() ?? []
        editor.models.set(providerID, merge(current, entry.models, targets.get(providerID)?.keep ?? options.keep))
      }
    })

    // Cycles run one at a time. The host publishes `provider.updated` whenever configuration or credentials change
    // the provider list, which is also how this plugin learns about providers that load after it. The timer covers
    // retries and periodic refreshes.
    let queue = Promise.resolve()
    const wake = () => (queue = queue.then(cycle))
    async function cycle() {
      try {
        await reconcile()
        await Promise.all([...targets].map(([providerID, target]) => sync(providerID, target)))
      } catch (error) {
        if (!stop.signal.aborted) report("providers", error)
      }
    }
    const tick = async () => {
      await wake()
      if (!stop.signal.aborted) timer = setTimeout(tick, tickMs)
    }
    void tick()
    const updates = ctx.event.subscribe({ types: ["provider.updated"] })[Symbol.asyncIterator]()
    void (async () => {
      while (!stop.signal.aborted && !(await updates.next()).done) void wake()
    })().catch(() => undefined)

    /**
     * Chooses the providers to sync from the host's final provider list, which includes configured providers. A
     * provider missing from the list usually has not loaded yet, so a cached catalog is only dropped when its
     * provider is listed but no longer qualifies, or stays missing for several cycles.
     */
    async function reconcile() {
      const listed = (await ctx.provider.list()).data
      const found = discover(listed, options)
      const present = new Set(listed.map((provider) => provider.id as string))
      const dropped = [...entries.keys()].filter((providerID) => {
        if (found.has(providerID)) {
          absent.delete(providerID)
          return false
        }
        if (present.has(providerID)) return true
        absent.set(providerID, (absent.get(providerID) ?? 0) + 1)
        return (absent.get(providerID) ?? 0) >= absentCycles
      })
      const regrouped = [...found].some(
        ([providerID, target]) => entries.get(providerID)?.models && target.keep !== options.keep,
      )
      targets = found
      for (const providerID of dropped) {
        entries.delete(providerID)
        absent.delete(providerID)
      }
      if (dropped.length > 0) await ctx.storage.set(indexKey, json([...entries.keys()]))
      if (dropped.length > 0 || regrouped) await ctx.provider.reload()
    }

    async function sync(providerID: string, target: Target) {
      const entry = entries.get(providerID) ?? entryOf(undefined)
      entries.set(providerID, entry)
      if (Date.now() < entry.nextAt) return
      entry.nextAt = Number.POSITIVE_INFINITY // one request per provider at a time
      try {
        const models = parse(providerID, await download(target), target)
        entry.failures = 0
        entry.warned = false
        entry.nextAt = Date.now() + options.interval
        if (models.length === 0) return
        const hash = JSON.stringify(models)
        if (hash === entry.hash) return
        entry.models = models
        entry.hash = hash
        await ctx.storage.set(cacheKey(providerID), json({ models }))
        await ctx.storage.set(indexKey, json([...entries.keys()]))
        await ctx.provider.reload()
      } catch (error) {
        if (stop.signal.aborted) return
        entry.failures += 1
        entry.nextAt = Date.now() + Math.min(options.interval, retryMs * 2 ** (entry.failures - 1))
        // Report a streak once; a TUI shows console output over the interface.
        if (!entry.warned) report(providerID, error)
        entry.warned = true
      }
    }

    async function download(target: Target) {
      const connection = await ctx.integration.connection.active(target.integrationID)
      const credential = connection ? await ctx.integration.connection.resolve(connection) : undefined
      const response = await fetch(target.catalog, {
        headers: {
          Accept: "application/json",
          ...(credential?.type === "key" ? { Authorization: `Bearer ${credential.key}` } : {}),
        },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]),
      })
      if (!response.ok) throw new Error(`${target.catalog} responded ${response.status}`)
      return response.json()
    }

    return () => {
      stop.abort()
      clearTimeout(timer)
      void updates.return?.()
    }
  },
})

const indexKey = `catalog/v${cacheVersion}/index`
const cacheKey = (providerID: string) => `catalog/v${cacheVersion}/${providerID}`

const entryOf = (models: readonly Published[] | undefined): Entry => ({
  models,
  hash: models ? JSON.stringify(models) : "",
  nextAt: 0,
  failures: 0,
  warned: false,
})

// Storage takes JSON values; models are plain data once their brands are erased.
const json = (value: unknown) => JSON.parse(JSON.stringify(value))

function report(scope: string, error: unknown) {
  console.error(`model.sync: ${scope}: ${error instanceof Error ? error.message : "catalog fetch failed"}`)
}

function isCache(value: unknown): value is { models: Published[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.models) &&
    value.models.every((model) => isRecord(model) && typeof model.id === "string")
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
