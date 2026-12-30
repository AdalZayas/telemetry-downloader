use crate::garage_api::ApiSession;
use oauth2::{CsrfToken, PkceCodeChallenge};
use reqwest::Client;
use serde::Deserialize;
use std::{future::pending, io, sync::Arc, time::Duration};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Mutex,
    time::{timeout, Instant},
};
use url::Url;

const CLIENT_ID: &str = "01KSQCFNC6VCKGQ00DZBMTQA6M";
const CALLBACK: &str = "http://localhost:3000/auth/garage61/callback";
const CALLBACK_PATH: &str = "/auth/garage61/callback";
const TOKEN_URL: &str = "https://garage61.net/api/oauth/token";

pub struct Garage {
    pub http: Client,
    session: Mutex<Option<Session>>,
    signing_in: Mutex<()>,
}

struct Session {
    api: Arc<ApiSession>,
    access: String,
    refresh: Option<String>,
    expires: Instant,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
}

impl Garage {
    pub fn new() -> Self {
        Self {
            http: Client::builder()
                .timeout(Duration::from_secs(25))
                .redirect(reqwest::redirect::Policy::none())
                .user_agent("Telemetry Downloader/0.1")
                .build()
                .expect("HTTP client"),
            session: Mutex::new(None),
            signing_in: Mutex::new(()),
        }
    }

    pub async fn api_session(&self) -> Result<Arc<ApiSession>, String> {
        self.session
            .lock()
            .await
            .as_ref()
            .map(|session| Arc::clone(&session.api))
            .ok_or_else(|| "Conecta tu cuenta de Garage61.".into())
    }

    pub async fn access_token(&self, api: &ApiSession) -> Result<String, String> {
        let mut session = self.session.lock().await;
        let active = session
            .as_mut()
            .filter(|active| std::ptr::eq(Arc::as_ptr(&active.api), api))
            .ok_or("Conecta tu cuenta de Garage61.")?;
        if Instant::now() < active.expires {
            return Ok(active.access.clone());
        }
        let refresh = active
            .refresh
            .as_deref()
            .ok_or("La sesión venció. Vuelve a conectar Garage61.")?;
        let tokens = exchange(
            &self.http,
            &[("grant_type", "refresh_token"), ("refresh_token", refresh)],
        )
        .await?;
        *active = tokens.into_session(active.refresh.take(), Arc::clone(&active.api));
        Ok(active.access.clone())
    }
}

impl TokenResponse {
    fn into_session(self, previous_refresh: Option<String>, api: Arc<ApiSession>) -> Session {
        Session {
            api,
            access: self.access_token,
            refresh: self.refresh_token.or(previous_refresh),
            expires: Instant::now() + Duration::from_secs(self.expires_in.saturating_sub(30)),
        }
    }
}

async fn exchange(client: &Client, params: &[(&str, &str)]) -> Result<TokenResponse, String> {
    let mut form = vec![("client_id", CLIENT_ID)];
    form.extend_from_slice(params);
    let response = client
        .post(TOKEN_URL)
        .form(&form)
        .send()
        .await
        .map_err(|_| "No se pudo conectar con Garage61 para iniciar sesión.")?;
    if !response.status().is_success() {
        return Err(format!(
            "Garage61 rechazó la autorización (HTTP {}). Vuelve a conectar la cuenta.",
            response.status().as_u16()
        ));
    }
    response
        .json()
        .await
        .map_err(|_| "Garage61 devolvió una sesión incompleta.".into())
}

#[tauri::command]
pub async fn login(app: AppHandle, garage: State<'_, Garage>) -> Result<(), String> {
    let _login = garage
        .signing_in
        .try_lock()
        .map_err(|_| "Ya hay un inicio de sesión en curso.")?;
    let ipv4 = TcpListener::bind(("127.0.0.1", 3000))
        .await
        .map_err(bind_error)?;
    let ipv6 = match TcpListener::bind(("::1", 3000)).await {
        Ok(listener) => Some(listener),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::AddrNotAvailable | io::ErrorKind::Unsupported
            ) =>
        {
            None
        }
        Err(error) => return Err(bind_error(error)),
    };

    let state = CsrfToken::new_random();
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
    let mut url = Url::parse("https://garage61.net/app/account/oauth").expect("authorization URL");
    url.query_pairs_mut().extend_pairs([
        ("client_id", CLIENT_ID),
        ("redirect_uri", CALLBACK),
        ("response_type", "code"),
        ("scope", "driving_data"),
        ("state", state.secret().as_str()),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", challenge.method().as_str()),
    ]);
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| "No se pudo abrir el navegador del sistema.")?;

    let code = timeout(
        Duration::from_secs(180),
        wait_for_code(&ipv4, ipv6.as_ref(), state.secret()),
    )
    .await
    .map_err(|_| "El inicio de sesión venció. Vuelve a intentarlo.")??;
    drop((ipv4, ipv6));
    let tokens = exchange(
        &garage.http,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", CALLBACK),
            ("code_verifier", verifier.secret()),
        ],
    )
    .await?;
    let mut session = garage.session.lock().await;
    if let Some(previous) = session.replace(tokens.into_session(None, Arc::new(ApiSession::new())))
    {
        previous.api.close();
    }
    Ok(())
}

fn bind_error(error: io::Error) -> String {
    if error.kind() == io::ErrorKind::AddrInUse {
        "El puerto local 3000 está ocupado. Libéralo para iniciar sesión en Garage61.".into()
    } else {
        "No se pudo abrir el callback de Garage61 en localhost:3000.".into()
    }
}

#[tauri::command]
pub async fn logout(garage: State<'_, Garage>) -> Result<(), String> {
    if let Some(previous) = garage.session.lock().await.take() {
        previous.api.close();
    }
    Ok(())
}

async fn wait_for_code(
    ipv4: &TcpListener,
    ipv6: Option<&TcpListener>,
    state: &str,
) -> Result<String, String> {
    loop {
        let (mut stream, _) = tokio::select! {
            result = ipv4.accept() => result,
            result = async { match ipv6 { Some(listener) => listener.accept().await, None => pending().await } } => result,
        }.map_err(|_| "Falló el callback local de Garage61.")?;

        let Ok(Ok(request)) = timeout(Duration::from_secs(2), read_request_line(&mut stream)).await
        else {
            continue;
        };
        let result = callback(&request, state);
        let (status, message) = match &result {
            Some(Ok(_)) => (
                "200 OK",
                "Ya puedes volver a Telemetry Downloader para terminar de conectar tu cuenta.",
            ),
            Some(Err(_)) => (
                "400 Bad Request",
                "Garage61 no autorizó el acceso. Vuelve a Telemetry Downloader.",
            ),
            None => (
                "404 Not Found",
                "Esta solicitud no corresponde al inicio de sesión abierto.",
            ),
        };
        let body = format!("<!doctype html><html lang=\"es\"><meta charset=\"utf-8\"><title>Telemetry Downloader</title><p>{message}</p></html>");
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = timeout(
            Duration::from_secs(2),
            stream.write_all(response.as_bytes()),
        )
        .await;
        if let Some(result) = result {
            return result;
        }
    }
}

async fn read_request_line(stream: &mut TcpStream) -> io::Result<String> {
    let mut request = Vec::new();
    let mut chunk = [0; 1024];
    while request.len() < 8192 {
        let bytes = stream.read(&mut chunk).await?;
        if bytes == 0 {
            break;
        }
        request.extend_from_slice(&chunk[..bytes]);
        if let Some(end) = request.iter().position(|&byte| byte == b'\n') {
            return String::from_utf8(request[..end].to_vec())
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error));
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "missing request line",
    ))
}

fn callback(request: &str, state: &str) -> Option<Result<String, String>> {
    let mut parts = request.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let target = parts.next()?;
    if target.split('?').next()? != CALLBACK_PATH {
        return None;
    }
    let url = Url::parse(&format!("http://localhost:3000{target}")).ok()?;
    let mut returned_state = None;
    let mut code = None;
    let mut rejected = false;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "state" if returned_state.is_none() => returned_state = Some(value.into_owned()),
            "code" if code.is_none() => code = Some(value.into_owned()),
            "error" => rejected = true,
            "state" | "code" => return None,
            _ => (),
        }
    }
    if returned_state.as_deref() != Some(state) {
        return None;
    }
    Some(match code {
        Some(code) if !rejected && !code.is_empty() => Ok(code),
        _ => Err("Garage61 no autorizó el inicio de sesión.".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn callback_ignores_wrong_state_and_accepts_the_authorization() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let browser = async {
            for (query, status) in [
                ("state=other&code=bad", "404"),
                ("state=ok&code=a%2Bb", "200"),
            ] {
                let mut socket = TcpStream::connect(address).await.unwrap();
                socket
                    .write_all(format!("GET {CALLBACK_PATH}?{query} HTTP/1.1\r\n\r\n").as_bytes())
                    .await
                    .unwrap();
                let mut response = String::new();
                socket.read_to_string(&mut response).await.unwrap();
                assert!(response.starts_with(&format!("HTTP/1.1 {status}")));
            }
        };
        let (result, ()) = tokio::join!(wait_for_code(&listener, None, "ok"), browser);
        assert_eq!(result.unwrap(), "a+b");
    }
}
