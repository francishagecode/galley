//! Tests of what the page editor is told: canvases that are patched after each
//! edit have to look exactly like the page does when it's drawn from nothing.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};

use galley_engine::Engine;
use serde_json::{json, Value};

/// A scratch project folder with a `main.typ`, removed when dropped.
struct Project(PathBuf);

impl Project {
    fn new(text: &str) -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let name = format!(
            "galley-live-test-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("main.typ"), text).unwrap();
        Self(dir)
    }

    fn main(&self) -> String {
        self.0.join("main.typ").to_string_lossy().into_owned()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const WIDTH: usize = 700;

/// Where two pictures of a page differ, if anyone could see it.
///
/// Places are rounded in a part of a page as they are in all of it, but from
/// smaller numbers, so colours can be a level or two of 255 off. And the edge of
/// a part cuts the curves that cross it, which can be a sample or so off then:
/// that's a few pixels on the rim of turned letters.
fn difference(a: &[u8], b: &[u8]) -> Option<usize> {
    assert_eq!(a.len(), b.len());
    let mut rims = 0;
    a.chunks_exact(4).zip(b.chunks_exact(4)).position(|(a, b)| {
        // What can hardly be seen has no colour to speak of.
        let channels = if a[3] < 20 { 3..4 } else { 0..4 };
        let off = channels.map(|i| a[i].abs_diff(b[i])).max().unwrap();
        rims += usize::from(off > 2);
        off > 64 || rims > 100
    })
}

/// The page editor's side: a canvas for each page.
struct Client {
    engine: Engine,
    project: Project,
    text: String,
    canvases: Vec<Canvas>,
    session: u32,
}

#[derive(Default, Clone)]
struct Canvas {
    hash: Option<String>,
    height: usize,
    pixels: Vec<u8>,
}

struct Answer {
    header: Value,
    data: Vec<u8>,
}

impl Answer {
    fn new(bytes: Vec<u8>) -> Self {
        let len = u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize;
        Self {
            header: serde_json::from_slice(&bytes[4..4 + len]).unwrap(),
            data: bytes[4 + len..].to_vec(),
        }
    }

    fn words(&self, at: usize, count: usize) -> Vec<u32> {
        self.data[at..at + count * 4]
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
            .collect()
    }

    /// The clusters of a page's text: left, width, from, to, flags.
    fn clusters(&self, view: usize) -> Vec<[u32; 5]> {
        let layer = &self.header["views"][view]["layer"];
        let n = |key: &str| layer[key].as_u64().unwrap() as usize;
        self.words(n("at") + n("runs") * 32, n("clusters") * 5)
            .chunks_exact(5)
            .map(|c| c.try_into().unwrap())
            .collect()
    }
}

impl Canvas {
    /// Puts the parts that changed on it, and says how many pixels those had.
    fn apply(&mut self, view: &Value, data: &[u8]) -> usize {
        let height = view["height"].as_u64().unwrap() as usize;
        if height != self.height || self.pixels.is_empty() {
            self.height = height;
            self.pixels = vec![0; WIDTH * height * 4];
        }
        self.hash = Some(view["hash"].as_str().unwrap().into());
        let mut drawn = 0;
        for patch in view["patches"].as_array().unwrap() {
            let n = |i: usize| patch[i].as_u64().unwrap() as usize;
            let (x, y, w, h, at) = (n(0), n(1), n(2), n(3), n(4));
            for row in 0..h {
                let from = at + row * w * 4;
                let to = ((y + row) * WIDTH + x) * 4;
                self.pixels[to..to + w * 4].copy_from_slice(&data[from..from + w * 4]);
            }
            drawn += w * h;
        }
        drawn
    }
}

impl Client {
    fn new(text: &str) -> Self {
        static SESSION: AtomicU32 = AtomicU32::new(1);
        let mut client = Self {
            engine: Engine::new("galley-test"),
            project: Project::new(text),
            text: text.into(),
            canvases: vec![],
            session: SESSION.fetch_add(1, Ordering::Relaxed),
        };
        client.show(text, None);
        client
    }

    fn show(&mut self, text: &str, ghost: Option<u32>) -> (Answer, usize) {
        self.text = text.into();
        let main = self.project.main();
        // One more than there are, for a page that's new.
        let shown: Vec<_> = (0..=self.canvases.len())
            .map(|i| {
                let hash = self.canvases.get(i).and_then(|c| c.hash.clone());
                json!({"index": i, "width": WIDTH, "hash": hash})
            })
            .collect();
        let args = json!({
            "session": self.session,
            "root": self.project.0,
            "entry": main,
            "files": [{"path": main, "fullSource": text}],
            "path": main,
            "ghost": ghost,
            "shown": shown,
        });
        let answer = Answer::new(self.engine.live_blocking(&args.to_string()).unwrap());
        let mut drawn = 0;
        if answer.header["success"] == true {
            let count = answer.header["pages"].as_array().unwrap().len();
            self.canvases.resize(count, Canvas::default());
            for view in answer.header["views"].as_array().unwrap() {
                let index = view["index"].as_u64().unwrap() as usize;
                drawn += self.canvases[index].apply(view, &answer.data);
            }
            for index in 0..count {
                if self.canvases[index].hash.is_none() {
                    self.scroll_to(index, &answer.header);
                }
            }
        }
        (answer, drawn)
    }

    /// Gets a page that wasn't on screen.
    fn scroll_to(&mut self, index: usize, header: &Value) {
        let args = json!({
            "hash": header["pages"][index]["hash"], "index": index, "width": WIDTH,
        });
        let view = Answer::new(self.engine.page_view_blocking(&args.to_string()).unwrap());
        self.canvases[index].apply(&view.header["views"][0], &view.data);
    }

    /// Compares every canvas with the page as Typst draws it.
    fn check(&self, what: &str) {
        for (i, canvas) in self.canvases.iter().enumerate() {
            let name = format!("{}-{WIDTH}.png", canvas.hash.as_ref().unwrap());
            let png = self.engine.page_png_blocking(&name).unwrap();
            let real = image::load_from_memory(&png).unwrap().to_rgba8();
            assert_eq!(real.height() as usize, canvas.height, "{what}: page {i}");
            let wrong = difference(real.as_raw(), &canvas.pixels);
            if let Some(at) = wrong {
                if let Some(dir) = std::env::var_os("SHOW") {
                    let dir = PathBuf::from(dir);
                    let mine = image::RgbaImage::from_raw(
                        WIDTH as u32,
                        canvas.height as u32,
                        canvas.pixels.clone(),
                    );
                    mine.unwrap().save(dir.join("mine.png")).unwrap();
                    real.save(dir.join("real.png")).unwrap();
                }
                panic!(
                    "{what}: page {i} is wrong at {}, {}: {:?} and not {:?}\n{}",
                    at % WIDTH,
                    at / WIDTH,
                    &canvas.pixels[at * 4..at * 4 + 4],
                    &real.as_raw()[at * 4..at * 4 + 4],
                    self.text,
                );
            }
        }
    }
}

const DOC: &str = r##"#set page(width: 14cm, height: 12cm, margin: 1.5cm, numbering: "1 / 1", header: context [Section #counter(heading).display()])
#set heading(numbering: "1.1")
#outline()
= Bread <bread>
Flour, water and salt, *mixed* until _smooth_. See @salt and @table on page #context counter(page).at(<table>).first(), and a note.#footnote[Never too much of it.]

- One thing
- Another, with `code` in it
  + deeper
  + still

$ sum_(i=0)^n x_i / 2 = integral_0^1 f(x) dif x $

== Salt <salt>
#lorem(60)

#figure(table(columns: 3, stroke: 0.5pt, [A], [B], [C], [1], [2], [3]), caption: [Numbers]) <table>

#box(clip: true, width: 3cm, height: 1cm, radius: 4pt, fill: aqua)[#lorem(20)]
#rotate(-8deg)[Turned words] and #text(red)[red ones].

= Soup
#columns(2)[#lorem(80)]
#block(fill: luma(230), inset: 6pt, radius: 3pt)[Boxed words here.]
"##;

/// Small steps like typing: the same every time.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % sides as u64) as usize
    }
}

#[test]
fn a_letter_is_a_small_patch() {
    let mut client = Client::new(DOC);
    client.check("at first");
    let (answer, drawn) = client.show(&DOC.replace("water and salt", "waters and salt"), None);
    client.check("a letter more");
    assert_eq!(answer.header["success"], true);
    let page: usize = WIDTH * client.canvases[0].height;
    assert!(drawn > 0 && drawn < page / 8, "{drawn} of {page} pixels");
    // The same again is no change at all.
    let text = client.text.clone();
    let (answer, drawn) = client.show(&text, None);
    assert_eq!(drawn, 0);
    assert!(answer.header["views"][0]["layer"].is_null());
}

#[test]
fn patched_canvases_look_like_the_page() {
    let mut client = Client::new(DOC);
    let mut dice = Dice(0x9e37_79b9_7f4a_7c15);
    let more = [
        "a",
        "e",
        "s",
        " ",
        ".",
        "\n\n",
        "= New\n",
        "*bold*",
        "$x^2$",
        "- item\n",
        "é",
        "long word",
    ];
    let mut worked = 0;
    for step in 0..120 {
        let mut text = client.text.clone();
        // Past the first lines, which set things up.
        let first = text.find("= Bread").unwrap_or(0);
        let mut at = first + dice.roll(text.len() - first);
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        if dice.roll(3) == 0 {
            let end = (at + 1 + dice.roll(6)).min(text.len());
            let end = (end..=text.len())
                .find(|i| text.is_char_boundary(*i))
                .unwrap();
            text.replace_range(at..end, "");
        } else {
            text.insert_str(at, more[dice.roll(more.len())]);
        }
        let before = client.text.clone();
        let (answer, _) = client.show(&text, None);
        if answer.header["success"] == true {
            client.check(&format!("step {step}"));
            worked += 1;
        } else {
            client.text = before; // Something was left open.
        }
    }
    assert!(worked >= 40, "only {worked} edits could be compiled");
}

#[test]
fn paint_over_all_of_a_page_is_right_too() {
    let doc = "#set page(width: 9cm, height: 9cm, fill: gradient.linear(aqua, white))\n\
               One\n\n#text(fill: gradient.linear(red, blue))[Colourful words]\n\n\
               #rect(fill: gradient.radial(red, blue).sharp(5), width: 3cm)\n\n\
               #rect(fill: rgb(0, 100, 0, 90))[Seen through]\n";
    let mut client = Client::new(doc);
    client.check("at first");
    client.show(&doc.replace("One", "One and"), None);
    client.check("more words");
    client.show(&doc.replace("page(", "page(margin: 1cm, "), None);
    client.check("other margins");
    let clear = doc.replace("fill: gradient.linear(aqua, white)", "fill: none");
    client.show(&clear, None);
    client.check("no paper");
}

#[test]
fn starting_from_the_last_compile_ends_up_the_same() {
    // Every edit changes what the outline, the header or a reference says.
    let edits = [
        DOC.replace("== Salt", "#pagebreak()\n== Salt"),
        DOC.replace("= Soup", "= Before\n#lorem(150)\n= Soup"),
        DOC.replace("= Bread", "= Bread and butter"),
        DOC.replace("- One thing\n", ""),
        DOC.replace("#outline()", "#outline()\n#pagebreak(to: \"even\")"),
        DOC.replace("#lorem(60)", "#lorem(200)#footnote[More.]"),
        DOC.into(),
    ];
    let mut warm = Client::new(DOC);
    for (i, text) in edits.iter().enumerate() {
        warm.show(text, None);
        let cold = Client::new(text);
        assert_eq!(warm.canvases.len(), cold.canvases.len(), "edit {i}");
        for (page, (a, b)) in warm.canvases.iter().zip(&cold.canvases).enumerate() {
            let wrong = difference(&a.pixels, &b.pixels);
            assert_eq!(wrong, None, "edit {i}, page {page}");
        }
    }
}

#[test]
fn a_document_that_never_settles_still_compiles() {
    let doc = "#context for _ in range(counter(\"a\").final().first() + 1) {\n  \
               counter(\"a\").step(); [x ]\n}\n\nText\n";
    let mut warm = Client::new(doc);
    let (answer, _) = warm.show(&doc.replace("Text", "Texts"), None);
    assert_eq!(answer.header["success"], true);
    let cold = Client::new(&doc.replace("Text", "Texts"));
    let wrong = difference(&warm.canvases[0].pixels, &cold.canvases[0].pixels);
    assert_eq!(wrong, None);
}

#[test]
fn letters_know_where_they_are_in_the_source() {
    let doc = "Größe *fett* 𝑎 ok -- `raw` $x + alpha$\n";
    let client = Client::new(doc);
    let hash = client.canvases[0].hash.clone();
    let args = json!({"hash": hash, "index": 0, "width": WIDTH});
    let view = Answer::new(client.engine.page_view_blocking(&args.to_string()).unwrap());
    let units: Vec<u16> = doc.encode_utf16().collect();
    let parts: Vec<String> = view
        .clusters(0)
        .iter()
        .filter(|c| c[2] != u32::MAX)
        .map(|c| String::from_utf16_lossy(&units[c[2] as usize..c[3] as usize]))
        .collect();
    let has = |part: &str| assert!(parts.iter().any(|p| p == part), "{part} in {parts:?}");
    for part in ["ö", "ß", "f", "𝑎", "o", "--", "x", "alpha"] {
        has(part);
    }
    assert_eq!(parts[..5].concat(), "Größe");
}

#[test]
fn a_ghost_makes_a_line_to_type_on() {
    let doc = "One\n\n- a\n- \n\nTwo\n";
    let mut client = Client::new(doc);
    let at = doc.find("- \n").unwrap() as u32 + 2;
    let (answer, _) = client.show(doc, Some(at));
    let clusters = answer.clusters(0);
    let ghost = clusters.iter().find(|c| c[4] & 2 != 0).expect("a ghost");
    assert_eq!((ghost[2], ghost[3]), (at, at));
    // What's after it is where it is without the ghost.
    let two = doc.find("Two").unwrap() as u32;
    assert!(clusters.iter().any(|c| (c[2], c[3]) == (two, two + 1)));
    client.check("with a ghost");
    // And it's gone again.
    let (answer, _) = client.show(doc, None);
    assert!(answer.clusters(0).iter().all(|c| c[4] & 2 == 0));
    client.check("without");
    // Nothing of it is in what is exported.
    let export = |client: &Client, name: &str| {
        let out = client.project.0.join(name);
        let args = json!({
            "path": out, "format": "svg", "pdfStandards": [], "pdfTagged": true, "pretty": false,
        });
        let engine = &client.engine;
        engine
            .invoke_blocking("export_document", &args.to_string())
            .unwrap();
        std::fs::read_to_string(out).unwrap()
    };
    let without = export(&client, "without.svg");
    client.show(doc, Some(at));
    assert_eq!(export(&client, "with.svg"), without);
}

/// The threads that draw pages take on other work while they wait for their
/// own. None of that may need something that the thread already holds.
#[test]
fn many_pages_can_be_asked_for_at_once() {
    let text =
        "#set page(width: 300pt, height: 420pt)\n".to_owned() + &"= Page\n#lorem(150)\n".repeat(24);
    let mut client = Client::new(&text);
    let (answer, _) = client.show(&(text + "More.\n"), None);
    let pages = answer.header["pages"].as_array().unwrap();
    assert!(pages.len() > 12, "{} pages", pages.len());
    let (tx, rx) = std::sync::mpsc::channel();
    let asked = 5 * pages.len();
    for i in 0..asked {
        let index = i % pages.len();
        let args = json!({
            "hash": pages[index]["hash"], "index": index, "width": 500 + i, "layer": true,
        });
        let tx = tx.clone();
        let reply = move |result: Result<Vec<u8>, String>| drop(tx.send(result.map(|b| b.len())));
        client.engine.page_view(args.to_string(), Box::new(reply));
    }
    for i in 0..asked {
        let got = rx.recv_timeout(std::time::Duration::from_secs(20));
        let got = got.unwrap_or_else(|_| panic!("{i} of {asked} pages came"));
        assert!(got.unwrap() > 500 * 500 * 4);
    }
}
