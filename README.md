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

What helps in all of them, or in the source:

- **Suggestions** come from Typst itself: functions and their arguments, labels,
  citations, files, fonts, packages and your own definitions. Rest the pointer
  on a name to see what it is, or on an image's path to see the image; `F12` or
  `Ctrl`+click goes to where a name is defined, or to the file or the address that's
  written there, and `Shift+F12` lists where a name is used. While you write a call, its parameters
  show above it (`Ctrl+Shift+Space` brings them back).
- **Problems** come with a fix where there's an obvious one: the name that was
  probably meant, an import that's missing, a unit, or `# Title` and `**bold**` from
  Markdown. Click it by the message, or press `Ctrl+.`. What's wrong can also be said
  right after the line it's in (_Settings > Editor_).
- **Rename** a label, a function or a variable everywhere with `F2`, in all of the
  project's files. It's refused if the new name would change what something else
  means.
- **`// TODO`** (and `FIXME`) stands out in a comment, and _Go to TODO…_ lists all of
  them in the project, `#todo[…]` included.
- **Move a section** by dragging its heading in the outline. Right-click the heading
  to raise or lower it a level with everything under it, or to move it to a file of
  its own, with the imports it needs.
- **Where you are** is in the title bar: the section, after the file. Click it to go to
  another.
- **References** (`Ctrl+Alt+R`) are picked from the document's sections, figures,
  equations and sources by what they say. What has no label yet gets one.
- **Sources** can be added by their DOI or arXiv number (_Add Source by DOI_ in the
  list of commands): Galley looks it up at [doi.org](https://doi.org), writes it to
  the project's `.bib` file and cites it.
- **Colors** show beside their `rgb(…)`; click one to pick another.
- **Your own snippets** complete by name, with places to fill in, or go around what's
  selected with _Insert Snippet_ (_Settings > Snippets_).
- **Format** a document with `Alt+Shift+F` (`⌃⇧F` on a Mac), or whenever you save it. This is
  [typstyle](https://typstyle-rs.github.io/typstyle/), built in.
- **Tables**: the toolbar's button asks for a size, and `Tab` goes from cell to cell.
  With the cursor in a table, it can insert, move and delete rows and columns.
- **Paste** tables from a spreadsheet, or formatted text from a web page or a
  word processor, and it becomes Typst. So do Markdown and LaTeX, formulas and a paper's
  own commands included; _Convert Markdown or LaTeX to Typst_ does that with what's in a
  file already. An address pasted over text makes it a link. `Ctrl+Shift+V` pastes only
  the text.
- **Symbols** (`Ctrl+Alt+S`) and **packages** from Typst Universe are inserted
  from a list. _Update Packages_ moves all of a project's imports to the newest
  versions.
- **Spelling** is checked once you turn it on (`F7`), in the text and not in code
  or math, and in the language the document says it's in (`#set text(lang: "de")`) unless
  you choose one. A project can have a language and words of its own. The dictionary is
  downloaded then, and what you write stays on your computer.
- **Words** are counted along the bottom, without code and math. Click there for how
  many each section has. A project can have a goal (_Settings > This Project_).
- **Focus mode** (`Ctrl+Alt+F`) leaves only the text on screen. It can dim all but
  the paragraph you're in.
- **After a crash**, text that wasn't saved is offered when you open the project
  again.
- **Tabs** show the files that are open. `Ctrl+W` closes one and `Ctrl+Shift+T` brings it
  back. _Settings > General_ can leave them out.
- **Find** in one file (`Ctrl+F`) or all of them (`Ctrl+Shift+F`), and replace.
- **Renaming or moving a file** changes the `#include`s, `#import`s and images that
  lead to it.
- **New projects** start from a few built-in templates, any on Typst Universe, or your
  own: _Save Project as Template_ makes one of the project that's open.

The **preview** follows the cursor, and a click in it goes to the source. It can scroll
along with the text too, and be on the right of it, on the left or below (_Settings >
Preview_). It can show single pages or spreads, zoom with `Ctrl`+wheel, go dark with the theme,
move to a window of its own for a second screen, and present full screen (`F5`).
The sidebar's **Pages** tab has small pictures of them all to get around by.
Right-click a page to copy it as an image or its text, export only that one or
present from there. The magnifier finds text on the pages, also what isn't in the
source like that, such as "Figure 3". **Export** (`Ctrl+E`) takes page ranges like `1-3, 7`, and `Ctrl+Alt+E`
does the last export again. It can also be done whenever you save. **Print** is in the
same panel, with the system's dialog.

A project can have **more than one document**, such as the books of a series. A chapter shows
in the one that includes it, set by that one's rules, with its page numbers and references.
A file of styles that several use shows in the one you were looking at.

The projects screen searches every project at once, in what's written as well as
in the names, and opens the file right there.

## Keyboard

`Ctrl+Shift+P` lists every command and its shortcut (`⌘` in place of `Ctrl` on a
Mac), and finds settings to change right there. All of them can be changed under _Settings >
Keyboard_, where anything that can be switched on and off can have one too. Some to know:

| Shortcut                     | What it does                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `Ctrl+Shift+E`               | Go from the visual editor to the page, and to the source                               |
| `Ctrl+P`                     | Go to a file                                                                           |
| `Ctrl+J`                     | Go to a heading                                                                        |
| `Ctrl+Alt+G`, `Ctrl+Alt+P`   | Go to a line, or a page                                                                |
| `Ctrl+.`                     | Fix the problem at the cursor                                                          |
| `F8`, `Shift+F8`             | Next and previous problem                                                              |
| `Alt+←`, `Alt+→`             | Back to where you were, and forward (`⌃-` and `⌃⇧-` on a Mac)                          |
| `Ctrl+Tab`                   | Back to the file before, or hold `Ctrl` to choose                                      |
| `Ctrl+D`, `Ctrl+Shift+L`     | Select the next occurrence as well, or all of them                                     |
| `Ctrl+Alt+↑`, `Ctrl+Alt+↓`   | Add a cursor above or below (`Alt`+click: anywhere)                                    |
| `Alt+Shift+→`, `Alt+Shift+←` | Grow the selection to what's around it, and shrink it again (`⌃⇧→` and `⌃⇧←` on a Mac) |
| `Alt+↑`, `Alt+↓`             | Move the line                                                                          |
| `Ctrl+Shift+[`               | Fold the section or the call you're in; again, what's around it                        |
| `Ctrl+Alt+1` to `3`          | Make the line a heading                                                                |
| `Ctrl+,`                     | Settings                                                                               |

## Settings

Besides fonts, themes, an accent color, which bars there are and what the editor
does while you type, there are:

- **The colors of each theme**: its background, text, headings, code and so on,
  one by one. Panels and fainter text follow the background and text.
- **When the preview updates**: as you type, after a pause, or on saving, which is
  calmer in a very long document.
- **Vim keys**, in the editor. Outside insert mode `Ctrl+D`, `Ctrl+F` and the like
  are Vim's; the other shortcuts stay. Line numbers can count from the cursor.
- **This Project**: what `sys.inputs` holds, and folders to look for fonts in.
  These are kept per project, on this computer.
- **Taking them with you**: _Export…_ under _Settings > General_ writes everything
  you've changed to a file, and _Import…_ reads it on another computer.

## Earlier versions

Galley keeps what a file was every few minutes while you change it, for three months
and only on this computer. Right-click a file and choose **Earlier Versions…** to see
what changed since, and to go back to one. This needs no Git, and can be turned off or
cleared under _Settings > General_.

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
npm run lint
npm test           # run the tests (needs Git; Git LFS and Chrome for some)
cargo test -p galley-engine
```

`npm run native:debug` builds the engine much faster, for working on it.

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
| `tests/`      | Tests of Git, the editors, and the phone's UI                      |
| `brand/`      | Logo, colours and typefaces                                        |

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
