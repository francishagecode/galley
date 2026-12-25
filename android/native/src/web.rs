//! The web, for Typst's packages, GitHub's API and Git (see
//! bin/git-remote-http.rs). TLS is rustls, so there's no OpenSSL to build and
//! keep up to date; the certificates it trusts are the system's.

use std::any::Any;
use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use base64::prelude::{Engine as _, BASE64_STANDARD};
use galley_engine::Downloader;
use serde::Deserialize;
use serde_json::json;
use ureq::config::RedirectAuthHeaders;
use ureq::tls::{Certificate, PemItem, RootCerts, TlsConfig};
use ureq::Agent;

use crate::{json, Answer, Failure};

/// Where the system keeps the certificates it trusts: newer Android versions
/// update them on their own, apart from the system.
#[cfg(target_os = "android")]
const CERTIFICATES: &[&str] = &[
    "/apex/com.android.conscrypt/cacerts",
    "/system/etc/security/cacerts",
];
#[cfg(not(target_os = "android"))]
const CERTIFICATES: &[&str] = &[
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/cert.pem",
];

const MAX_RESPONSE: u64 = 64 << 20;

fn certificates() -> Vec<Certificate<'static>> {
    let from_file = |file: &Path| {
        let pem = std::fs::read(file).unwrap_or_default();
        ureq::tls::parse_pem(&pem)
            .filter_map(|item| match item {
                Ok(PemItem::Certificate(certificate)) => Some(certificate),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let own = std::env::var("SSL_CERT_FILE").ok();
    let places = own
        .as_deref()
        .into_iter()
        .chain(CERTIFICATES.iter().copied());
    for place in places {
        let place = Path::new(place);
        let found: Vec<_> = match std::fs::read_dir(place) {
            Ok(entries) => entries
                .filter_map(|entry| Some(from_file(&entry.ok()?.path())))
                .flatten()
                .collect(),
            Err(_) => from_file(place),
        };
        if !found.is_empty() {
            return found;
        }
    }
    Vec::new()
}

/// `%20` and the like → what they stand for.
pub fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let code = (bytes[i] == b'%')
            .then(|| text.get(i + 1..i + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match code {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A client that trusts what the system trusts. Answers of every status are
/// answers: only not getting one is an error.
pub fn agent(user_agent: &str) -> Agent {
    let tls = TlsConfig::builder()
        .root_certs(RootCerts::new_with_certs(&certificates()))
        .build();
    Agent::config_builder()
        .tls_config(tls)
        .user_agent(user_agent)
        .http_status_as_error(false)
        .redirect_auth_headers(RedirectAuthHeaders::SameHost)
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(Duration::from_secs(60)))
        .build()
        .new_agent()
}

/// What went wrong, in the words Git uses, which host/git-run.js knows.
pub fn describe(e: &ureq::Error) -> String {
    match e {
        ureq::Error::HostNotFound => "Could not resolve host".into(),
        ureq::Error::Timeout(_) => "Connection timed out".into(),
        ureq::Error::ConnectionFailed => "Failed to connect".into(),
        ureq::Error::Io(e) => describe_io(e),
        e => e.to_string(),
    }
}

pub fn describe_io(e: &io::Error) -> String {
    match e.kind() {
        io::ErrorKind::ConnectionRefused => "Connection refused".into(),
        io::ErrorKind::ConnectionReset
        | io::ErrorKind::ConnectionAborted
        | io::ErrorKind::BrokenPipe
        | io::ErrorKind::UnexpectedEof => "Connection reset".into(),
        io::ErrorKind::NetworkUnreachable | io::ErrorKind::NetworkDown => {
            "Network is unreachable".into()
        }
        io::ErrorKind::HostUnreachable => "No route to host".into(),
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => "Connection timed out".into(),
        _ if e.to_string().contains("failed to lookup address") => "Could not resolve host".into(),
        _ => e.to_string(),
    }
}

/// The app's client, made when it's first needed: reading the certificates
/// takes a moment that starting the app shouldn't.
pub struct Web {
    user_agent: &'static str,
    agent: OnceLock<Agent>,
}

#[derive(Deserialize)]
struct FetchArgs {
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    body: Option<String>,
}

impl Web {
    pub fn new(user_agent: &'static str) -> Self {
        Self {
            user_agent,
            agent: OnceLock::new(),
        }
    }

    fn agent(&self) -> &Agent {
        self.agent.get_or_init(|| agent(self.user_agent))
    }

    /// `fetch`: `{ status, headers, body (base64) }`.
    pub fn fetch(&self, args: &str) -> Answer {
        let args: FetchArgs = serde_json::from_str(args)?;
        let mut request = ureq::http::Request::builder()
            .method(args.method.as_deref().unwrap_or("GET"))
            .uri(&args.url);
        for (name, value) in &args.headers {
            request = request.header(name, value);
        }
        let failed = |e: &dyn std::fmt::Display| Failure::from(e.to_string());
        let response = match args.body {
            Some(body) => self
                .agent()
                .run(request.body(body).map_err(|e| failed(&e))?),
            None => self.agent().run(request.body(()).map_err(|e| failed(&e))?),
        };
        let mut response = response.map_err(|e| Failure::from(describe(&e)))?;
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE)
            .read_to_vec()
            .map_err(|e| Failure::from(describe(&e)))?;
        let headers: BTreeMap<_, _> = response
            .headers()
            .iter()
            .filter_map(|(name, value)| Some((name.as_str(), value.to_str().ok()?)))
            .collect();
        json(&json!({
            "status": response.status().as_u16(),
            "headers": headers,
            "body": BASE64_STANDARD.encode(body),
        }))
    }
}

/// Downloads packages from Typst Universe for the engine.
pub struct PackageDownloader(pub Arc<Web>);

impl Downloader for PackageDownloader {
    fn stream(&self, _: &dyn Any, url: &str) -> io::Result<(Option<usize>, Box<dyn Read>)> {
        let response = self
            .0
            .agent()
            .get(url)
            .call()
            .map_err(|e| io::Error::other(describe(&e)))?;
        match response.status().as_u16() {
            200..=299 => {}
            404 => return Err(io::ErrorKind::NotFound.into()),
            status => return Err(io::Error::other(format!("the server answered {status}"))),
        }
        let size = response.body().content_length().map(|n| n as usize);
        Ok((size, Box::new(response.into_body().into_reader())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_addresses() {
        assert_eq!(decode("a%20b%2Fc.png"), "a b/c.png");
        assert_eq!(decode("%C3%A9t%C3%A9"), "été");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%zz"), "%zz");
    }
}
