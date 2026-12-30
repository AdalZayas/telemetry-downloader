mod schema;

use crate::{
    auth::Garage,
    diagnostics::record,
    garage_api::ApiSession,
    telemetry::{
        cell, download_lap, id, iracing, wear_channel, Cell, Reference, Series, Telemetry, WHEELS,
    },
};
use futures_util::{stream, StreamExt, TryStreamExt};
use rust_xlsxwriter::{Color, DocProperties, Format, FormatAlign, Workbook, Worksheet, XlsxError};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_fs::FsExt;

#[derive(Default)]
pub struct ExcelExport(tokio::sync::Mutex<()>);

struct SheetLayout {
    labels: Vec<String>,
    widths: Vec<f64>,
    pinned: u16,
    rows: u32,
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

fn create_workbook(layout: &[SheetLayout]) -> Result<Workbook, XlsxError> {
    let mut book = Workbook::new();
    book.set_zip_compression_level(3);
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

struct StagedLap {
    lap: Value,
    file: Option<PathBuf>,
    warning: Option<String>,
    headers: Vec<String>,
    samples: u32,
    has_delta: bool,
}

impl StagedLap {
    fn stage(
        lap: Value,
        csv: Result<String, String>,
        path: PathBuf,
        comparison: Option<&Reference>,
    ) -> Result<Self, String> {
        let parsed = csv.and_then(|csv| {
            let telemetry = Telemetry::parse(&csv).map_err(str::to_owned)?;
            Ok((csv, telemetry))
        });
        match parsed {
            Ok((csv, telemetry)) => {
                let has_delta = comparison.is_some_and(|reference| {
                    reference.comparable(&lap, &Series::new(&lap, &telemetry))
                });
                let samples =
                    u32::try_from(telemetry.rows.len()).map_err(|error| error.to_string())?;
                fs::write(&path, csv).map_err(|error| error.to_string())?;
                Ok(Self {
                    lap,
                    file: Some(path),
                    warning: None,
                    headers: telemetry.headers,
                    samples,
                    has_delta,
                })
            }
            Err(warning) => Ok(Self {
                lap,
                file: None,
                headers: Vec::new(),
                warning: Some(warning),
                samples: 0,
                has_delta: false,
            }),
        }
    }

    fn read(&self) -> Result<Option<Telemetry>, String> {
        self.file
            .as_ref()
            .map(|path| {
                fs::read_to_string(path)
                    .map_err(|error| error.to_string())
                    .and_then(|csv| Telemetry::parse(&csv).map_err(str::to_owned))
            })
            .transpose()
    }
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum Progress {
    Download { completed: usize, total: usize },
    Prepare,
    Rows { completed: usize, total: usize },
    Pack,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    without_data: usize,
}

async fn stage_lap(
    garage: &Garage,
    api: &ApiSession,
    lap: Value,
    path: PathBuf,
    reference: Option<Arc<Reference>>,
) -> Result<StagedLap, String> {
    let (lap, csv) = download_lap(garage, api, lap).await;
    tauri::async_runtime::spawn_blocking(move || {
        StagedLap::stage(lap, csv, path, reference.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn export_excel(
    app: AppHandle,
    garage: State<'_, Garage>,
    state: State<'_, ExcelExport>,
    path: PathBuf,
    mut laps: Vec<Value>,
    reference: Option<Value>,
    progress: Channel<Progress>,
) -> Result<ExportResult, String> {
    if !path.is_absolute() || !app.fs_scope().is_allowed(&path) {
        return Err("Selecciona el destino del Excel en el diálogo de guardado.".into());
    }
    let _export = state
        .0
        .try_lock()
        .map_err(|_| "Ya hay una exportación activa.")?;
    if laps.is_empty() {
        return Err("Selecciona al menos una vuelta para exportar.".into());
    }

    let api = garage.api_session().await?;
    let workspace = tempfile::tempdir().map_err(|error| error.to_string())?;
    let total = laps.len();
    let mut completed = 0;
    let _ = progress.send(Progress::Download { completed, total });
    let reference_slot = reference
        .as_ref()
        .and_then(|reference| laps.iter().position(|lap| id(lap) == id(reference)));
    let reference_lap = reference_slot.map(|slot| laps.remove(slot)).or(reference);
    let reference = if let Some(lap) = reference_lap {
        let staged = stage_lap(
            &garage,
            &api,
            lap,
            workspace.path().join("reference.csv"),
            None,
        )
        .await?;
        if reference_slot.is_some() {
            completed += 1;
            let _ = progress.send(Progress::Download { completed, total });
        }
        Some(staged)
    } else {
        None
    };
    let (reference, comparison) = tauri::async_runtime::spawn_blocking(move || {
        let Some(reference) = reference else {
            return Ok::<_, String>((None, None));
        };
        let comparison = reference
            .read()?
            .and_then(|data| Series::new(&reference.lap, &data).reference(&reference.lap));
        Ok((Some(reference), comparison.map(Arc::new)))
    })
    .await
    .map_err(|error| error.to_string())??;

    let garage = garage.inner();
    let api = api.as_ref();
    let directory = workspace.path();
    let comparison_input = comparison.clone();
    let mut downloads = stream::iter(laps.into_iter().enumerate().map(move |(slot, lap)| {
        stage_lap(
            garage,
            api,
            lap,
            directory.join(format!("{slot}.csv")),
            comparison_input.clone(),
        )
    }))
    .buffer_unordered(3);
    let mut staged = Vec::new();
    while let Some(item) = downloads.try_next().await? {
        staged.push(item);
        completed += 1;
        let _ = progress.send(Progress::Download { completed, total });
    }
    drop(downloads);

    let _ = progress.send(Progress::Prepare);
    record(&app, "export_workbook");
    let without_data = staged.iter().filter(|lap| lap.warning.is_some()).count()
        + usize::from(
            reference_slot.is_some() && reference.as_ref().is_some_and(|lap| lap.warning.is_some()),
        );
    let use_reference = staged.iter().any(|lap| lap.has_delta);
    let reference_id = comparison
        .as_ref()
        .filter(|_| use_reference)
        .map(|reference| reference.id().to_owned());
    if let Some(reference) = reference.filter(|_| use_reference || reference_slot.is_some()) {
        staged.push(reference);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _workspace = workspace;
        let result = write_export(
            &path,
            staged,
            reference_id.as_deref(),
            reference_slot.is_some(),
            comparison.as_deref(),
            |event| {
                match &event {
                    Progress::Rows {
                        completed: 0,
                        total,
                    } => record(&app, &format!("export_rows_started row_count={total}")),
                    Progress::Pack => {
                        record(&app, "export_pack_started");
                        record(&app, "excel_write_started");
                    }

                    _ => {}
                }
                let _ = progress.send(event);
            },
        );
        record(
            &app,
            if result.is_ok() {
                "excel_write_finished"
            } else {
                "excel_export_failed"
            },
        );
        result
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(ExportResult { without_data })
}

fn text(value: impl Into<String>) -> Option<Cell> {
    Some(Cell::Text(value.into()))
}

fn excel_time(value: &Value) -> Option<Cell> {
    let date = chrono::DateTime::parse_from_rfc3339(value.as_str()?).ok()?;
    Some(Cell::Number(
        date.timestamp_millis() as f64 / 86_400_000.0 + 25_569.0,
    ))
}

fn lap_time(value: &Value) -> Option<Cell> {
    let seconds = value.as_f64().filter(|seconds| *seconds != 0.0)?;
    if seconds < 0.0 {
        return text("—");
    }
    let ms = (seconds * 1000.0).round() as u64;
    text(format!(
        "{}:{:02}.{:03}",
        ms / 60000,
        (ms / 1000) % 60,
        ms % 1000
    ))
}

fn driver_name(lap: &Value) -> String {
    let driver = &lap["driver"];
    let parts: Vec<_> = ["firstName", "lastName"]
        .into_iter()
        .filter_map(|key| driver[key].as_str())
        .filter(|name| !name.is_empty())
        .collect();
    if parts.is_empty() {
        driver["nickName"]
            .as_str()
            .filter(|name| !name.is_empty())
            .unwrap_or("Piloto sin nombre")
            .to_owned()
    } else {
        parts.join(" ")
    }
}

fn session_name(lap: &Value) -> &'static str {
    match lap["sessionType"].as_u64() {
        Some(1) => "Práctica",
        Some(2) => "Clasificación",
        Some(3) => "Carrera",
        _ => match lap["eventType"].as_u64() {
            Some(3) => "Prueba privada",
            Some(4) => "Contrarreloj",
            Some(5) => "Ataque al tiempo",
            _ => "Sesión",
        },
    }
}

const SUMMARY_START: [&str; 21] = [
    "ID de vuelta",
    "Piloto",
    "Circuito",
    "Trazado",
    "Coche",
    "Inicio (UTC)",
    "ID de evento",
    "Sesión",
    "Tipo de sesión",
    "Tanda",
    "Número de vuelta",
    "Tiempo (s)",
    "Tiempo de vuelta",
    "Nivel de combustible",
    "Combustible usado",
    "Combustible añadido",
    "Compuesto (código Garage61)",
    "Muestras",
    "Base de tiempo",
    "ID de referencia del delta",
    "Estado de la telemetría",
];
const SUMMARY_END: [&str; 5] = [
    "Rol de vuelta",
    "Plataforma",
    "ID de trazado",
    "Unidad velocidad gráfica",
    "Unidad volante gráfica",
];

fn summary_row(
    item: &StagedLap,
    telemetry: Option<&Telemetry>,
    series: Option<&Series<'_>>,
    sectors: usize,
    wear: &[&str],
    reference_id: Option<&str>,
    reference_selected: bool,
) -> Vec<Option<Cell>> {
    let lap = &item.lap;
    let role = if reference_id == Some(id(lap)) {
        if reference_selected {
            "Seleccionada y referencia del delta"
        } else {
            "Referencia del delta"
        }
    } else {
        "Seleccionada"
    };
    let mut row = vec![
        text(id(lap)),
        text(driver_name(lap)),
        cell(&lap["track"]["name"]),
        cell(&lap["track"]["variant"]),
        cell(&lap["car"]["name"]),
        excel_time(&lap["startTime"]),
        cell(&lap["event"]),
        cell(&lap["session"]),
        text(session_name(lap)),
        cell(&lap["run"]),
        cell(&lap["lapNumber"]),
        cell(&lap["lapTime"]),
        lap_time(&lap["lapTime"]),
        cell(&lap["fuelLevel"]),
        cell(&lap["fuelUsed"]),
        cell(&lap["fuelAdded"]),
        cell(&lap["tireCompound"]),
        Some(Cell::Number(f64::from(item.samples))),
        series.and_then(Series::time_source).and_then(text),
        reference_id.filter(|_| item.has_delta).and_then(text),
        text(item.warning.as_deref().unwrap_or(if telemetry.is_some() {
            "Disponible"
        } else {
            "Sin muestras"
        })),
    ];
    row.extend(
        schema::FLAGS
            .iter()
            .chain(schema::CONTEXT)
            .map(|(key, _)| cell(&lap[key])),
    );
    for sector in 0..sectors {
        row.extend([
            cell(&lap["sectors"][sector]["sectorTime"]),
            cell(&lap["sectors"][sector]["incomplete"]),
        ]);
    }
    for wheel in WHEELS {
        let readings = telemetry.map(|data| data.tires(wheel));
        row.extend([
            readings
                .as_ref()
                .and_then(|value| value.first_pressure)
                .map(Cell::Number),
            readings
                .as_ref()
                .and_then(|value| value.pressure)
                .map(Cell::Number),
        ]);
        row.extend(
            readings
                .map_or([None; 3], |value| value.temperatures)
                .map(|value| value.map(Cell::Number)),
        );
    }
    row.extend(wear.iter().map(|key| {
        let data = telemetry?;
        let column = *data.columns.get(*key)?;
        data.rows
            .iter()
            .rev()
            .find_map(|sample| sample[column].clone())
    }));
    row.extend([
        text(role),
        cell(&lap["car"]["platform"]),
        cell(&lap["track"]["id"]),
        text(if iracing(lap) { "km/h" } else { "Origen CSV" }),
        text(if iracing(lap) { "°" } else { "Origen CSV" }),
    ]);
    row
}

fn write_row<'a>(
    sheet: &mut Worksheet,
    row: u32,
    cells: impl IntoIterator<Item = Option<&'a Cell>>,
) -> Result<(), XlsxError> {
    for (index, value) in cells.into_iter().enumerate() {
        let column = index as u16;
        match value {
            Some(Cell::Text(value)) => sheet.write_string(row, column, value)?,
            Some(Cell::Number(value)) => sheet.write_number(row, column, *value)?,
            Some(Cell::Boolean(value)) => sheet.write_boolean(row, column, *value)?,
            None => continue,
        };
    }
    Ok(())
}

fn write_export(
    path: &Path,
    mut laps: Vec<StagedLap>,
    reference_id: Option<&str>,
    reference_selected: bool,
    comparison: Option<&Reference>,
    report: impl Fn(Progress),
) -> Result<(), String> {
    laps.sort_by(|a, b| id(&a.lap).cmp(id(&b.lap)));
    let samples: u64 = laps.iter().map(|lap| u64::from(lap.samples)).sum();
    if samples > 1_048_575 || laps.len() > 1_048_575 {
        return Err("Excel admite 1 048 575 filas de datos por hoja. Exporta un grupo más pequeño de vueltas.".into());
    }
    let sectors = laps
        .iter()
        .filter_map(|item| item.lap["sectors"].as_array().map(Vec::len))
        .max()
        .unwrap_or(0);
    let mut seen = HashSet::new();
    let channels: Vec<_> = laps
        .iter()
        .flat_map(|lap| &lap.headers)
        .filter_map(|name| {
            let key = name.to_lowercase();
            seen.insert(key.clone()).then_some((key, name.as_str()))
        })
        .collect();
    let wear: Vec<_> = channels
        .iter()
        .filter(|(key, _)| wear_channel(key))
        .map(|(key, _)| key.as_str())
        .collect();
    let mut summary: Vec<_> = SUMMARY_START.map(str::to_owned).into();
    summary.extend(
        schema::FLAGS
            .iter()
            .chain(schema::CONTEXT)
            .map(|(_, name)| (*name).to_owned()),
    );
    for sector in 1..=sectors {
        summary.extend([
            format!("Sector {sector} (s)"),
            format!("Sector {sector} incompleto"),
        ]);
    }
    for wheel in ["Del. izq.", "Del. der.", "Tras. izq.", "Tras. der."] {
        summary.extend([
            format!("{wheel} · presión inicial"),
            format!("{wheel} · presión final"),
        ]);
        summary.extend((0..3).map(|zone| format!("{wheel} · temp. final zona {zone}")));
    }
    summary.extend(
        channels
            .iter()
            .filter(|(key, _)| wear_channel(key))
            .map(|(_, name)| format!("{name} · última lectura")),
    );
    summary.extend(SUMMARY_END.map(str::to_owned));
    let mut sample_labels: Vec<_> = [
        "ID de vuelta",
        "Muestra",
        "Tiempo en vuelta (s)",
        "Progreso normalizado",
        "Delta (s)",
    ]
    .map(str::to_owned)
    .into();
    sample_labels.extend(
        schema::CHART
            .iter()
            .map(|(label, _, _)| (*label).to_owned()),
    );
    sample_labels.extend(channels.iter().map(|(_, name)| format!("CSV.{name}")));
    let mut dictionary = schema::DICTIONARY.to_vec();
    dictionary.extend(
        schema::CHART
            .iter()
            .map(|&(label, unit, info)| ("Telemetría", label, unit, info)),
    );
    dictionary.extend_from_slice(schema::CSV_DICTIONARY);

    if summary.len() > 16_384 || sample_labels.len() > 16_384 {
        return Err("Las hojas exceden el límite de columnas de Excel.".into());
    }
    let layout = [
        SheetLayout {
            labels: summary,
            widths: vec![
                32., 25., 32., 24., 31., 23., 32., 12., 22., 10., 16., 14., 19., 21., 22., 22.,
                32., 12., 45., 34., 66.,
            ],
            pinned: 2,
            rows: laps.len() as u32,
        },
        SheetLayout {
            labels: sample_labels,
            widths: vec![32., 12., 23., 24., 16.],
            pinned: 2,
            rows: samples as u32,
        },
        SheetLayout {
            labels: ["Hoja", "Campo", "Unidad", "Interpretación"]
                .map(str::to_owned)
                .into(),
            widths: vec![18., 34., 34., 88.],
            pinned: 0,
            rows: dictionary.len() as u32,
        },
    ];
    let mut book = create_workbook(&layout).map_err(|error| error.to_string())?;
    let sheet = book
        .worksheet_from_index(2)
        .map_err(|error| error.to_string())?;
    for (index, &(a, b, c, d)) in dictionary.iter().enumerate() {
        let line = index as u32 + 1;
        let values = [a, b, c, d].map(|value| Cell::Text(value.to_owned()));
        sheet
            .set_row_height(line, 46)
            .map_err(|error| error.to_string())?;
        write_row(sheet, line, values.iter().map(Some)).map_err(|error| error.to_string())?;
    }
    let total = laps.len() + samples as usize;
    let mut sample_line = 0;
    let mut last_update = 0;
    let interval = total.div_ceil(100);
    report(Progress::Rows {
        completed: 0,
        total,
    });
    for (index, item) in laps.iter().enumerate() {
        let summary_line = index + 1;
        let telemetry = item.read()?;
        let series = telemetry
            .as_ref()
            .map(|telemetry| Series::new(&item.lap, telemetry));
        let row = summary_row(
            item,
            telemetry.as_ref(),
            series.as_ref(),
            sectors,
            &wear,
            reference_id,
            reference_selected,
        );
        let sheet = book
            .worksheet_from_index(0)
            .map_err(|error| error.to_string())?;
        write_row(sheet, summary_line as u32, row.iter().map(Option::as_ref))
            .map_err(|error| error.to_string())?;
        if let (Some(data), Some(series)) = (&telemetry, &series) {
            let sheet = book
                .worksheet_from_index(1)
                .map_err(|error| error.to_string())?;
            let indices: Vec<_> = channels
                .iter()
                .map(|(key, _)| data.columns.get(key).copied())
                .collect();
            let reference = comparison.filter(|_| item.has_delta);
            let lap_id = Cell::Text(id(&item.lap).to_owned());
            for (sample_index, sample) in data.rows.iter().enumerate() {
                let point = series.point(sample_index, reference);
                let values = [
                    Some((sample_index + 1) as f64),
                    series.elapsed(sample_index),
                    point.as_ref().map(|point| point.progress_fraction),
                    point.as_ref().and_then(|point| point.delta),
                    point.as_ref().map(|point| point.progress),
                    point.as_ref().and_then(|point| point.speed),
                    point.as_ref().and_then(|point| point.throttle),
                    point.as_ref().and_then(|point| point.brake),
                    point.as_ref().and_then(|point| point.gear),
                    point.as_ref().and_then(|point| point.steer),
                    point.as_ref().and_then(|point| point.rpm),
                ]
                .map(|value| value.map(Cell::Number));
                sample_line += 1;
                let cells = std::iter::once(Some(&lap_id))
                    .chain(values.iter().map(Option::as_ref))
                    .chain(
                        indices
                            .iter()
                            .map(|column| column.and_then(|column| sample[column].as_ref())),
                    );
                write_row(sheet, sample_line as u32, cells).map_err(|error| error.to_string())?;
                let completed = sample_line + summary_line;
                if completed - last_update >= interval {
                    report(Progress::Rows { completed, total });
                    last_update = completed;
                }
            }
        }
    }
    if last_update != total {
        report(Progress::Rows {
            completed: total,
            total,
        });
    }
    report(Progress::Pack);
    write_atomically(path, |file| {
        book.save_to_writer(file).map_err(io::Error::other)
    })
    .map_err(|error| {
        format!(
            "No se pudo guardar el Excel. Si está abierto, ciérralo y vuelve a intentar. {error}"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, BufReader, Read, Write};

    fn lap(id: &str, time: f64) -> Value {
        json!({
            "id": id, "lapTime": time, "fuelUsed": 0, "clean": true, "tireCompound": 2,
            "startTime": "2026-12-29T10:00:00Z", "track": { "id": 2, "name": "Prueba" },
            "car": { "id": 1, "platform": "iracing" },
            "sectors": [{ "sectorTime": 1.23, "incomplete": false }],
        })
    }

    fn csv(duration: usize) -> String {
        let last = duration * 60;
        let mut csv = String::from("LapDistPct,Throttle,Brake,Gear,RPM,Speed,SteeringWheelAngle,RFpressure,LFtireTemp[0],LFwear,Label\n");
        for index in 0..=last {
            let progress = index as f64 / last as f64;
            let gear = if index == 90 { 0 } else { 3 };
            csv.push_str(&format!(
                "{progress},1.1,-0.1,{gear},5200,25,{},141.5,95.3,99,\"=literal, con coma\"\n",
                std::f64::consts::FRAC_PI_2
            ));
        }
        csv
    }

    fn xml(book: &mut zip::ZipArchive<File>, name: &str) -> String {
        let mut text = String::new();
        book.by_name(name)
            .unwrap()
            .read_to_string(&mut text)
            .unwrap();
        text
    }

    #[test]
    fn native_book_preserves_types_reference_delta_and_telemetry() {
        let folder = tempfile::tempdir().unwrap();
        let reference = lap("reference", 2.0);
        let reference_csv = csv(2);
        let telemetry = Telemetry::parse(&reference_csv).unwrap();
        let comparison = Series::new(&reference, &telemetry)
            .reference(&reference)
            .unwrap();
        let target = StagedLap::stage(
            lap("target", 3.0),
            Ok(csv(3)),
            folder.path().join("target"),
            Some(&comparison),
        )
        .unwrap();
        let reference = StagedLap::stage(
            reference,
            Ok(reference_csv),
            folder.path().join("ref"),
            None,
        )
        .unwrap();
        let locked = StagedLap::stage(
            json!({"id":"locked"}),
            Err("Garage61 restringe el acceso (403).".into()),
            folder.path().join("locked"),
            None,
        )
        .unwrap();
        let path = folder.path().join("parity.xlsx");
        let progress = std::cell::RefCell::new(Vec::new());
        write_export(
            &path,
            vec![target, locked, reference],
            Some("reference"),
            false,
            Some(&comparison),
            |event| {
                if let Progress::Rows { completed, total } = event {
                    progress.borrow_mut().push((completed, total));
                }
            },
        )
        .unwrap();
        let progress = progress.into_inner();
        assert_eq!(progress[0], (0, 305));
        assert_eq!(progress.last(), Some(&(305, 305)));
        assert!(progress.windows(2).all(|pair| pair[0].0 < pair[1].0));

        let mut book = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
        let summary = xml(&mut book, "xl/worksheets/sheet1.xml");
        let samples = xml(&mut book, "xl/worksheets/sheet2.xml");
        let shared = xml(&mut book, "xl/sharedStrings.xml");
        let workbook = xml(&mut book, "xl/workbook.xml");
        for name in ["Resumen", "Telemetría", "Diccionario"] {
            assert!(workbook.contains(name));
        }
        assert!(summary.contains("<c r=\"O4\" s=") && summary.contains("><v>0</v></c>"));
        assert!(shared.contains("Garage61 restringe el acceso (403)."));
        assert!(shared.contains("Referencia del delta"));
        assert!(shared.contains("LFwear · última lectura"));
        assert!(samples.contains("autoFilter ref=\"A1:W303\""));
        assert!(samples.contains("<c r=\"E213\" s=") && samples.contains("><v>0.5</v></c>"));
        assert!(samples.contains("=literal, con coma") && !samples.contains("<f>"));
        assert!(samples.contains("<c r=\"G213\"><v>90</v></c>"));
        assert!(!samples.contains("r=\"J213\""));
        assert!(samples.contains("<c r=\"P213\"><v>0</v></c>"));
    }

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
    }

    #[test]
    #[ignore = "large export regression"]
    fn exports_125_laps_using_the_native_pipeline() {
        let folder = tempfile::tempdir().unwrap();
        let samples = 595_290;
        let laps: Vec<_> = (0..125)
            .map(|index| {
                let mut csv =
                    String::from("LapDistPct,SessionTime,Throttle,Brake,Gear,Speed,RPM\n");
                let count = samples / 125 + usize::from(index < samples % 125);
                for row in 0..count {
                    csv.push_str(&format!(
                        "{},{},0.7,0.1,3,33,5200\n",
                        row as f64 / (count - 1) as f64,
                        row as f64 / 60.0
                    ));
                }
                StagedLap::stage(
                    lap(&format!("lap-{index:03}"), 80.0),
                    Ok(csv),
                    folder.path().join(index.to_string()),
                    None,
                )
                .unwrap()
            })
            .collect();
        let path = folder.path().join("125-vueltas.xlsx");
        write_export(&path, laps, None, false, None, |_| {}).unwrap();
        let mut book = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
        let sheet = book.by_name("xl/worksheets/sheet2.xml").unwrap();
        let mut reader = BufReader::new(sheet);
        let mut tag = Vec::new();
        let mut rows = 0;
        while reader.read_until(b'>', &mut tag).unwrap() > 0 {
            rows += usize::from(tag.starts_with(b"<row "));
            tag.clear();
        }
        assert_eq!(rows, samples + 1);
    }
}
