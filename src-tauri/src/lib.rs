mod auth;
mod diagnostics;
mod excel;
mod update;

use auth::Garage;
use serde::Deserialize;
use tauri::{Manager, State};
use url::Url;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Endpoint {
    Me,
    Cars,
    Tracks,
    Teams,
    Laps {
        track: u32,
        car: Option<u32>,
        team: Option<String>,
        after: Option<String>,
        driver: Option<String>,
        event: Option<String>,
        grouped: Option<bool>,
        offset: u32,
    },
    Events {
        track: u32,
        car: Option<u32>,
        after: Option<String>,
        driver: String,
        offset: u32,
    },
    Event {
        id: String,
    },
    Lap {
        id: String,
    },
    Telemetry {
        id: String,
    },
}

impl Endpoint {
    fn url(&self) -> Result<Url, String> {
        let mut url = Url::parse("https://garage61.net/api/v1/").expect("API URL");
        let add_id = |url: &mut Url, kind: &str, id: &str, csv: bool| -> Result<(), String> {
            if id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
            {
                return Err("El ID de Garage61 no es válido.".into());
            }
            let mut path = url.path_segments_mut().expect("hierarchical API URL");
            path.pop_if_empty().push(kind).push(id);
            if csv {
                path.push("csv");
            }
            Ok(())
        };
        match self {
            Self::Me => url.set_path("/api/v1/me"),
            Self::Cars => url.set_path("/api/v1/cars"),
            Self::Tracks => url.set_path("/api/v1/tracks"),
            Self::Teams => url.set_path("/api/v1/teams"),
            Self::Laps {
                track,
                car,
                team,
                after,
                driver,
                event,
                grouped,
                offset,
            } => {
                url.set_path("/api/v1/laps");
                let mut query = url.query_pairs_mut();
                query
                    .append_pair("tracks", &track.to_string())
                    .append_pair(
                        "group",
                        if *grouped == Some(true) {
                            "driver"
                        } else {
                            "none"
                        },
                    )
                    .append_pair("unclean", "true")
                    .append_pair("lapTypes", "1,2,3,4")
                    .append_pair("limit", "100")
                    .append_pair("offset", &offset.to_string());
                if let Some(car) = car {
                    query.append_pair("cars", &car.to_string());
                }
                if let Some(after) = after {
                    if after.len() > 40 {
                        return Err("La fecha del filtro no es válida.".into());
                    }
                    query.append_pair("after", after);
                }
                if let Some(driver) = driver {
                    query.append_pair("extraDrivers", driver);
                } else if let Some(team) = team {
                    if team.is_empty()
                        || team.len() > 128
                        || !team
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
                    {
                        return Err("El equipo de Garage61 no es válido.".into());
                    }
                    query.append_pair("teams", team);
                }
                if let Some(event) = event {
                    query.append_pair("event", event);
                }
            }
            Self::Events {
                track,
                car,
                after,
                driver,
                offset,
            } => {
                url.set_path("/api/v1/events");
                let mut query = url.query_pairs_mut();
                query
                    .append_pair("platform", "iracing")
                    .append_pair("track", &track.to_string())
                    .append_pair("user", driver)
                    .append_pair("limit", "100")
                    .append_pair("offset", &offset.to_string());
                if let Some(car) = car {
                    query.append_pair("car", &car.to_string());
                }
                if let Some(after) = after {
                    query.append_pair("after", after);
                }
            }
            Self::Event { id } => add_id(&mut url, "events", id, false)?,
            Self::Lap { id } => add_id(&mut url, "laps", id, false)?,
            Self::Telemetry { id } => add_id(&mut url, "laps", id, true)?,
        }
        Ok(url)
    }
}

#[tauri::command]
async fn garage_get(garage: State<'_, Garage>, endpoint: Endpoint) -> Result<String, String> {
    let url = endpoint.url()?;
    let token = garage.access_token().await?;
    let mut response = garage
        .http
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Garage61 no respondió. Revisa tu conexión y vuelve a intentar.")?;
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 => "Garage61 rechazó la sesión (401). Desconecta la cuenta y vuelve a iniciar sesión.".into(),
            403 => "Garage61 restringe el acceso a estos datos (403).".into(),
            404 => "Garage61 no encontró estos datos (404).".into(),
            429 => "Garage61 limitó temporalmente las consultas (429). Espera un momento y vuelve a intentar.".into(),
            code => format!("Garage61 no pudo atender la consulta (HTTP {code})."),
        });
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "La descarga de Garage61 quedó incompleta.")?
    {
        if bytes.len() + chunk.len() > 24 * 1024 * 1024 {
            return Err("La respuesta de Garage61 supera el tamaño admitido (24 MB).".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes)
        .map_err(|_| "Garage61 devolvió texto con una codificación no válida.".into())
}

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .manage(Garage::new())
        .manage(excel::ExcelExport::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            if let Ok(diagnostics) = app
                .path()
                .app_log_dir()
                .and_then(|dir| diagnostics::Diagnostics::start(&dir).map_err(Into::into))
            {
                diagnostics.install_panic_hook();
                app.manage(diagnostics);
            }
            #[cfg(windows)]
            diagnostics::watch_webview(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::login,
            auth::logout,
            garage_get,
            excel::begin_excel,
            excel::stage_excel_lap,
            excel::read_excel_lap,
            excel::configure_excel,
            excel::write_excel_rows,
            excel::finish_excel,
            excel::cancel_excel,
            diagnostics::record_interaction,
            diagnostics::open_diagnostics,
            update::check_update,
            update::install_update
        ])
        .build(tauri::generate_context!())
        .expect("Telemetry Downloader desktop runtime")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                diagnostics::record(app, "exit_clean");
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lap_search_keeps_all_laps_when_paginating_a_date_filter() {
        let after = "2026-12-29T06:00:00.000Z";
        let url = Endpoint::Laps {
            track: 105,
            car: None,
            team: None,
            after: Some(after.into()),
            driver: None,
            event: None,
            grouped: None,
            offset: 1,
        }
        .url()
        .unwrap();
        let query: std::collections::HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(query["group"], "none");
        assert_eq!(query["after"], after);
        assert_eq!(query["offset"], "1");
    }
}
