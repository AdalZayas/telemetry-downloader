import { invoke } from "@tauri-apps/api/core"

type Interaction = "connect" | "disconnect" | "search" | "search_failed" | "pilot_opened"
  | "session_opened" | "lap_opened" | "lap_selected" | "export_started" | "export_dialog"
  | "export_cancelled" | "export_workbook" | "export_worker_failed" | "export_failed"
  | "export_worker_started" | "export_rows_started" | "export_pack_started" | "export_save_requested"
  | "export_finished" | "ui_error" | "ui_unhandled_rejection"

export function recordInteraction(event: Interaction, lapCount?: number, counts?: { rowCount?: number; byteCount?: number }) {
  return invoke("record_interaction", { event, lapCount, ...counts }).catch(() => {})
}
