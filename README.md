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

The projects screen searches every project at once, in what's written as well as
in the names, and opens the file right there.

## On Android

Galley for Android is the same editor, engine and Git, made for writing with one
thumb. It shares its code with the desktop app, so both get better together.

![The projects, a document with its text, and the same one set for the screen](brand/android.webp)

- **A bar over the keyboard** that follows what you write: formatting in prose,
  symbols in math, brackets in code. Hold a key for its variants, or drag on the
  trackpad key to move the cursor.
- **Equations as you type them**, set by Typst, in a strip above the keyboard.
- **Write, both or read**: pages are as wide as their text, not their margins. Tap a
  word on the page to edit it.
- **Reading that fits**: tap **Aa**, and Typst sets the document again for the screen:
  one column, in the size you pinch it to. What you share stays as it was.
- **Blank pages** that need no name: they take their title's.
- **Pasted Markdown becomes Typst**, LaTeX math and all, whether from a chat, a notes
  app or a README. Markdown files open the same way.
- **Listen** to what you wrote, in the phone's own voice: what the eye skips, the ear
  hears. Tap where something's wrong to put it right, and go on from there.
- **Quick notes** from a widget, the quick settings, a long press on the icon or
  another app's share menu. They land in a Typst document of their own.
- **Tables as a grid**, photos straight from the camera (sized for a page), links,
  references and labels without typing their syntax.
- **Everything offline and on the device**, saved as you write. Undo still works after
  Android closed the app. Projects show up in the system's Files app; PDFs go anywhere
  from the share menu.
- **Easy on the battery**, and on the eyes: pages are only drawn when you look at
  them, less often in battery saver, and white on black if you like.

It runs on Android 11 and newer, on phones with a 64-bit system, as nearly all have.
See [`android/`](android/README.md) for how it's built, and how to work on it without
a phone.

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

| Media         | What happens                                                                        |
| ------------- | ----------------------------------------------------------------------------------- |
| With the text | In the repository like everything else. Right for most projects.                    |
| In Git LFS    | Git keeps a small stand-in, and the server stores the file. For large files.        |
| Not in Git    | New media stays on this device. Media that's in the repository already stays there. |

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

### Android

Download the `.apk` on your phone and open it. Android asks once whether your
browser may install apps.

## Build from source

Prerequisites: [Rust](https://rustup.rs) (stable) and
[Node.js](https://nodejs.org) 20+.

```bash
npm install
npm run native     # build the Rust engine as a Node module (once, and after Rust changes)
npm run dev        # run with a hot-reloading UI
npm run dist       # build installers for this platform into release/
npm run dev:android  # run the phone's interface in a browser
npm run android      # build the Android app (see android/README.md)
npm test           # run the tests (needs Git; Git LFS and Chrome for some)
```

## Layout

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
| `tests/`      | Tests of Git, against real repositories, and of the phone's UI     |
| `brand/`      | Logo, colours and typefaces                                        |

The preview shows each page as a PNG rendered by the engine at the exact
device-pixel size it's displayed at, served over the `galley-page:` protocol.

`scripts/bench.sh` measures frame timing while scrolling and typing (with
`npx vite` running and the native module built).
