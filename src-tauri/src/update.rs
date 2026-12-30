use tauri::AppHandle;

#[cfg(windows)]
use {std::time::Duration, tauri_plugin_updater::UpdaterExt};

#[cfg(windows)]
fn update_error(error: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error;
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "La firma del instalador no es válida.".into(),
        Error::Reqwest(_) | Error::Network(_) | Error::ReleaseNotFound => {
            "No se pudo consultar o descargar la actualización de GitHub.".into()
        }
        _ => "No se pudo preparar el instalador de la actualización.".into(),
    }
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        Ok(app
            .updater_builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(update_error)?
            .check()
            .await
            .map_err(update_error)?
            .map(|update| update.version))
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
        let update = app
            .updater_builder()
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(update_error)?
            .check()
            .await
            .map_err(update_error)?
            .filter(|update| update.version == version)
            .ok_or("La versión disponible cambió. Vuelve a buscar actualizaciones.")?;
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(update_error)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, version);
        Err("El actualizador integrado está disponible en Windows.".into())
    }
}
