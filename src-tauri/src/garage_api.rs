use crate::{auth::Garage, Endpoint};
use rand::Rng;
use reqwest::{header::HeaderMap, Response, StatusCode};
use std::{
    collections::HashMap,
    fs::File,
    future::Future,
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Read, Seek, SeekFrom, Write},
    sync::{Arc, Mutex as FileMutex},
    time::{Duration, SystemTime},
};
use tokio::{
    sync::{watch, Mutex},
    time::{sleep_until, Instant},
};

const MAX_RETRIES: u32 = 3;
const MAX_BODY: usize = 24 * 1024 * 1024;
const DISCONNECTED: &str = "Conecta tu cuenta de Garage61.";

#[derive(Default)]
struct Cooldowns {
    global: Option<Instant>,
    operations: HashMap<&'static str, Instant>,
}

impl Cooldowns {
    fn deadline(&self, operation: &str) -> Option<Instant> {
        self.global.max(self.operations.get(operation).copied())
    }

    fn pause(&mut self, operation: &'static str, global: bool, deadline: Instant) {
        if global {
            self.global = self.global.max(Some(deadline));
        } else {
            let until = self.operations.entry(operation).or_insert(deadline);
            *until = (*until).max(deadline);
        }
    }
}

pub struct ApiSession {
    // Garage61 does not publish fixed limits. One request at a time also serializes retries.
    queue: Mutex<Cooldowns>,
    cache: Option<Arc<FileMutex<LapCache>>>,
    cache_locks: [Mutex<()>; 16],
    closed: watch::Sender<bool>,
}

impl ApiSession {
    pub fn new() -> Self {
        Self {
            queue: Mutex::default(),
            cache: tempfile::tempfile().ok().map(|file| {
                Arc::new(FileMutex::new(LapCache {
                    file,
                    entries: HashMap::new(),
                }))
            }),
            cache_locks: Default::default(),
            closed: watch::Sender::new(false),
        }
    }

    pub fn close(&self) {
        self.closed.send_replace(true);
    }

    pub async fn get(&self, garage: &Garage, endpoint: Endpoint) -> Result<String, String> {
        let url = endpoint.url()?;
        let operation = endpoint.operation();
        self.request(operation, endpoint.cache_key(), || async {
            let token = garage.access_token(self).await?;
            Ok(garage.http.get(url.clone()).bearer_auth(token).send().await)
        })
        .await
    }

    async fn request<F, Fut>(
        &self,
        operation: &'static str,
        key: Option<String>,
        send: F,
    ) -> Result<String, String>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<Result<Response, reqwest::Error>, String>>,
    {
        let mut closed = self.closed.subscribe();
        let run = async {
            if let (Some(cache), Some(key)) = (&self.cache, key) {
                let mut hash = DefaultHasher::new();
                key.hash(&mut hash);
                let stripe = hash.finish() as usize % self.cache_locks.len();
                let _entry = self.cache_locks[stripe].lock().await;
                let (reader, lookup) = (Arc::clone(cache), key.clone());
                if let Some(value) = tokio::task::spawn_blocking(move || {
                    reader.lock().ok()?.read(&lookup).ok().flatten()
                })
                .await
                .ok()
                .flatten()
                {
                    return Ok(value);
                }
                let value = self.fetch(operation, send).await?;
                let cache = Arc::clone(cache);
                tokio::task::spawn_blocking(move || {
                    if let Ok(mut cache) = cache.lock() {
                        let _ = cache.append(key, &value);
                    }
                    value
                })
                .await
                .map_err(|error| error.to_string())
            } else {
                self.fetch(operation, send).await
            }
        };
        tokio::select! {
            biased;
            _ = closed.wait_for(|closed| *closed) => Err(DISCONNECTED.into()),
            result = run => result,
        }
    }

    async fn fetch<F, Fut>(&self, operation: &'static str, send: F) -> Result<String, String>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<Result<Response, reqwest::Error>, String>>,
    {
        let mut attempts = 0;
        loop {
            let mut queue = self.queue.lock().await;
            if let Some(deadline) = queue
                .deadline(operation)
                .filter(|deadline| *deadline > Instant::now())
            {
                drop(queue);
                sleep_until(deadline).await;
                continue;
            }
            let backoff = backoff(attempts);
            let jitter = Duration::from_millis(rand::thread_rng().gen_range(1..=250));
            let (error, retry) =
                match send().await? {
                    Ok(response) => {
                        let status = response.status();
                        let headers = response.headers();
                        let header_delay = retry_after(headers);
                        let rate_limited = status == StatusCode::TOO_MANY_REQUESTS;
                        let transient = rate_limited
                            || status == StatusCode::REQUEST_TIMEOUT
                            || status.is_server_error();
                        let global = applies_globally(headers, rate_limited);
                        if let Some(delay) = header_delay {
                            pause(&mut queue, operation, global, delay, jitter)?;
                        }
                        if rate_limited {
                            let fallback = read_body(response)
                                .await
                                .ok()
                                .and_then(|body| body_retry_after(&body));
                            let delay = header_delay.max(fallback).unwrap_or_default().max(backoff);
                            pause(&mut queue, operation, global, delay, jitter)?;
                            (status_error(status), Some(delay))
                        } else if !status.is_success() {
                            (
                                status_error(status),
                                transient.then_some(header_delay.unwrap_or_default().max(backoff)),
                            )
                        } else {
                            match read_body(response).await {
                                Ok(bytes) => return String::from_utf8(bytes).map_err(|_| {
                                    "Garage61 devolvió texto con una codificación no válida.".into()
                                }),
                                Err(error @ BodyError::TooLarge) => (error.message().into(), None),
                                Err(error) => (error.message().into(), Some(backoff)),
                            }
                        }
                    }
                    Err(error) => (
                        "Garage61 no respondió. Revisa tu conexión y vuelve a intentar.".into(),
                        (error.is_timeout() || error.is_connect() || error.is_request())
                            .then_some(backoff),
                    ),
                };
            drop(queue);
            if let Some(delay) = retry.filter(|_| attempts < MAX_RETRIES) {
                attempts += 1;
                sleep_until(retry_deadline(delay, jitter)?).await;
            } else {
                return Err(error);
            }
        }
    }
}

struct LapCache {
    file: File,
    entries: HashMap<String, (u64, usize)>,
}

impl LapCache {
    fn read(&mut self, key: &str) -> io::Result<Option<String>> {
        let Some(&(offset, length)) = self.entries.get(key) else {
            return Ok(None);
        };
        self.file.seek(SeekFrom::Start(offset))?;
        let mut bytes = vec![0; length];
        self.file.read_exact(&mut bytes)?;
        String::from_utf8(bytes).map(Some).map_err(io::Error::other)
    }

    fn append(&mut self, key: String, data: &str) -> io::Result<()> {
        let offset = self.file.seek(SeekFrom::End(0))?;
        self.file.write_all(data.as_bytes())?;
        self.entries.insert(key, (offset, data.len()));
        Ok(())
    }
}

fn backoff(attempt: u32) -> Duration {
    Duration::from_secs(1 << attempt.min(MAX_RETRIES))
}

fn retry_deadline(delay: Duration, jitter: Duration) -> Result<Instant, String> {
    Instant::now()
        .checked_add(delay.saturating_add(jitter))
        .ok_or_else(|| "El tiempo de espera indicado por Garage61 es demasiado largo.".into())
}

fn pause(
    queue: &mut Cooldowns,
    operation: &'static str,
    global: bool,
    delay: Duration,
    jitter: Duration,
) -> Result<(), String> {
    queue.pause(operation, global, retry_deadline(delay, jitter)?);
    Ok(())
}

fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let value = headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
    let now: chrono::DateTime<chrono::Utc> = SystemTime::now().into();
    Some(date.signed_duration_since(now).to_std().unwrap_or_default())
}

fn body_retry_after(body: &[u8]) -> Option<Duration> {
    let value: serde_json::Value = serde_json::from_slice(body).ok()?;
    value["details"]["retryAfterSeconds"]
        .as_u64()
        .map(Duration::from_secs)
}

fn applies_globally(headers: &HeaderMap, rate_limited: bool) -> bool {
    headers
        .get("x-ratelimit-global-remaining")
        .is_some_and(|value| value == "0")
        || match headers
            .get("x-ratelimit-hit")
            .and_then(|value| value.to_str().ok())
        {
            Some("global") => true,
            Some("bucket") => false,
            _ => rate_limited,
        }
}

enum BodyError {
    Interrupted,
    TooLarge,
}

impl BodyError {
    fn message(&self) -> &'static str {
        match self {
            Self::Interrupted => "La descarga de Garage61 quedó incompleta.",
            Self::TooLarge => "La respuesta de Garage61 supera el tamaño admitido (24 MB).",
        }
    }
}

async fn read_body(mut response: Response) -> Result<Vec<u8>, BodyError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| BodyError::Interrupted)? {
        if bytes.len() + chunk.len() > MAX_BODY {
            return Err(BodyError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn status_error(status: StatusCode) -> String {
    match status.as_u16() {
        401 => "Garage61 rechazó la sesión (401). Desconecta la cuenta y vuelve a iniciar sesión.".into(),
        403 => "Garage61 restringe el acceso a estos datos (403).".into(),
        404 => "Garage61 no encontró estos datos (404).".into(),
        429 => "Garage61 limitó temporalmente las consultas (429). Espera un momento y vuelve a intentar.".into(),
        code => format!("Garage61 no pudo atender la consulta (HTTP {code})."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    async fn server(
        responses: &[(&str, &str, &str)],
    ) -> (reqwest::Url, tokio::task::JoinHandle<Vec<Instant>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        let responses: Vec<_> = responses
            .iter()
            .map(|(status, headers, body)| {
                format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n{headers}\r\n{body}",
            body.len()
        )
            })
            .collect();
        let task = tokio::spawn(async move {
            let mut arrivals = Vec::new();
            for response in responses {
                let (mut socket, _) = listener.accept().await.unwrap();
                arrivals.push(Instant::now());
                let mut request = Vec::new();
                while !request.ends_with(b"\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap());
                }
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            arrivals
        });
        (url, task)
    }

    #[tokio::test]
    async fn one_retry_serves_two_waiters_and_the_session_cache() {
        let (url, server) = server(&[
            (
                "429 Too Many Requests",
                "X-Ratelimit-Hit: bucket\r\n",
                r#"{"details":{"retryAfterSeconds":2}}"#,
            ),
            ("200 OK", "", "LapDistPct\n1"),
        ])
        .await;
        let api = ApiSession::new();
        let client = reqwest::Client::new();
        let send = || async { Ok(client.get(url.clone()).send().await) };
        let first = api.request("telemetry", Some("lap.csv".into()), send);
        let second = api.request("telemetry", Some("lap.csv".into()), send);
        let (first, second) = tokio::join!(first, second);
        assert_eq!(first.unwrap(), "LapDistPct\n1");
        assert_eq!(second.unwrap(), "LapDistPct\n1");
        let arrivals = server.await.unwrap();
        assert!(arrivals[1] - arrivals[0] >= Duration::from_secs(2));

        let reuse = api.request("telemetry", Some("lap.csv".into()), || async {
            panic!("cached lap was requested again")
        });
        assert_eq!(reuse.await.unwrap(), "LapDistPct\n1");
        api.close();
        assert!(api
            .request("telemetry", Some("lap.csv".into()), send)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn successful_rate_limit_header_pauses_other_operations_when_global_is_empty() {
        let (url, server) = server(&[
            (
                "200 OK",
                "X-Ratelimit-Global-Remaining: 0\r\nRetry-After: 1\r\n",
                "data",
            ),
            ("403 Forbidden", "", ""),
        ])
        .await;
        let api = ApiSession::new();
        let client = reqwest::Client::new();
        let send = || async { Ok(client.get(url.clone()).send().await) };
        assert_eq!(api.request("lap", None, send).await.unwrap(), "data");
        let error = api.request("telemetry", None, send).await.unwrap_err();
        assert!(error.contains("(403)"));
        let arrivals = server.await.unwrap();
        assert!(arrivals[1] - arrivals[0] >= Duration::from_secs(1));
    }

    #[test]
    fn retry_intervals_and_bucket_scope_are_independent() {
        let delays = [0, 1, 2].map(|attempt| backoff(attempt).as_secs());
        assert_eq!(delays, [1, 2, 4]);

        let mut headers = HeaderMap::new();
        headers.insert(
            reqwest::header::RETRY_AFTER,
            "Wed, 21 Oct 2015 07:28:00 GMT".parse().unwrap(),
        );
        assert_eq!(retry_after(&headers), Some(Duration::ZERO));
        headers.insert(reqwest::header::RETRY_AFTER, "97".parse().unwrap());
        assert_eq!(retry_after(&headers), Some(Duration::from_secs(97)));

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut limits = Cooldowns::default();
        limits.pause("telemetry", false, deadline);
        assert_eq!(limits.deadline("telemetry"), Some(deadline));
        assert_eq!(limits.deadline("lap"), None);
    }
}
