use rust_xlsxwriter::{Color, DocProperties, Format, FormatAlign, Workbook, XlsxError};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, State,
};
use tauri_plugin_fs::FsExt;

#[derive(Default)]
pub struct ExcelExport(Mutex<Option<Export>>);

struct Export {
    path: PathBuf,
    laps: tempfile::TempDir,
    workbook: Option<Workbook>,
    rows: Vec<SheetRows>,
}

struct SheetRows {
    written: u32,
    expected: u32,
    columns: usize,
}

impl ExcelExport {
    fn lock(&self) -> Result<MutexGuard<'_, Option<Export>>, String> {
        self.0
            .lock()
            .map_err(|_| "La exportación se interrumpió.".into())
    }
}

fn active(export: &mut Option<Export>) -> Result<&mut Export, String> {
    export
        .as_mut()
        .ok_or_else(|| "No hay una exportación activa.".into())
}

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
pub fn begin_excel(
    app: AppHandle,
    state: State<'_, ExcelExport>,
    path: PathBuf,
) -> Result<(), String> {
    if !path.is_absolute() || !app.fs_scope().is_allowed(&path) {
        return Err("Selecciona el destino del Excel en el diálogo de guardado.".into());
    }
    let mut export = state.lock()?;
    if export.is_some() {
        return Err("Ya hay una exportación activa.".into());
    }
    *export = Some(Export {
        path,
        laps: tempfile::tempdir().map_err(|error| error.to_string())?,
        workbook: None,
        rows: Vec::new(),
    });
    Ok(())
}

#[tauri::command]
pub async fn stage_excel_lap(
    state: State<'_, ExcelExport>,
    request: Request<'_>,
) -> Result<(), String> {
    let index = request
        .headers()
        .get("lap-index")
        .and_then(|index| index.to_str().ok())
        .and_then(|index| index.parse::<u32>().ok())
        .ok_or("Falta el índice de la vuelta.")?;
    let mut session = state.lock()?;
    let export = active(&mut session)?;
    let path = export.laps.path().join(index.to_string());
    match request.body() {
        InvokeBody::Raw(bytes) => fs::write(path, bytes),
        InvokeBody::Json(serde_json::Value::Array(bytes)) => {
            let bytes = bytes
                .iter()
                .map(|byte| {
                    byte.as_u64()
                        .and_then(|value| u8::try_from(value).ok())
                        .ok_or("Los datos de la vuelta no son válidos.")
                })
                .collect::<Result<Vec<_>, _>>()?;
            fs::write(path, bytes)
        }
        _ => return Err("Los datos de la vuelta no son válidos.".into()),
    }
    .map_err(|error| format!("No se pudo preparar la vuelta. {error}"))
}

#[tauri::command]
pub async fn read_excel_lap(state: State<'_, ExcelExport>, index: u32) -> Result<Response, String> {
    let mut session = state.lock()?;
    let path = active(&mut session)?.laps.path().join(index.to_string());
    let bytes = fs::read(&path).map_err(|error| error.to_string())?;
    Ok(Response::new(bytes))
}

#[derive(Deserialize)]
pub struct SheetLayout {
    labels: Vec<String>,
    widths: Vec<f64>,
    pinned: u16,
    rows: u32,
}

fn create_workbook(layout: &[SheetLayout]) -> Result<Workbook, XlsxError> {
    let mut book = Workbook::new();
    book.set_properties(&DocProperties::new().set_author("Telemetry Downloader"));
    let header = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x153521))
        .set_align(FormatAlign::VerticalCenter);
    let decimal = Format::new().set_num_format("0.000");
    for (index, shape) in layout.iter().enumerate() {
        let sheet = if index == 1 {
            book.add_worksheet_with_constant_memory()?
        } else {
            book.add_worksheet()
        };
        sheet
            .set_name(["Resumen", "Telemetría", "Diccionario"][index])?
            .set_freeze_panes(1, shape.pinned)?
            .set_row_height(0, 27)?
            .autofilter(0, 0, shape.rows, (shape.labels.len() - 1) as u16)?;
        match index {
            0 => {
                sheet.set_tab_color(Color::RGB(0x57BD71));
                sheet.set_column_format(5, &Format::new().set_num_format("yyyy-mm-dd hh:mm:ss"))?;
                for column in [11, 13, 14, 15] {
                    sheet.set_column_format(column, &decimal)?;
                }
            }
            1 => {
                sheet.set_tab_color(Color::RGB(0xEBC474));
                sheet
                    .set_column_format(2, &decimal)?
                    .set_column_format(3, &Format::new().set_num_format("0.000%"))?
                    .set_column_format(4, &Format::new().set_num_format("+0.000;-0.000;0.000"))?;
            }
            _ => {
                sheet.set_column_format(
                    3,
                    &Format::new().set_text_wrap().set_align(FormatAlign::Top),
                )?;
            }
        }
        for (column, label) in shape.labels.iter().enumerate() {
            let width = shape
                .widths
                .get(column)
                .copied()
                .unwrap_or_else(|| (label.encode_utf16().count() + 3).clamp(15, 38) as f64);
            sheet
                .set_column_width(column as u16, width)?
                .write_string_with_format(0, column as u16, label, &header)?;
        }
    }
    Ok(book)
}

#[tauri::command]
pub fn configure_excel(
    state: State<'_, ExcelExport>,
    sheets: Vec<SheetLayout>,
) -> Result<(), String> {
    if sheets.len() != 3
        || sheets.iter().any(|sheet| {
            sheet.rows > 1_048_575 || sheet.labels.is_empty() || sheet.labels.len() > 16_384
        })
    {
        return Err("Las hojas exceden los límites de Excel.".into());
    }
    let mut session = state.lock()?;
    let export = active(&mut session)?;
    export.workbook = Some(create_workbook(&sheets).map_err(|error| error.to_string())?);
    export.rows = sheets
        .into_iter()
        .map(|sheet| SheetRows {
            written: 0,
            expected: sheet.rows,
            columns: sheet.labels.len(),
        })
        .collect();
    Ok(())
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Cell {
    Text(String),
    Number(f64),
    Boolean(bool),
}

fn append_rows(
    export: &mut Export,
    index: usize,
    rows: Vec<Vec<Option<Cell>>>,
) -> Result<(), String> {
    let range = export
        .rows
        .get_mut(index)
        .ok_or("La hoja de Excel no existe.")?;
    if rows.len() > 512
        || rows.len() > (range.expected - range.written) as usize
        || rows.iter().any(|row| row.len() != range.columns)
    {
        return Err("El bloque de filas de Excel no coincide con la hoja.".into());
    }
    let sheet = export
        .workbook
        .as_mut()
        .ok_or("Falta preparar el libro.")?
        .worksheet_from_index(index)
        .map_err(|error| error.to_string())?;
    for row in rows {
        let line = range.written + 1;
        if index == 2 {
            sheet
                .set_row_height(line, 46)
                .map_err(|error| error.to_string())?;
        }
        for (column, cell) in row.into_iter().enumerate() {
            let column = column as u16;
            match cell {
                Some(Cell::Text(value)) => sheet.write_string(line, column, value),
                Some(Cell::Number(value)) => sheet.write_number(line, column, value),
                Some(Cell::Boolean(value)) => sheet.write_boolean(line, column, value),
                None => continue,
            }
            .map_err(|error| error.to_string())?;
        }
        range.written = line;
    }
    Ok(())
}

#[tauri::command]
pub async fn write_excel_rows(
    state: State<'_, ExcelExport>,
    sheet: usize,
    rows: Vec<Vec<Option<Cell>>>,
) -> Result<(), String> {
    let mut session = state.lock()?;
    append_rows(active(&mut session)?, sheet, rows)
}

#[tauri::command]
pub async fn finish_excel(app: AppHandle, state: State<'_, ExcelExport>) -> Result<(), String> {
    let export = state
        .lock()?
        .take()
        .ok_or("No hay una exportación activa.")?;
    if export
        .rows
        .iter()
        .any(|sheet| sheet.written != sheet.expected)
    {
        return Err("La exportación quedó incompleta.".into());
    }
    let mut workbook = export.workbook.ok_or("Falta preparar el libro.")?;
    let path = export.path;
    crate::diagnostics::record(&app, "excel_write_started");
    tauri::async_runtime::spawn_blocking(move || {
        write_atomically(&path, |file| {
            workbook.save_to_writer(file).map_err(io::Error::other)
        })
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| {
        crate::diagnostics::record(&app, &format!("excel_write_failed kind={:?}", error.kind()));
        format!(
            "No se pudo guardar el Excel. Si está abierto, ciérralo y vuelve a intentar. {error}"
        )
    })?;
    crate::diagnostics::record(&app, "excel_write_finished");
    Ok(())
}

#[tauri::command]
pub fn cancel_excel(state: State<'_, ExcelExport>) -> Result<(), String> {
    state.lock()?.take();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn a_failed_export_preserves_the_previous_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("vuelta.xlsx");
        fs::write(&path, b"anterior").unwrap();

        let result = write_atomically(&path, |file| {
            file.write_all(b"parcial")?;
            Err(io::ErrorKind::WriteZero.into())
        });
        assert!(result.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"anterior");
        assert_eq!(folder.path().read_dir().unwrap().count(), 1);

        write_atomically(&path, |file| file.write_all(b"completo")).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"completo");
    }

    #[test]
    #[ignore = "large export regression"]
    fn writes_the_125_lap_export_without_buffering_the_sheet() {
        let laps = 125;
        let samples = 595_415 - laps;
        let layout = |rows, columns| SheetLayout {
            labels: (0..columns)
                .map(|index| format!("Columna {index}"))
                .collect(),
            widths: Vec::new(),
            pinned: 2,
            rows,
        };
        let sheets = [layout(laps, 20), layout(samples, 24), layout(1, 4)];
        let folder = tempfile::tempdir().unwrap();
        let mut export = Export {
            path: folder.path().join("125-vueltas.xlsx"),
            laps: tempfile::tempdir().unwrap(),
            workbook: Some(create_workbook(&sheets).unwrap()),
            rows: sheets
                .iter()
                .map(|sheet| SheetRows {
                    written: 0,
                    expected: sheet.rows,
                    columns: sheet.labels.len(),
                })
                .collect(),
        };
        append_rows(
            &mut export,
            2,
            vec![vec![Some(Cell::Text("=texto".into())), None, None, None]],
        )
        .unwrap();
        let mut written = 0;
        for lap in 0..laps {
            let id = format!("vuelta-{lap}");
            let mut summary = (0..20).map(|_| None).collect::<Vec<_>>();
            summary[0] = Some(Cell::Text(id.clone()));
            summary[11] = Some(Cell::Number(81.532));
            summary[19] = Some(Cell::Boolean(true));
            append_rows(&mut export, 0, vec![summary]).unwrap();
            let count = samples / laps + u32::from(lap < samples % laps);
            for start in (0..count).step_by(512) {
                let rows =
                    (start..(start + 512).min(count))
                        .map(|sample| {
                            let mut row = vec![
                                Some(Cell::Text(id.clone())),
                                Some(Cell::Number(f64::from(sample + 1))),
                            ];
                            row.extend((0..22).map(|column| {
                                Some(Cell::Number(f64::from(sample + column) / 60.0))
                            }));
                            row
                        })
                        .collect();
                append_rows(&mut export, 1, rows).unwrap();
            }
            written += count;
        }
        assert_eq!(written, samples);
        assert!(export
            .rows
            .iter()
            .all(|sheet| sheet.written == sheet.expected));
        let mut workbook = export.workbook.take().unwrap();
        write_atomically(&export.path, |file| {
            workbook.save_to_writer(file).map_err(io::Error::other)
        })
        .unwrap();
        assert!(fs::metadata(&export.path).unwrap().len() > 1_000_000);
    }
}
