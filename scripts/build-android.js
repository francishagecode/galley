// Builds the Android app:
//   npm run android                       a debug APK, for the emulator and phones
//   npm run android -- --install          … on the device that's connected
//   npm run android -- --release          signed APK and AAB (see android/README.md)
//   npm run android -- --parts            only what isn't Kotlin, for Android Studio
//   npm run android -- --abi arm64-v8a    for one kind of processor
//
// The app is a shell in Kotlin (android/app) around three parts made here: the
// interface (src/, android/web), the native side (engine/, android/native) and Git.
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { build } from "vite";
import { ABIS, androidHome, compilers, gitFor, jobs, root, run } from "./android-tools.js";

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const abis = flag("abi") ? args[args.indexOf("--abi") + 1].split(",") : Object.keys(ABIS);
for (const abi of abis) if (!ABIS[abi]) throw new Error(`No such processor: ${abi}`);

const android = path.join(root, "android");

function buildNative(abi) {
  const { triple } = ABIS[abi];
  const { cc, cxx, ar } = compilers(abi);
  const name = triple.replaceAll("-", "_");
  run(
    "cargo",
    [
      "build",
      "-p",
      "galley-android",
      "--lib",
      "--bin",
      "git-remote-http",
      "--release",
      "--target",
      triple,
      "-j",
      jobs,
    ],
    {
      // prettier-ignore
      env: {
      [`CC_${name}`]: cc,
      [`CXX_${name}`]: cxx,
      [`AR_${name}`]: ar,
      [`CARGO_TARGET_${name.toUpperCase()}_LINKER`]: cc,
    },
    },
  );
  // Android only lets an app run programs that came with it as "libraries".
  const to = path.join(android, "app/src/main/jniLibs", abi);
  mkdirSync(to, { recursive: true });
  const built = (file) => path.join(root, "target", triple, "release", file);
  copyFileSync(built("libgalley_android.so"), path.join(to, "libgalley_android.so"));
  copyFileSync(built("git-remote-http"), path.join(to, "libgit-remote-http.so"));
  const { git, lfs } = gitFor(abi);
  copyFileSync(git, path.join(to, "libgit.so"));
  if (lfs) copyFileSync(lfs, path.join(to, "libgit-lfs.so"));
}

if (!flag("no-web")) await build({ configFile: path.join(android, "vite.config.js") });
rmSync(path.join(android, "app/src/main/jniLibs"), { recursive: true, force: true });
for (const abi of abis) buildNative(abi);

if (!flag("parts")) {
  const tasks = flag("release") ? ["assembleRelease", "bundleRelease"] : ["assembleDebug"];
  if (flag("install")) tasks.push(flag("release") ? "installRelease" : "installDebug");
  run(path.join(android, "gradlew"), tasks, {
    cwd: android,
    env: { ANDROID_HOME: androidHome() },
  });
  const outputs = path.join(android, "app/build/outputs");
  if (flag("release")) {
    // Next to the desktop's installers, under a name to publish them with.
    const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const signed = process.env.GALLEY_KEYSTORE ? "" : "-unsigned";
    const to = path.join(root, "release");
    mkdirSync(to, { recursive: true });
    copyFileSync(
      path.join(outputs, `apk/release/app-release${signed}.apk`),
      path.join(to, `Galley-${version}${signed}.apk`),
    );
    copyFileSync(
      path.join(outputs, "bundle/release/app-release.aab"),
      path.join(to, `Galley-${version}${signed}.aab`),
    );
    console.log(`\nIn ${to}`);
  } else console.log(`\nIn ${outputs}`);
}
