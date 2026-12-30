import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { recordInteraction } from "./diagnostics"
import { prepareLapReference, type Lap, type LapData } from "./telemetry.ts"
import { describeLap, planWorkbook, writeWorkbook, type WorkbookProgress } from "./workbook.ts"

export type ExportProgress = WorkbookProgress
  | { phase: "download"; completed: number; total: number }
  | { phase: "dialog" }

export async function exportLaps(
  laps: Lap[],
  readLap: (lap: Lap) => Promise<LapData>,
  reference: LapData | undefined,
  onProgress: (progress: ExportProgress) => void,
) {
  onProgress({ phase: "dialog" })
  const timestamp = new Date().toISOString().replaceAll(":", "-")
  await recordInteraction("export_dialog")
  const id = crypto.randomUUID().slice(0, 8)
  const path = await save({
    title: "Guardar Excel de telemetría",
    defaultPath: `telemetria-garage61-${timestamp}-${id}.xlsx`,
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  })
  if (!path) {
    void recordInteraction("export_cancelled")
    return
  }

  await invoke("begin_excel", { path })
  try {
    const comparison = reference && prepareLapReference(reference)
    const descriptions: ReturnType<typeof describeLap>[] = []
    const slots = new Map<string, number>()
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const total = laps.length
    let completed = 0
    onProgress({ phase: "download", completed, total })
    for (let offset = 0; offset < total; offset += 3) {
      const batch = await Promise.allSettled(laps.slice(offset, offset + 3).map(async (lap, index) => {
        const item = await readLap(lap)
        const slot = offset + index
        const { telemetry } = item
        const payload = encoder.encode(JSON.stringify({
          ...item,
          telemetry: telemetry && { headers: telemetry.headers, rows: telemetry.rows },
        }))
        await invoke("stage_excel_lap", payload, { headers: { "lap-index": String(slot) } })
        onProgress({ phase: "download", completed: ++completed, total })
        return { description: describeLap(item, comparison), slot }
      }))
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason
        const { description, slot } = result.value
        slots.set(description.lap.id, slot)
        descriptions.push(description)
      }
    }

    onProgress({ phase: "prepare" })
    await recordInteraction("export_workbook")
    const plan = planWorkbook(descriptions, reference, comparison)
    await recordInteraction("export_rows_started", undefined, { rowCount: plan.total })
    await invoke("configure_excel", { sheets: plan.sheets })
    await writeWorkbook(plan, async (id) => {
      const index = slots.get(id)
      if (index === undefined) {
        if (reference?.lap.id === id) return reference
        throw new Error("Faltan los datos de una vuelta para exportar.")
      }
      const bytes = await invoke<ArrayBuffer | number[]>("read_excel_lap", { index })
      const item: LapData = JSON.parse(decoder.decode(Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes))
      if (item.telemetry) {
        item.telemetry.columns = new Map(item.telemetry.headers.map((name, index) => [name.toLowerCase(), index]))
      }
      return item
    }, async (sheet, rows) => {
      await invoke("write_excel_rows", {
        sheet,
        rows: sheet === 0
          ? rows.map((row) => row.map((cell) => cell instanceof Date ? cell.getTime() / 86_400_000 + 25_569 : cell))
          : rows,
      })
    }, onProgress)
    await recordInteraction("export_pack_started")
    await invoke("finish_excel")
    return { withoutData: descriptions.filter((item) => item.samples === 0).length }
  } finally {
    await invoke("cancel_excel").catch(() => {})
  }
}
