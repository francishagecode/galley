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

#[test]
fn searches_the_sources_of_projects() {
    let p = Project::new(&[
        ("main.typ", "One\r\n\r\nThe lighthouse"),
        ("sub/ch.typ", "nothing"),
        ("data.csv", "lighthouse"),
    ]);
    let lone = Project::new(&[("lone.typ", "A Lighthouse, a lighthouse")]);
    let lone = Path::new(&lone.root()).join("lone.typ");
    let engine = Engine::new("galley-test");
    let roots = json!([p.root(), lone, "/nowhere"]);
    let args = json!({ "roots": roots, "query": " LIGHTHOUSE " });
    let found = call(&engine, "search_projects", args);
    let found = found.as_array().unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0]["rel_path"], "main.typ");
    assert_eq!(found[0]["offset"], 9);
    assert_eq!(found[1]["path"], json!(lone));
    assert_eq!(found[1]["more"], 1);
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

// ---------------------------------------------------------------------------
// Editing in the preview: images and the blocks around them.

const ART: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>"#;

/// A 4×2 red PNG.
const RED_PNG: [u8; 75] = [
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 2, 8, 2, 0,
    0, 0, 240, 202, 234, 52, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 0, 71, 8,
    214, 127, 6, 6, 0, 111, 170, 7, 249, 66, 253, 221, 173, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66,
    96, 130,
];

const BOOK: &str = "#set page(width: 10cm, height: 10cm, margin: 1cm)\n= Goblins\n\nSmall and mean.\n\n#image(\"art.svg\", width: 50%)\n\nThey bite.\n";

/// `text` with the engine's edits for `path` made (offsets are UTF-16; the
/// test texts are ASCII, so they're bytes too).
fn apply_edits(text: &str, path: &str, result: &Value) -> String {
    let mut edits: Vec<&Value> = result["edits"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["path"] == path)
        .collect();
    edits.sort_by_key(|e| std::cmp::Reverse(e["from"].as_u64().unwrap()));
    let mut out = text.to_string();
    for e in edits {
        let (from, to) = (
            e["from"].as_u64().unwrap() as usize,
            e["to"].as_u64().unwrap() as usize,
        );
        assert_eq!(&out[from..to], e["expect"].as_str().unwrap());
        out.replace_range(from..to, e["insert"].as_str().unwrap());
    }
    out
}

fn book_engine(text: &str) -> (Project, Engine, String) {
    let project = Project::new(&[("main.typ", text), ("art.svg", ART)]);
    let engine = Engine::new("galley-test");
    let main = project.path("main.typ");
    let result = compile(&engine, 1, &project.root(), &main, json!([]));
    assert_eq!(result["success"], true, "{result}");
    (project, engine, main)
}

/// Compiles `text` as the main file's unsaved text.
fn recompile(engine: &Engine, project: &Project, session: u64, text: &str) {
    let main = project.path("main.typ");
    let result = compile(
        engine,
        session,
        &project.root(),
        &main,
        json!([{ "path": main, "fullSource": text }]),
    );
    assert_eq!(result["success"], true, "{result}");
}

#[test]
fn page_layout_finds_images_and_the_blocks_around_them() {
    let (project, engine, main) = book_engine(BOOK);
    let layout = call(&engine, "page_layout", json!({ "pageIndex": 0 }));

    let images = layout["images"].as_array().unwrap();
    assert_eq!(images.len(), 1, "{layout}");
    let image = &images[0];
    assert_eq!(image["path"], main);
    assert_eq!(image["from"], utf16_offset(BOOK, "image("));
    assert_eq!(image["style"], "inline");
    assert_eq!(image["editable"], true);
    assert_eq!(image["movable"], true);
    assert_eq!(image["restylable"], true);
    assert_eq!(image["width"], "50%");
    assert_eq!(image["src"], project.path("art.svg"));

    // Half of the 8cm body.
    let body = layout["body"].as_array().unwrap();
    let body_width = body[2].as_f64().unwrap();
    assert!((body_width - 8.0 / 2.54 * 72.0).abs() < 0.5, "{layout}");
    let width = image["rect"][2].as_f64().unwrap();
    assert!((width - body_width / 2.0).abs() < 0.5, "{layout}");

    // The heading, both paragraphs and the image, top to bottom.
    let blocks = layout["blocks"].as_array().unwrap();
    let starts: Vec<u64> = blocks
        .iter()
        .map(|b| b["before"].as_u64().unwrap())
        .collect();
    assert_eq!(
        starts,
        ["= Goblins", "Small and mean.", "#image", "They bite."]
            .map(|s| u64::from(utf16_offset(BOOK, s)))
    );
    let para = &blocks[1];
    assert_eq!(para["after"], utf16_offset(BOOK, "Small and mean.") + 15);
    assert_eq!(para["container"], json!([0, BOOK.len()]));
}

#[test]
fn text_from_templates_and_headers_is_no_place_to_drop() {
    let text = "#let card(body) = block[Card: #body]\n#set page(width: 10cm, height: auto, margin: 1cm, header: [Running head])\n#card[Inside]\n\nOutside.\n";
    let (_project, engine, _) = book_engine(text);
    let layout = call(&engine, "page_layout", json!({ "pageIndex": 0 }));
    let starts: Vec<u64> = layout["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b["before"].as_u64().unwrap())
        .collect();
    // The text given to the card and the paragraph after it; not the
    // header, nor the card's own "Card:" text.
    assert_eq!(
        starts,
        ["Inside", "Outside."].map(|s| u64::from(utf16_offset(text, s)))
    );
}

#[test]
fn images_made_by_functions_are_not_editable() {
    let text = "#let art(w) = image(\"art.svg\", width: w)\n#art(40%)\n";
    let (_project, engine, main) = book_engine(text);
    let layout = call(&engine, "page_layout", json!({ "pageIndex": 0 }));
    let image = &layout["images"][0];
    assert_eq!(image["editable"], false, "{layout}");
    assert_eq!(image["movable"], false);
    let err = engine
        .invoke_blocking(
            "edit_image",
            &json!({
                "target": { "path": main, "from": image["from"] },
                "edit": { "op": "remove" },
            })
            .to_string(),
        )
        .unwrap_err();
    assert!(err.contains("function"), "{err}");
}

#[test]
fn resizing_restyling_and_moving_images_edit_their_calls() {
    let (project, engine, main) = book_engine(BOOK);
    let from = utf16_offset(BOOK, "image(");
    let target = json!({ "path": main, "from": from });

    // Resizing scales the width in its own unit.
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": target, "edit": { "op": "resize", "scale": 1.5, "widthPt": 170.0, "heightPt": 85.0 } }),
    );
    let text = apply_edits(BOOK, &main, &result);
    assert!(text.contains("#image(\"art.svg\", width: 75%)"), "{text}");
    assert_eq!(result["select"], json!({ "path": main, "from": from }));

    // Placed freely, at an offset in the file's units (none yet: cm).
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": target, "edit": { "op": "restyle", "style": "free", "dx": 72.0 / 2.54, "dy": 144.0 / 2.54 } }),
    );
    let text = apply_edits(BOOK, &main, &result);
    let placed = "#place(top + left, dx: 1cm, dy: 2cm, image(\"art.svg\", width: 50%))";
    assert!(text.contains(placed), "{text}");
    let from = result["select"]["from"].as_u64().unwrap() as usize;
    assert!(text[from..].starts_with("image("), "{text}");

    // Now it moves by its offsets.
    recompile(&engine, &project, 1, &text);
    let layout = call(&engine, "page_layout", json!({ "pageIndex": 0 }));
    assert_eq!(layout["images"][0]["style"], "free", "{layout}");
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": { "path": main, "from": from }, "edit": { "op": "move", "dx": 72.0 / 2.54, "dy": -72.0 / 2.54 } }),
    );
    let moved = apply_edits(&text, &main, &result);
    assert!(moved.contains("dx: 2cm, dy: 1cm,"), "{moved}");

    // A page of its own fills it.
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": { "path": main, "from": from }, "edit": { "op": "restyle", "style": "page" } }),
    );
    let page = apply_edits(&text, &main, &result);
    assert!(
        page.contains("#page(margin: 0pt, header: none, footer: none, image(\"art.svg\", width: 100%, height: 100%, fit: \"cover\"))"),
        "{page}"
    );

    // And back in the text, without the page's sizing.
    recompile(&engine, &project, 1, &page);
    let from = utf16_offset(&page, "image(");
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": { "path": main, "from": from }, "edit": { "op": "restyle", "style": "figure" } }),
    );
    let figure = apply_edits(&page, &main, &result);
    assert!(
        figure.contains("#figure(image(\"art.svg\", width: 100%), caption: [Caption])"),
        "{figure}"
    );
}

#[test]
fn images_move_between_blocks_and_new_ones_go_in_between() {
    let (_project, engine, main) = book_engine(BOOK);
    let layout = call(&engine, "page_layout", json!({ "pageIndex": 0 }));
    let blocks = layout["blocks"].as_array().unwrap();
    let last = &blocks[3];

    // Dragged below the last paragraph.
    let result = call(
        &engine,
        "edit_image",
        json!({
            "target": { "path": main, "from": utf16_offset(BOOK, "image(") },
            "edit": { "op": "relocate", "path": main, "offset": last["after"], "container": last["container"] },
        }),
    );
    let text = apply_edits(BOOK, &main, &result);
    assert_eq!(
        text,
        "#set page(width: 10cm, height: 10cm, margin: 1cm)\n= Goblins\n\nSmall and mean.\n\nThey bite.\n\n#image(\"art.svg\", width: 50%)\n"
    );
    let from = result["select"]["from"].as_u64().unwrap() as usize;
    assert!(text[from..].starts_with("image("), "{text} at {from}");

    // Dropping onto where it already is changes nothing.
    let image = &blocks[2];
    let result = call(
        &engine,
        "edit_image",
        json!({
            "target": { "path": main, "from": utf16_offset(BOOK, "image(") },
            "edit": { "op": "relocate", "path": main, "offset": image["before"], "container": image["container"] },
        }),
    );
    assert_eq!(result["edits"], json!([]));

    // A new image between the heading and the first paragraph.
    let heading = &blocks[0];
    let block = "#image(\"/art.svg\", width: 40%)";
    let result = call(
        &engine,
        "insert_block",
        json!({ "path": main, "offset": heading["after"], "container": heading["container"], "text": block, "selectAt": 1 }),
    );
    let text = apply_edits(BOOK, &main, &result);
    assert!(
        text.contains("= Goblins\n\n#image(\"/art.svg\", width: 40%)\n\nSmall and mean."),
        "{text}"
    );
    let from = result["select"]["from"].as_u64().unwrap() as usize;
    assert!(
        text[from..].starts_with("image(\"/art.svg\""),
        "{text} at {from}"
    );

    // Removing closes up the gap.
    let result = call(
        &engine,
        "edit_image",
        json!({ "target": { "path": main, "from": utf16_offset(BOOK, "image(") }, "edit": { "op": "remove" } }),
    );
    let text = apply_edits(BOOK, &main, &result);
    assert!(text.contains("Small and mean.\n\nThey bite."), "{text}");
}

#[test]
fn finds_where_images_and_image_files_are_used() {
    let text = "#set page(width: 10cm, height: 5cm, margin: 1cm)\n#image(\"art.svg\")\n#pagebreak()\n#image(\"/art.svg\", width: 2cm)\n";
    let (project, engine, main) = book_engine(text);
    let uses = call(
        &engine,
        "asset_uses",
        json!({ "file": project.path("art.svg") }),
    );
    let pages: Vec<u64> = uses
        .as_array()
        .unwrap()
        .iter()
        .map(|u| u["page"].as_u64().unwrap())
        .collect();
    assert_eq!(pages, [0, 1], "{uses}");

    let second = utf16_offset(text, "image(\"/art");
    let found = call(
        &engine,
        "find_image",
        json!({ "path": main, "from": second }),
    );
    assert_eq!(found["page"], 1, "{found}");
    let width = found["rect"][2].as_f64().unwrap();
    assert!((width - 72.0 / 2.54 * 2.0).abs() < 0.5, "{found}");
}

#[test]
fn thumbnails_of_every_kind_of_image() {
    let project = Project::new(&[("art.svg", ART), ("notes.txt", "not an image")]);
    std::fs::write(project.path("red.png"), RED_PNG).unwrap();
    let engine = Engine::new("galley-test");

    let png = engine
        .asset_png_blocking(&project.path("art.svg"), 64)
        .unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    // Wider than tall: 64×32.
    assert_eq!(&png[16..24], &[0, 0, 0, 64, 0, 0, 0, 32]);

    // Small images aren't scaled up.
    let png = engine
        .asset_png_blocking(&project.path("red.png"), 64)
        .unwrap();
    assert_eq!(&png[16..24], &[0, 0, 0, 4, 0, 0, 0, 2]);

    assert!(engine
        .asset_png_blocking(&project.path("notes.txt"), 64)
        .is_none());
    assert!(engine
        .asset_png_blocking(&project.path("missing.png"), 64)
        .is_none());
}

/// Compiles `text` as an untitled document and cuts out what's at each of
/// `parts`, given as text that's in it once.
fn cut(engine: &Engine, text: &str, parts: &[(&str, bool)]) -> Value {
    let r = call(
        engine,
        "compile_typst",
        json!({ "session": 1, "root": null, "entry": null, "files": [{ "path": null, "fullSource": text }] }),
    );
    assert_eq!(r["success"], true, "{r}");
    let items: Vec<Value> = parts
        .iter()
        .map(|(part, inline)| {
            assert_eq!(text.matches(part).count(), 1, "{part}");
            let from = utf16_offset(text, part);
            let to = from + part.encode_utf16().count() as u32;
            json!({ "from": from, "to": to, "inline": inline })
        })
        .collect();
    call(engine, "fragments", json!({ "path": null, "items": items }))
}

fn texts(fragments: &Value) -> Vec<String> {
    fragments["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["text"].as_str().unwrap_or("nothing").trim().to_owned())
        .collect()
}

#[test]
fn cuts_out_what_equations_and_elements_look_like() {
    let engine = Engine::new("galley-test");
    let text = "#set page(width: 12cm, height: auto)\n#set heading(numbering: \"1.\")\n\
                #set math.equation(numbering: \"(1)\")\n\
                = Start <start>\nSee @start and $a + b$ here, or @eq.\n\n\
                $ E = m c^2 $ <eq>\n\n#figure(rect[Box], caption: [Words])\n\n\
                #table(columns: 2, [A], [B], [C], [D])\n\nEnd#footnote[Note] of it.\n";
    let r = cut(
        &engine,
        text,
        &[
            ("@start", true),
            ("$a + b$", true),
            ("@eq", true),
            ("$ E = m c^2 $", false),
            ("#figure(rect[Box], caption: [Words])", false),
            ("#table(columns: 2, [A], [B], [C], [D])", false),
            ("#footnote[Note]", true),
        ],
    );
    let t = texts(&r);
    assert_eq!(t[0].replace('\u{a0}', " "), "Section 1");
    assert_eq!(t[1], "𝑎+𝑏");
    assert_eq!(t[2].replace('\u{a0}', " "), "Equation 1");
    assert!(
        t[3].starts_with("𝐸=𝑚𝑐2") && t[3].ends_with("(1)"),
        "{}",
        t[3]
    );
    assert!(
        t[4].starts_with("Box") && t[4].ends_with("Words"),
        "{}",
        t[4]
    );
    assert_eq!(t[5], "ABCD");
    assert_eq!(t[6], "1");
    assert_eq!(r["size"], 11.0);
    let inline = &r["items"][1];
    assert!(inline["svg"].as_str().unwrap().starts_with("<svg"));
    let (height, baseline) = (
        inline["height"].as_f64().unwrap(),
        inline["baseline"].as_f64().unwrap(),
    );
    assert!(
        height < 11.0 && baseline > 5.0 && baseline <= height,
        "{inline}"
    );

    // What the editor has already isn't sent again.
    let from = utf16_offset(text, "$a + b$");
    let again = call(
        &engine,
        "fragments",
        json!({ "path": null, "items": [
            { "from": from, "to": from + 7, "inline": true, "hash": inline["hash"] }
        ] }),
    );
    assert_eq!(again["items"][0]["svg"], Value::Null);
    assert_eq!(again["items"][0]["hash"], inline["hash"]);
}

#[test]
fn cuts_out_what_the_documents_own_functions_make() {
    let engine = Engine::new("galley-test");
    let text = "#let stamp = [OK]\n#let note(body) = block(stroke: 1pt, inset: 4pt)[*Note:* #body]\n\
                #let empty(x) = none\n\
                Before it. #stamp And after.\n\n#note[Mind the gap.]\n\nNext #empty(1) one.\n\n#note[Last]\n";
    let r = cut(
        &engine,
        text,
        &[
            ("#stamp", true),
            ("#note[Mind the gap.]", false),
            ("#empty(1)", true),
            ("#note[Last]", false),
        ],
    );
    let t = texts(&r);
    assert_eq!(t[0], "OK");
    assert_eq!(t[1], "Note: Mind the gap.");
    assert_eq!(t[2], "nothing");
    assert_eq!(t[3], "Note: Last");
    // The box around it is there too.
    let width = r["items"][1]["width"].as_f64().unwrap();
    let text_width = r["items"][3]["width"].as_f64().unwrap();
    assert!(width > text_width, "{r}");
}

#[test]
fn leaves_out_what_belongs_to_the_next_block() {
    let engine = Engine::new("galley-test");
    let text = "#let note(title, body) = block(stroke: 1pt, inset: 4pt)[*#title* #body]\n\
                #let job(name) = [#name #h(1fr) 2024]\n\
                #job[Baker]\n- Bread\n\n\
                #note([One])[first]\n#note([Two])[second]\n\n\
                #set heading(numbering: \"1.\")\n#job[Cook]\n= Soup\n";
    let r = cut(
        &engine,
        text,
        &[
            ("#job[Baker]", false),
            ("#note([One])[first]", false),
            ("#note([Two])[second]", false),
            ("#job[Cook]", false),
        ],
    );
    let t = texts(&r);
    assert_eq!(t[0], "Baker2024");
    assert_eq!(t[1], "One first");
    assert_eq!(t[2], "Two second");
    assert_eq!(t[3], "Cook2024");
    // Only its own box.
    let height = |i: usize| r["items"][i]["height"].as_f64().unwrap();
    assert!((height(1) - height(2)).abs() < 1.0, "{r}");
}

#[test]
fn finds_the_baseline_wherever_an_equation_is_in_its_line() {
    let engine = Engine::new("galley-test");
    let parts = ["$tau$", "$sigma$", "$rho$", "$1/2$", "$1/3$"].map(|part| (part, true));
    let text = "$tau$ first\n\nThen $sigma$\n\n$rho$\n\nA $1/2$ b\n\n$1/3$ b\n";
    let r = cut(&engine, text, &parts);
    for (i, (part, _)) in parts.iter().enumerate() {
        let f = &r["items"][i];
        let ratio = f["baseline"].as_f64().unwrap() / f["height"].as_f64().unwrap();
        // A fraction goes well below the baseline, and letters hardly do.
        let wanted = if i < 3 { 0.6..1.01 } else { 0.5..0.8 };
        assert!(wanted.contains(&ratio), "{part}: {ratio}");
    }
}

#[test]
fn joins_what_was_broken_over_lines() {
    let engine = Engine::new("galley-test");
    let text = "#set page(width: 6cm, margin: 1cm)\n\
                Some words before $a + b + c + d + e + f + g + h$ and after.\n";
    let r = cut(&engine, text, &[("$a + b + c + d + e + f + g + h$", true)]);
    let f = &r["items"][0];
    assert_eq!(texts(&r)[0].replace(' ', ""), "𝑎+𝑏+𝑐+𝑑+𝑒+𝑓+𝑔+ℎ");
    assert!(f["height"].as_f64().unwrap() < 14.0, "{f}");
    assert!(f["width"].as_f64().unwrap() > 110.0, "{f}");
}

/// Compiles `text` as the only file of a project, for a screen 400 wide.
fn compile_fitted(engine: &Engine, project: &Project, session: u64, text: &str) -> Value {
    let main = project.path("main.typ");
    call(
        engine,
        "compile_typst",
        json!({
            "session": session,
            "root": project.root(),
            "entry": main,
            "files": [{ "path": main, "fullSource": text }],
            "fit": { "width": 400, "margin": 16, "text": 16 },
        }),
    )
}

#[test]
fn a_document_can_be_laid_out_for_a_screen() {
    let text = "#set page(paper: \"a4\", margin: 4cm, columns: 2, header: [Übergröße 𝔸 of it])\n\
                #set par(justify: true)\n\
                #outline()\n#block(width: 30cm)[A wide block.]\n\n\
                = Größe\nSome words to read, and more of them than fit on one line of it.\n";
    let project = Project::new(&[("main.typ", text)]);
    let engine = Engine::new("galley-test");

    let result = compile_fitted(&engine, &project, 1, text);
    assert_eq!(result["success"], true, "{result}");
    assert_eq!(result["fitted"], true);
    let pages = result["pages"].as_array().unwrap();
    assert_eq!(pages.len(), 1);
    // As wide as makes text of 11 points 16 pixels large, and as long as it takes.
    assert!((pages[0]["width_pt"].as_f64().unwrap() - 275.0).abs() < 0.01);
    assert!(pages[0]["height_pt"].as_f64().unwrap() < 200.0, "{result}");
    assert_eq!(result["diagnostics"], json!([]));

    // Places in the text and on the page still belong together.
    let offset = utf16_offset(text, "words") + 2;
    let at = |offset: u32| {
        call(
            &engine,
            "jump_from_cursor",
            json!({ "path": project.path("main.typ"), "offsetUtf16": offset }),
        )
    };
    let place = &at(offset)[0];
    let clicked = call(
        &engine,
        "jump_from_click",
        json!({
            "pageIndex": place["page"],
            "x": place["x"].as_f64().unwrap() + 1.0,
            "y": place["y"].as_f64().unwrap() - 2.0,
        }),
    );
    assert_eq!(clicked["offset_utf16"], offset);
    // The heading is in the contents, and further down.
    let heading = at(utf16_offset(text, "Größe\nSome") + 1);
    let heights: Vec<f64> = heading
        .as_array()
        .unwrap()
        .iter()
        .map(|place| place["y"].as_f64().unwrap())
        .collect();
    assert_eq!(heights.len(), 2, "{heading}");
    assert!(heights[0] < heights[1], "{heading}");
    // The header is gone, and with it the place its text had.
    assert_eq!(at(utf16_offset(text, "of it])")), json!([]));

    // What's exported is the document as it is.
    let svg = project.path("out.svg");
    call(
        &engine,
        "export_document",
        json!({ "format": "svg", "path": svg }),
    );
    let svg = std::fs::read_to_string(svg).unwrap();
    assert!(svg.contains("595.27"), "{}", &svg[..200]);

    // And so is what's shown next.
    let result = compile(
        &engine,
        1,
        &project.root(),
        &project.path("main.typ"),
        json!([]),
    );
    assert_eq!(result["fitted"], false);
    assert!(result["pages"][0]["width_pt"].as_f64().unwrap() > 595.0);
}

#[test]
fn a_long_document_is_shown_in_pieces() {
    let paragraph = |i: usize| format!("Number{i} {}\n\n", "word ".repeat(60));
    let text: String = (0..80).map(paragraph).collect();
    let text = format!("#set text(size: 9pt)\n{text}");
    let project = Project::new(&[("main.typ", &text)]);
    let engine = Engine::new("galley-test");

    let result = compile_fitted(&engine, &project, 1, &text);
    assert_eq!(result["fitted"], true, "{result}");
    let pages = result["pages"].as_array().unwrap();
    assert!(pages.len() > 10, "{}", pages.len());
    let size = |page: &Value, side: &str| page[side].as_f64().unwrap();
    for page in pages {
        // Smaller text, so a narrower page to have it as large on the screen.
        assert!((size(page, "width_pt") - 225.0).abs() < 0.01);
        assert!(size(page, "height_pt") < 225.0 * 3.1);
    }

    // Each paragraph is somewhere, one after the other, and has its picture.
    let mut last = (0, 0.0);
    for i in 0..80 {
        let found = call(
            &engine,
            "jump_from_cursor",
            json!({
                "path": project.path("main.typ"),
                "offsetUtf16": utf16_offset(&text, &format!("Number{i} ")) + 1,
            }),
        );
        let page = found[0]["page"].as_u64().unwrap() as usize;
        let y = found[0]["y"].as_f64().unwrap();
        assert!((page, y) > last, "{i}: {page} {y} after {last:?}");
        assert!(y < size(&pages[page], "height_pt"));
        last = (page, y);
    }
    assert_eq!(last.0, pages.len() - 1);
    for page in pages {
        let name = format!("{}-450.png", page["hash"].as_str().unwrap());
        assert!(engine.page_png_blocking(&name).is_some());
    }
}

#[test]
fn a_document_that_counts_on_its_paper_keeps_it() {
    let text = "#context { let half = page.height / 2; [Half: #half] }";
    let project = Project::new(&[("main.typ", text)]);
    let engine = Engine::new("galley-test");
    let result = compile_fitted(&engine, &project, 1, text);
    assert_eq!(result["success"], true, "{result}");
    assert_eq!(result["fitted"], false);
    assert!(result["pages"][0]["width_pt"].as_f64().unwrap() > 595.0);

    // A mistake is reported as ever.
    let result = compile_fitted(&engine, &project, 2, "#nothing");
    assert_eq!(result["success"], false);
    assert_eq!(result["diagnostics"].as_array().unwrap().len(), 1);
}
