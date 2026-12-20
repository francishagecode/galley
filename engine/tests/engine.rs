//! End-to-end tests of the engine through its public, JSON-speaking API, the
//! way the app uses it.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use galley_engine::Engine;
use serde_json::{json, Value};

/// A scratch project folder, removed when dropped.
struct Project(PathBuf);

impl Project {
    fn new(files: &[(&str, &str)]) -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "galley-engine-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        for (rel, text) in files {
            let path = dir.join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        Self(dir)
    }

    fn path(&self, rel: &str) -> String {
        self.0.join(rel).to_string_lossy().into_owned()
    }

    fn root(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn call(engine: &Engine, command: &str, args: Value) -> Value {
    let out = engine
        .invoke_blocking(command, &args.to_string())
        .unwrap_or_else(|e| panic!("{command} failed: {e}"));
    serde_json::from_str(&out).unwrap()
}

fn compile(engine: &Engine, session: u64, root: &str, entry: &str, files: Value) -> Value {
    call(
        engine,
        "compile_typst",
        json!({ "session": session, "root": root, "entry": entry, "files": files }),
    )
}

fn hash_of(result: &Value, path: &str) -> String {
    result["hashes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["path"] == path)
        .unwrap_or_else(|| panic!("no hash for {path} in {result}"))["hash"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Utf-16 offset of `needle` in `haystack`, as JavaScript would index it.
fn utf16_offset(haystack: &str, needle: &str) -> u32 {
    let byte = haystack.find(needle).unwrap();
    haystack[..byte].encode_utf16().count() as u32
}

const MAIN: &str = "#set page(width: 10cm, height: auto)\n= Book\n#include \"chapters/one.typ\"\n";

#[test]
fn compiles_the_entry_with_unsaved_text_of_included_files() {
    let p = Project::new(&[("main.typ", MAIN), ("chapters/one.typ", "On disk.\n")]);
    let engine = Engine::new("galley-test");
    let one = p.path("chapters/one.typ");

    // Nothing open: the chapter comes from disk.
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    let mut sources: Vec<String> = serde_json::from_value(r["sources"].clone()).unwrap();
    sources.sort();
    assert_eq!(sources, vec![one.clone(), p.path("main.typ")]);

    // The chapter is open with unsaved text: that's what compiles.
    let unsaved = "Ünïcode first, in a paragraph long enough to wrap onto a second line of the page.\n\nThen the unsaved sentence.\n";
    let r = compile(
        &engine,
        1,
        &p.root(),
        &p.path("main.typ"),
        json!([{ "path": one, "fullSource": unsaved }]),
    );
    assert_eq!(r["success"], true, "{r}");

    // Cursor in the chapter → a position in the compiled book…
    let offset = utf16_offset(unsaved, "unsaved sentence") + 2;
    let positions = call(
        &engine,
        "jump_from_cursor",
        json!({ "path": one, "offsetUtf16": offset }),
    );
    let pos = &positions.as_array().unwrap()[0];
    assert_eq!(pos["page"], 0);

    // …and clicking there leads back into the chapter, not the main file.
    let jump = call(
        &engine,
        "jump_from_click",
        json!({ "pageIndex": 0, "x": pos["x"].as_f64().unwrap() + 0.5, "y": pos["y"].as_f64().unwrap() - 2.0 }),
    );
    assert_eq!(jump["found"], true, "{jump}");
    assert_eq!(jump["path"], one.as_str());
    let at = jump["offset_utf16"].as_u64().unwrap() as u32;
    // The glyph under the cursor, give or take the side of it clicked.
    assert!(
        (offset..=offset + 1).contains(&at),
        "jumped to {at}, cursor was at {offset}"
    );
}

#[test]
fn patches_apply_and_a_stale_base_asks_for_the_full_text() {
    let p = Project::new(&[("main.typ", "Hello\n")]);
    let engine = Engine::new("galley-test");
    let main = p.path("main.typ");

    let r = compile(
        &engine,
        1,
        &p.root(),
        &main,
        json!([{ "path": main, "fullSource": "Hello\n" }]),
    );
    let base = hash_of(&r, &main);

    let r = compile(
        &engine,
        1,
        &p.root(),
        &main,
        json!([{ "path": main, "patches": [{ "from": 5, "to": 5, "insert": " world" }], "baseHash": base }]),
    );
    assert_eq!(r["success"], true, "{r}");
    assert_ne!(hash_of(&r, &main), base);

    let r = compile(
        &engine,
        1,
        &p.root(),
        &main,
        json!([{ "path": main, "patches": [{ "from": 0, "to": 0, "insert": "x" }], "baseHash": "0000000000000000" }]),
    );
    assert_eq!(r["resync"], json!([main]));
    assert_eq!(r["success"], false);
}

#[test]
fn diagnostics_point_into_the_file_that_has_the_error() {
    let p = Project::new(&[("main.typ", MAIN), ("chapters/one.typ", "Fine.\n")]);
    let engine = Engine::new("galley-test");
    let one = p.path("chapters/one.typ");
    let text = "Ärger: #nonexistent-thing\n";

    let r = compile(
        &engine,
        1,
        &p.root(),
        &p.path("main.typ"),
        json!([{ "path": one, "fullSource": text }]),
    );
    assert_eq!(r["success"], false);
    let d = &r["diagnostics"][0];
    assert_eq!(d["severity"], "error");
    assert_eq!(d["path"], one.as_str());
    assert_eq!(d["file"], "chapters/one.typ");
    assert_eq!(d["line"], 1);
    let from = utf16_offset(text, "nonexistent-thing");
    assert_eq!(d["from"], from);
    assert_eq!(d["to"], from + "nonexistent-thing".len() as u32);
}

#[test]
fn warnings_come_with_successful_compiles() {
    let p = Project::new(&[(
        "main.typ",
        "#set text(font: \"No Such Font Anywhere\")\nHi\n",
    )]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    let warnings = r["diagnostics"].as_array().unwrap();
    assert!(
        warnings
            .iter()
            .any(|d| d["severity"] == "warning" && d["path"] == p.path("main.typ")),
        "{r}"
    );
}

#[test]
fn a_new_session_forgets_unsaved_text() {
    let p = Project::new(&[
        ("main.typ", "#include \"other.typ\"\n"),
        ("other.typ", "disk\n"),
    ]);
    let engine = Engine::new("galley-test");
    let main = p.path("main.typ");
    let other = p.path("other.typ");

    let r = compile(
        &engine,
        1,
        &p.root(),
        &main,
        json!([{ "path": other, "fullSource": "#broken(\n" }]),
    );
    assert_eq!(r["success"], false);

    // Same folder, new session, the file isn't open any more: disk wins.
    let r = compile(&engine, 2, &p.root(), &main, json!([]));
    assert_eq!(r["success"], true, "{r}");
}

#[test]
fn switching_the_entry_keeps_open_files() {
    let p = Project::new(&[("a.typ", "A\n"), ("b.typ", "#include \"a.typ\"\n")]);
    let engine = Engine::new("galley-test");
    let a = p.path("a.typ");

    let r = compile(
        &engine,
        1,
        &p.root(),
        &a,
        json!([{ "path": a, "fullSource": "#oops(\n" }]),
    );
    assert_eq!(r["success"], false);
    // b includes a; a's unsaved (broken) text still applies.
    let r = compile(&engine, 1, &p.root(), &p.path("b.typ"), json!([]));
    assert_eq!(r["success"], false);
    assert_eq!(r["diagnostics"][0]["path"], a.as_str());
}

#[test]
fn untitled_documents_compile_and_jump() {
    let engine = Engine::new("galley-test");
    let text = "= Untitled\nSome text here.\n";
    let r = call(
        &engine,
        "compile_typst",
        json!({ "session": 1, "root": null, "entry": null, "files": [{ "path": null, "fullSource": text }] }),
    );
    assert_eq!(r["success"], true, "{r}");
    let positions = call(
        &engine,
        "jump_from_cursor",
        json!({ "path": null, "offsetUtf16": utf16_offset(text, "text here") }),
    );
    assert!(!positions.as_array().unwrap().is_empty());
}

#[test]
fn page_images_are_png_and_exports_write_files() {
    let p = Project::new(&[(
        "main.typ",
        "#set page(width: 8cm, height: 6cm)\nHello\n#pagebreak()\nWorld\n",
    )]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let pages = r["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 2);

    let hash = pages[0]["hash"].as_str().unwrap();
    let png = engine
        .page_png_blocking(&format!("{hash}-400.png"))
        .unwrap();
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert!(engine.page_png_blocking("0000-400.png").is_none());
    assert!(engine.page_png_blocking(&format!("{hash}-0.png")).is_none());

    for format in ["pdf", "svg", "png", "html"] {
        let out = p.path(&format!("out.{format}"));
        let r = call(
            &engine,
            "export_document",
            json!({ "format": format, "path": out, "ppi": 72 }),
        );
        for file in r["files"].as_array().unwrap() {
            assert!(Path::new(file.as_str().unwrap()).is_file(), "{format}: {r}");
        }
    }
}

#[test]
fn lists_project_files_off_the_compile_thread() {
    let p = Project::new(&[("main.typ", ""), ("sub/ch.typ", ""), (".hidden/x.typ", "")]);
    let engine = Engine::new("galley-test");
    let files = call(&engine, "list_project_files", json!({ "root": p.root() }));
    let rels: Vec<&str> = files
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["rel_path"].as_str().unwrap())
        .collect();
    assert_eq!(rels, vec!["sub", "sub/ch.typ", "main.typ"]);
}

/// Language features new in Typst 0.15 compile, so the bundled compiler is
/// current.
#[test]
fn compiles_typst_0_15_features() {
    let p = Project::new(&[(
        "main.typ",
        "#set page(width: 8cm, height: 6cm)\n\
         #assert.eq(int.max, 9223372036854775807)\n\
         #assert(calc.asinh(0) == 0)\n\
         #assert.eq((a: 1, b: 2).filter(v => v > 1).map(v => v * 2), (b: 4))\n\
         #assert.eq(range(1, 3, inclusive: true), (1, 2, 3))\n\
         = Heading\n\
         #divider()\n\
         Text\n",
    )]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
}

#[test]
fn pdf_export_targets_standards() {
    let p = Project::new(&[(
        "main.typ",
        "#set document(title: [Report])\n#set text(lang: \"en\")\n= Report\nHello\n",
    )]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");

    let out = p.path("out.pdf");
    call(
        &engine,
        "export_document",
        json!({ "format": "pdf", "path": out, "pdfStandards": ["a-2a", "ua-1"] }),
    );
    let pdf = std::fs::read(&out).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    assert!(
        pdf.windows(9).any(|w| w == b"pdfaid:pa"),
        "no PDF/A metadata"
    );

    // Untagged contradicts PDF/UA; an unknown standard is refused.
    for args in [
        json!({ "format": "pdf", "path": out, "pdfStandards": ["ua-1"], "pdfTagged": false }),
        json!({ "format": "pdf", "path": out, "pdfStandards": ["a-9z"] }),
    ] {
        assert!(engine
            .invoke_blocking("export_document", &args.to_string())
            .is_err());
    }
}

#[test]
fn bundle_export_writes_every_document_and_asset() {
    let p = Project::new(&[(
        "main.typ",
        "#asset(\"data.json\", json.encode((n: 1)))\n\
         #document(\"index.html\")[= Home]\n\
         #document(\"print/doc.pdf\")[= Print]\n",
    )]);
    let engine = Engine::new("galley-test");
    // A bundle has no pages to preview, but its export doesn't need them.
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let out = p.path("site");
    let r = call(
        &engine,
        "export_document",
        json!({ "format": "bundle", "path": out }),
    );
    let mut files: Vec<String> = r["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            Path::new(f.as_str().unwrap())
                .strip_prefix(&out)
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    files.sort();
    assert_eq!(files, ["data.json", "index.html", "print/doc.pdf"]);
    let pdf = std::fs::read(p.path("site/print/doc.pdf")).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));

    // A project that declares no files says so rather than writing nothing.
    let empty = Project::new(&[("main.typ", "#let x = 1\n")]);
    compile(
        &engine,
        2,
        &empty.root(),
        &empty.path("main.typ"),
        json!([]),
    );
    let err = engine
        .invoke_blocking(
            "export_document",
            &json!({ "format": "bundle", "path": empty.path("site") }).to_string(),
        )
        .unwrap_err();
    assert!(err.contains("nothing to bundle"), "{err}");
}

#[test]
fn export_errors_say_where_in_the_source() {
    let p = Project::new(&[("main.typ", "= Title\n\n#image(\"pic.svg\")\n")]);
    std::fs::write(
        p.path("pic.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>"#,
    )
    .unwrap();
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    // PDF/UA needs alt text on images.
    let err = engine
        .invoke_blocking(
            "export_document",
            &json!({ "format": "pdf", "path": p.path("out.pdf"), "pdfStandards": ["ua-1"] })
                .to_string(),
        )
        .unwrap_err();
    assert!(err.contains("main.typ:3:"), "{err}");
}

/// Needs the network: `cargo test -p galley-engine -- --ignored`.
#[test]
#[ignore]
fn imports_packages_from_typst_universe() {
    let p = Project::new(&[(
        "main.typ",
        "#import \"@preview/example:0.1.0\": add\n#assert.eq(add(1, 2), 3)\n",
    )]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
}
