use tauri::AppHandle;

#[cfg(windows)]
use {crate::diagnostics::record, std::time::Duration, tauri_plugin_updater::UpdaterExt};

#[cfg(windows)]
fn report(app: &AppHandle, stage: &str, error: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error;
    let reason = match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "invalid_signature",
        Error::Reqwest(_) | Error::Network(_) | Error::ReleaseNotFound => "network_or_release",
        Error::Io(ref error) => {
            record(app, &format!("{stage} os_error={:?}", error.raw_os_error()));
            "io_error"
        }
        _ => "updater_error",
    };
    record(app, &format!("{stage} reason={reason}"));
    match reason {
        "invalid_signature" => "La firma del instalador no es válida.",
        "network_or_release" => "No se pudo descargar la actualización de GitHub.",
        _ => "No se pudo actualizar. Revisa los registros de la aplicación.",
    }
    .into()
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        record(&app, "update_check");
        let result = app
            .updater_builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|error| report(&app, "update_check_failed", error))?
            .check()
            .await
            .map_err(|error| report(&app, "update_check_failed", error))?;
        record(
            &app,
            if result.is_some() {
                "update_available"
            } else {
                "update_current"
            },
        );
        Ok(result.map(|update| update.version))
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(None)
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        record(&app, "update_download_started");
        let exiting = app.clone();
        let update = app
            .updater_builder()
            .timeout(Duration::from_secs(300))
            .on_before_exit(move || record(&exiting, "update_installer_launch"))
            .build()
            .map_err(|error| report(&app, "update_install_failed", error))?
            .check()
            .await
            .map_err(|error| report(&app, "update_install_failed", error))?
            .filter(|update| update.version == version)
            .ok_or("La versión disponible cambió. Vuelve a buscar actualizaciones.")?;
        update
            .download_and_install(|_, _| {}, || record(&app, "update_download_finished"))
            .await
            .map_err(|error| report(&app, "update_install_failed", error))
    }
    #[cfg(not(windows))]
    {
        let _ = (app, version);
        Err("El actualizador integrado está disponible en Windows.".into())
    }
}
