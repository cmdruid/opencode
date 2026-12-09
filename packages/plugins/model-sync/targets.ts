import type { AliasMode, FilterOptions } from "./catalog"

const refreshMs = 10 * 60 * 1000
const absentCycles = 3

// Provider packages whose servers speak the OpenAI `GET {baseURL}/models` convention, with the base URL to use when
// the provider names none. A provider on another package can still be synced by listing it under `providers`.
const syncable: Readonly<Record<string, string | undefined>> = {
  "@opencode/ai/providers/openai-compatible": undefined,
  "@opencode/ai/providers/openrouter": "https://openrouter.ai/api/v1",
}

// Core lists these itself, so syncing them would only duplicate its discovery.
const managed = new Set(["opencode"])

export type Target = FilterOptions & {
  readonly integrationID: string
  readonly catalog: string
  readonly keep: boolean
}

export type Options = ReturnType<typeof readOptions>

type ProviderRef = {
  readonly id: string
  readonly integrationID?: string
  readonly activation: string
  readonly package: string
  readonly settings?: Readonly<Record<string, unknown>>
}

/** Validates plugin options once; everything downstream takes the typed result. */
export function readOptions(raw: Readonly<Record<string, unknown>>) {
  const keep = raw.keep === true
  const aliases = aliasMode(raw.aliases) ?? "replace"
  return {
    auto: raw.auto !== false,
    keep,
    aliases,
    interval:
      typeof raw.refreshSeconds === "number" && raw.refreshSeconds >= 30 ? raw.refreshSeconds * 1000 : refreshMs,
    exclude: new Set(list(raw.exclude)),
    providers: new Map(
      Object.entries(isRecord(raw.providers) ? raw.providers : {}).map(([providerID, value]) => {
        const item = isRecord(value) ? value : {}
        return [
          providerID,
          {
            integrationID: typeof item.integrationID === "string" ? item.integrationID : undefined,
            baseURL: typeof item.baseURL === "string" ? item.baseURL : undefined,
            catalog: typeof item.catalog === "string" ? item.catalog : undefined,
            keep: typeof item.keep === "boolean" ? item.keep : keep,
            aliases: aliasMode(item.aliases) ?? aliases,
            include: list(item.include),
            exclude: list(item.exclude),
          },
        ] as const
      }),
    ),
  }
}

/**
 * Chooses the providers to sync. A provider listed under `providers` always syncs; with `auto`, so does any enabled
 * provider on a syncable package, which in practice means the providers declared in configuration.
 */
export function discover(records: readonly ProviderRef[], options: Options) {
  const targets = new Map<string, Target>()
  for (const provider of records) {
    if (options.exclude.has(provider.id)) continue
    const override = options.providers.get(provider.id)
    const automatic =
      options.auto && !managed.has(provider.id) && provider.activation === "enabled" && provider.package in syncable
    if (!override && !automatic) continue
    const setting = provider.settings?.baseURL
    const baseURL = override?.baseURL ?? (typeof setting === "string" ? setting : syncable[provider.package])
    const catalog = override?.catalog ?? (baseURL ? `${baseURL.replace(/\/+$/, "")}/models` : undefined)
    if (!catalog) continue
    targets.set(provider.id, {
      integrationID: override?.integrationID ?? provider.integrationID ?? provider.id,
      catalog,
      keep: override?.keep ?? options.keep,
      aliases: override?.aliases ?? options.aliases,
      include: override?.include,
      exclude: override?.exclude,
    })
  }
  return targets
}

/**
 * Picks the cached catalogs to drop. A provider that is listed but not selected no longer qualifies and goes at once;
 * one that is missing gets `absentCycles` cycles to load, counted in `absent`.
 *
 * A record without a package counts as missing. The host creates one when models are set on a provider that nothing
 * has defined yet, which the startup transform does before configuration loads; dropping the catalog then would
 * leave the first prompt after every start without the synced models.
 */
export function stale(
  cached: readonly string[],
  records: readonly ProviderRef[],
  targets: ReadonlyMap<string, Target>,
  absent: Map<string, number>,
) {
  const present = new Set(records.filter((provider) => provider.package !== "").map((provider) => provider.id))
  return cached.filter((providerID) => {
    if (targets.has(providerID)) {
      absent.delete(providerID)
      return false
    }
    if (present.has(providerID)) return true
    absent.set(providerID, (absent.get(providerID) ?? 0) + 1)
    return (absent.get(providerID) ?? 0) >= absentCycles
  })
}

function aliasMode(value: unknown): AliasMode | undefined {
  return value === "replace" || value === "include" || value === "ignore" ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function list(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}
