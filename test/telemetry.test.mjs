import test from "node:test"
import assert from "node:assert/strict"
import { lapDateAfter } from "../src/lib/garage.ts"
import { fastestCleanLap, groupLapsByDriver, lapIds, lapStatuses, lapsForPilot, lapTime } from "../src/lib/telemetry.ts"

const car = { id: 1, platform: "iracing", name: "GT3" }
const track = { id: 2, platform: "iracing", name: "Circuito de prueba" }

test("uses local midnight for today and a rolling thirty-day window", () => {
  const now = new Date(2026, 11, 29, 15, 20)
  assert.equal(lapDateAfter("today", now), new Date(2026, 11, 29).toISOString())
  assert.equal(lapDateAfter("last30", now), new Date(now.getTime() - 2_592_000_000).toISOString())
  assert.equal(lapDateAfter("", now), undefined)
  assert.equal(now.getHours(), 15)
})
test("parses a comma-separated lap ID list without duplicates", () => {
  assert.deepEqual(lapIds(" a, b, , a "), ["a", "b"])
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

test("formats official seconds", () => {
  assert.equal(lapTime(98.1234), "1:38.123")
  assert.equal(lapTime(59.9998), "1:00.000")
  assert.equal(lapTime(0), "—")
})
