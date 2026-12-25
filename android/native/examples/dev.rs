//! The app's native side over HTTP, so that the phone's interface runs in any
//! browser, with real projects, Typst and Git: `npm run dev:android` starts it
//! along with the page (see scripts/dev-android.js).
//!
//! Usage: `dev <port> <dirs as JSON>`

use std::sync::Arc;
use std::time::Duration;

use galley_android::{App, Dirs};
use serde::Deserialize;
use serde_json::value::RawValue;
use tiny_http::{Header, Method, Request, Response, Server};

#[derive(Deserialize)]
struct Call {
    #[serde(default)]
    id: u32,
    command: String,
    args: Box<RawValue>,
}

fn main() {
    let mut args = std::env::args().skip(1);
    let port: u16 = args.next().and_then(|p| p.parse().ok()).expect("a port");
    let dirs: Dirs = serde_json::from_str(&args.next().expect("the dirs")).expect("the dirs");
    let app = Arc::new(App::new(dirs));
    // Only for this computer: whoever can reach it can read and write files.
    let server = Server::http(("127.0.0.1", port)).expect("the port to be free");
    println!("ready");
    for request in server.incoming_requests() {
        let app = app.clone();
        std::thread::spawn(move || answer(&app, request));
    }
}

fn answer(app: &App, mut request: Request) {
    // Nor for other websites open in the browser.
    let foreign = request.headers().iter().any(|header| {
        header.field.equiv("Origin")
            && !["http://localhost:", "http://127.0.0.1:"]
                .iter()
                .any(|own| header.value.as_str().starts_with(own))
    });
    let url = request.url().to_owned();
    let path = url.strip_prefix("/native/").unwrap_or_default();
    let response = match (request.method(), path) {
        _ if foreign => Response::from_data([]).with_status_code(403),
        (Method::Post, "call" | "sync") => {
            let mut body = String::new();
            let _ = request.as_reader().read_to_string(&mut body);
            match serde_json::from_str::<Call>(&body) {
                Ok(call) if path == "sync" => {
                    Response::from_data(app.sync(&call.command, call.args.get()))
                }
                Ok(call) => {
                    app.call(call.id, &call.command, call.args.get());
                    Response::from_data([])
                }
                Err(e) => Response::from_data(e.to_string()).with_status_code(400),
            }
        }
        (Method::Get, "messages") => Response::from_data(app.messages(Duration::from_secs(20))),
        (Method::Get, _) => match app.picture(path) {
            Some(png) => {
                let changes = path.starts_with("version?");
                let lasts = if changes {
                    "no-store"
                } else {
                    "max-age=31536000"
                };
                let header = |name: &str, value: &str| Header::from_bytes(name, value).unwrap();
                Response::from_data(png)
                    .with_header(header("content-type", "image/png"))
                    .with_header(header("cache-control", lasts))
            }
            None => Response::from_data([]).with_status_code(404),
        },
        _ => Response::from_data([]).with_status_code(405),
    };
    let _ = request.respond(response);
}
