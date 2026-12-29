import { invoke } from "@tauri-apps/api/core"
import { parseTelemetry, type CatalogItem, type Lap, type LapData, type Page, type Team, type User } from "./telemetry.ts"

export type Filter = { track: number; car?: number; team?: string; after?: string }
export type DrivingEvent = { id: string; name?: string; startedAt?: string; track?: CatalogItem }

export function lapDateAfter(period: string, now = new Date()) {
  if (period === "today") {
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    return midnight.toISOString()
  }
  if (period === "last30") return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString()
}

type Endpoint =
  | { kind: "me" | "cars" | "tracks" | "teams" }
  | { kind: "lap" | "telemetry" | "event"; id: string }
  | ({ kind: "laps"; offset: number; grouped?: boolean; driver?: string; event?: string } & Filter)
  | ({ kind: "events"; offset: number; driver: string } & Filter)

function raw(endpoint: Endpoint) {
  return invoke<string>("garage_get", { endpoint })
}

async function json<T>(endpoint: Endpoint): Promise<T> {
  return JSON.parse(await raw(endpoint)) as T
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export async function catalogs() {
  const [user, cars, tracks, teams] = await Promise.all([
    json<User>({ kind: "me" }),
    json<Page<CatalogItem>>({ kind: "cars" }),
    json<Page<CatalogItem>>({ kind: "tracks" }),
    json<Page<Team>>({ kind: "teams" }),
  ])
  return {
    user, teams: teams.items,
    cars: cars.items.filter((car) => car.platform === "iracing"),
    tracks: tracks.items.filter((track) => track.platform === "iracing"),
  }
}

export function findLaps(filter: Filter, offset: number, options?: { grouped?: boolean; driver?: string; event?: string }) {
  return json<Page<Lap>>({ kind: "laps", offset, ...filter, ...options })
}

export function findDriverEvents(filter: Filter, driver: string, offset: number) {
  // shortcut: look back 48 hours to include events crossing the date boundary, use a lap-based event index if longer events are needed.
  const after = filter.after ? new Date(Date.parse(filter.after) - 48 * 60 * 60 * 1000).toISOString() : undefined
  return json<Page<DrivingEvent>>({ kind: "events", track: filter.track, car: filter.car, after, offset, driver })
}

export async function findEventLaps(event: string, filter: Filter, driver: string) {
  try {
    return { items: (await json<{ laps: Lap[] }>({ kind: "event", id: event })).laps, limited: false }
  } catch (error) {
    if (!/\((403|404)\)/.test(message(error))) throw error
    const laps = new Map<string, Lap>()
    for (let offset = 0; ; ) {
      const page = await findLaps(filter, offset, { driver, event })
      for (const lap of page.items) laps.set(lap.id, lap)
      offset += page.items.length
      if (!page.items.length || offset >= page.total) return { items: [...laps.values()], limited: true }
    }
  }
}

export function findLap(id: string) {
  return json<Lap>({ kind: "lap", id })
}

export async function loadLap(lap: Lap): Promise<LapData> {
  const detail = findLap(lap.id).catch(() => lap)
  const csv = lap.canViewTelemetry === false
    ? Promise.resolve({ warning: "Garage61 marca esta vuelta como no compartida o sin telemetría." })
    : raw({ kind: "telemetry", id: lap.id })
      .then((text) => ({ telemetry: parseTelemetry(text) }))
      .catch((error: unknown) => ({ warning: message(error) }))
  const [metadata, result] = await Promise.all([detail, csv])
  return { lap: metadata, ...result }
}
