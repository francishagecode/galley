<p align="center">
  <a href="https://francishagecode.github.io/galley/"><img src="brand/banner.webp" alt="Galley" /></a>
</p>

<p align="center">
  <strong>A fast, local-first editor for <a href="https://typst.app">Typst</a>.</strong><br />
  Edit the source, a visual version of it, or the typeset page itself.
</p>

<p align="center">
  <a href="https://francishagecode.github.io/galley/">Website</a> ·
  <a href="GUIDE.md">Guide</a> ·
  <a href="#install">Install</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

![A document about the tides in Galley: its files and outline, the text in the visual editor, and the typeset page beside it](docs/images/editor.webp)

Galley compiles your document in the background and shows it page by page as you
write. Compiling and drawing the pages run in Rust, off the UI thread, so typing and
scrolling stay at your display's full refresh rate. There's no cloud round-trip.

## One text, three editors

`Ctrl+Shift+E` goes from one to the next. The file stays plain Typst in all of them,
and nothing in it changes but what you edit.

| Source                                                                         | Visual                                                                                   | Page                                                                                      |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| <img src="docs/images/source.webp" alt="The text as Typst code" width="270" /> | <img src="docs/images/visual.webp" alt="The same text without its markup" width="270" /> | <img src="docs/images/page.webp" alt="The same text on the typeset page" width="270" />   |
| The Typst code, with suggestions that come from Typst itself.                  | Headings, tables, equations and figures instead of their markup.                         | The typeset document, to type on. It exports just as you see it, down to the line breaks. |

## What it does

- **Typst is built in**, currently 0.15.1, along with its default fonts. Packages from
  [Typst Universe](https://typst.app/universe) download on first use, into the same
  cache the Typst CLI uses.
- **Paste from anywhere**: tables from a spreadsheet, text from a web page or a word
  processor, Markdown and LaTeX become Typst.
- **Problems come with a fix** where there's an obvious one, and `F2` renames a label,
  function or variable in all of the project's files.
- **References and sources** are picked by what they say. A source can be added by its
  DOI or arXiv number.
- **Git without a terminal**: commit, see what changed word by word, go back to a
  version, branch, merge, and publish to GitHub.
- **Exports** to PDF (including PDF/A and PDF/UA), PNG, SVG, HTML and multi-file
  bundles. What the CLI keeps behind `--features` for HTML, bundles and accessibility is
  always on.

The [guide](GUIDE.md) has everything else, with the keyboard shortcuts and settings.

## On Android

The same editor, engine and Git, made for writing with one thumb: a bar over the
keyboard that follows what you write, equations set as you type them, and pages that
Typst sets again to fit the screen. It works offline, on Android 11 and newer.
[More about it](GUIDE.md#on-android)

![The projects, a document with its text, and the same one set for the screen](docs/images/android.webp)

## Install

There's no release to download yet, so for now Galley has to be
[built from source](#build-from-source). Once there is one, it will be on the
[Releases page](https://github.com/francishagecode/galley/releases):

- **Debian and Ubuntu:** download the `.deb` and install it with
  `sudo apt install ./galley_<version>_amd64.deb`.
- **Other Linux distributions:** download the `.AppImage`, mark it executable
  (`chmod +x Galley-<version>.AppImage`), and run it.
- **Android:** download the `.apk` on your phone and open it. Android asks once whether
  your browser may install apps.

## Build from source

Prerequisites: [Rust](https://rustup.rs) (stable) and
[Node.js](https://nodejs.org) 20+.

```bash
npm install
npm run dist         # build installers for this platform into release/
```

The first time takes several minutes, most of it for the engine. To work on Galley:

```bash
npm run native       # build the Rust engine as a Node module (once, and after Rust changes)
npm run native:debug # the same, built much faster
npm run dev          # run with a hot-reloading UI
npm run dev:android  # run the phone's interface in a browser
npm run android      # build the Android app (see android/README.md)
npm run lint
npm test             # run the tests (needs Git; Git LFS and Chrome for some)
cargo test -p galley-engine
```

## How it's made

Galley is built with [Electron](https://www.electronjs.org),
[CodeMirror](https://codemirror.net), and the native
[`typst`](https://crates.io/crates/typst) crate.

| Path          | What                                                               |
| ------------- | ------------------------------------------------------------------ |
| `src/`        | The UI: editor, preview, file tree (bundled by Vite)               |
| `src/mobile/` | What only the phone has                                            |
| `host/`       | What's behind the UI, for both: projects, Git, accounts            |
| `electron/`   | The desktop app: window, dialogs, protocols                        |
| `android/`    | The Android app: Kotlin, and Rust in `android/native/`             |
| `engine/`     | Rust: Typst compiling, page rasterization, click-to-source, export |
| `native/`     | Rust: the engine as a Node native module (`native/galley.node`)    |
| `build/`      | App icons for packaging                                            |
| `tests/`      | Tests of Git, the editors, and the phone's UI                      |
| `brand/`      | Logo, colours and typefaces                                        |
| `docs/`       | The website, as GitHub Pages serves it                             |

The preview shows each page as a PNG rendered by the engine at the exact
device-pixel size it's displayed at, served over the `galley-page:` protocol.

The page editor has a line of its own to the engine. Each edit starts Typst from
what it knew before and comes back with the pixels that changed and the place of
every letter (`engine/src/live.rs`), so that the cursor, the selection and clicks
are worked out in the window. `src/page/index.js` says how it fits together, and
`cargo run --release -p galley-engine --example keystroke -- main.typ` measures
the engine's part of it.

`scripts/bench.sh` measures frame timing while scrolling and typing (with
`npx vite` running and the native module built). For the engine alone, this types
into a file and times each keystroke's compile:

```bash
cargo run --release -p galley-engine --example typing -- <folder> main.typ <file>
```
