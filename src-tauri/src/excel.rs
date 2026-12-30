use std::{borrow::Cow, fs::File, io, io::Write, path::Path};
use tauri::{ipc::InvokeBody, ipc::Request, AppHandle};
use tauri_plugin_fs::FsExt;

fn write_atomically(
    path: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut temporary = tempfile::Builder::new()
        .prefix(".telemetry-")
        .tempfile_in(parent)?;
    write(temporary.as_file_mut())?;
    temporary.as_file().sync_all()?;
    temporary.persist(path)?;
    Ok(())
}

#[tauri::command]
pub async fn save_excel(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let encoded = request
        .headers()
        .get("export-path")
        .ok_or("Falta la ruta del Excel.")?;
    let decoded = percent_encoding::percent_decode(encoded.as_bytes())
        .decode_utf8()
        .map_err(|_| "La ruta del Excel no es UTF-8 válida.")?;
    let path = Path::new(decoded.as_ref());
    if !path.is_absolute() || !app.fs_scope().is_allowed(path) {
        return Err("Selecciona el destino del Excel en el diálogo de guardado.".into());
    }

    let invalid = "El archivo de Excel recibido no es válido.";
    let data = match request.body() {
        InvokeBody::Raw(bytes) => Cow::Borrowed(bytes.as_slice()),
        InvokeBody::Json(serde_json::Value::Array(bytes)) => Cow::Owned(
            bytes
                .iter()
                .map(|byte| {
                    byte.as_u64()
                        .and_then(|byte| u8::try_from(byte).ok())
                        .ok_or(invalid)
                })
                .collect::<Result<Vec<u8>, _>>()?,
        ),
        _ => return Err(invalid.into()),
    };
    if !data.starts_with(b"PK\x03\x04") {
        return Err(invalid.into());
    }

    crate::diagnostics::record(&app, &format!("excel_write_started bytes={}", data.len()));
    write_atomically(path, |file| file.write_all(&data)).map_err(|error| {
        crate::diagnostics::record(
            &app,
            &format!(
                "excel_write_failed kind={:?} os_error={:?}",
                error.kind(),
                error.raw_os_error()
            ),
        );
        format!(
            "No se pudo guardar el Excel. Si está abierto, ciérralo y vuelve a intentar. {error}"
        )
    })?;
    crate::diagnostics::record(&app, "excel_write_finished");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_export_preserves_the_previous_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("vuelta.xlsx");
        std::fs::write(&path, b"anterior").unwrap();

        let result = write_atomically(&path, |file| {
            file.write_all(b"parcial")?;
            Err(io::ErrorKind::WriteZero.into())
        });
        assert!(result.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"anterior");
        assert_eq!(folder.path().read_dir().unwrap().count(), 1);

        write_atomically(&path, |file| file.write_all(b"completo")).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"completo");
    }
}
