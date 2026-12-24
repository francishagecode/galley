//! Times what the engine does for each keystroke: types into a file of a
//! project and prints how long its compiles took, and how long drawing a page.
//!
//!     cargo run --release -p galley-engine --example typing -- <folder> <entry> <file> [keys]
//!
//! `scripts/bench.sh` measures the whole app instead.

use std::path::Path;
use std::time::Instant;

use galley_engine::Engine;
use serde_json::{json, Value};

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [folder, entry, file, rest @ ..] = &args[..] else {
        eprintln!("usage: typing <folder> <entry> <file> [keys]");
        std::process::exit(2);
    };
    let keys: usize = rest.first().and_then(|n| n.parse().ok()).unwrap_or(40);
    let root = std::fs::canonicalize(folder).expect("the folder");
    let path = |rel: &str| root.join(rel).to_string_lossy().into_owned();
    let text = std::fs::read_to_string(Path::new(&path(file))).expect("the file");

    let engine = Engine::new("galley-bench");
    let compile = |files: Value| {
        let start = Instant::now();
        let request = json!({ "session": 1, "root": root, "entry": path(entry), "files": files });
        let out = engine
            .invoke_blocking("compile_typst", &request.to_string())
            .expect("compiling");
        let result: Value = serde_json::from_str(&out).unwrap();
        assert!(result["success"] == true, "{}", result["diagnostics"]);
        (start.elapsed().as_secs_f64() * 1000.0, result)
    };

    let (cold, first) = compile(json!([{ "path": path(file), "fullSource": text }]));
    let pages = first["pages"].as_array().unwrap().len();
    println!("{pages} pages; first compile {cold:.0} ms");

    // At the end of the file, which is most likely to be prose.
    let at = text.encode_utf16().count();
    let mut hash = first["hashes"][0]["hash"].clone();
    let mut phases: Vec<(&str, Vec<f64>)> = ["apply_ms", "compile_ms", "pages_ms", "round trip"]
        .map(|name| (name, vec![]))
        .into();
    let mut last = first;
    for i in 0..keys {
        let patch = json!({ "from": at + i, "to": at + i, "insert": "x" });
        let (ms, result) =
            compile(json!([{ "path": path(file), "patches": [patch], "baseHash": hash }]));
        hash = result["hashes"][0]["hash"].clone();
        for (name, times) in &mut phases {
            times.push(result["timing"][*name].as_f64().unwrap_or(ms));
        }
        last = result;
    }
    for (name, times) in &mut phases {
        times.sort_by(f64::total_cmp);
        let at = |p: f64| times[((times.len() - 1) as f64 * p) as usize];
        println!(
            "{name:>10}: median {:.1} ms, 95th {:.1} ms",
            at(0.5),
            at(0.95)
        );
    }

    let page = last["pages"][pages / 2]["hash"].as_str().unwrap();
    for width in [720, 1440] {
        let start = Instant::now();
        let png = engine.page_png_blocking(&format!("{page}-{width}.png"));
        println!(
            "page at {width} px: {:.1} ms, {} kB",
            start.elapsed().as_secs_f64() * 1000.0,
            png.map_or(0, |png| png.len() / 1024),
        );
    }
}
