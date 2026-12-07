import { Model, Provider } from "@opencode/plugin"

/**
 * Normalizes the `GET {baseURL}/models` response of an OpenAI-compatible provider into OpenCode models.
 *
 * The OpenAI baseline is `{ data: [{ id }] }`. Gateways such as OpenRouter and PPQ extend it with OpenRouter-style
 * fields (`context_length`, `architecture`, `supported_parameters`, `pricing`, `top_provider`), and some servers add
 * a vendor object with aliases or reasoning levels. Every field is optional: when a catalog does not say, the
 * model keeps OpenCode's defaults instead of a guess.
 */

export type Published = Model.Info

/** What to do with a model's aliases: publish them instead of the canonical id, beside it, or not at all. */
export type AliasMode = "replace" | "include" | "ignore"

export type FilterOptions = {
  readonly include?: readonly string[]
  readonly exclude?: readonly string[]
  readonly aliases?: AliasMode
}

type Json = Readonly<Record<string, unknown>>

type Entry = {
  readonly id: string
  readonly name: string | undefined
  readonly family: string | undefined
  readonly context: number | undefined
  readonly output: number | undefined
  readonly input: readonly string[] | undefined
  readonly outputs: readonly string[] | undefined
  readonly parameters: ReadonlySet<string> | undefined
  readonly efforts: readonly string[] | undefined
  readonly tools: boolean | undefined
  readonly vision: boolean | undefined
  readonly aliases: readonly string[]
  readonly cost: { input: number; output: number; read: number; write: number } | undefined
}

type Price = Model.Info["cost"][number]["input"]

const modalityOrder = ["text", "image", "audio", "video", "pdf"]
const defaultEfforts = ["low", "medium", "high"]
const generative = ["generate", "chat", "completion"]

export function parse(providerID: string, body: unknown, filter: FilterOptions = {}) {
  const provider = Provider.ID.make(providerID)
  const include = (filter.include ?? []).map((pattern) => new RegExp(pattern))
  const exclude = (filter.exclude ?? []).map((pattern) => new RegExp(pattern))
  const entries = records(body)
    .flatMap(entry)
    .filter((item) => include.length === 0 || include.some((pattern) => pattern.test(item.id)))
    .filter((item) => !exclude.some((pattern) => pattern.test(item.id)))

  const mode = filter.aliases ?? "replace"
  const models = new Map<string, Published>()
  const publish = (id: string, item: Entry) => models.set(id, toModel(provider, id, item))
  for (const item of entries) if (mode !== "replace" || item.aliases.length === 0) publish(item.id, item)
  // A model's own id always wins over another model's alias.
  if (mode !== "ignore")
    for (const item of entries) for (const alias of item.aliases) if (!models.has(alias)) publish(alias, item)
  // A model whose aliases all lost to other ids would otherwise vanish; it keeps its canonical id.
  if (mode === "replace")
    for (const item of entries)
      if (item.aliases.length > 0 && !item.aliases.some((alias) => models.get(alias)?.modelID === item.id))
        if (!models.has(item.id)) publish(item.id, item)
  return [...models.values()].toSorted((a, b) => a.id.localeCompare(b.id))
}

/**
 * Applies a fetched catalog over the models a provider already has. Configuration is applied by the host after this,
 * model by model, so it overrides both without this function knowing about it.
 */
export function merge(existing: Iterable<Published>, fetched: readonly Published[], keep: boolean) {
  if (!keep) return fetched
  const next = new Map([...existing].map((model) => [model.id as string, model]))
  for (const model of fetched) next.set(model.id, model)
  return [...next.values()]
}

function records(body: unknown): readonly unknown[] {
  if (Array.isArray(body)) return body
  if (!isObject(body)) return []
  if (Array.isArray(body.data)) return body.data
  if (Array.isArray(body.models)) return body.models
  return []
}

function entry(record: unknown): Entry[] {
  if (!isObject(record) || typeof record.id !== "string" || record.id.length === 0) return []
  const architecture = isObject(record.architecture) ? record.architecture : {}
  const top = isObject(record.top_provider) ? record.top_provider : {}
  const vendor = vendorExtension(record)
  const modality = typeof architecture.modality === "string" ? architecture.modality.split("->") : []
  const input = strings(architecture.input_modalities) ?? (modality[0] ? modality[0].split("+") : undefined)
  const outputs = strings(architecture.output_modalities) ?? (modality[1] ? modality[1].split("+") : undefined)
  const capabilities = isObject(record.capabilities) ? record.capabilities : {}
  const tasks = strings(record.tasks)
  // Catalogs mark non-chat models in different ways: PPQ sets `type`, others list `tasks` or flag `capabilities.chat`
  // (embeddings, transcription and speech models share the endpoint), and a model that cannot emit text is no chat model.
  if (typeof record.type === "string" && record.type !== "chat") return []
  if (tasks && !tasks.some((task) => generative.includes(task))) return []
  if (capabilities.chat === false) return []
  if (outputs && !outputs.includes("text")) return []
  const reasoning = isObject(record.reasoning) ? record.reasoning : {}
  const parameters = strings(record.supported_parameters)
  return [
    {
      id: record.id,
      name: text(record.name) ?? text(record.display_name),
      family: text(record.owned_by),
      context: positive(
        record.context_length,
        top.context_length,
        record.max_model_len,
        record.context_window,
        record.max_context_tokens,
      ),
      output: positive(top.max_completion_tokens, record.max_completion_tokens, record.max_output_tokens),
      input,
      outputs,
      parameters: parameters && new Set(parameters),
      efforts: strings(vendor?.reasoning_effort) ?? strings(reasoning.supported_efforts),
      tools: typeof capabilities.tool_use === "boolean" ? capabilities.tool_use : undefined,
      vision: typeof capabilities.vision === "boolean" ? capabilities.vision : undefined,
      aliases: [...(strings(record.aliases) ?? []), ...(strings(vendor?.aliases) ?? [])].filter(
        (alias) => alias !== record.id,
      ),
      cost: cost(record.pricing),
    },
  ]
}

/** The vendor object some servers add beside the standard fields, such as `{ "gateway": { "aliases": [...] } }`. */
function vendorExtension(record: Json) {
  return Object.entries(record)
    .filter(([key]) => !["architecture", "top_provider", "pricing", "reasoning"].includes(key))
    .map(([, value]) => value)
    .filter(isObject)
    .find((value) => Array.isArray(value.reasoning_effort) || Array.isArray(value.aliases))
}

function toModel(providerID: Provider.ID, id: string, item: Entry): Published {
  const base = Model.Info.default(providerID, Model.ID.make(id))
  const parameters = item.parameters
  const input = modalities(
    item.input ?? (item.vision === undefined ? undefined : item.vision ? ["text", "image"] : ["text"]),
  )
  const output = modalities(item.outputs)
  const reasoning = reasoningOf(item)
  return {
    ...base,
    modelID: Model.ID.make(item.id),
    name: item.name ?? id,
    ...(item.family ? { family: Model.Family.make(item.family) } : {}),
    // Leave time.released at its default. The desktop model picker hides a dated model unless it is the newest
    // in its family from the last six months.
    capabilities: {
      // Without `supported_parameters` or a tool flag the catalog says nothing about tools; keep the default.
      tools: parameters ? parameters.has("tools") : (item.tools ?? base.capabilities.tools),
      input: input.length > 0 ? input : base.capabilities.input,
      output: output.length > 0 ? output : base.capabilities.output,
      ...(parameters?.has("temperature") ? { temperature: true } : {}),
    },
    limit: {
      ...base.limit,
      ...(item.context ? { context: item.context } : {}),
      ...(item.output ? { output: Math.min(item.output, item.context ?? item.output) } : {}),
    },
    ...(reasoning ? { compatibility: { reasoningField: reasoning.field }, variants: reasoning.variants } : {}),
    ...(item.cost
      ? {
          cost: [
            {
              input: item.cost.input as Price,
              output: item.cost.output as Price,
              cache: { read: item.cost.read as Price, write: item.cost.write as Price },
            },
          ],
        }
      : {}),
  }
}

function modalities(values: readonly string[] | undefined) {
  // OpenCode's document capability is `pdf`; catalogs name the same input `file`.
  const seen = new Set((values ?? []).map((value) => (value === "file" ? "pdf" : value)).filter(Boolean))
  return [
    ...modalityOrder.filter((value) => seen.has(value)),
    ...[...seen].filter((value) => !modalityOrder.includes(value)).toSorted(),
  ]
}

// The picker prints "Reasoning" only when a model has variants. Catalogs that advertise `reasoning` take an effort
// object in the request body, and ones that only advertise `reasoning_effort` take the flat setting.
function reasoningOf(item: Entry) {
  const parameters = item.parameters ?? new Set<string>()
  const object = parameters.has("reasoning") || parameters.has("include_reasoning")
  const flat = parameters.has("reasoning_effort") || (!object && item.efforts !== undefined)
  if (!object && !flat) return
  return {
    field: object ? ("reasoning" as const) : ("reasoning_content" as const),
    variants: (item.efforts ?? defaultEfforts).map((id) =>
      object
        ? { id: Model.VariantID.make(id), body: { reasoning: { effort: id } } }
        : { id: Model.VariantID.make(id), settings: { reasoningEffort: id } },
    ),
  }
}

/** Reads USD per million tokens from either PPQ's `*_per_1M_tokens` or OpenRouter's per-token strings. */
function cost(value: unknown): Entry["cost"] {
  if (!isObject(value)) return
  const input = usd(value.input_per_1M_tokens) ?? perToken(value.prompt)
  const output = usd(value.output_per_1M_tokens) ?? perToken(value.completion)
  if (input === undefined || output === undefined) return
  return {
    input,
    output,
    read: usd(value.cache_read_per_1M_tokens) ?? perToken(value.input_cache_read) ?? 0,
    write: usd(value.cache_write_per_1M_tokens) ?? perToken(value.input_cache_write) ?? 0,
  }
}

/** Negative prices mark variable pricing, such as OpenRouter's routers. */
function usd(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function perToken(value: unknown) {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value
  const price = usd(number)
  return price === undefined ? undefined : Number((price * 1_000_000).toPrecision(10))
}

function positive(...values: unknown[]) {
  const found = values.find((value) => typeof value === "number" && Number.isFinite(value) && value > 0)
  return typeof found === "number" ? Math.floor(found) : undefined
}

function text(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function strings(value: unknown) {
  if (!Array.isArray(value)) return
  return value.filter((item): item is string => typeof item === "string")
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
