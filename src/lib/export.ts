import { Channel, invoke } from "@tauri-apps/api/core"
import { save } from "@tauri-apps/plugin-dialog"
import { recordInteraction } from "./diagnostics"
import type { Lap } from "./telemetry.ts"

export type ExportProgress =
  | { phase: "download" | "rows"; completed: number; total: number }
  | { phase: "dialog" | "prepare" | "pack" }

export async function exportLaps(
  laps: Lap[],
  reference: Lap | undefined,
  onProgress: (progress: ExportProgress) => void,
) {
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

  return invoke<{ withoutData: number }>("export_excel", {
    path, laps, reference, progress: new Channel<ExportProgress>(onProgress),
  })
}
