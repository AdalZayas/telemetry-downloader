import test from "node:test"
import assert from "node:assert/strict"
import ExcelJS from "exceljs"
import { lapDateAfter } from "../src/lib/garage.ts"
import { compareLap, fastestCleanLap, groupLapsByDriver, lapChartSeries, lapIds, lapProgress, lapStatuses, lapsForPilot, lapTime, parseTelemetry, prepareLapReference, timeline } from "../src/lib/telemetry.ts"
import { describeLap, planWorkbook, writeWorkbook } from "../src/lib/workbook.ts"

async function workbookBytes(laps, reference, onProgress = () => {}) {
  onProgress({ phase: "prepare" })
  const comparison = reference && prepareLapReference(reference)
  const plan = planWorkbook(laps.map(lap => describeLap(lap, comparison)), reference, comparison)
  const workbook = new ExcelJS.Workbook()
  plan.sheets.forEach(({ labels, pinned, rows }, index) => {
    const sheet = workbook.addWorksheet(["Resumen", "Telemetría", "Diccionario"][index])
    sheet.views = [{ state: "frozen", xSplit: pinned, ySplit: 1 }]
    sheet.addRow(labels)
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows + 1, column: labels.length } }
  })
  await writeWorkbook(plan, async id => laps.find(item => item.lap.id === id) ?? reference, async (sheet, rows) => {
    workbook.worksheets[sheet].addRows(rows)
  }, onProgress)
  return workbook.xlsx.writeBuffer()
}

const car = { id: 1, platform: "iracing", name: "GT3" }
const track = { id: 2, platform: "iracing", name: "Circuito de prueba" }

test("uses local midnight for today and a rolling thirty-day window", () => {
  const now = new Date(2026, 11, 29, 15, 20)
  assert.equal(lapDateAfter("today", now), new Date(2026, 11, 29).toISOString())
  assert.equal(lapDateAfter("last30", now), new Date(now.getTime() - 2_592_000_000).toISOString())
  assert.equal(lapDateAfter("", now), undefined)
  assert.equal(now.getHours(), 15)
})
function lapFixture(id, duration, channels) {
  const count = duration * 60 + 1
  return {
    lap: { id, car, track, lapTime: duration, fuelUsed: 0, tireCompound: 2 },
    telemetry: parseTelemetry([
      "LapDistPct,Brake,Throttle," + channels,
      ...Array.from({ length: count }, (_, index) => `${index / (count - 1)},0,1,${channels === "RFpressure,Label" ? '141.5,"=literal, con coma"' : "95.3"}`),
    ].join("\n")),
  }
}

test("preserves CSV channel values, validates cadence, and calculates a signed delta", () => {
  const fast = lapFixture("reference", 2, "RFpressure,Label")
  const slow = lapFixture("target", 3, "LFtireTemp[0]")
  assert.deepEqual(lapIds(" a, b, , a "), ["a", "b"])
  slow.telemetry.rows.at(-1)[0] = 0.00012
  assert.equal(lapProgress(slow.telemetry).at(-1), 1)
  assert.equal(timeline(slow).seconds(90), 1.5)
  assert.equal(compareLap(slow, fast)(0.5, 90), 0.5)
  assert.equal(compareLap(slow, fast)(1, 180), 1)
  assert.equal(compareLap({ ...slow, lap: { ...slow.lap, track: { ...track, id: 3 } } }, fast), undefined)
  assert.equal(timeline({ ...slow, lap: { ...slow.lap, incomplete: true } }), undefined)
  assert.throws(() => parseTelemetry("A,B\n1,2,3\n"))
})

test("groups by driver identity, then by event and session number, with laps in order", () => {
  const lap = (id, driverId, event, session, lapNumber) => ({
    id, driver: { id: driverId, firstName: "Piloto" }, event, session, lapNumber,
  })
  const groups = [...groupLapsByDriver([
    lap("a2", "first", "event-1", 0, 2), lap("b1", "second", "event-1", 0, 1),
    lap("a1", "first", "event-1", 0, 1), lap("a3", "first", "event-1", 1, 1),
    lap("a4", "first", "event-2", 0, 1),
  ]).values()]
  assert.deepEqual(groups.map((group) => [...group.sessions.values()].map((laps) => laps.map(({ id }) => id))), [
    [["a1", "a2"], ["a3"], ["a4"]], [["b1"]],
  ])
})

test("keeps all matching event laps, including incomplete and repeated lap numbers", () => {
  const pilot = { id: "pilot", slug: "racer" }
  const valid = { event: "session-event", session: 0, car, track, driver: pilot, startTime: "2026-12-29T10:00:00Z" }
  const first = { ...valid, id: "out", lapNumber: 0, incomplete: true }
  const second = { ...valid, id: "restart", lapNumber: 0, pitOut: true }
  const third = { ...valid, id: "last", lapNumber: 23, incomplete: true }
  const filtered = lapsForPilot([first, second, third, { ...valid, driver: { id: "other" } },
    { ...valid, car: { ...car, id: 99 } }, { ...valid, startTime: "2026-12-28T10:00:00Z" }],
  pilot, { track: track.id, car: car.id, after: "2026-12-29T06:00:00Z" })
  assert.deepEqual(filtered.map(({ id }) => id), ["out", "restart", "last"])
})

test("labels reported lap states and ranks only clean, timed laps", () => {
  const pit = { id: "pit", pitIn: true, pitOut: true, pitlane: true, clean: false, lapTime: 60 }
  assert.deepEqual(lapStatuses(pit).map(({ label }) => label), ["Pit Out", "Pit In", "No limpia"])
  assert.deepEqual(lapStatuses({ id: "incident", incomplete: true, offtrack: true, missing: true }).map(({ label }) => label), ["Fuera de pista", "Incompleta", "Datos faltantes"])
  assert.deepEqual(lapStatuses({ id: "unknown" }), [])
  const lap = (id, lapTime) => ({ id, lapTime, clean: true })
  const fastest = lap("fastest", 91)
  assert.equal(fastestCleanLap([pit, lap("zero", 0), lap("invalid", Infinity), { ...lap("off", 80), offtrack: true }, lap("slower", 92), fastest]), fastest)
  assert.equal(fastestCleanLap([pit, { id: "unknown", lapTime: 65 }]), undefined)
})

test("formats official seconds and prefers a valid recorded clock", () => {
  assert.equal(lapTime(103.00980377197266), "1:43.010")
  assert.equal(lapTime(59.9998), "1:00.000")
  assert.equal(lapTime(0), "—")
  const lap = { id: "clock", lapTime: 1, car, track }
  const telemetry = parseTelemetry("SessionTime,LapTime,LapDistPct\n150,0,0\n150.5,0.5,0.5\n151,0,1")
  assert.equal(timeline({ lap, telemetry }).source, "SessionTime")
  assert.equal(timeline({ lap, telemetry }).seconds(2), 1)
  const stalled = parseTelemetry("SessionTime,LapTime,LapDistPct\n150,0,0\n150,0.5,0.5\n150,1,1")
  assert.equal(timeline({ lap, telemetry: stalled }).source, "LapTime")
})

function sheetRecords(sheet) {
  const keys = sheet.getRow(1).values.slice(1)
  return Array.from({ length: sheet.rowCount - 1 }, (_, index) => {
    const row = sheet.getRow(index + 2)
    return Object.fromEntries(keys.map((key, column) => [key, row.getCell(column + 1).value]))
  })
}

test("exports readable sheets, typed data, all channels, and missing-data warnings", async () => {
  const fast = lapFixture("reference", 2, "RFpressure,Label")
  const slow = lapFixture("target", 3, "LFtireTemp[0]")
  const locked = { lap: { id: "locked" }, warning: "Garage61 restringe el acceso (403)." }
  const excel = new ExcelJS.Workbook()
  await excel.xlsx.load(await workbookBytes([slow, locked, fast], fast))
  assert.deepEqual(excel.worksheets.map((sheet) => sheet.name), ["Resumen", "Telemetría", "Diccionario"])
  const [summarySheet, samples] = excel.worksheets
  const summary = Object.fromEntries(sheetRecords(summarySheet).map((row) => [row["ID de vuelta"], row]))
  const rows = sheetRecords(samples)
  assert.equal(summary.reference["Combustible usado"], 0)
  assert.equal(summary.locked["Estado de la telemetría"], locked.warning)
  assert.equal(summary.target["ID de referencia del delta"], "reference")
  assert.equal(summary.reference["Rol de vuelta"], "Seleccionada y referencia del delta")
  assert.equal(rows[0]["Tiempo en vuelta (s)"], 0)
  assert.equal(rows[0]["CSV.Label"], "=literal, con coma")
  assert.equal(rows[0]["CSV.LFtireTemp[0]"], null)
  assert.equal(rows[121]["CSV.LFtireTemp[0]"], 95.3)
  assert.equal(rows[211]["Delta (s)"], 0.5)
  assert.equal(samples.rowCount, 303)
  assert.equal(samples.views[0].state, "frozen")
  assert.equal(samples.autoFilter, "A1:R303")
})

test("matches every plotted channel and includes the unselected reference deterministically", async () => {
  const reference = lapFixture("ref", 2, "Speed")
  const target = lapFixture("compare", 3, "Speed")
  for (const fixture of [reference, target]) {
    fixture.telemetry = parseTelemetry([
      "LapDistPct,Brake,Throttle,Speed,SteeringWheelAngle,Gear,RPM",
      ...fixture.telemetry.rows.map(([progress], index) =>
        `${progress},-0.02,1.1,25,${Math.PI / 2},${index === 90 ? 0 : 3},5200`),
    ].join("\n"))
  }
  const missing = { lap: { id: "missing" } }
  const exported = await Promise.all([[target, missing], [missing, target]].map(async selected => {
    const output = new ExcelJS.Workbook()
    await output.xlsx.load(await workbookBytes(selected, reference))
    return output.worksheets.map(sheetRecords)
  }))
  assert.deepEqual(exported[0], exported[1])
  const [summary, samples, dictionary] = exported[0]
  const referenceInfo = summary.find(row => row["ID de vuelta"] === "ref")
  assert.equal(referenceInfo["Rol de vuelta"], "Referencia del delta")
  assert.equal(referenceInfo["Unidad velocidad gráfica"], "km/h")
  assert.equal(referenceInfo["Unidad volante gráfica"], "°")
  assert.ok(dictionary.some(row => row.Campo === "Delta (s)"))
  const targetRows = samples.filter(row => row["ID de vuelta"] === "compare")
  assert.equal(targetRows.length, target.telemetry.rows.length)
  const series = lapChartSeries(target, reference)
  for (const [index, row] of targetRows.entries()) {
    const point = series.point(index)
    assert.deepEqual([
      row["Grafica_Progreso_pct"], row["Grafica_Velocidad"], row["Grafica_Acelerador_pct"],
      row["Grafica_Freno_pct"], row["Grafica_Marcha"], row["Grafica_Volante"],
      row["Grafica_RPM"], row["Tiempo en vuelta (s)"], row["Delta (s)"],
    ], [point.progress, point.speed, point.throttle, point.brake, point.gear,
      point.steer, point.rpm, point.elapsed, point.delta])
  }
  const neutral = targetRows[90]
  assert.equal(neutral["CSV.Gear"], 0)
  assert.equal(neutral["Grafica_Marcha"], null)
  assert.equal(neutral["Grafica_Velocidad"], 90)
  assert.equal(neutral["Grafica_Volante"], 90)
  assert.equal(neutral["Delta (s)"], 0.5)
})

test("reports completed workbook rows before packaging, including a restricted lap", async () => {
  const lap = lapFixture("exported", 2, "Speed")
  const events = []
  const total = lap.telemetry.rows.length + 2
  await workbookBytes([lap, { lap: { id: "restricted" } }], undefined, event => events.push(event))
  assert.deepEqual(events[0], { phase: "prepare" })
  assert.deepEqual(events[1], { phase: "rows", completed: 0, total })
  assert.deepEqual(events.at(-2), { phase: "rows", completed: total, total })
  assert.deepEqual(events.at(-1), { phase: "pack" })
  for (let i = 2; i < events.length - 1; i++) {
    assert.ok(events[i].completed > events[i - 1].completed)
    assert.equal(events[i].total, total)
  }
})
