# Galley for Android

The phone and the desktop are two apps from one codebase. What they share is most
of it; what's here is the rest.

| Path                     | What                                                                          |
| ------------------------ | ----------------------------------------------------------------------------- |
| [`../src`](../src)       | The interface of both. The phone's own part is `src/mobile/`                  |
| [`../host`](../host)     | The logic of both: projects, Git, accounts, files. In Node's terms            |
| [`../engine`](../engine) | Typst, for both                                                               |
| `native/`                | Rust: the engine, files, programs and the web, for Android                    |
| `web/`                   | The page's side: runs `host/` in the page, with Node's modules on top of Rust |
| `app/`                   | The app in Kotlin: the window, pickers, camera, sharing, the Files app        |
| `git/`                   | What building Git for Android takes                                           |

On the desktop, the interface talks to `host/` in Electron's main process. On the
phone there's no such process: `host/` runs in the page, its `node:fs` and the like
are thin modules (`web/node/`) over Rust, and so a fix there is a fix for both.

`src/main.js` knows of the phone only as `hooks`, places where `src/mobile/` steps
in. The desktop's bundle doesn't have any of `src/mobile/`.

## Working on it

Without a phone or an emulator, in a desktop browser with its phone view on:

```bash
npm run dev:android
```

That's the phone's interface on the real engine, files and Git, reloading as you
edit. It needs [Rust](https://rustup.rs) and Git. A stand-in plays the keyboard
(<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>K</kbd> puts it away), and `galleyDev.emit({
type: "back" })` in the console is the back gesture. Projects are in
`target/android-dev`.

`npm test` runs through it the same way, in Chrome (`tests/android-ui.test.js`).

What only Android can show has a test too: sharing, saving, printing, files from
other apps, the Git it came with. With a debug APK built and an emulator running:

```bash
npm run test:device
```

It never runs on a phone, as it starts by clearing the app's data. Every pull request
goes through it on Android 14 and 16, and keeps a picture of each step with the run.
There, the smaller build that's made for a release is tried as well.

## Building the app

You need:

- [Rust](https://rustup.rs), with
  `rustup target add aarch64-linux-android x86_64-linux-android`
- the Android SDK, with `ANDROID_HOME` set, and in it
  `sdkmanager "platforms;android-36" "ndk;29.0.14206865"`
- JDK 17 or newer
- [Go](https://go.dev/dl), for Git LFS; without it the app goes without
- `make`, `curl` and `tar`, for Git; so Linux, macOS or WSL

```bash
npm run android                  # a debug APK, in android/app/build/outputs/apk
npm run android -- --install     # … put on the device that's connected
npm run android -- --parts       # everything but the Kotlin, then open android/ in Android Studio
npm run android -- --abi x86_64  # only for the emulator, which is quicker
```

The first time takes a while: it builds Typst for each processor, and Git and Git
LFS from their sources. After that only what changed.

## Releases

Pushing a tag like `v1.2.0` makes a draft release, with the Android app in it once
the repository has a key to sign it with. Make one, and keep it: Android only
updates an app with a version signed by the same key.

```bash
keytool -genkeypair -keystore galley.jks -alias galley -keyalg RSA -keysize 4096 -validity 10000
base64 < galley.jks | tr -d '\n'
```

Then add two secrets to the repository, under Settings > Secrets and variables >
Actions: `ANDROID_KEYSTORE` (what the second command printed) and
`ANDROID_KEYSTORE_PASSWORD`. The release has an APK to install directly, and an AAB
for Google Play. To do it by hand, set `GALLEY_KEYSTORE` (the file) and
`GALLEY_KEYSTORE_PASSWORD`, and run `npm run android -- --release`.

The version is the one in `package.json`, for both apps.

## Keeping it up to date

There are no Android libraries to follow: the Kotlin uses only what's in Android
itself, and the web view updates by itself on people's phones. What's left:

- **Typst**, in `engine/Cargo.toml`: one change, for both apps.
- **Git and Git LFS**, at the top of `scripts/android-tools.js`: a version, and for
  Git its checksum. Worth doing when there's a security fix.
- **Android**, once a year: `targetSdk` and `compileSdk` in `app/build.gradle.kts`,
  for Google Play. Put the new version in `.github/workflows/ci.yml` as well, to see
  the app run on it first.
- **Gradle's plugin**, in `build.gradle.kts`, when Android Studio asks for it.

## Good to know

- Projects are folders in the app's own storage, which other apps get at through the
  system's Files app (`ProjectsProvider.kt`). The full access to storage that a
  folder elsewhere would need isn't something Google Play allows an editor.
- Git runs what a repository's settings say, so one that comes in with a folder or an
  archive keeps only settings that can't run anything (`web/disarm.js`).
- Android runs programs only from the folder for an app's libraries, so Git is
  installed as `libgit.so`, and links give it its name back (`GalleyApp.kt`).
- Git's own way to the web needs libcurl and OpenSSL. In their place is
  `native/src/bin/git-remote-http.rs`, a small helper on the same TLS as the rest,
  tested against real servers in `tests/git-web.test.js`.
- There's no SSH. Addresses for it are read as `https://` for the usual hosts
  (`app/src/main/assets/gitconfig`).
