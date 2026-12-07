import { describe, expect, test } from "bun:test"
import { merge, parse } from "../catalog"

const fixture = (name: string): unknown => Bun.file(new URL(`./fixtures/${name}.json`, import.meta.url)).json()
// Brands only exist in the type system; compare plain values.
const plain = (value: unknown) => value
const ids = (models: readonly { id: string }[]) => models.map((model) => model.id as string)
const find = <T extends { id: string }>(models: readonly T[], id: string) => models.find((model) => model.id === id)!

describe("OpenRouter catalog", () => {
  test("converts per-token prices to USD per million tokens", async () => {
    const model = find(parse("openrouter", await fixture("openrouter")), "qwen/qwen4-35b-a3b")
    expect(plain(model.cost)).toEqual([{ input: 0.06, output: 0.36, cache: { read: 0.003, write: 0 } }])
  })

  test("leaves variable-priced routers without a cost", async () => {
    expect(plain(find(parse("openrouter", await fixture("openrouter")), "openrouter/auto").cost)).toEqual([])
  })

  test("reads reasoning levels and sends them as the reasoning object", async () => {
    const model = find(parse("openrouter", await fixture("openrouter")), "qwen/qwen4-35b-a3b")
    expect(plain(model.variants.map((variant) => variant.id))).toEqual(["xhigh", "high", "low", "none"])
    expect(model.variants[1]).toMatchObject({ id: "high", body: { reasoning: { effort: "high" } } })
    expect(model.compatibility).toEqual({ reasoningField: "reasoning" })
  })

  test("maps modalities and limits", async () => {
    const model = find(parse("openrouter", await fixture("openrouter")), "mistralai/pixtral-large-2502")
    expect(model.capabilities.input).toEqual(["text", "image"])
    // The catalog lists its parameters and `tools` is not among them.
    expect(model.capabilities.tools).toBe(false)
    expect(model.limit.context).toBeGreaterThan(0)
    expect(model.limit.output).toBeLessThanOrEqual(model.limit.context)
  })

  test("drops models that cannot produce text", () => {
    const body = { data: [{ id: "image-only", architecture: { output_modalities: ["image"] } }, { id: "chat" }] }
    expect(ids(parse("openrouter", body))).toEqual(["chat"])
  })
})

describe("PPQ catalog", () => {
  test("reads per-million prices and maps `file` input to pdf", async () => {
    const model = find(parse("ppq", await fixture("ppq"), { aliases: "ignore" }), "anthropic/claude-fable-5.2")
    expect(plain(model.cost)).toEqual([{ input: 8.44, output: 42.2, cache: { read: 0.211, write: 10.55 } }])
    expect(model.capabilities.input).toEqual(["text", "image", "pdf"])
  })

  test("publishes aliases that point at the canonical model", async () => {
    const models = parse("ppq", await fixture("ppq"), { aliases: "include" })
    expect(find(models, "claude-fable-5.2")).toMatchObject({
      id: "claude-fable-5.2",
      modelID: "anthropic/claude-fable-5.2",
    })
  })

  test("keeps defaults for a model that lists no supported parameters", async () => {
    const model = find(parse("ppq", await fixture("ppq")), "auto")
    expect(model.capabilities.tools).toBe(true)
    expect(model.variants).toEqual([])
  })
})

describe("generic OpenAI-compatible catalogs", () => {
  test("accepts the bare OpenAI shape", async () => {
    const [model] = parse("custom", await fixture("bare"))
    expect(model).toMatchObject({ id: "gpt-bare", name: "gpt-bare", cost: [], variants: [] })
    expect(model.capabilities.tools).toBe(true)
  })

  test("reads aliases and flat reasoning levels from a vendor object", async () => {
    const models = parse("gateway", await fixture("gateway"), { aliases: "include" })
    const model = find(models, "local/reasoner-8b")
    expect(plain(model.variants.map((variant) => variant.id))).toEqual(["none", "low", "high", "max"])
    expect(model.variants[1]).toMatchObject({ settings: { reasoningEffort: "low" } })
    expect(plain(find(models, "Reasoner-8B").modelID)).toBe("local/reasoner-8b")
    expect(model.limit).toMatchObject({ context: 131072, output: 8192 })
    // A model that lists nothing keeps OpenCode's default limits instead of a guess.
    expect(find(models, "local/plain-7b").limit).toEqual({ context: 200_000, output: 32_000 })
  })

  test("applies include and exclude patterns to ids", async () => {
    const body = await fixture("gateway")
    expect(parse("gateway", body, { exclude: ["plain"] }).map((model) => model.id)).not.toContain("local/plain-7b")
    expect(ids(parse("gateway", body, { include: ["plain"] }))).toEqual(["local/plain-7b"])
  })

  test("returns nothing for unusable bodies", () => {
    for (const body of [null, "x", 1, {}, { data: "x" }, { data: [{ name: "no id" }, null, 3] }])
      expect(parse("custom", body)).toEqual([])
  })
})

describe("task-tagged catalogs", () => {
  test("keeps only models that generate text", async () => {
    expect(ids(parse("tasked", await fixture("tasks")))).toEqual(["chat-small", "chat-vision-reasoner"])
  })

  test("reads the display name, limits and capability flags", async () => {
    const models = parse("tasked", await fixture("tasks"))
    expect(find(models, "chat-small")).toMatchObject({
      name: "Chat Small",
      limit: { context: 131072, output: 65536 },
      capabilities: { tools: true, input: ["text"] },
      variants: [],
    })
    const reasoner = find(models, "chat-vision-reasoner")
    expect(reasoner.capabilities).toMatchObject({ tools: false, input: ["text", "image"] })
    expect(plain(reasoner.variants.map((variant) => variant.id))).toEqual(["high", "medium", "low"])
  })
})

describe("aliases", () => {
  const body = {
    data: [
      { id: "vendor/big-model-q4", aliases: ["Big-Model"] },
      { id: "vendor/plain" },
      { id: "vendor/taken", aliases: ["vendor/plain"] },
    ],
  }

  test("replace publishes an alias instead of the canonical id", () => {
    const models = parse("p", body, { aliases: "replace" })
    expect(ids(models)).toEqual(["Big-Model", "vendor/plain", "vendor/taken"])
    expect(plain(find(models, "Big-Model").modelID)).toBe("vendor/big-model-q4")
  })

  test("replace is the default", () => {
    expect(ids(parse("p", body))).toEqual(ids(parse("p", body, { aliases: "replace" })))
  })

  test("replace keeps the canonical id of a model whose aliases are all taken", () => {
    expect(ids(parse("p", body, { aliases: "replace" }))).toContain("vendor/taken")
  })

  test("include publishes both ids", () => {
    expect(ids(parse("p", body, { aliases: "include" }))).toEqual([
      "Big-Model",
      "vendor/big-model-q4",
      "vendor/plain",
      "vendor/taken",
    ])
  })

  test("ignore publishes canonical ids only", () => {
    expect(ids(parse("p", body, { aliases: "ignore" }))).toEqual([
      "vendor/big-model-q4",
      "vendor/plain",
      "vendor/taken",
    ])
  })
})

describe("merge", () => {
  const existing = parse("p", { data: [{ id: "a", name: "Old A", context_length: 10 }, { id: "stale" }] })
  const fetched = parse("p", { data: [{ id: "a", name: "New A", context_length: 20 }, { id: "b" }] })

  test("replaces the existing models by default", () => {
    expect(ids(merge(existing, fetched, false))).toEqual(["a", "b"])
  })

  test("keeps models the catalog omits and lets the catalog win for the rest", () => {
    const merged = merge(existing, fetched, true)
    expect(ids(merged).toSorted()).toEqual(["a", "b", "stale"])
    expect(find(merged, "a").name).toBe("New A")
  })
})
