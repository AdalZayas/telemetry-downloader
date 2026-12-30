import { driverName, lapChartSeries, lapTime, prepareLapReference, sessionName, tireReadings, wheelNames, wheels, type Cell, type LapData } from "./telemetry.ts"

export type WorkbookRow = (Cell | boolean | Date | undefined)[]
export type SheetLayout = { labels: string[]; widths: number[]; pinned: number; rows: number }

const flagColumns = [
  ["clean", "Vuelta limpia"], ["incomplete", "Incompleta"], ["offtrack", "Fuera de pista"],
  ["pitlane", "Pasó por boxes"], ["pitIn", "Entrada a boxes"], ["pitOut", "Salida de boxes"],
  ["discontinuity", "Discontinuidad"], ["missing", "Datos faltantes"],
  ["joker", "Joker"], ["p2p", "Push to pass"], ["canViewSetup", "Setup visible"],
  ["ghostAvailable", "Vuelta fantasma disponible"],
] as const

const contextColumns = [
  ["trackTemp", "Temperatura de pista"], ["airTemp", "Temperatura del aire"], ["trackUsage", "Uso de pista"],
  ["trackWetness", "Humedad de pista"], ["relativeHumidity", "Humedad relativa"], ["precipitation", "Precipitación"],
  ["fogLevel", "Niebla"], ["clouds", "Nubosidad"], ["airDensity", "Densidad del aire"], ["airPressure", "Presión del aire"],
  ["windVel", "Velocidad de viento"], ["windDir", "Dirección de viento"], ["driverRating", "Rating del piloto"],
  ["weightPenalty", "Lastre (kg)"], ["powerAdjust", "Ajuste de potencia (%)"],
] as const

const chartColumns = [
  ["progress", "Grafica_Progreso_pct", "% (0–100)", "Eje X de todas las gráficas. Véase Progreso normalizado."],
  ["speed", "Grafica_Velocidad", "Unidad velocidad gráfica en Resumen", "Speed. Para iRacing se multiplica por 3.6 para obtener km/h."],
  ["throttle", "Grafica_Acelerador_pct", "% (0–100)", "Throttle limitado a [0, 1] y multiplicado por 100."],
  ["brake", "Grafica_Freno_pct", "% (0–100)", "Brake limitado a [0, 1] y multiplicado por 100."],
  ["gear", "Grafica_Marcha", "Código de marcha", "Gear, en escalones. En iRacing −1 representa reversa. La marcha 0 (neutro) deja un hueco y se conserva como CSV.Gear."],
  ["steer", "Grafica_Volante", "Unidad volante gráfica en Resumen", "SteeringWheelAngle. Para iRacing se multiplica por 180/π para obtener grados."],
  ["rpm", "Grafica_RPM", "rev/min", "Valor directo del canal RPM."],
] as const

export function describeLap(item: LapData, comparison: ReturnType<typeof prepareLapReference>) {
  return {
    lap: item.lap,
    samples: item.telemetry?.rows.length ?? 0,
    headers: item.telemetry?.headers ?? [],
    hasDelta: Boolean(comparison && lapChartSeries(item, comparison)?.delta),
  }
}

export function planWorkbook(
  selected: ReturnType<typeof describeLap>[],
  reference: LapData | undefined,
  comparison: ReturnType<typeof prepareLapReference>,
) {
  if (!selected.length) throw new Error("Selecciona al menos una vuelta para exportar.")
  const entries = [...selected]
  const usedReference = reference && entries.some(({ hasDelta }) => hasDelta) ? reference : undefined
  const selectedIds = new Set(entries.map(({ lap }) => lap.id))
  if (usedReference && !selectedIds.has(usedReference.lap.id)) {
    entries.push(describeLap(usedReference, undefined))
  }
  entries.sort((a, b) => a.lap.id < b.lap.id ? -1 : a.lap.id > b.lap.id ? 1 : 0)
  const sampleCount = entries.reduce((total, entry) => total + entry.samples, 0)
  if (sampleCount > 1_048_575 || entries.length > 1_048_575) {
    throw new Error("Excel admite 1 048 575 filas de datos por hoja. Exporta un grupo más pequeño de vueltas.")
  }

  const sectors = entries.reduce((max, { lap }) => Math.max(max, lap.sectors?.length ?? 0), 0)
  const sectorLabels = Array.from({ length: sectors }, (_, index) => [`Sector ${index + 1} (s)`, `Sector ${index + 1} incompleto`]).flat()
  const names = new Map<string, string>()
  for (const { headers } of entries) {
    for (const name of headers) {
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
    }
  }
  const tireColumns = wheels.flatMap((wheel) => [
    `${wheelNames[wheel]} · presión inicial`, `${wheelNames[wheel]} · presión final`,
    ...[0, 1, 2].map((zone) => `${wheelNames[wheel]} · temp. final zona ${zone}`),
  ])
  const wearFields = [...names].filter(([, label]) => /wear|tread/i.test(label))
  const summary: SheetLayout = { labels: [
    "ID de vuelta", "Piloto", "Circuito", "Trazado", "Coche", "Inicio (UTC)", "ID de evento",
    "Sesión", "Tipo de sesión", "Tanda", "Número de vuelta", "Tiempo (s)", "Tiempo de vuelta",
    "Nivel de combustible", "Combustible usado", "Combustible añadido", "Compuesto (código Garage61)",
    "Muestras", "Base de tiempo", "ID de referencia del delta", "Estado de la telemetría",
    ...flagColumns.map(([, title]) => title), ...contextColumns.map(([, title]) => title),
    ...sectorLabels, ...tireColumns, ...wearFields.map(([, label]) => `${label} · última lectura`),
    "Rol de vuelta", "Plataforma", "ID de trazado", "Unidad velocidad gráfica", "Unidad volante gráfica",
  ], widths: [32, 25, 32, 24, 31, 23, 32, 12, 22, 10, 16, 14, 19, 21, 22, 22, 32, 12, 45, 34, 66], pinned: 2, rows: entries.length }
  const samples: SheetLayout = { labels: [
    "ID de vuelta", "Muestra", "Tiempo en vuelta (s)", "Progreso normalizado", "Delta (s)",
    ...chartColumns.map(([, label]) => label), ...[...names.values()].map((name) => `CSV.${name}`),
  ], widths: [32, 12, 23, 24, 16], pinned: 2, rows: sampleCount }
  const dictionary: WorkbookRow[] = [
    ["Ambas", "ID de vuelta", "Texto", "Une cada fila de Resumen a todas las muestras de Telemetría. Orden de vueltas por ID. Dentro de cada vuelta, orden original del CSV."],
    ["Ambas", "Celdas vacías", "—", "Dato ausente, canal no disponible o valor excluido según su regla. Un cero es un valor numérico, nunca una ausencia."],
    ["Resumen", "Rol de vuelta", "Texto", "Seleccionada, referencia del delta o ambos. Si se usó una referencia externa a la selección, sus muestras también están en el archivo."],
    ["Resumen", "Tiempo (s)", "s", "Duración oficial de la vuelta según Garage61."],
    ["Resumen", "Base de tiempo", "Texto", "Canal de tiempo realmente usado o indicación de que el tiempo por muestra fue estimado."],
    ["Resumen", "ID de referencia del delta", "Texto", "ID de la vuelta de comparación incluida en este archivo. Vacío si no hay delta calculable."],
    ["Resumen", "Combustible, compuesto y llantas", "Unidades de origen", "Valores de Garage61 y lecturas disponibles en el CSV. Las temperaturas finales son las últimas lecturas de cada una de las zonas 0, 1 y 2."],
    ["Telemetría", "Muestra", "Índice desde 1", "Posición de la muestra en el CSV. Se conservan incluso las filas que no tienen progreso válido para graficar."],
    ["Telemetría", "Tiempo en vuelta (s)", "s", "Resta el primer valor del reloj registrado. Si se estima, escala el índice desde 0 hasta la duración oficial de la vuelta."],
    ["Telemetría", "Progreso normalizado", "Fracción (0–1)", "LapDistPct válido. El cruce de meta al final se normaliza a 1. Las gráficas usan este valor multiplicado por 100."],
    ["Telemetría", "Delta (s)", "s", "Tiempo de esta vuelta menos tiempo de la referencia a igual progreso. La referencia se recorre en progreso creciente y se interpola linealmente. Sin extrapolación ni interpolación en huecos superiores a 2 puntos porcentuales. Positivo = más lento."],
    ...chartColumns.map(([, label, unit, rule]) => ["Telemetría", label, unit, rule]),
    ["Telemetría", "CSV.*", "Unidades de origen", "Canales originales de Garage61. El sufijo conserva el nombre del canal, incluidos Gear, LapDistPct y, cuando existan, Lat y Lon."],
  ]
  const sheets = [summary, samples, {
    labels: ["Hoja", "Campo", "Unidad", "Interpretación"], widths: [18, 34, 34, 88], pinned: 0, rows: dictionary.length,
  }]
  function lapRows(item: LapData) {
    const series = lapChartSeries(item, comparison)
    const { lap, telemetry } = item
    const isReference = usedReference?.lap.id === lap.id
    const role = isReference ? selectedIds.has(lap.id) ? "Seleccionada y referencia del delta" : "Referencia del delta" : "Seleccionada"
    const iracing = lap.car?.platform === "iracing"
    const date = lap.startTime ? new Date(lap.startTime) : null
    const tires = telemetry ? wheels.map((wheel) => tireReadings(telemetry, wheel)) : []
    const summaryRow: WorkbookRow = [
      lap.id, driverName(lap.driver), lap.track?.name, lap.track?.variant, lap.car?.name,
      date && Number.isFinite(date.getTime()) ? date : null, lap.event, lap.session, sessionName(lap),
      lap.run, lap.lapNumber, lap.lapTime, lap.lapTime ? lapTime(lap.lapTime) : null,
      lap.fuelLevel, lap.fuelUsed, lap.fuelAdded, lap.tireCompound,
      telemetry?.rows.length ?? 0, series?.time?.source, series?.delta ? usedReference?.lap.id : null, item.warning ?? (telemetry ? "Disponible" : "Sin muestras"),
      ...flagColumns.map(([key]) => lap[key]), ...contextColumns.map(([key]) => lap[key]),
      ...Array.from({ length: sectors }, (_, index) => [lap.sectors?.[index]?.sectorTime, lap.sectors?.[index]?.incomplete]).flat(),
      ...wheels.flatMap((_, index) => [tires[index]?.firstPressure, tires[index]?.pressure, ...tires[index]?.temperatures ?? [null, null, null]]),
      ...wearFields.map(([key]) => {
        const column = telemetry?.columns.get(key)
        return column === undefined ? null : telemetry?.rows.findLast((sample) => sample[column] !== null)?.[column]
      }),
      role, lap.car?.platform, lap.track?.id, iracing ? "km/h" : "Origen CSV", iracing ? "°" : "Origen CSV",
    ]
    const indices = [...names.keys()].map((key) => telemetry?.columns.get(key))
    function* sampleRows() {
      if (!telemetry) return
      for (const [index, sample] of telemetry.rows.entries()) {
        const point = series?.point(index)
        const values: WorkbookRow = [
          lap.id, index + 1, point ? point.elapsed : series?.time?.seconds(index), point?.progressFraction, point?.delta,
        ]
        for (const [key] of chartColumns) values.push(point?.[key] ?? null)
        for (const column of indices) values.push(column === undefined ? null : sample[column])
        yield values
      }
    }
    return { summaryRow, sampleRows }
  }

  return { entries, sheets, dictionary, lapRows, total: entries.length + sampleCount }
}

export type WorkbookProgress = { phase: "rows"; completed: number; total: number } | { phase: "prepare" | "pack" }

export async function writeWorkbook(
  plan: ReturnType<typeof planWorkbook>,
  readLap: (id: string) => Promise<LapData>,
  writeRows: (sheet: number, rows: WorkbookRow[]) => Promise<void>,
  onProgress: (progress: WorkbookProgress) => void,
) {
  const { total } = plan
  const blockSize = Math.max(1, Math.min(512, Math.floor(32_768 / plan.sheets[1].labels.length)))
  const interval = Math.ceil(total / 100)
  let completed = 0
  let lastUpdate = 0
  const advance = (count: number) => {
    completed += count
    if (completed - lastUpdate >= interval || completed === total) {
      onProgress({ phase: "rows", completed, total })
      lastUpdate = completed
    }
  }
  onProgress({ phase: "rows", completed, total })
  await writeRows(2, plan.dictionary)
  for (const entry of plan.entries) {
    const { summaryRow, sampleRows } = plan.lapRows(await readLap(entry.lap.id))
    await writeRows(0, [summaryRow])
    advance(1)
    let block: WorkbookRow[] = []
    for (const row of sampleRows()) {
      block.push(row)
      if (block.length === blockSize) {
        await writeRows(1, block)
        advance(block.length)
        block = []
      }
    }
    if (block.length) {
      await writeRows(1, block)
      advance(block.length)
    }
  }
  onProgress({ phase: "pack" })
}
