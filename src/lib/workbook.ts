import ExcelJS from "exceljs"
import { driverName, lapChartSeries, lapTime, prepareLapReference, sessionName, tireReadings, wheelNames, wheels, type LapData } from "./telemetry.ts"

function headers(sheet: ExcelJS.Worksheet, labels: string[], widths: number[], pinned: number) {
  sheet.views = [{ state: "frozen", xSplit: pinned, ySplit: 1 }]
  sheet.columns = labels.map((label, index) => ({ header: label, width: widths[index] ?? Math.min(38, Math.max(15, label.length + 3)) }))
  const header = sheet.getRow(1)
  header.height = 27
  header.font = { bold: true, color: { argb: "FFFFFFFF" } }
  header.alignment = { vertical: "middle" }
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF153521" } }
}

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

export type WorkbookProgress = { phase: "rows"; completed: number; total: number } | { phase: "prepare" | "pack" }

export async function createWorkbook(
  laps: LapData[],
  reference?: LapData,
  onProgress?: (progress: WorkbookProgress) => void,
) {
  if (!laps.length) throw new Error("Selecciona al menos una vuelta para exportar.")
  const comparison = reference && prepareLapReference(reference)
  const entries = laps.map((item) => ({ item, series: lapChartSeries(item, comparison) }))
  const usedReference = reference && entries.some(({ series }) => series?.delta) ? reference : undefined
  const selectedIds = new Set(laps.map(({ lap }) => lap.id))
  if (usedReference && !selectedIds.has(usedReference.lap.id)) {
    entries.push({ item: usedReference, series: lapChartSeries(usedReference) })
  }
  entries.sort((a, b) => a.item.lap.id < b.item.lap.id ? -1 : a.item.lap.id > b.item.lap.id ? 1 : 0)
  const sampleCount = entries.reduce((total, { item }) => total + (item.telemetry?.rows.length ?? 0), 0)
  if (sampleCount > 1_048_575 || entries.length > 1_048_575) {
    throw new Error("Excel admite 1 048 575 filas de datos por hoja. Exporta un grupo más pequeño de vueltas.")
  }
  const total = sampleCount + entries.length
  const interval = Math.max(1, Math.ceil(total / 100))
  let completed = 0
  onProgress?.({ phase: "rows", completed, total })
  const rowWritten = () => {
    completed++
    if (completed % interval === 0 || completed === total) {
      onProgress?.({ phase: "rows", completed, total })
    }
  }
  const workbook = new ExcelJS.Workbook()
  workbook.creator = "Telemetry Downloader"
  const summary = workbook.addWorksheet("Resumen", { properties: { tabColor: { argb: "FF57BD71" } } })
  const samples = workbook.addWorksheet("Telemetría", { properties: { tabColor: { argb: "FFEBC474" } } })
  const dictionary = workbook.addWorksheet("Diccionario")
  const sectors = entries.reduce((max, { item }) => Math.max(max, item.lap.sectors?.length ?? 0), 0)
  const sectorLabels = Array.from({ length: sectors }, (_, index) => [`Sector ${index + 1} (s)`, `Sector ${index + 1} incompleto`]).flat()
  const names = new Map<string, string>()
  for (const { item } of entries) {
    for (const name of item.telemetry?.headers ?? []) {
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
    }
  }
  const tireColumns = wheels.flatMap((wheel) => [
    `${wheelNames[wheel]} · presión inicial`, `${wheelNames[wheel]} · presión final`,
    ...[0, 1, 2].map((zone) => `${wheelNames[wheel]} · temp. final zona ${zone}`),
  ])
  const wearFields = [...names].filter(([, label]) => /wear|tread/i.test(label))
  headers(summary, [
    "ID de vuelta", "Piloto", "Circuito", "Trazado", "Coche", "Inicio (UTC)", "ID de evento",
    "Sesión", "Tipo de sesión", "Tanda", "Número de vuelta", "Tiempo (s)", "Tiempo de vuelta",
    "Nivel de combustible", "Combustible usado", "Combustible añadido", "Compuesto (código Garage61)",
    "Muestras", "Base de tiempo", "ID de referencia del delta", "Estado de la telemetría",
    ...flagColumns.map(([, title]) => title), ...contextColumns.map(([, title]) => title),
    ...sectorLabels, ...tireColumns, ...wearFields.map(([, label]) => `${label} · última lectura`),
    "Rol de vuelta", "Plataforma", "ID de trazado", "Unidad velocidad gráfica", "Unidad volante gráfica",
  ], [32, 25, 32, 24, 31, 23, 32, 12, 22, 10, 16, 14, 19, 21, 22, 22, 32, 12, 45, 34, 66], 2)
  headers(samples, [
    "ID de vuelta", "Muestra", "Tiempo en vuelta (s)", "Progreso normalizado", "Delta (s)",
    ...chartColumns.map(([, label]) => label), ...[...names.values()].map((name) => `CSV.${name}`),
  ], [32, 12, 23, 24, 16], 2)
  headers(dictionary, ["Hoja", "Campo", "Unidad", "Interpretación"], [18, 34, 34, 88], 0)
  dictionary.getColumn(4).alignment = { wrapText: true, vertical: "top" }
  dictionary.addRows([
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
  ])
  dictionary.eachRow((row) => { if (row.number > 1) row.height = 46 })
  summary.getColumn(6).numFmt = "yyyy-mm-dd hh:mm:ss"
  summary.getColumn(12).numFmt = "0.000"
  for (const column of [14, 15, 16]) summary.getColumn(column).numFmt = "0.000"
  samples.getColumn(3).numFmt = "0.000"
  samples.getColumn(4).numFmt = "0.000%"
  samples.getColumn(5).numFmt = "+0.000;-0.000;0.000"

  for (const { item, series } of entries) {
    const { lap, telemetry } = item
    const isReference = usedReference?.lap.id === lap.id
    const role = isReference ? selectedIds.has(lap.id) ? "Seleccionada y referencia del delta" : "Referencia del delta" : "Seleccionada"
    const iracing = lap.car?.platform === "iracing"
    const date = lap.startTime ? new Date(lap.startTime) : null
    const tires = telemetry ? wheels.map((wheel) => tireReadings(telemetry, wheel)) : []
    const row = summary.addRow([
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
    ])
    if (row.number % 2 === 0) row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF0F7F1" } }
    rowWritten()
    if (!telemetry) continue
    const indices = [...names.keys()].map((key) => telemetry.columns.get(key))
    telemetry.rows.forEach((sample, index) => {
      const point = series?.point(index)
      const values: ExcelJS.CellValue[] = [
        lap.id, index + 1, point ? point.elapsed : series?.time?.seconds(index), point?.progressFraction, point?.delta,
      ]
      for (const [key] of chartColumns) values.push(point?.[key] ?? null)
      for (const column of indices) values.push(column === undefined ? null : sample[column])
      samples.addRow(values)
      rowWritten()
    })
  }
  for (const sheet of [summary, samples, dictionary]) {
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } }
  }
  return workbook
}

export async function workbookBytes(
  laps: LapData[],
  reference?: LapData,
  onProgress?: (progress: WorkbookProgress) => void,
) {
  onProgress?.({ phase: "prepare" })
  const workbook = await createWorkbook(laps, reference, onProgress)
  onProgress?.({ phase: "pack" })
  return new Uint8Array(await workbook.xlsx.writeBuffer())
}
