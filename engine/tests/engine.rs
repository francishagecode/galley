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
fn text_that_is_on_a_page_is_found_around_a_place() {
    let text = "#set page(height: 5cm)\n#outline()\n= Title\n#let unseen = [Not there]\n\nFirst é paragraph\n\
        #v(2cm)\n// a note\n#pagebreak()\nSecond one\n";
    let p = Project::new(&[("main.typ", text)]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let around = |what: &str| {
        let args = json!({ "path": p.path("main.typ"), "offsetUtf16": utf16_offset(text, what) });
        let places = call(&engine, "places_around", args);
        let place = |place: &Value| {
            (
                place["offset_utf16"].as_u64().unwrap() as u32,
                place["page"].as_u64().unwrap(),
            )
        };
        places
            .as_array()
            .unwrap()
            .iter()
            .map(place)
            .collect::<Vec<_>>()
    };
    let first = (utf16_offset(text, "First"), 0);
    let second = (utf16_offset(text, "Second"), 1);
    // The title is in the outline too, and what's never shown is nowhere.
    assert_eq!(around("Title"), [first]);
    assert_eq!(around("there]"), [first]);
    assert_eq!(
        around("paragraph"),
        [(utf16_offset(text, "paragraph"), 0), second]
    );
    assert_eq!(around("a note"), [first, second]);
    assert_eq!(around("one\n"), [(utf16_offset(text, "one\n"), 1)]);
}

#[test]
fn a_compile_says_which_language_the_document_is_in() {
    for (text, language) in [
        ("Hello", json!(null)),
        ("#set text(lang: \"en\")\nHello", json!("en")),
        ("#set text(lang: \"de\")\nGuten Tag", json!("de")),
        (
            "Title\n#pagebreak()\n#set text(lang: \"en\", region: \"GB\")\nWhat colour is it, then?",
            json!("en-GB"),
        ),
        ("#rect()", json!(null)),
    ] {
        let p = Project::new(&[("main.typ", text)]);
        let engine = Engine::new("galley-test");
        let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
        assert_eq!(r["language"], language, "{text}");
    }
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

/// A command about the place `needle` starts at in `text`, `into` characters in.
fn at(p: &Project, file: &str, text: &str, needle: &str, into: u32) -> Value {
    json!({ "path": p.path(file), "offsetUtf16": utf16_offset(text, needle) + into })
}

fn labels(completions: &Value) -> Vec<&str> {
    let options = completions["options"].as_array().unwrap();
    options
        .iter()
        .map(|o| o["label"].as_str().unwrap())
        .collect()
}

#[test]
fn completes_names_labels_and_files_of_the_project() {
    let text = "#let größe(x) = x\n= Start <start>\n#grö\n@sta\n#include \"\"\n";
    let p = Project::new(&[("main.typ", text), ("chapters/one.typ", "One")]);
    let engine = Engine::new("galley-test");
    // The label isn't there yet, so the compile fails; the names are known anyway.
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], false);

    let r = call(&engine, "complete", at(&p, "main.typ", text, "#grö", 4));
    assert!(labels(&r).contains(&"größe"), "{r}");
    // Where the word being completed starts, as JavaScript counts.
    assert_eq!(r["from"], utf16_offset(text, "#grö") + 1);

    // A name that is a keyword so far.
    let not = "#let note = 1\n#not\n";
    let files = json!([{ "path": p.path("main.typ"), "fullSource": not }]);
    compile(&engine, 1, &p.root(), &p.path("main.typ"), files);
    let r = call(&engine, "complete", at(&p, "main.typ", not, "#not\n", 4));
    assert!(labels(&r).contains(&"note"), "{r}");
    assert_eq!(r["from"], utf16_offset(not, "#not\n") + 1);

    let good = text.replace(
        "#grö\n@sta\n#include \"\"\n",
        "#include \"chapters/one.typ\"\n@",
    );
    let files = json!([{ "path": p.path("main.typ"), "fullSource": good }]);
    compile(&engine, 1, &p.root(), &p.path("main.typ"), files);
    let r = call(
        &engine,
        "complete",
        at(&p, "main.typ", &good, "chapters", 0),
    );
    assert!(
        labels(&r).iter().any(|l| l.contains("chapters/one.typ")),
        "{r}"
    );
}

#[test]
fn completes_labels_after_a_failed_compile() {
    let text = "#set heading(numbering: \"1\")\n= Start <start>\n@start\n";
    let p = Project::new(&[("main.typ", text)]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");

    let typing = text.replace("@start", "@sta");
    let files = json!([{ "path": p.path("main.typ"), "fullSource": typing }]);
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), files);
    assert_eq!(r["success"], false);
    let r = call(&engine, "complete", at(&p, "main.typ", &typing, "@sta", 4));
    assert_eq!(labels(&r), vec!["start"], "{r}");
}

#[test]
fn explains_what_is_under_the_pointer() {
    let text = "#let size = 12pt + 1pt\n#text(size: size)[Hello]\n";
    let p = Project::new(&[("main.typ", text)]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));

    let r = call(&engine, "hover", at(&p, "main.typ", text, "size)", 1));
    assert!(r["text"].as_str().unwrap().contains("13pt"), "{r}");
    let r = call(&engine, "hover", at(&p, "main.typ", text, "Hello", 1));
    assert_eq!(r, Value::Null);
}

#[test]
fn finds_where_names_are_defined() {
    let text = "#import \"lib.typ\": note\n#let local = 1\n#local #note[Hi] #text[x]\n";
    let lib = "// Größe\n#let note(body) = body\n";
    let p = Project::new(&[("main.typ", text), ("lib.typ", lib)]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");

    let find = |needle: &str| {
        call(
            &engine,
            "find_definition",
            at(&p, "main.typ", text, needle, 2),
        )
    };
    let r = find("#local");
    assert_eq!(r["kind"], "place", "{r}");
    assert_eq!(r["path"], p.path("main.typ"));
    let r = find("#note[");
    assert_eq!(r["path"], p.path("lib.typ"), "{r}");
    assert_eq!(r["offset"], utf16_offset(lib, "note(body)"));
    assert_eq!(find("#text[")["kind"], "builtin");
}

#[test]
fn outlines_and_counts_the_whole_document() {
    let main =
        "#set heading(numbering: \"1.\")\n= Größe *here*\nOne two three.\n#include \"ch.typ\"\n";
    let ch = "== Second\nFour five.\n// not this\n";
    let p = Project::new(&[("main.typ", main), ("ch.typ", ch)]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");

    let r = call(&engine, "document_outline", json!({}));
    let titles: Vec<&str> = r
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["text"].as_str().unwrap())
        .collect();
    assert_eq!(titles, vec!["Größe here", "Second"], "{r}");
    assert_eq!(r[1]["place"]["path"], p.path("ch.typ"));
    assert_eq!(r[1]["place"]["offset"], 0);

    let from = utf16_offset(main, "One");
    let r = call(
        &engine,
        "count_words",
        json!({ "path": p.path("main.typ"), "selection": [from, from + 7] }),
    );
    assert_eq!(r["file"]["words"], 5, "{r}");
    assert_eq!(r["selection"]["words"], 2, "{r}");
    assert_eq!(r["document"]["words"], 8, "{r}");
}

#[test]
fn counts_words_by_section() {
    let p = Project::new(&[
        ("main.typ", "Before it all.\n= One *bold* <a>\nTwo words, $x$\n#include \"parts/a.typ\"\nafter that.\n= Last\n"),
        ("parts/a.typ", "- in a\n== Inner\n#[#include \"b.typ\"]\n#let f() = include \"../main.typ\""),
        ("parts/b.typ", "b"),
    ]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    let r = call(&engine, "count_sections", json!(null));
    let sections = r.as_array().unwrap().iter().map(|section| {
        let place = &section["place"];
        let path = place["path"]
            .as_str()
            .map(|p| p.rsplit('/').next().unwrap());
        json!([
            section["level"],
            section["heading"],
            section["words"],
            path,
            place["offset"]
        ])
    });
    assert_eq!(
        sections.collect::<Vec<_>>(),
        [
            json!([0, "", 3, null, null]),
            json!([1, "One *bold*", 6, "main.typ", 15]),
            json!([2, "Inner", 4, "a.typ", 7]),
            json!([1, "Last", 1, "main.typ", 82]),
        ]
    );
    // All of it, as for the whole document.
    let r = call(
        &engine,
        "count_words",
        json!({ "path": p.path("main.typ") }),
    );
    assert_eq!(r["document"]["words"], 14);
}

#[test]
fn projects_can_have_inputs_and_fonts() {
    let p = Project::new(&[("main.typ", "#sys.inputs.at(\"who\", default: \"nobody\")\n")]);
    let engine = Engine::new("galley-test");
    let compile_for = |who: Option<&str>| {
        let inputs = who.map_or(json!({}), |who| json!({ "who": who }));
        let r = call(
            &engine,
            "compile_typst",
            json!({
                "session": 1, "root": p.root(), "entry": p.path("main.typ"), "files": [],
                "options": { "inputs": inputs },
            }),
        );
        assert_eq!(r["success"], true, "{r}");
        r["pages"][0]["hash"].as_str().unwrap().to_owned()
    };
    let nobody = compile_for(None);
    let ada = compile_for(Some("Ada"));
    assert_ne!(nobody, ada);
    assert_eq!(nobody, compile_for(Some("nobody")));
    assert_eq!(ada, compile_for(Some("Ada")));
}

/// Files read from the disk are kept between compiles, but never past a change.
#[test]
fn notices_files_that_change_on_disk() {
    let p = Project::new(&[("main.typ", "#read(\"data.txt\")\n"), ("data.txt", "one")]);
    let data = p.path("data.txt");
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
    let set = |text: &str, modified: std::time::SystemTime| {
        std::fs::write(&data, text).unwrap();
        let file = std::fs::File::options().write(true).open(&data).unwrap();
        file.set_modified(modified).unwrap();
    };
    let engine = Engine::new("galley-test");
    let page = || {
        let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
        assert_eq!(r["success"], true, "{r}");
        r["pages"][0]["hash"].as_str().unwrap().to_owned()
    };
    set("one", long_ago);
    let one = page();
    assert_eq!(one, page());
    // The same length, so only the time tells.
    set("two", long_ago + std::time::Duration::from_secs(1));
    let two = page();
    assert_ne!(one, two);
    // Written twice within the disk's idea of the same moment, just now.
    let now = std::time::SystemTime::now();
    set("six", now);
    let six = page();
    assert_ne!(two, six);
    set("ten", now);
    assert_ne!(six, page());

    std::fs::remove_file(&data).unwrap();
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], false);
}

#[test]
fn exports_only_the_pages_asked_for() {
    let p = Project::new(&[(
        "main.typ",
        "#set page(width: 8cm, height: 6cm)\nA\n#pagebreak()\nB\n#pagebreak()\nC\n",
    )]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let export = |format: &str, pages: &str| {
        let args = json!({
            "format": format, "path": p.path(&format!("out.{format}")), "ppi": 72, "pages": pages,
        });
        engine.invoke_blocking("export_document", &args.to_string())
    };
    let written = |r: Result<String, String>| -> Vec<String> {
        let r: Value = serde_json::from_str(&r.unwrap()).unwrap();
        let files = r["files"].as_array().unwrap();
        files
            .iter()
            .map(|f| {
                let path = Path::new(f.as_str().unwrap());
                assert!(path.is_file());
                path.file_name().unwrap().to_string_lossy().into_owned()
            })
            .collect()
    };
    assert_eq!(written(export("pdf", "2-3")), vec!["out.pdf"]);
    let some = written(export("png", "1, 3"));
    assert_eq!(some.len(), 2, "{some:?}");
    assert!(some[1].contains('3'), "{some:?}");
    assert!(export("pdf", "7").is_err());
    assert!(export("pdf", "x").is_err());
}

#[test]
fn takes_text_without_compiling_it() {
    let p = Project::new(&[("main.typ", "#let first = 1\n")]);
    let engine = Engine::new("galley-test");
    let main = p.path("main.typ");
    let r = compile(&engine, 1, &p.root(), &main, json!([]));
    assert_eq!(r["success"], true, "{r}");

    let send = |files: Value| {
        let args = json!({
            "session": 1, "root": p.root(), "entry": main, "files": files, "textOnly": true,
        });
        call(&engine, "compile_typst", args)
    };
    let labels = |text: &str| {
        let args = json!({ "path": main, "offsetUtf16": text.len(), "explicit": true });
        let found = call(&engine, "complete", args);
        found["options"].to_string()
    };
    let text = "#let second = 2\n#sec";
    let r = send(json!([{ "path": main, "fullSource": text }]));
    assert_eq!(r["success"], false, "{r}");
    assert_eq!(r["pages"], json!([]));
    assert!(labels(text).contains("\"second\""));

    // Edits go on from there, compiled or not.
    let patch = json!([{ "from": 5, "to": 11, "insert": "sector" }]);
    let update = json!([{ "path": main, "patches": patch, "baseHash": hash_of(&r, &main) }]);
    let r = send(update);
    let text = "#let sector = 2\n#sec";
    assert!(labels(text).contains("\"sector\""));
    let fix = json!([{ "from": 20, "to": 20, "insert": "tor" }]);
    let update = json!([{ "path": main, "patches": fix, "baseHash": hash_of(&r, &main) }]);
    let r = compile(&engine, 1, &p.root(), &main, update);
    assert_eq!(r["success"], true, "{r}");
}

#[test]
fn lists_symbols_by_name() {
    let engine = Engine::new("galley-test");
    let symbols = call(&engine, "list_symbols", json!({}));
    let named = |name: &str| {
        let all = symbols.as_array().unwrap();
        let found = all.iter().find(|s| s["name"] == name);
        found.map(|s| (s["symbol"].as_str().unwrap().to_owned(), s["emoji"] == true))
    };
    assert_eq!(named("alpha"), Some(("α".into(), false)));
    assert_eq!(named("arrow.r"), Some(("→".into(), false)));
    assert!(named("arrow.r.long").is_some());
    assert_eq!(named("rocket"), Some(("🚀".into(), true)));
}

#[test]
fn formats_a_document_or_a_part_of_it() {
    let engine = Engine::new("galley-test");
    let text = "= “Title”\n#let   f( a,b )=a+b\n#let   g( a,b )=a+b\nOne. Two.\n";
    let format = |extra: Value| {
        let mut args = json!({ "text": text, "width": 80, "indent": 2 });
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        call(&engine, "format_text", args)
    };
    let whole = format(json!({}));
    assert_eq!(
        whole["text"],
        "= “Title”\n#let f(a, b) = a + b\n#let g(a, b) = a + b\nOne. Two.\n"
    );
    assert_eq!(whole["to"], text.encode_utf16().count());

    let sentences = format(json!({ "wrap": "sentence" }));
    assert!(sentences["text"]
        .as_str()
        .unwrap()
        .ends_with("\nOne.\nTwo.\n"));

    // Only the second function.
    let at = text.encode_utf16().count() - "#let   g( a,b )=a+b\nOne. Two.\n".len();
    let part = format(json!({ "range": [at + 2, at + 12] }));
    let from = part["from"].as_u64().unwrap() as usize;
    let to = part["to"].as_u64().unwrap() as usize;
    assert!(from >= at && to <= at + 19, "{part}");
    assert!(part["text"].as_str().unwrap().contains("g(a, b) = a + b"));

    let broken = json!({ "text": "#let f( = ", "width": 80, "indent": 2 });
    let error = engine
        .invoke_blocking("format_text", &broken.to_string())
        .unwrap_err();
    assert!(error.contains("syntax errors"), "{error}");
}

/// Renames what's at the "|" in one of `files` to `to`; gives the files' text
/// after that, or why it can't be done.
fn rename(files: &[(&str, &str)], to: &str) -> Result<Vec<String>, String> {
    let mut cursor = None;
    let files: Vec<_> = files
        .iter()
        .map(|(name, text)| {
            if let Some(at) = text.find('|') {
                cursor = Some((*name, text[..at].encode_utf16().count()));
            }
            (*name, text.replacen('|', "", 1))
        })
        .collect();
    let borrowed: Vec<_> = files.iter().map(|(n, t)| (*n, t.as_str())).collect();
    let p = Project::new(&borrowed);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    let (name, offset) = cursor.expect("a | in one of the files");
    let args = json!({ "path": p.path(name), "offsetUtf16": offset, "to": to });
    let out = engine.invoke_blocking("rename_uses", &args.to_string())?;
    let changes: Vec<Value> = serde_json::from_str(&out).unwrap();

    let mut texts = vec![];
    for (name, text) in &files {
        let mut units: Vec<u16> = text.encode_utf16().collect();
        for change in changes.iter().rev().filter(|c| c["path"] == p.path(name)) {
            let range =
                change["from"].as_u64().unwrap() as usize..change["to"].as_u64().unwrap() as usize;
            let was = String::from_utf16(&units[range.clone()]).unwrap();
            assert_eq!(was, change["expect"].as_str().unwrap());
            units.splice(range, change["insert"].as_str().unwrap().encode_utf16());
        }
        texts.push(String::from_utf16(&units).unwrap());
    }
    // It means the same afterwards.
    for (name, text) in files.iter().map(|(n, _)| *n).zip(&texts) {
        std::fs::write(p.path(name), text).unwrap();
    }
    let again = Engine::new("galley-test");
    let r = compile(&again, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r} in {texts:?}");
    Ok(texts)
}

/// The same for a single file.
fn rename_in(text: &str, to: &str) -> Result<String, String> {
    rename(&[("main.typ", text)], to).map(|mut texts| texts.remove(0))
}

#[test]
fn renames_a_name_where_it_means_the_same() {
    // Not in strings, comments, text, dictionaries' keys or fields.
    assert_eq!(
        rename_in(
            "// Größe 𝒳 size\n#let |size = 1pt\nsize #size #(size: 2).size \"size\" #text(size: size)[size]",
            "wide",
        )
        .unwrap(),
        "// Größe 𝒳 size\n#let wide = 1pt\nsize #wide #(size: 2).size \"size\" #text(size: wide)[size]"
    );
    // The value it's given is computed before it has the name.
    assert_eq!(
        rename_in("#let x = 1\n#let |x = x + 1\n#x #{ let x = x; x } #x", "y").unwrap(),
        "#let x = 1\n#let y = x + 1\n#y #{ let x = y; x } #y"
    );
    // Parameters, also where they're given by name.
    assert_eq!(
        rename_in(
            "#let f(|title: none, ..rest) = [#title #rest.pos()]\n#let title = 2\n#f(title: title) #let g = f.with(title: 3)\n#g(title: 4)",
            "name",
        )
        .unwrap(),
        "#let f(name: none, ..rest) = [#name #rest.pos()]\n#let title = 2\n#f(name: title) #let g = f.with(name: 3)\n#g(name: 4)"
    );
    // Functions that call themselves, loops, patterns and math.
    assert_eq!(
        rename_in(
            "#let fac(n) = if n < 2 { 1 } else { n * |fac(n - 1) }\n#fac(3) $fac(#3)$",
            "prod2"
        )
        .unwrap(),
        "#let prod2(n) = if n < 2 { 1 } else { n * prod2(n - 1) }\n#prod2(3) $prod2(#3)$"
    );
    assert_eq!(
        rename_in(
            "#for (key, val) in (a: 1) { [#key #|val] }\n#let val = 1",
            "it"
        )
        .unwrap(),
        "#for (key, it) in (a: 1) { [#key #it] }\n#let val = 1"
    );
    // Taken out of a dictionary by its key.
    assert_eq!(
        rename_in("#let (one, two) = (one: 1, two: 2)\n#|one", "first").unwrap(),
        "#let (one: first, two) = (one: 1, two: 2)\n#first"
    );
    assert_eq!(
        rename_in(
            "#let (one, (two: x, ..)) = (1, (two: 2, three: 3))\n#|one #x",
            "a"
        )
        .unwrap(),
        "#let (a, (two: x, ..)) = (1, (two: 2, three: 3))\n#a #x"
    );
}

#[test]
fn renames_a_name_in_every_file_that_uses_it() {
    let lib = "#let |note(body, color: red) = text(color, body)\n#let other = note[x]";
    let renamed = rename(
        &[
            ("main.typ", "#import \"parts/all.typ\": *\n#import \"lib.typ\"\n#import \"lib.typ\": note as n\n#note[a] #lib.note(color: blue)[b] #n[c]\n#include \"ch.typ\""),
            ("lib.typ", lib),
            ("parts/all.typ", "#import \"../lib.typ\": note, other"),
            ("ch.typ", "#let note = 1\n#note"),
        ],
        "remark",
    );
    assert_eq!(
        renamed.unwrap(),
        [
            "#import \"parts/all.typ\": *\n#import \"lib.typ\"\n#import \"lib.typ\": remark as n\n#remark[a] #lib.remark(color: blue)[b] #n[c]\n#include \"ch.typ\"",
            "#let remark(body, color: red) = text(color, body)\n#let other = remark[x]",
            "#import \"../lib.typ\": remark, other",
            "#let note = 1\n#note",
        ]
    );
    // A parameter, from where it's given in another file.
    let renamed = rename(
        &[
            (
                "main.typ",
                "#import \"lib.typ\" as l\n#show: l.paper.with(|title: [A])\nHi",
            ),
            ("lib.typ", "#let paper(title: none, body) = [#title #body]"),
        ],
        "heading",
    );
    assert_eq!(
        renamed.unwrap(),
        [
            "#import \"lib.typ\" as l\n#show: l.paper.with(heading: [A])\nHi",
            "#let paper(heading: none, body) = [#heading #body]",
        ]
    );
}

#[test]
fn refuses_names_that_would_change_what_others_mean() {
    let err = |text: &str, to: &str| rename_in(text, to).unwrap_err();
    // Hidden by the new name, and hiding it.
    assert!(err("#let |a = 1\n#let b = 2\n#a", "b").contains("already means"));
    assert!(err("#let |a = 1\n#{ let b = 2; a }", "b").contains("already means"));
    assert!(err("#let |a(x) = x\n#a(1) #text[x]", "text").contains("already means"));
    // Not names, or not in math.
    assert!(err("#let |a = 1", "let").contains("can't be a name"));
    assert!(err("#let |a = 1", "a b").contains("can't be a name"));
    assert!(err("#let |ab = 1\n$ab$", "a-b").contains("math"));
    // Not the project's.
    assert!(err("#|text[a]", "b").contains("isn't defined in this project"));
    assert!(err("A |word", "b").contains("no name here"));
    let by_file = rename(
        &[
            ("main.typ", "#import \"lib.typ\"\n#|lib.a"),
            ("lib.typ", "#let a = 1"),
        ],
        "b",
    );
    assert!(by_file.unwrap_err().contains("named after its file"));
}

#[test]
fn renames_labels_in_the_documents_they_are_part_of() {
    let bib = "@book{src, title={T}, author={A}, year={2000}}";
    let files = [
        ("main.typ", "#set heading(numbering: \"1\")\n#include \"one.typ\"\nSee @sec:|one. #link(<sec:one>)[x] #ref(label(\"sec:one\")) @src\n#bibliography(\"b.bib\")"),
        ("one.typ", "= One <sec:one>\n`@sec:one` <sec:one2>"),
        // Another paper in the same folder.
        ("other.typ", "= Other <sec:one>\n@sec:one"),
        ("b.bib", bib),
    ];
    assert_eq!(
        rename(&files, "sec:first").unwrap()[..3],
        [
            "#set heading(numbering: \"1\")\n#include \"one.typ\"\nSee @sec:first. #link(<sec:first>)[x] #ref(label(\"sec:first\")) @src\n#bibliography(\"b.bib\")",
            "= One <sec:first>\n`@sec:one` <sec:one2>",
            "= Other <sec:one>\n@sec:one",
        ]
    );
    assert!(rename(&files, "sec:one2").unwrap_err().contains("already"));
    assert!(rename(&files, "src").unwrap_err().contains("already"));
    assert!(rename(&files, "sec one").unwrap_err().contains("made of"));
    assert!(rename(&files, "one.").unwrap_err().contains("made of"));
    let source = [
        ("main.typ", "@|src #bibliography(\"b.bib\")"),
        ("b.bib", bib),
    ];
    assert!(rename(&source, "x").unwrap_err().contains("bibliography"));
}

#[test]
fn lists_where_a_name_is_used() {
    let main = "#import \"lib.typ\": note\n\n  Größe: #note[a]\n";
    let p = Project::new(&[("main.typ", main), ("lib.typ", "#let note(x) = x")]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let r = call(&engine, "find_uses", at(&p, "main.typ", main, "note[a]", 0));
    assert_eq!(r["name"], "note");
    assert_eq!(r["fixed"], Value::Null, "{r}");
    let uses = r["uses"].as_array().unwrap();
    assert_eq!(uses.len(), 3, "{r}");
    assert_eq!(uses[0]["defines"], true);
    assert_eq!(uses[0]["path"], p.path("lib.typ"));
    assert_eq!(uses[2]["line"], 3);
    assert_eq!(uses[2]["text"], "Größe: #note[a]");
    assert_eq!(uses[2]["from"], utf16_offset(main, "note[a]"));
}

#[test]
fn files_that_import_each_other_do_not_take_forever() {
    let names: Vec<_> = (0..12).map(|i| format!("m{i}.typ")).collect();
    let all: String = names
        .iter()
        .map(|n| format!("#import \"{n}\": *\n"))
        .collect();
    let mut files: Vec<_> = names.iter().map(|n| (n.as_str(), all.as_str())).collect();
    let main = format!("{all}#let mine = 1\n#mine #missing");
    files.push(("main.typ", &main));
    let p = Project::new(&files);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let r = call(
        &engine,
        "find_uses",
        at(&p, "main.typ", &main, "missing", 1),
    );
    assert_eq!(r["uses"], json!([]));
    let r = call(&engine, "find_uses", at(&p, "main.typ", &main, "#mine", 1));
    assert_eq!(r["uses"].as_array().unwrap().len(), 2, "{r}");
}

#[test]
fn positions_in_files_with_windows_line_ends_are_the_editors() {
    let main = "#include \"ch.typ\"\n#import \"ch.typ\": there\n#there\n";
    let p = Project::new(&[
        ("main.typ", main),
        ("ch.typ", "= One\r\n\r\nText\r\n#let there = 1\r\n"),
    ]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    let r = call(
        &engine,
        "find_definition",
        at(&p, "main.typ", main, "#there", 2),
    );
    assert_eq!(
        r["offset"],
        utf16_offset("= One\n\nText\n#let there = 1\n", "there")
    );
}

#[test]
fn exports_the_file_asked_for_and_nothing_of_another_project() {
    let a = Project::new(&[
        ("main.typ", "= A"),
        ("notes.typ", "= Notes\n#pagebreak()\nTwo"),
    ]);
    let engine = Engine::new("galley-test");
    let export = |p: &Project, entry: &str, name: &str| {
        let args = json!({ "entry": p.path(entry), "format": "svg", "path": p.path(name) });
        engine.invoke_blocking("export_document", &args.to_string())
    };
    let pages = |out: String| {
        let out: Value = serde_json::from_str(&out).unwrap();
        out["files"].as_array().unwrap().len()
    };
    // The notes are what was compiled last.
    compile(&engine, 1, &a.root(), &a.path("notes.typ"), json!([]));
    assert_eq!(pages(export(&a, "notes.typ", "n.svg").unwrap()), 2);
    assert_eq!(pages(export(&a, "main.typ", "m.svg").unwrap()), 1);

    let b = Project::new(&[("main.typ", "#nothing")]);
    let r = compile(&engine, 2, &b.root(), &b.path("main.typ"), json!([]));
    assert_eq!(r["success"], false);
    assert!(export(&b, "main.typ", "b.svg").is_err());
    assert!(!Path::new(&b.path("b.svg")).exists());
}

#[test]
fn lists_what_can_be_referred_to() {
    let main = r##"#set heading(numbering: "1.")
#set math.equation(numbering: "(1)")
#let fig(c) = figure(rect(), caption: c)
= Größe <sec:size>
#figure(table[a], caption: [Some _numbers_])
#fig[Made elsewhere]
#fig[Labelled] <fig:made>
Inline $x$, and
$ a + b $
#[*bold* <word>]
#for i in range(2) [#figure([#i], caption: [In a loop])]
#include "part.typ"
#bibliography("refs.bib")
"##;
    let part = "== Next // comment\n#heading(numbering: none)[Plain]\n";
    let bib = "@article{doe, title = {On Things}, author = {Doe, J.}, year = 2020}\n";
    let p = Project::new(&[("main.typ", main), ("part.typ", part), ("refs.bib", bib)]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));

    let found = call(&engine, "list_references", json!({}));
    let found: Vec<_> = found
        .as_array()
        .unwrap()
        .iter()
        .map(|it| {
            // Where a label would go: what's written before it on its line.
            let place = &it["place"];
            let before = place["path"].as_str().map(|path| {
                let text = std::fs::read_to_string(path).unwrap();
                let at = place["offset"].as_u64().unwrap() as usize;
                let text: Vec<u16> = text.encode_utf16().take(at).collect();
                let text = String::from_utf16(&text).unwrap();
                text.lines().last().unwrap().to_string()
            });
            let known = before.or(it["label"].as_str().map(|label| format!("<{label}>")));
            let numbered = if it["numbered"].as_bool().unwrap() {
                ""
            } else {
                " (no number)"
            };
            format!(
                "{} {}: {}{numbered}",
                it["kind"].as_str().unwrap(),
                it["text"].as_str().unwrap(),
                known.unwrap()
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            "heading Größe: <sec:size>",
            "table Some numbers: #figure(table[a], caption: [Some _numbers_])",
            "figure Labelled: <fig:made>",
            "equation a + b: $ a + b $",
            "other bold: <word> (no number)",
            "heading Next: == Next",
            "heading Plain: #heading(numbering: none)[Plain] (no number)",
            "source On Things: <doe>",
        ]
    );
}

#[test]
fn says_what_a_call_takes() {
    let lib = "#let note(body, color: red, ..rest) = body\n#let big = text.with(size: 20pt)\n";
    // Each call has its cursor at "|"; they're compiled without it.
    let calls = [
        "#rect(|)",
        "#rect(width: 1|cm, [a])",
        "#place(top, |[a], dx: 1pt)",
        "#set text(|)",
        "#note(|)",
        "#note([a], [b], |1)",
        "#note([a], color: blu|e)",
        "#mine(1, |2)",
        "#calc.pow(2, |3)",
        "#table(table.cell(|)[a])",
        "$ sqrt(|2) $",
        "#rect([in te|xt])",
        "#rect(calc.max(1, |2) * 1pt)",
        "#rect()|",
        "#unknown(|)",
        "#(1, 2).map(|x => x)",
        "#note(1, note([a], [b], |",
    ];
    let head = "// Größe\n#import \"lib.typ\": note, big\n#let mine(x, (y, z), size: 2pt) = none\n";
    let text = format!("{head}{}\n", calls.join("\n\n"));
    let p = Project::new(&[("main.typ", &text.replace('|', "")), ("lib.typ", lib)]);
    let engine = Engine::new("galley-test");
    compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));

    let mut answers = vec![];
    for (i, _) in calls.iter().enumerate() {
        let before = text.split('|').take(i + 1).collect::<String>();
        let offset = before.encode_utf16().count();
        let r = call(
            &engine,
            "signature",
            json!({ "path": p.path("main.typ"), "offsetUtf16": offset }),
        );
        let params = r["params"].as_array().cloned().unwrap_or_default();
        let active = r["active"].as_u64().map(|i| params[i as usize].clone());
        let label = active.map(|param| param["label"].as_str().unwrap().to_string());
        answers.push((r["name"].as_str().map(str::to_string), params.len(), label));
        if i == 1 {
            let width = &params[r["active"].as_u64().unwrap() as usize];
            assert_eq!(width["takes"], "relative length | auto");
            assert_eq!(
                width["docs"],
                "The rectangle's width, relative to its parent container."
            );
            let line = "#rect(width: 1cm, [a])";
            let start = utf16_offset(&text.replace('|', ""), line);
            assert_eq!(r["from"], start + 5);
            assert_eq!(r["to"], start + line.len() as u32);
        }
    }
    let brief: Vec<String> = answers
        .iter()
        .map(|(name, params, active)| {
            let name = name.as_deref().unwrap_or("-");
            format!("{name} {params} {}", active.as_deref().unwrap_or("-"))
        })
        .collect();
    assert_eq!(
        brief,
        [
            "rect 8 body",
            "rect 8 width: auto",
            "place 7 body",
            "text 33 -",
            "note 3 body",
            "note 3 ..rest",
            "note 3 color: rgb(\"#ff4136\")",
            "mine 3 (y, z)",
            "calc.pow 2 exponent",
            "table.cell 10 body",
            "sqrt 1 radicand",
            "- 0 -",
            "calc.max 1 ..values",
            "- 0 -",
            "- 0 -",
            "- 0 -",
            "note 3 ..rest",
        ]
    );
}

/// What ties the part of main.typ between two "|" to the rest: the text of the
/// imports it needs, what it uses and what it gives, and whether it has rules.
fn ties(main: &str) -> (Vec<String>, Vec<String>, Vec<String>, bool) {
    let text = main.replace('|', "");
    let from = main.find('|').unwrap();
    let to = main.rfind('|').unwrap() - 1;
    let units = |at| text[..at].encode_utf16().count();
    let p = Project::new(&[
        ("main.typ", &text),
        (
            "lib.typ",
            "#let mark(it) = it\n#let gap = 1pt\n#let pi2 = 6",
        ),
        ("inner.typ", "#import \"lib.typ\""),
    ]);
    let engine = Engine::new("galley-test");
    let r = compile(&engine, 1, &p.root(), &p.path("main.typ"), json!([]));
    assert_eq!(r["success"], true, "{r}");
    let args = json!({ "path": p.path("main.typ"), "from": units(from), "to": units(to) });
    let out = engine
        .invoke_blocking("find_ties", &args.to_string())
        .unwrap();
    let found: Value = serde_json::from_str(&out).unwrap();
    let all: Vec<u16> = text.encode_utf16().collect();
    let part = |range: &Value| {
        let at = |i: usize| range[i].as_u64().unwrap() as usize;
        String::from_utf16(&all[at(0)..at(1)]).unwrap()
    };
    let names = |key: &str| serde_json::from_value(found[key].clone()).unwrap();
    (
        found["imports"]
            .as_array()
            .unwrap()
            .iter()
            .map(part)
            .collect(),
        names("uses"),
        names("gives"),
        found["rules"].as_bool().unwrap(),
    )
}

#[test]
fn knows_what_ties_a_part_of_a_file_to_the_rest() {
    let head = "Größe 𝒳\n#import \"lib.typ\": mark, gap\n#import \"lib.typ\"\n#import \"lib.typ\": *\n#import \"inner.typ\"\n#import inner: lib as other\n#let own(gap: 1pt) = h(gap)\n#let word = [w]\n";
    let with = |part: &str, rest: &str| ties(&format!("{head}|{part}|{rest}"));
    let none = || (vec![], vec![], vec![], false);
    let owned = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();

    // Keys, fields, strings and names of its own aren't names of the file.
    assert_eq!(
        with("= One\n#(word: 1).word \"word\" #{ let word = 1; word } word // word\n#text(fill: red)[a]", "\n\n= Two\n#word"),
        none()
    );
    assert_eq!(
        with("= One\n#h(gap)", ""),
        (owned(&["#import \"lib.typ\": *"]), vec![], vec![], false)
    );
    assert_eq!(
        with("= One\n#h(lib.gap) $pi2$", ""),
        (
            owned(&["#import \"lib.typ\"", "#import \"lib.typ\": *"]),
            vec![],
            vec![],
            false
        )
    );
    // An import from something that's imported needs that too.
    assert_eq!(
        with("= One\n#other.mark[a]", ""),
        (
            owned(&["#import \"inner.typ\"", "#import inner: lib as other"]),
            vec![],
            vec![],
            false
        )
    );
    assert_eq!(
        with("= One\n#word #own(gap: 2pt)", ""),
        (vec![], owned(&["own", "word"]), vec![], false)
    );
    // What's after it.
    assert_eq!(
        with(
            "= One\n#let new = 1\n#let word = 2\n#set text(red)",
            "\n\n= Two\n#new #word #own()"
        ),
        (vec![], vec![], owned(&["new", "word"]), true)
    );
    assert_eq!(
        with(
            "= One\n#set text(red)\n#{ let new = 1; set text(blue) }",
            "\n"
        ),
        none()
    );
    assert_eq!(with("= One\n#[#set text(red)]", "\n= Two"), none());
}

#[test]
fn finds_text_on_the_pages() {
    let project = Project::new(&[(
        "main.typ",
        "#set page(width: 200pt, height: 300pt, margin: 20pt, footer: [the foot])\n\
         #set text(size: 10pt, hyphenate: true, lang: \"en\")\n\
         #set par(justify: true)\n\
         = Heading\n\
         The *incomprehensibilities* of internationalization, in a well-known and café-like \
         way, don't show. $x = 1$ #figure([a], caption: [One])\n\
         #pagebreak()\n\
         HEADING #rotate(90deg, reflow: true)[turned]",
    )]);
    let engine = Engine::new("galley-tests");
    compile(
        &engine,
        1,
        &project.root(),
        &project.path("main.typ"),
        json!([]),
    );
    let find = |query: &str| call(&engine, "find_in_pages", json!({ "query": query }));
    let pages = |found: &Value| -> Vec<u64> {
        let matches = found["matches"].as_array().unwrap();
        matches
            .iter()
            .map(|m| m["page"].as_u64().unwrap())
            .collect()
    };

    assert_eq!(pages(&find("heading")), [0, 1]);
    assert_eq!(pages(&find("the foot")), [0, 1]);
    assert_eq!(find("e")["total"], find("E")["total"]);
    assert_eq!(find("  ")["total"], 0);
    // What only shows once it's compiled, quotes that got their shape, and accents.
    for query in [
        "Figure 1: One",
        "don't",
        "don’t show",
        "CAFE",
        "café",
        "x = 1",
        "turned",
    ] {
        assert_eq!(find(query)["total"], 1, "{query}");
    }
    assert_eq!(find("cafè")["total"], 0);
    // Words that go over the end of a line, one of them broken.
    let text = call(&engine, "page_text", json!({ "pageIndex": 0 }));
    let text = text.as_str().unwrap();
    assert!(text.starts_with("Heading\nThe incomprehensibil"), "{text}");
    for query in [
        "incomprehensibilities of internationalization, in",
        "a well-known and",
    ] {
        let found = find(query);
        assert_eq!(found["total"], 1, "{query} in {text}");
        assert!(found["matches"][0]["rects"].as_array().unwrap().len() >= 1);
    }

    let rect = |found: Value| -> Vec<f64> {
        serde_json::from_value(found["matches"][0]["rects"][0].clone()).unwrap()
    };
    // The heading is at the top left, and the text that's turned is tall.
    let [x, y, w, h] = rect(find("heading"))[..] else {
        panic!()
    };
    assert!((x - 20.0).abs() < 1.0 && y > 10.0 && y < 30.0 && w > 40.0 && h < 20.0);
    let [_, _, w, h] = rect(find("turned"))[..] else {
        panic!()
    };
    assert!(h > w * 2.0, "{w} by {h}");
}

#[test]
fn says_when_a_source_cannot_be_read() {
    let engine = Engine::new("galley-tests");
    let check = |text: &str| call(&engine, "check_sources", json!({ "text": text }));
    let entry = |title: &str| format!("@misc{{a,\n  title = {{{title}}},\n  year = {{2020}},\n}}");
    assert_eq!(
        check(&entry("The \\$64,000 Question \\& more")),
        Value::Null
    );
    assert!(check(&entry("The $64,000 Question")).is_string());
    assert!(check("@misc{a, year = {n.d.}}").is_string());
}
