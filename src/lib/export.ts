import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { recordInteraction } from "./diagnostics"
import type { LapData } from "./telemetry.ts"
import type { WorkbookProgress } from "./workbook.ts"

export type ExportProgress = WorkbookProgress
  | { phase: "download"; completed: number; total: number }
  | { phase: "dialog" | "save" }

export async function exportLaps(laps: LapData[], reference: LapData | undefined, onProgress: (progress: ExportProgress) => void) {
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
    return false
  }
  onProgress({ phase: "prepare" })
  await recordInteraction("export_workbook")
  const worker = new Worker(new URL("./workbook.worker.ts", import.meta.url), { type: "module" })
  try {
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<{ bytes: Uint8Array } | { error: string } | { progress: WorkbookProgress }>) => {
        if ("error" in data) {
          void recordInteraction("export_worker_failed")
          reject(new Error(data.error))
        }
        else if ("progress" in data) {
          const progress = data.progress
          if (progress.phase === "prepare") void recordInteraction("export_worker_started")
          if (progress.phase === "rows" && progress.completed === 0) {
            void recordInteraction("export_rows_started", undefined, { rowCount: progress.total })
          }
          if (progress.phase === "pack") void recordInteraction("export_pack_started")
          onProgress(progress)
        }
        else resolve(data.bytes)
      }
      worker.onerror = worker.onmessageerror = () => {
        void recordInteraction("export_worker_failed")
        reject(new Error("No se pudo generar el Excel."))
      }
      worker.postMessage({ laps, reference })
    })
    onProgress({ phase: "save" })
    await recordInteraction("export_save_requested", undefined, { byteCount: bytes.byteLength })
    await invoke("save_excel", bytes, { headers: { "export-path": encodeURIComponent(path) } })
    return true
  } finally {
    worker.terminate()
  }
}
