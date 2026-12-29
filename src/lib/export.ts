import { save } from "@tauri-apps/plugin-dialog"
import { writeFile } from "@tauri-apps/plugin-fs"
import type { LapData } from "./telemetry.ts"

export async function exportLaps(laps: LapData[], reference?: LapData) {
  const date = new Date().toISOString().slice(0, 10)
  const path = await save({
    title: "Guardar Excel de telemetría",
    defaultPath: `telemetria-garage61-${date}.xlsx`,
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  })
  if (!path) return false
  const worker = new Worker(new URL("./workbook.worker.ts", import.meta.url), { type: "module" })
  try {
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<{ bytes: Uint8Array } | { error: string }>) => {
        if ("error" in data) reject(new Error(data.error))
        else resolve(data.bytes)
      }
      worker.onerror = worker.onmessageerror = () => reject(new Error("No se pudo generar el Excel."))
      worker.postMessage({ laps, reference })
    })
    await writeFile(path, bytes)
    return true
  } finally {
    worker.terminate()
  }
}
