import Papa from "papaparse"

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

export type Cell = number | string | null
export type Telemetry = { headers: string[]; rows: Cell[][]; columns: Map<string, number> }
export type LapData = { lap: Lap; telemetry?: Telemetry; warning?: string }

export const wheels = ["LF", "RF", "LR", "RR"] as const
export const wheelNames = { LF: "Del. izq.", RF: "Del. der.", LR: "Tras. izq.", RR: "Tras. der." }
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

export function parseTelemetry(csv: string): Telemetry {
  const result = Papa.parse<string[]>(csv.replace(/^\uFEFF/, ""), { skipEmptyLines: "greedy" })
  const [header, ...rows] = result.data
  if (result.errors.some((error) => error.code !== "UndetectableDelimiter") || !header?.length || !rows.length) {
    throw new Error("Garage61 no devolvió muestras de telemetría en un CSV válido.")
  }
  const headers = header.map((name) => name.trim())
  const columns = new Map(headers.map((name, index) => [name.toLowerCase(), index]))
  if (headers.some((name) => !name) || columns.size !== headers.length || rows.some((row) => row.length !== headers.length)) {
    throw new Error("El CSV de Garage61 tiene una estructura de columnas inválida.")
  }
  return {
    headers,
    columns,
    rows: rows.map((row) => row.map((cell) => {
      const trimmed = cell.trim()
      if (!trimmed) return null
      const numeric = Number(trimmed)
      return decimal.test(trimmed) && Number.isFinite(numeric) ? numeric : cell
    })),
  }
}

export function channel(data: Telemetry, row: Cell[], name: string) {
  const index = data.columns.get(name.toLowerCase())
  const value = index === undefined ? null : row[index]
  return typeof value === "number" ? value : null
}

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

export function lapProgress(data: Telemetry) {
  const column = data.columns.get("lapdistpct")
  const positions = data.rows.map((row) => {
    const progress = column === undefined ? null : row[column]
    return typeof progress === "number" && progress >= 0 && progress <= 1 ? progress : null
  })
  const crossing = positions.findLastIndex((position, index) => {
    const next = positions[index + 1]
    return position !== null && position >= 0.99 && next != null && next <= 0.01
  })
  // Garage61 may include the line-crossing sample from the next lap at the end of the CSV.
  if (crossing >= Math.floor((positions.length - 1) * 0.98)) {
    for (let index = crossing + 1; index < positions.length; index++) {
      const position = positions[index]
      if (position !== null && position <= 0.01) positions[index] = 1
    }
  }
  return positions
}

export type Timeline = { seconds: (index: number) => number | null; source: string }

export function timeline({ lap, telemetry }: LapData, positions?: (number | null)[]): Timeline | undefined {
  if (!telemetry || telemetry.rows.length < 2) return
  for (const timeChannel of ["SessionTime", "LapTime", "Time"]) {
    if (!telemetry.columns.has(timeChannel.toLowerCase())) continue
    const times = telemetry.rows.map((row) => channel(telemetry, row, timeChannel))
    const origin = times[0]
    const end = times.at(-1)
    if (origin === null || end == null || end <= origin || times.some((time, index) => time === null || (index > 0 && time < (times[index - 1] ?? time)))) continue
    return { source: timeChannel, seconds: (index) => times[index] == null ? null : times[index] - origin }
  }
  const duration = lap.lapTime
  if (!duration || duration <= 0 || !Number.isFinite(duration) || lap.incomplete || lap.discontinuity || lap.missing) return
  const last = telemetry.rows.length - 1
  const hz = last / duration
  const progress = positions ?? lapProgress(telemetry)
  const start = progress[0]
  const end = progress[last]
  // shortcut: cadence is inferred only for complete, near-60 Hz iRacing laps, use a provider timestamp when available.
  if (lap.car?.platform !== "iracing" || Math.abs(hz - 60) > 0.1 || start === null || start > 0.01 || end === null || end < 0.99) return
  return { source: "Estimado a partir de las muestras (~60 Hz)", seconds: (index) => (index / last) * duration }
}

export function prepareLapReference({ lap, telemetry }: LapData) {
  const track = lap.track?.id
  if (track === undefined || !telemetry || lap.incomplete || lap.discontinuity || lap.missing) return
  const positions = lapProgress(telemetry)
  const referenceTime = timeline({ lap, telemetry }, positions)
  if (!referenceTime) return

  const points: { progress: number; time: number }[] = []
  positions.forEach((progress, index) => {
    const time = referenceTime.seconds(index)
    if (progress !== null && time !== null && progress > (points.at(-1)?.progress ?? -1)) points.push({ progress, time })
  })
  if (points.length < 2 || points[0].progress > 0.01 || points.at(-1)!.progress < 0.99) return

  return (current: LapData, currentTime: Timeline | undefined) => {
    if (current.lap.id === lap.id || current.lap.track?.id !== track || !currentTime ||
        current.lap.incomplete || current.lap.discontinuity || current.lap.missing || !current.telemetry) return
    return (progress: number, index: number) => {
      const time = currentTime.seconds(index)
      if (time === null || progress < points[0].progress || progress > points.at(-1)!.progress) return null
      let low = 0
      let high = points.length - 1
      while (high - low > 1) {
        const middle = Math.floor((high + low) / 2)
        if (points[middle].progress <= progress) low = middle
        else high = middle
      }
      const a = points[low]
      const b = points[high]
      if (progress === a.progress) return time - a.time
      if (progress === b.progress) return time - b.time
      if (b.progress - a.progress > 0.02) return null
      const fraction = (progress - a.progress) / (b.progress - a.progress)
      return time - (a.time + fraction * (b.time - a.time))
    }
  }
}

export function compareLap(current: LapData, reference: LapData) {
  return prepareLapReference(reference)?.(current, timeline(current))
}

export function lapChartSeries(data: LapData, reference?: LapData | ReturnType<typeof prepareLapReference>) {
  const { telemetry, lap } = data
  if (!telemetry) return
  const positions = lapProgress(telemetry)
  const time = timeline(data, positions)
  const compare = typeof reference === "function" ? reference : reference && prepareLapReference(reference)
  const delta = compare?.(data, time)
  const iracing = lap.car?.platform === "iracing"
  return {
    time,
    delta,
    point(index: number) {
      const progress = positions[index]
      if (progress === null) return null
      const row = telemetry.rows[index]
      const brake = channel(telemetry, row, "Brake")
      const throttle = channel(telemetry, row, "Throttle")
      const steer = channel(telemetry, row, "SteeringWheelAngle")
      const speed = channel(telemetry, row, "Speed")
      const gear = channel(telemetry, row, "Gear")
      return {
        progressFraction: progress,
        progress: progress * 100,
        elapsed: time?.seconds(index) ?? null,
        throttle: throttle === null ? null : Math.min(1, Math.max(0, throttle)) * 100,
        brake: brake === null ? null : Math.min(1, Math.max(0, brake)) * 100,
        steer: steer === null ? null : steer * (iracing ? 180 / Math.PI : 1),
        speed: speed === null ? null : speed * (iracing ? 3.6 : 1),
        gear: gear === 0 ? null : gear,
        rpm: channel(telemetry, row, "RPM"),
        delta: delta?.(progress, index) ?? null,
      }
    },
  }
}

export function tireReadings(data: Telemetry, wheel: typeof wheels[number]) {
  const last = (name: string) => {
    const index = data.columns.get(name.toLowerCase())
    if (index === undefined) return null
    return data.rows.findLast((row) => typeof row[index] === "number")?.[index] as number | undefined ?? null
  }
  const pressureColumn = data.columns.get(`${wheel.toLowerCase()}pressure`)
  const firstPressure = pressureColumn === undefined
    ? null
    : data.rows.find((row) => typeof row[pressureColumn] === "number")?.[pressureColumn]
  return {
    firstPressure: typeof firstPressure === "number" ? firstPressure : null,
    pressure: last(`${wheel}pressure`),
    temperatures: [0, 1, 2].map((zone) => last(`${wheel}tireTemp[${zone}]`)),
    wear: data.headers.filter((name) => name.toUpperCase().startsWith(wheel) && /wear|tread/i.test(name))
      .map((name) => ({ name, value: last(name) })),
  }
}
