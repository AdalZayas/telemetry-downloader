use crate::{auth::Garage, garage_api::ApiSession, Endpoint};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use tauri::State;

pub const WHEELS: [&str; 4] = ["LF", "RF", "LR", "RR"];
pub const RESTRICTED: &str = "Garage61 marca esta vuelta como no compartida o sin telemetría.";
const MALFORMED_CSV: &str = "Garage61 no devolvió muestras de telemetría en un CSV válido.";
const INVALID_COLUMNS: &str = "El CSV de Garage61 tiene una estructura de columnas inválida.";

#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Text(String),
    Number(f64),
    Boolean(bool),
}

impl Cell {
    pub fn number(&self) -> Option<f64> {
        match self {
            Self::Number(value) => Some(*value),
            _ => None,
        }
    }
}

pub fn cell(value: &Value) -> Option<Cell> {
    match value {
        Value::String(value) => Some(Cell::Text(value.clone())),
        Value::Number(value) => value.as_f64().map(Cell::Number),
        Value::Bool(value) => Some(Cell::Boolean(*value)),
        _ => None,
    }
}

pub fn id(lap: &Value) -> &str {
    lap["id"].as_str().unwrap_or_default()
}

pub fn iracing(lap: &Value) -> bool {
    lap["car"]["platform"] == "iracing"
}

fn interrupted(lap: &Value) -> bool {
    ["incomplete", "discontinuity", "missing"]
        .iter()
        .any(|key| lap[key] == true)
}

pub fn wear_channel(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.contains("wear") || name.contains("tread")
}

fn valid_quotes(csv: &str, delimiter: u8) -> bool {
    let ends_field = |byte| byte == delimiter || matches!(byte, b'\r' | b'\n');
    let mut bytes = csv.bytes().peekable();
    let mut field_start = true;
    while let Some(byte) = bytes.next() {
        if field_start && byte == b'"' {
            loop {
                match bytes.next() {
                    Some(b'"') if bytes.next_if_eq(&b'"').is_some() => {}
                    Some(b'"') => break,
                    Some(_) => {}
                    None => return false,
                }
            }
            while bytes
                .next_if(|byte| !ends_field(*byte) && matches!(byte, b' ' | b'\t'))
                .is_some()
            {}
            if bytes.peek().is_some_and(|byte| !ends_field(*byte)) {
                return false;
            }
        }
        field_start = ends_field(byte);
    }
    true
}

pub struct Telemetry {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<Option<Cell>>>,
    pub columns: HashMap<String, usize>,
}

impl Telemetry {
    pub fn parse(csv: &str) -> Result<Self, &'static str> {
        let csv = csv.trim_start_matches('\u{feff}');
        let reader = |delimiter| {
            csv::ReaderBuilder::new()
                .has_headers(false)
                .flexible(true)
                .delimiter(delimiter)
                .from_reader(csv.as_bytes())
        };
        let delimiter = [b',', b'\t', b'|', b';', 0x1e, 0x1f]
            .into_iter()
            .find(|delimiter| {
                let mut probe = reader(*delimiter);
                let mut records = probe
                    .records()
                    .filter_map(Result::ok)
                    .filter(|record| record.iter().any(|field| !field.trim().is_empty()));
                let width = records.next().map_or(0, |record| record.len());
                width > 1 && records.take(9).all(|record| record.len() == width)
            })
            .unwrap_or(b',');
        if csv.as_bytes().contains(&b'"') && !valid_quotes(csv, delimiter) {
            return Err(MALFORMED_CSV);
        }
        let mut reader = reader(delimiter);
        let mut records = reader.records();
        let headers: Vec<String> = loop {
            let record = records
                .next()
                .ok_or(MALFORMED_CSV)?
                .map_err(|_| MALFORMED_CSV)?;
            if record.iter().any(|field| !field.trim().is_empty()) {
                break record.iter().map(|field| field.trim().to_owned()).collect();
            }
        };
        let columns: HashMap<_, _> = headers
            .iter()
            .enumerate()
            .map(|(index, name)| (name.to_lowercase(), index))
            .collect();
        if headers.iter().any(String::is_empty) || columns.len() != headers.len() {
            return Err(INVALID_COLUMNS);
        }
        let mut rows = Vec::new();
        for record in records {
            let record = record.map_err(|_| MALFORMED_CSV)?;
            if record.iter().all(|value| value.trim().is_empty()) {
                continue;
            }
            if record.len() != headers.len() {
                return Err(INVALID_COLUMNS);
            }
            rows.push(
                record
                    .iter()
                    .map(|value| {
                        let trimmed = value.trim();
                        if trimmed.is_empty() {
                            None
                        } else if let Some(number) = trimmed
                            .parse::<f64>()
                            .ok()
                            .filter(|value| value.is_finite())
                        {
                            Some(Cell::Number(number))
                        } else {
                            Some(Cell::Text(value.to_owned()))
                        }
                    })
                    .collect(),
            );
        }
        if rows.is_empty() {
            return Err(MALFORMED_CSV);
        }
        Ok(Self {
            headers,
            rows,
            columns,
        })
    }

    fn numbers(&self, column: Option<usize>) -> impl DoubleEndedIterator<Item = f64> + '_ {
        self.rows.iter().filter_map(move |row| number(row, column))
    }

    pub fn tires(&self, wheel: &str) -> TireReadings {
        let pressure = self
            .columns
            .get(&format!("{}pressure", wheel.to_ascii_lowercase()))
            .copied();
        let temperatures = std::array::from_fn(|zone| {
            let column = self
                .columns
                .get(&format!("{}tiretemp[{zone}]", wheel.to_ascii_lowercase()))
                .copied();
            self.numbers(column).next_back()
        });
        let wear = self
            .headers
            .iter()
            .enumerate()
            .filter(|(_, name)| name.to_ascii_uppercase().starts_with(wheel) && wear_channel(name))
            .map(|(column, name)| Wear {
                name: name.clone(),
                value: self.numbers(Some(column)).next_back(),
            })
            .collect();
        TireReadings {
            first_pressure: self.numbers(pressure).next(),
            pressure: self.numbers(pressure).next_back(),
            temperatures,
            wear,
        }
    }
}

fn number(row: &[Option<Cell>], column: Option<usize>) -> Option<f64> {
    row[column?].as_ref()?.number()
}

#[derive(Serialize)]
struct Wear {
    name: String,
    value: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TireReadings {
    pub first_pressure: Option<f64>,
    pub pressure: Option<f64>,
    pub temperatures: [Option<f64>; 3],
    wear: Vec<Wear>,
}

#[derive(Serialize, Deserialize)]
pub struct Reference {
    id: String,
    track: Value,
    anchors: Vec<(f64, f64)>,
}

impl Reference {
    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn comparable(&self, lap: &Value, series: &Series<'_>) -> bool {
        self.id != id(lap)
            && !self.track.is_null()
            && self.track == lap["track"]["id"]
            && series.timeline.is_some()
            && !interrupted(lap)
    }

    fn delta(&self, position: f64, elapsed: f64) -> Option<f64> {
        let (first, _) = *self.anchors.first()?;
        let (last, _) = *self.anchors.last()?;
        if position < first || position > last {
            return None;
        }
        let high = self
            .anchors
            .partition_point(|&(progress, _)| progress < position);
        let &(end, end_time) = self.anchors.get(high)?;
        if end == position {
            return Some(elapsed - end_time);
        }
        let &(start, start_time) = self.anchors.get(high.checked_sub(1)?)?;
        let gap = end - start;
        if gap <= 0.0 || gap > 0.02 {
            return None;
        }
        Some(elapsed - (start_time + ((position - start) / gap) * (end_time - start_time)))
    }
}

struct Timeline {
    source: &'static str,
    times: Vec<f64>,
}

pub struct Series<'a> {
    telemetry: &'a Telemetry,
    positions: Vec<Option<f64>>,
    timeline: Option<Timeline>,
    channels: [Option<usize>; 6],
    iracing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub progress_fraction: f64,
    pub progress: f64,
    pub elapsed: Option<f64>,
    pub throttle: Option<f64>,
    pub brake: Option<f64>,
    pub gear: Option<f64>,
    pub steer: Option<f64>,
    pub speed: Option<f64>,
    pub rpm: Option<f64>,
    pub delta: Option<f64>,
}

impl<'a> Series<'a> {
    pub fn new(lap: &Value, telemetry: &'a Telemetry) -> Self {
        let progress = telemetry.columns.get("lapdistpct").copied();
        let mut positions: Vec<_> = telemetry
            .rows
            .iter()
            .map(|row| number(row, progress).filter(|value| (0.0..=1.0).contains(value)))
            .collect();
        // Garage61 may include the line-crossing sample from the next lap at the end of the CSV.
        if let Some(crossing) = positions.windows(2).rposition(|part| {
            part[0].is_some_and(|value| value >= 0.99) && part[1].is_some_and(|value| value <= 0.01)
        }) {
            if crossing >= (positions.len() - 1) * 98 / 100 {
                for position in &mut positions[crossing + 1..] {
                    if position.is_some_and(|value| value <= 0.01) {
                        *position = Some(1.0);
                    }
                }
            }
        }
        let timeline = Self::timeline(lap, telemetry, &positions);
        let channels = [
            "throttle",
            "brake",
            "gear",
            "steeringwheelangle",
            "speed",
            "rpm",
        ]
        .map(|name| telemetry.columns.get(name).copied());
        Self {
            telemetry,
            positions,
            timeline,
            channels,
            iracing: iracing(lap),
        }
    }

    fn timeline(lap: &Value, telemetry: &Telemetry, positions: &[Option<f64>]) -> Option<Timeline> {
        if positions.len() < 2 {
            return None;
        }
        for source in ["SessionTime", "LapTime", "Time"] {
            if let Some(column) = telemetry.columns.get(&source.to_ascii_lowercase()).copied() {
                if let Some(mut times) = telemetry
                    .rows
                    .iter()
                    .map(|row| number(row, Some(column)))
                    .collect::<Option<Vec<_>>>()
                {
                    if times[0] < *times.last()? && times.windows(2).all(|pair| pair[0] <= pair[1])
                    {
                        let start = times[0];
                        for time in &mut times {
                            *time -= start;
                        }
                        return Some(Timeline { source, times });
                    }
                }
            }
        }
        let duration = lap["lapTime"].as_f64().filter(|duration| *duration > 0.0)?;
        let last = positions.len() - 1;
        // shortcut: infer cadence only for complete iRacing laps close to 60 Hz.
        if !iracing(lap)
            || interrupted(lap)
            || (last as f64 / duration - 60.0).abs() > 0.1
            || positions[0]? > 0.01
            || positions[last]? < 0.99
        {
            return None;
        }
        let times = (0..=last)
            .map(|index| index as f64 / last as f64 * duration)
            .collect();
        Some(Timeline {
            source: "Estimado a partir de las muestras (~60 Hz)",
            times,
        })
    }

    pub fn time_source(&self) -> Option<&'static str> {
        self.timeline.as_ref().map(|time| time.source)
    }

    pub fn elapsed(&self, index: usize) -> Option<f64> {
        self.timeline.as_ref()?.times.get(index).copied()
    }

    pub fn reference(&self, lap: &Value) -> Option<Reference> {
        if lap["track"]["id"].is_null() || interrupted(lap) {
            return None;
        }
        let times = &self.timeline.as_ref()?.times;
        let mut anchors = Vec::new();
        for (position, time) in self.positions.iter().zip(times) {
            if let Some(position) = position {
                if anchors.last().is_none_or(|&(last, _)| *position > last) {
                    anchors.push((*position, *time));
                }
            }
        }
        if anchors.len() < 2 || anchors.first()?.0 > 0.01 || anchors.last()?.0 < 0.99 {
            return None;
        }
        Some(Reference {
            id: id(lap).to_owned(),
            track: lap["track"]["id"].clone(),
            anchors,
        })
    }

    pub fn point(&self, index: usize, reference: Option<&Reference>) -> Option<Point> {
        let progress = self.positions[index]?;
        let row = &self.telemetry.rows[index];
        let [throttle, brake, gear, steer, speed, rpm] =
            self.channels.map(|column| number(row, column));
        let elapsed = self.elapsed(index);
        Some(Point {
            progress_fraction: progress,
            progress: progress * 100.0,
            elapsed,
            throttle: throttle.map(|value| value.clamp(0.0, 1.0) * 100.0),
            brake: brake.map(|value| value.clamp(0.0, 1.0) * 100.0),
            gear: gear.filter(|value| *value != 0.0),
            steer: steer.map(|value| {
                if self.iracing {
                    value * (180.0 / std::f64::consts::PI)
                } else {
                    value
                }
            }),
            speed: speed.map(|value| if self.iracing { value * 3.6 } else { value }),
            rpm,
            delta: reference.and_then(|reference| reference.delta(progress, elapsed?)),
        })
    }
}

pub async fn download_lap(
    garage: &Garage,
    api: &ApiSession,
    lap: Value,
) -> (Value, Result<String, String>) {
    let lap_id = id(&lap).to_owned();
    let detail = api.get(garage, Endpoint::Lap { id: lap_id.clone() });
    let csv = async {
        if lap["canViewTelemetry"] == false {
            Err(RESTRICTED.to_owned())
        } else {
            api.get(garage, Endpoint::Telemetry { id: lap_id }).await
        }
    };
    let (detail, csv) = tokio::join!(detail, csv);
    let detail = detail
        .ok()
        .and_then(|body| serde_json::from_str::<Value>(&body).ok())
        .filter(|detail| id(detail) == id(&lap))
        .unwrap_or(lap);
    (detail, csv)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    lap: Value,
    warning: Option<String>,
    points: Vec<Point>,
    tires: Option<[TireReadings; 4]>,
    has_wear: bool,
    has_delta: bool,
    reference: Option<Reference>,
}

#[tauri::command]
pub async fn preview_lap(
    garage: State<'_, Garage>,
    lap: Value,
    reference: Option<Reference>,
) -> Result<Preview, String> {
    let api = garage.api_session().await?;
    let (lap, csv) = download_lap(&garage, &api, lap).await;
    tauri::async_runtime::spawn_blocking(move || {
        match csv.and_then(|csv| Telemetry::parse(&csv).map_err(str::to_owned)) {
            Ok(telemetry) => {
                let series = Series::new(&lap, &telemetry);
                let comparison = reference
                    .as_ref()
                    .filter(|reference| reference.comparable(&lap, &series));
                let last = telemetry.rows.len() - 1;
                let step = telemetry.rows.len().div_ceil(16_000);
                let points = (0..last)
                    .step_by(step)
                    .chain(std::iter::once(last))
                    .filter_map(|index| series.point(index, comparison))
                    .collect();
                Preview {
                    reference: series.reference(&lap),
                    points,
                    tires: Some(WHEELS.map(|wheel| telemetry.tires(wheel))),
                    has_wear: telemetry.headers.iter().any(|name| wear_channel(name)),
                    has_delta: comparison.is_some(),
                    lap,
                    warning: None,
                }
            }
            Err(warning) => Preview {
                lap,
                warning: Some(warning),
                points: Vec::new(),
                tires: None,
                has_wear: false,
                has_delta: false,
                reference: None,
            },
        }
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_original_values_and_rejects_invalid_columns() {
        let data = Telemetry::parse("\u{feff}LapDistPct;Label;RFpressure\r\n0;\"=literal; con coma\";141.5\r\n1;\"otra\nlínea\";143\r\n").unwrap();
        assert_eq!(data.rows[0][0], Some(Cell::Number(0.0)));
        assert_eq!(
            data.rows[0][1],
            Some(Cell::Text("=literal; con coma".into()))
        );
        assert_eq!(data.rows[1][1], Some(Cell::Text("otra\nlínea".into())));
        assert_eq!(data.tires("RF").first_pressure, Some(141.5));
        assert_eq!(data.tires("RF").pressure, Some(143.0));
        assert!(Telemetry::parse("A,B\n1,2,3\n").is_err());
        assert!(Telemetry::parse("A,a\n1,2\n").is_err());
        assert!(Telemetry::parse("A,B\n1,\"cierre faltante\n").is_err());
        let escaped = Telemetry::parse("A,B\n1,\"a\"\"b\"\n").unwrap();
        assert_eq!(escaped.rows[0][1], Some(Cell::Text("a\"b".into())));
    }

    #[test]
    fn preserves_time_selection_crossing_and_invalid_progress() {
        let telemetry =
            Telemetry::parse("SessionTime,LapTime,LapDistPct\n150,0,0\n150,0.5,-0.2\n151,1,1")
                .unwrap();
        let lap = json!({"id":"lap","track":{"id":2}});
        let series = Series::new(&lap, &telemetry);
        assert_eq!(series.time_source(), Some("SessionTime"));
        assert_eq!(series.elapsed(2), Some(1.0));
        assert!(series.point(1, None).is_none());

        let mut csv = String::from("LapDistPct\n");
        for index in 0..120 {
            csv.push_str(&format!("{}\n", index as f64 / 120.0));
        }
        csv.push_str("0.00001\n");
        let telemetry = Telemetry::parse(&csv).unwrap();
        let lap = json!({"id":"lap","lapTime":2.0,"car":{"platform":"iracing"},"track":{"id":2}});
        let series = Series::new(&lap, &telemetry);
        assert_eq!(series.point(120, None).unwrap().progress, 100.0);
        assert_eq!(series.elapsed(120), Some(2.0));
    }
}
