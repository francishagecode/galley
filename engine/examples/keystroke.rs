//! Where a key press's time goes in the engine: types a sentence into the middle
//! of a document and prints the median of each step.
//!
//!     cargo run --release -p galley-engine --example keystroke -- main.typ

use std::collections::BTreeMap;
use std::time::Instant;

use galley_engine::Engine;
use serde_json::{json, Value};

fn main() {
    let path = std::env::args().nth(1).expect("a .typ file");
    let path = std::fs::canonicalize(path).unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    let root = path.parent().unwrap();
    let engine = Engine::new("galley-bench");
    let call = |command: &str, args: Value| -> Value {
        serde_json::from_str(&engine.invoke_blocking(command, &args.to_string()).unwrap()).unwrap()
    };
    let half = text.len() / 2;
    let middle = half + text[half..].find(". ").unwrap_or(0);
    let at = text[..middle].encode_utf16().count();
    let request = |files: Value| json!({"session": 1, "root": root, "entry": path, "files": files});
    let mut result = call(
        "compile_typst",
        request(json!([{"path": path, "fullSource": text}])),
    );
    println!("{} pages", result["pages"].as_array().unwrap().len());
    println!("first: {}", result["timing"]);

    let mut times: BTreeMap<&str, Vec<f64>> = BTreeMap::new();
    for (i, c) in "the quick brown fox jumps over it".chars().enumerate() {
        let before = result["pages"].clone();
        let hash = result["hashes"][0]["hash"].clone();
        let patches = json!([{"from": at + i, "to": at + i, "insert": c.to_string()}]);
        if std::env::var_os("TIMING").is_some() && i == 20 {
            typst_timing::enable();
        }
        let start = Instant::now();
        result = call(
            "compile_typst",
            request(json!([{"path": path, "patches": patches, "baseHash": hash}])),
        );
        times
            .entry("1 compile_typst")
            .or_default()
            .push(start.elapsed().as_secs_f64() * 1000.0);
        if typst_timing::is_enabled() {
            typst_timing::disable();
            let file = std::fs::File::create(std::env::var("TIMING").unwrap()).unwrap();
            typst_timing::export_json(file, |_| ("".into(), 0)).unwrap();
        }
        for part in ["apply_ms", "compile_ms", "pages_ms"] {
            let ms = result["timing"][part].as_f64().unwrap();
            times.entry(part).or_default().push(ms);
        }
        let changed: Vec<_> = result["pages"]
            .as_array()
            .unwrap()
            .iter()
            .zip(before.as_array().unwrap())
            .filter(|(a, b)| a["hash"] != b["hash"])
            .map(|(a, _)| a["hash"].as_str().unwrap().to_string())
            .collect();
        times
            .entry("changed pages")
            .or_default()
            .push(changed.len() as f64);
        if let Some(hash) = changed.first() {
            let start = Instant::now();
            let png = engine
                .page_png_blocking(&format!("{hash}-1600.png"))
                .unwrap();
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            times.entry("2 page as png, 1600 px").or_default().push(ms);
            times
                .entry("  its size in KB")
                .or_default()
                .push(png.len() as f64 / 1024.0);
        }
    }
    // The same with the page editor's command, which draws as well.
    let head = |bytes: &[u8]| -> Value {
        let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        serde_json::from_slice(&bytes[4..4 + len]).unwrap()
    };
    let index = result["pages"].as_array().unwrap().len() / 2;
    let mut shown: Vec<Value> = (index.saturating_sub(1)..=index + 1)
        .map(|i| json!({"index": i, "width": 1600}))
        .collect();
    let mut hash = result["hashes"][0]["hash"].clone();
    for (i, c) in " and types the quick brown fox".chars().enumerate() {
        let patches = json!([{"from": at + i, "to": at + i, "insert": c.to_string()}]);
        let mut args = request(json!([{"path": path, "patches": patches, "baseHash": hash}]));
        args["path"] = json!(path);
        args["shown"] = json!(shown);
        let start = Instant::now();
        let bytes = engine.live_blocking(&args.to_string()).unwrap();
        let ms = start.elapsed().as_secs_f64() * 1000.0;
        let header = head(&bytes);
        hash = header["hashes"][0]["hash"].clone();
        for view in header["views"].as_array().unwrap() {
            let which = shown.iter_mut().find(|s| s["index"] == view["index"]);
            which.unwrap()["hash"] = view["hash"].clone();
        }
        if i == 0 {
            println!(
                "live, three pages from nothing: {ms:.2} ms, {} KB",
                bytes.len() / 1024
            );
            continue;
        }
        times.entry("3 live").or_default().push(ms);
        times
            .entry("  its drawing")
            .or_default()
            .push(header["views_ms"].as_f64().unwrap());
        times
            .entry("  its KB")
            .or_default()
            .push(bytes.len() as f64 / 1024.0);
    }
    for (name, mut list) in times {
        list.sort_by(f64::total_cmp);
        println!(
            "{name:<24} median {:>8.2}   max {:>8.2}",
            list[list.len() / 2],
            list[list.len() - 1]
        );
    }
}
