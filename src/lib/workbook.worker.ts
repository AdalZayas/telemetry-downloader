import type { LapData } from "./telemetry.ts"
import { workbookBytes } from "./workbook.ts"

self.onmessage = async ({ data }: MessageEvent<{ laps: LapData[]; reference?: LapData }>) => {
  try {
    const bytes = await workbookBytes(data.laps, data.reference, (progress) => self.postMessage({ progress }))
    self.postMessage({ bytes }, { transfer: [bytes.buffer] })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
