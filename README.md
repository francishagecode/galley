# Galley

![Galley](brand/banner.webp)

A fast, local-first editor for the [Typst](https://typst.app) typesetting language.
Galley compiles your document in the background and shows a live, page-by-page
preview with syntax highlighting, autocomplete, and instant feedback.

Built with [Electron](https://www.electronjs.org), [CodeMirror](https://codemirror.net),
and the native [`typst`](https://crates.io/crates/typst) crate. Compiling and
page rendering run in Rust, off the UI thread, so typing and scrolling stay at
your display's full refresh rate. No cloud round-trip.

Typst itself (currently 0.15.1) is compiled into the app, along with its
default fonts, so there's nothing else to install. Packages from
[Typst Universe](https://typst.app/universe) download on first use into the
same cache the Typst CLI uses. HTML export, multi-file bundles and the extra
accessibility elements, which the CLI keeps behind `--features`, are always
on. Exports cover PDF (including PDF/A and PDF/UA), PNG, SVG, HTML and
bundles.

## Writing

There are three editors for the same text. Ctrl+Shift+E goes from one to the
next, and Settings has which comes first. The file stays plain Typst in all of
them, and nothing in it changes but what you edit.

- **Visual** shows a document the way it reads: headings, bold, lists, tables,
  equations and figures instead of their markup, beside a preview.
- **Page** is the typeset document itself, to type on. What you see is what is
  exported, down to the line breaks.
- **Source** is the Typst code.

In the visual and the page editor:

- **Type as usual.** `= ` starts a heading, `- ` and `+ ` a list, `$` an
  equation. Ctrl+B, Ctrl+I and the toolbar style what's selected.
- **Tables** are edited in place: Tab goes to the next cell, and the bar above
  adds, removes and aligns rows and columns.
- **Equations, figures and your own functions** look as they do on the page.
  Click one to edit its source.
- **Paste** from a browser or word processor, and it becomes Typst.
- **Alt+Up** and **Alt+Down** move a paragraph or list item.

What isn't text, such as `#set` and `#let`, folds into a small tag in the visual
editor that opens when you click it. The page doesn't show it, as in print, and
deleting text around it leaves it alone.

On the page, a letter is on screen within a frame or two, even in a document of
hundreds of pages. Captions, footnotes and headers are edited where they are, and a double click
on a formula opens its source.

## Git

The sidebar's **Git** tab keeps a project's versions, without a terminal:

- **Commit** what changed, with a message or the suggested one. Untick a file to
  leave it for later.
- **Versions** shows every commit and what it changed, word by word, images
  included. Go back to one, restore a single file, undo one commit, or name it
  ("Sent to the publisher").
- **Branches**: make, switch, merge, rename and delete them. When both sides
  changed the same lines, Galley shows them next to each other to choose from.
- **Publish** to a new GitHub repository, or an empty one on any server. From
  then on one button gets new commits and sends yours. Galley always merges: it
  never rebases, and never force-pushes.
- **Clone** a repository from the home screen.

Images and other media can be kept in three ways, chosen when a project starts
and changed later under **⋯ > Repository Settings**:

| Media         | What happens                                                                          |
| ------------- | ------------------------------------------------------------------------------------- |
| With the text | In the repository like everything else. Right for most projects.                      |
| In Git LFS    | Git keeps a small stand-in, and the server stores the file. For large files.          |
| Not in Git    | New media stays on this computer. Media that's in the repository already stays there. |

The choice is written to the project's `.gitattributes` or `.gitignore`, so it
holds for everyone who works on it, with or without Galley.

This uses the [Git](https://git-scm.com/downloads) on your computer (2.28 or
newer), and [Git LFS](https://git-lfs.com) if you choose that. SSH keys and
credential helpers you've set up keep working. Otherwise Galley asks for a token
and keeps it in the system's keychain, or only until it closes if there is none.

## Install

Download the latest release from the
[Releases page](https://github.com/francishagecode/galley/releases).

### Linux

- **Debian / Ubuntu:** download the `.deb` and install with
  `sudo apt install ./galley_<version>_amd64.deb`.
- **Other distros:** download the `.AppImage`, mark it executable
  (`chmod +x Galley-<version>.AppImage`), and run it.

## Build from source

Prerequisites: [Rust](https://rustup.rs) (stable) and
[Node.js](https://nodejs.org) 20+.

```bash
npm install
npm run native     # build the Rust engine as a Node module (once, and after Rust changes)
npm run dev        # run with a hot-reloading UI
npm run dist       # build installers for this platform into release/
npm test           # test the Git integration (needs Git; Git LFS for some)
```

## Layout

| Path        | What                                                               |
| ----------- | ------------------------------------------------------------------ |
| `src/`      | The UI: editor, preview, file tree (bundled by Vite)               |
| `electron/` | Main process and preload: window, dialogs, protocols               |
| `engine/`   | Rust: Typst compiling, page rasterization, click-to-source, export |
| `native/`   | Rust: the engine as a Node native module (`native/galley.node`)    |
| `build/`    | App icons for packaging                                            |
| `tests/`    | Tests of the Git integration and the editors                       |
| `brand/`    | Logo, colours and typefaces                                        |

The preview shows each page as a PNG rendered by the engine at the exact
device-pixel size it's displayed at, served over the `galley-page:` protocol.

The page editor has a line of its own to the engine. Each edit starts Typst from
what it knew before and comes back with the pixels that changed and the place of
every letter (`engine/src/live.rs`), so that the cursor, the selection and clicks
are worked out in the window. `src/page/index.js` says how it fits together, and
`cargo run --release -p galley-engine --example keystroke -- main.typ` measures
the engine's part of it.

`scripts/bench.sh` measures frame timing while scrolling and typing (with
`npx vite` running and the native module built).
