export type CatalogItem = { id: number; name: string; variant?: string; platform: string }
export type Team = { id: string; name: string; slug: string }
export type Page<T> = { items: T[]; total: number }
export type User = { id?: string; slug?: string; firstName?: string; lastName?: string; nickName?: string }
export type Lap = {
  id: string
  event?: string
  eventType?: number
  session?: number
  sessionType?: number
  run?: number
  driver?: User | null
  driverRating?: number
  car?: CatalogItem
  track?: CatalogItem
  startTime?: string
  lapNumber?: number
  lapTime?: number
  clean?: boolean
  incomplete?: boolean
  discontinuity?: boolean
  missing?: boolean
  joker?: boolean
  p2p?: boolean
  offtrack?: boolean
  pitIn?: boolean
  pitOut?: boolean
  pitlane?: boolean
  fuelLevel?: number
  fuelUsed?: number
  fuelAdded?: number
  tireCompound?: number
  sectors?: { sectorTime: number; incomplete: boolean }[]
  canViewTelemetry?: boolean
  canViewSetup?: boolean
  ghostAvailable?: boolean
  trackTemp?: number
  trackUsage?: number
  trackWetness?: number
  airTemp?: number
  clouds?: number
  airDensity?: number
  airPressure?: number
  windVel?: number
  windDir?: number
  relativeHumidity?: number
  fogLevel?: number
  precipitation?: number
  weightPenalty?: number
  powerAdjust?: number
}

export type PreviewReference = { id: string; track: number; anchors: [number, number][] }
export type PreviewPoint = Record<string, number | null>
export type LapPreview = {
  lap: Lap
  points: PreviewPoint[]
  tires?: {
    firstPressure: number | null
    pressure: number | null
    temperatures: (number | null)[]
    wear: { name: string; value: number | null }[]
  }[] | null
  hasWear?: boolean
  hasDelta?: boolean
  warning?: string | null
  reference?: PreviewReference | null
}

export const wheels = ["LF", "RF", "LR", "RR"] as const
export const wheelNames = { LF: "Del. izq.", RF: "Del. der.", LR: "Tras. izq.", RR: "Tras. der." }

export function driverName(driver?: User | null) {
  return [driver?.firstName, driver?.lastName].filter(Boolean).join(" ") || driver?.nickName || "Piloto sin nombre"
}

export function lapTime(seconds?: number) {
  if (!seconds || seconds < 0 || !Number.isFinite(seconds)) return "—"
  const ms = Math.round(seconds * 1000)
  return `${Math.floor(ms / 60000)}:${(Math.floor(ms / 1000) % 60).toString().padStart(2, "0")}.${(ms % 1000).toString().padStart(3, "0")}`
}

export function lapStatuses(lap: Lap) {
  return [
    { label: "Pit Out", show: lap.pitOut, color: "pit" },
    { label: "Pit In", show: lap.pitIn, color: "pit" },
    { label: "Pit Lane", show: lap.pitlane && !lap.pitIn && !lap.pitOut, color: "pit" },
    { label: "No limpia", show: lap.clean === false, color: "warning" },
    { label: "Fuera de pista", show: lap.offtrack, color: "warning" },
    { label: "Incompleta", show: lap.incomplete, color: "warning" },
    { label: "Discontinuidad", show: lap.discontinuity, color: "warning" },
    { label: "Datos faltantes", show: lap.missing, color: "warning" },
  ].filter(({ show }) => show)
}

export function fastestCleanLap(laps: Lap[]) {
  let fastest: Lap | undefined
  for (const lap of laps) {
    const time = lap.lapTime
    if (lap.clean !== true || lap.pitIn || lap.pitOut || lap.pitlane || lap.offtrack || lap.incomplete || lap.missing ||
        time == null || !Number.isFinite(time) || time <= 0) continue
    if (time < (fastest?.lapTime ?? Infinity)) fastest = lap
  }
  return fastest
}

export function sessionName(lap: Lap) {
  return ["", "Práctica", "Clasificación", "Carrera"][lap.sessionType ?? 0] ||
    ({ 3: "Prueba privada", 4: "Contrarreloj", 5: "Ataque al tiempo" }[lap.eventType ?? 0]) || "Sesión"
}

export function groupLapsByDriver(laps: Lap[]) {
  const drivers = new Map<string, { name: string; sessions: Map<string, Lap[]> }>()
  for (const lap of laps.toSorted((a, b) => (b.startTime ?? "").localeCompare(a.startTime ?? ""))) {
    const name = driverName(lap.driver)
    const driver = JSON.stringify([lap.driver?.id ?? lap.driver?.slug ?? name])
    const group = drivers.get(driver) ?? { name, sessions: new Map<string, Lap[]>() }
    const session = JSON.stringify([driver, lap.event ?? lap.id, lap.session])
    const sessionLaps = group.sessions.get(session) ?? []
    sessionLaps.push(lap)
    group.sessions.set(session, sessionLaps)
    drivers.set(driver, group)
  }
  for (const { sessions } of drivers.values()) {
    for (const laps of sessions.values()) {
      laps.sort((a, b) => (a.startTime ?? "").localeCompare(b.startTime ?? "") || (a.lapNumber ?? 0) - (b.lapNumber ?? 0))
    }
  }
  return drivers
}

export function lapsForPilot(laps: Lap[], pilot: User, filter: { track: number; car?: number; after?: string }) {
  const driver = pilot.id ?? pilot.slug
  return laps.filter((lap) => driver && (lap.driver?.id ?? lap.driver?.slug) === driver &&
    lap.track?.id === filter.track && (filter.car == null || lap.car?.id === filter.car) &&
    (!filter.after || Date.parse(lap.startTime ?? "") >= Date.parse(filter.after)))
}

export function lapIds(value: string) {
  return [...new Set(value.split(",").map((id) => id.trim()).filter(Boolean))]
}
