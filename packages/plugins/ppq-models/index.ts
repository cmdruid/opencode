import { Model, Plugin, Provider } from "@opencode/plugin"
import type { Plugin as PluginApi } from "@opencode/plugin"

const providerID = Provider.ID.make("ppq")
const catalogURL = "https://api.ppq.ai/v1/models"
const refreshMs = 10 * 60 * 1000
const retryMs = 30 * 1000

type CatalogModel = {
  id?: string
  name?: string
  type?: string
  owned_by?: string
  context_length?: number
  aliases?: string[]
  architecture?: {
    input_modalities?: string[]
    output_modalities?: string[]
  }
  supported_parameters?: string[]
  pricing?: {
    input_per_1M_tokens?: number | null
    output_per_1M_tokens?: number | null
    cache_read_per_1M_tokens?: number | null
    cache_write_per_1M_tokens?: number | null
  }
}

type Price = Model.Info["cost"][number]["input"]
type Published = { -readonly [K in keyof Model.Info]: Model.Info[K] }

export default Plugin.define({
  id: "ppq.models",
  async setup(ctx) {
    const source: { models: Published[]; hash: string } = { models: [], hash: "" }

    try {
      const loaded = await load(ctx)
      if (loaded.length > 0) {
        source.models = loaded
        source.hash = JSON.stringify(loaded)
      }
    } catch (error) {
      console.error(`ppq.models: ${message(error)}`)
    }

    // An empty fetch leaves the provider's configured models in place.
    await ctx.provider.transform((editor) => {
      if (source.models.length === 0) return
      editor.models.set(providerID, source.models)
    })
    if (source.models.length > 0) await ctx.provider.reload()

    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      timer = setTimeout(
        () => {
          void refresh().finally(schedule)
        },
        source.models.length === 0 ? retryMs : refreshMs,
      )
    }
    const refresh = async () => {
      try {
        const loaded = await load(ctx)
        if (loaded.length === 0) return
        const hash = JSON.stringify(loaded)
        if (hash === source.hash) return
        source.models = loaded
        source.hash = hash
        await ctx.provider.reload()
      } catch (error) {
        console.error(`ppq.models: ${message(error)}`)
      }
    }
    schedule()
    return () => clearTimeout(timer)
  },
})

async function load(ctx: PluginApi.Context) {
  const connection = await ctx.integration.connection.active("ppq")
  if (!connection) return []
  const credential = await ctx.integration.connection.resolve(connection)
  if (credential?.type !== "key") return []

  const response = await fetch(catalogURL, {
    headers: { Accept: "application/json", Authorization: `Bearer ${credential.key}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`PPQ catalog responded ${response.status}`)
  const body = (await response.json()) as { data?: CatalogModel[] }
  if (!Array.isArray(body.data)) throw new Error("PPQ catalog response has no data array")
  return mapCatalog(body.data)
}

function mapCatalog(records: readonly CatalogModel[]) {
  const models = new Map<string, Published>()
  const chat = records.filter((item): item is CatalogModel & { id: string } => item.type === "chat" && !!item.id)
  for (const item of chat) models.set(item.id, toInfo(item.id, item.id, item))
  for (const item of chat) {
    for (const alias of item.aliases ?? []) {
      if (!alias || models.has(alias)) continue
      models.set(alias, toInfo(alias, item.id, item))
    }
  }
  return [...models.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function toInfo(id: string, modelID: string, item: CatalogModel) {
  const model: Published = Model.Info.default(providerID, Model.ID.make(id))
  model.modelID = Model.ID.make(modelID)
  model.name = item.name || id
  if (item.owned_by) model.family = Model.Family.make(item.owned_by)
  // Leave time.released at its default. The desktop model picker hides a dated
  // model unless it is the newest in its family from the last six months.
  if (typeof item.context_length === "number" && item.context_length > 0) {
    model.limit = { ...model.limit, context: Math.floor(item.context_length) }
  }
  const parameters = new Set(item.supported_parameters ?? [])
  const input = modalities(item.architecture?.input_modalities)
  const output = modalities(item.architecture?.output_modalities)
  model.capabilities = {
    tools: parameters.has("tools"),
    input: input.length > 0 ? input : ["text"],
    output: output.length > 0 ? output : ["text"],
    ...(parameters.has("temperature") ? { temperature: true } : {}),
  }
  // The picker prints "Reasoning" only when a model has variants. PPQ asks for
  // `reasoning: {effort}` on that parameter, and `reasoning_effort` otherwise.
  const reasoning = reasoningOf(parameters)
  if (reasoning) {
    model.compatibility = { reasoningField: reasoning.field }
    model.variants = reasoning.variants
  }
  const cost = costOf(item.pricing)
  if (cost) model.cost = [cost]
  return model
}

const modalityOrder = ["text", "image", "audio", "video", "pdf"]
const efforts = ["low", "medium", "high"] as const

function modalities(values: readonly string[] | undefined) {
  const seen = new Set<string>()
  for (const value of values ?? []) {
    // OpenCode's document capability is `pdf`. PPQ names the same input `file`.
    const mapped = value === "file" ? "pdf" : value
    if (mapped.length > 0) seen.add(mapped)
  }
  return [
    ...modalityOrder.filter((value) => seen.has(value)),
    ...[...seen].filter((value) => !modalityOrder.includes(value)).sort(),
  ]
}

function reasoningOf(parameters: ReadonlySet<string>) {
  const object = parameters.has("reasoning") || parameters.has("include_reasoning")
  const effort = parameters.has("reasoning_effort")
  if (!object && !effort) return
  const field = object ? "reasoning" : "reasoning_content"
  return {
    field,
    variants: efforts.map((id) =>
      object
        ? { id: Model.VariantID.make(id), body: { reasoning: { effort: id } } }
        : { id: Model.VariantID.make(id), settings: { reasoningEffort: id } },
    ),
  }
}

function costOf(pricing: CatalogModel["pricing"]) {
  const input = usd(pricing?.input_per_1M_tokens)
  const output = usd(pricing?.output_per_1M_tokens)
  if (input === undefined || output === undefined) return undefined
  return {
    input,
    output,
    cache: {
      read: usd(pricing?.cache_read_per_1M_tokens) ?? (0 as Price),
      write: usd(pricing?.cache_write_per_1M_tokens) ?? (0 as Price),
    },
  }
}

function usd(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  return value as Price
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "catalog fetch failed"
}
