import { invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { recordInteraction } from "./diagnostics"
import type { LapData } from "./telemetry.ts"

export async function exportLaps(laps: LapData[], reference?: LapData) {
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
  await recordInteraction("export_workbook")
  const worker = new Worker(new URL("./workbook.worker.ts", import.meta.url), { type: "module" })
  try {
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<{ bytes: Uint8Array } | { error: string }>) => {
        if ("error" in data) {
          void recordInteraction("export_worker_failed")
          reject(new Error(data.error))
        }
        else resolve(data.bytes)
      }
      worker.onerror = worker.onmessageerror = () => {
        void recordInteraction("export_worker_failed")
        reject(new Error("No se pudo generar el Excel."))
      }
      worker.postMessage({ laps, reference })
    })
    await invoke("save_excel", bytes, { headers: { "export-path": encodeURIComponent(path) } })
    return true
  } finally {
    worker.terminate()
  }
}
