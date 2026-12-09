import { describe, expect, test } from "bun:test"
import { discover, readOptions, stale } from "../targets"

const compatible = "@opencode/ai/providers/openai-compatible"
const provider = (id: string, extra: Partial<Parameters<typeof discover>[0][number]> = {}) => ({
  id,
  activation: "enabled",
  package: compatible,
  settings: { baseURL: `https://${id}.example/v1` },
  ...extra,
})
const sync = (providers: Parameters<typeof discover>[0], options: Record<string, unknown> = {}) =>
  discover(providers, readOptions(options))

describe("discover", () => {
  test("syncs enabled OpenAI-compatible providers at their base URL", () => {
    const targets = sync([provider("ppq")])
    expect(targets.get("ppq")).toMatchObject({ catalog: "https://ppq.example/v1/models", integrationID: "ppq" })
  })

  test("ignores a trailing slash in the base URL", () => {
    expect(sync([provider("a", { settings: { baseURL: "https://a.example/v1///" } })]).get("a")?.catalog).toBe(
      "https://a.example/v1/models",
    )
  })

  test("uses OpenRouter's public API when the provider names no base URL", () => {
    const targets = sync([
      provider("openrouter", { package: "@opencode/ai/providers/openrouter", settings: undefined }),
    ])
    expect(targets.get("openrouter")?.catalog).toBe("https://openrouter.ai/api/v1/models")
  })

  test("skips providers that are not enabled, not syncable, or have nowhere to ask", () => {
    const targets = sync([
      provider("catalog-only", { activation: "auto" }),
      provider("anthropic", { package: "@opencode/ai/providers/anthropic" }),
      provider("no-url", { settings: undefined }),
    ])
    expect([...targets.keys()]).toEqual([])
  })

  test("leaves providers that core already lists to core", () => {
    expect([...sync([provider("opencode")]).keys()]).toEqual([])
  })

  test("uses the integration a provider names for credentials", () => {
    expect(sync([provider("a", { integrationID: "shared" })]).get("a")?.integrationID).toBe("shared")
  })
})

describe("options", () => {
  test("exclude removes a provider", () => {
    expect([...sync([provider("a"), provider("b")], { exclude: ["a"] }).keys()]).toEqual(["b"])
  })

  test("auto: false syncs only listed providers", () => {
    const targets = sync([provider("a"), provider("b")], { auto: false, providers: { b: {} } })
    expect([...targets.keys()]).toEqual(["b"])
  })

  test("a listed provider can name its catalog and filters, even on another package", () => {
    const targets = sync([provider("a", { package: "@opencode/ai/providers/anthropic", activation: "auto" })], {
      providers: { a: { catalog: "https://models.example/list", include: ["^gpt"], keep: true } },
    })
    expect(targets.get("a")).toMatchObject({ catalog: "https://models.example/list", include: ["^gpt"], keep: true })
  })

  test("keep follows the global option unless a provider overrides it", () => {
    const targets = sync([provider("a"), provider("b")], { keep: true, providers: { b: { keep: false } } })
    expect([targets.get("a")?.keep, targets.get("b")?.keep]).toEqual([true, false])
  })

  test("ignores malformed values", () => {
    const options = readOptions({ refreshSeconds: 1, providers: "x", exclude: [1, "ok"], keep: "yes" })
    expect(options.interval).toBe(10 * 60 * 1000)
    expect([...options.providers.keys()]).toEqual([])
    expect([...options.exclude]).toEqual(["ok"])
    expect(options.keep).toBe(false)
  })
})

describe("alias option", () => {
  test("defaults to replace and lets a provider override it", () => {
    const targets = sync([provider("a"), provider("b")], { providers: { b: { aliases: "include" } } })
    expect(targets.get("a")?.aliases).toBe("replace")
    expect(targets.get("b")?.aliases).toBe("include")
    expect(sync([provider("a")], { aliases: "ignore" }).get("a")?.aliases).toBe("ignore")
  })

  test("ignores unknown values", () => {
    expect(sync([provider("a")], { aliases: "everything" }).get("a")?.aliases).toBe("replace")
  })
})

describe("stale", () => {
  const cycle = (providers: Parameters<typeof discover>[0], absent = new Map<string, number>()) =>
    stale(["beehive"], providers, sync(providers), absent)

  test("keeps the cached catalog of a provider that still syncs", () => {
    expect(cycle([provider("beehive")])).toEqual([])
  })

  test("drops the cached catalog at once when its provider no longer qualifies", () => {
    expect(cycle([provider("beehive", { activation: "disabled" })])).toEqual(["beehive"])
  })

  // Setting models on a provider before configuration loads leaves the host listing an empty record for it. The
  // plugin's own startup transform does that, so this is the state every first cycle sees.
  test("keeps the cached catalog while the host lists only an undefined record for its provider", () => {
    const placeholder = [{ id: "beehive", activation: "auto", package: "" }]
    const absent = new Map<string, number>()
    expect(cycle(placeholder, absent)).toEqual([])
    expect(cycle(placeholder, absent)).toEqual([])
    expect(cycle(placeholder, absent)).toEqual(["beehive"])
  })

  test("gives a missing provider three cycles to load, and starts over once it syncs", () => {
    const absent = new Map<string, number>()
    expect(cycle([], absent)).toEqual([])
    expect(cycle([], absent)).toEqual([])
    expect(cycle([provider("beehive")], absent)).toEqual([])
    expect(cycle([], absent)).toEqual([])
    expect(cycle([], absent)).toEqual([])
    expect(cycle([], absent)).toEqual(["beehive"])
  })
})
