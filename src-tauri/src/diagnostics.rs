use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

pub struct Diagnostics(Arc<Mutex<File>>);

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn write_event(file: &mut File, event: &str) -> io::Result<()> {
    writeln!(file, "{} {event}", now_ms())
}

impl Diagnostics {
    pub fn start(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        for entry in fs::read_dir(dir)?.flatten() {
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "pending") {
                let _ = finish_previous(&path);
            }
        }
        let mut file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(dir.join(format!("{}-{}.pending", now_ms(), std::process::id())))?;
        file.try_lock()?;
        write_event(
            &mut file,
            concat!("app_started version=", env!("CARGO_PKG_VERSION")),
        )?;
        Ok(Self(Arc::new(Mutex::new(file))))
    }

    pub fn record(&self, event: &str) {
        if let Ok(mut file) = self.0.lock() {
            let _ = write_event(&mut file, event);
        }
    }

    pub fn install_panic_hook(&self) {
        let output = self.0.clone();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if let Ok(mut file) = output.try_lock() {
                let event = info.location().map_or_else(
                    || "rust_panic".to_owned(),
                    |location| {
                        let name = Path::new(location.file()).file_name().unwrap_or_default();
                        format!("rust_panic {}:{}", name.to_string_lossy(), location.line())
                    },
                );
                let _ = write_event(&mut file, &event);
                let _ = file.sync_data();
            }
            previous(info);
        }));
    }
}

fn finish_previous(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    file.try_lock()?;
    let mut events = String::new();
    file.read_to_string(&mut events)?;
    let clean = events.lines().last().is_some_and(|line| {
        line.ends_with(" exit_clean") || line.ends_with(" update_installer_launch")
    });
    let webview_crash = events.lines().any(|line| line.contains(" webview2_crash "));
    if clean && !webview_crash {
        fs::remove_file(path)
    } else {
        file.seek(SeekFrom::End(0))?;
        if !clean {
            write_event(&mut file, "unclean_exit_detected")?;
        }
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        fs::rename(path, path.with_file_name(format!("crash-{name}.log")))
    }
}

pub fn record(app: &AppHandle, event: &str) {
    if let Some(diagnostics) = app.try_state::<Diagnostics>() {
        diagnostics.record(event);
    }
}

#[tauri::command]
pub fn record_interaction(
    app: AppHandle,
    event: String,
    lap_count: Option<u32>,
    row_count: Option<u32>,
    byte_count: Option<u32>,
) {
    if !matches!(
        event.as_str(),
        "connect"
            | "disconnect"
            | "search"
            | "search_failed"
            | "pilot_opened"
            | "session_opened"
            | "lap_opened"
            | "lap_selected"
            | "export_started"
            | "export_dialog"
            | "export_cancelled"
            | "export_workbook"
            | "export_worker_started"
            | "export_rows_started"
            | "export_pack_started"
            | "export_save_requested"
            | "export_worker_failed"
            | "export_failed"
            | "export_finished"
            | "ui_error"
            | "ui_unhandled_rejection"
    ) {
        return;
    }
    match (event.as_str(), lap_count, row_count, byte_count) {
        ("export_rows_started", _, Some(count), _) => {
            record(&app, &format!("{event} row_count={count}"))
        }
        ("export_save_requested", _, _, Some(count)) => {
            record(&app, &format!("{event} bytes={count}"))
        }
        (_, Some(count), _, _) => record(&app, &format!("{event} lap_count={count}")),
        _ => record(&app, &event),
    }
}

#[tauri::command]
pub fn open_diagnostics(app: AppHandle) -> Result<(), String> {
    app.path()
        .app_log_dir()
        .ok()
        .filter(|dir| dir.is_dir())
        .and_then(|dir| {
            app.opener()
                .open_path(dir.to_string_lossy(), None::<&str>)
                .ok()
        })
        .ok_or_else(|| "No se pudo abrir la carpeta de registros.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_active_logs_and_recovers_only_unexpected_exits() {
        let root = tempfile::tempdir().unwrap();
        let active = root.path().join("active.pending");
        let mut file = File::create(&active).unwrap();
        file.try_lock().unwrap();
        write_event(&mut file, "export_started lap_count=4").unwrap();
        assert!(finish_previous(&active).is_err());
        drop(file);

        let clean = root.path().join("clean.pending");
        let mut file = File::create(&clean).unwrap();
        write_event(&mut file, "exit_clean").unwrap();
        drop(file);
        finish_previous(&clean).unwrap();
        assert!(!clean.exists());

        finish_previous(&active).unwrap();
        let crash = fs::read_to_string(root.path().join("crash-active.log")).unwrap();
        assert!(crash.contains("export_started lap_count=4"));
        assert!(crash.contains("unclean_exit_detected"));

        let webview = root.path().join("webview.pending");
        let mut file = File::create(&webview).unwrap();
        write_event(&mut file, "webview2_crash kind=1 reason=Some(7)").unwrap();
        write_event(&mut file, "exit_clean").unwrap();
        drop(file);
        finish_previous(&webview).unwrap();
        let crash = fs::read_to_string(root.path().join("crash-webview.log")).unwrap();
        assert!(crash.contains("webview2_crash kind=1 reason=Some(7)"));
        assert!(!crash.contains("unclean_exit_detected"));
    }
}

#[cfg(windows)]
pub fn watch_webview(app: &tauri::App) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_REASON, COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
        },
        ProcessFailedEventHandler,
    };
    use windows_core::Interface;

    if let Some(window) = app.get_webview_window("main") {
        let app = app.handle().clone();
        let _ = window.with_webview(move |webview| unsafe {
            if let Ok(webview) = webview.controller().CoreWebView2() {
                let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                        if args.ProcessFailedKind(&mut kind).is_ok() {
                            let (event, kind_name) = match kind {
                                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                                    ("webview2_crash", "BrowserProcessExited")
                                }
                                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                                    ("webview2_crash", "RenderProcessExited")
                                }
                                _ => ("webview2_process_failed", "Other"),
                            };
                            let detail = args.cast::<ICoreWebView2ProcessFailedEventArgs2>().ok();
                            let reason = detail.as_ref().and_then(|details| {
                                let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                                details.Reason(&mut reason).ok().map(|()| reason.0)
                            });
                            let exit_code = detail.and_then(|details| {
                                let mut code = 0;
                                details.ExitCode(&mut code).ok().map(|()| code)
                            });
                            let reason_label = if reason
                                == Some(COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY.0)
                            {
                                " reason_name=OutOfMemory"
                            } else {
                                ""
                            };
                            record(
                                &app,
                                &format!(
                                    "{event} kind={} reason={reason:?} exit_code={exit_code:?} kind_name={kind_name}{reason_label}",
                                    kind.0
                                ),
                            );
                        }
                    }
                    Ok(())
                }));
                let mut token = 0;
                let _ = webview.add_ProcessFailed(&handler, &mut token);
            }
        });
    }
}
