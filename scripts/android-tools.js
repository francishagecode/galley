// What building for Android takes: the NDK's compilers, the processors it's for,
// and Git and Git LFS, which are built from their own sources with them.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The oldest Android it's for: `minSdk` in android/app/build.gradle.kts. */
const API = 30;

/** Processors, by Android's names: phones, and the emulator on most computers. */
export const ABIS = {
  "arm64-v8a": { triple: "aarch64-linux-android", machine: "aarch64", go: "arm64" },
  x86_64: { triple: "x86_64-linux-android", machine: "x86_64", go: "amd64" },
};

// To update: change the version, and take the checksum from
// https://www.kernel.org/pub/software/scm/git/sha256sums.asc
const GIT = {
  version: "2.56.1",
  sha256: "f0b0bf89264b9bd2e1c640363e7529643989da76281600473c50745cd34a607f",
};
const GIT_LFS = "v3.8.1"; // Go checks what it downloads by itself

export const jobs = String(Math.max(1, Math.min(6, availableParallelism() - 1)));

/** Runs a program, at low priority: these take all the computer can give. */
export function run(bin, args, { env, cwd = root } = {}) {
  const nice = process.platform !== "win32";
  const [command, rest] = nice ? ["nice", ["-n", "19", bin, ...args]] : [bin, args];
  execFileSync(command, rest, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
}

function has(bin, ...args) {
  try {
    execFileSync(bin, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** The SDK's folder. */
export function androidHome() {
  const home = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(process.env.HOME ?? "", "Android/Sdk"),
    path.join(process.env.HOME ?? "", "Library/Android/sdk"),
  ].find((dir) => dir && existsSync(path.join(dir, "platforms")));
  if (!home) throw new Error("No Android SDK found: set ANDROID_HOME (see android/README.md).");
  return home;
}

/** The version of the NDK the app is built with, from its Gradle file. */
function ndkVersion() {
  const gradle = readFileSync(path.join(root, "android/app/build.gradle.kts"), "utf8");
  return gradle.match(/ndkVersion = "([^"]+)"/)[1];
}

/** The NDK's compilers for `abi`: `{ cc, cxx, ar, strip }`. */
export function compilers(abi) {
  const version = ndkVersion();
  const prebuilt = path.join(androidHome(), "ndk", version, "toolchains/llvm/prebuilt");
  if (!existsSync(prebuilt)) {
    throw new Error(`The Android NDK ${version} isn't installed: sdkmanager "ndk;${version}"`);
  }
  const bin = path.join(prebuilt, readdirSync(prebuilt)[0], "bin");
  const cc = path.join(bin, `${ABIS[abi].triple}${API}-clang`);
  return {
    ...{ cc, cxx: `${cc}++` },
    ...{ ar: path.join(bin, "llvm-ar"), strip: path.join(bin, "llvm-strip") },
  };
}

function buildGit(abi, to) {
  const dir = path.join(root, "target/android-git");
  const name = `git-${GIT.version}`;
  const archive = path.join(dir, `${name}.tar.xz`);
  mkdirSync(dir, { recursive: true });
  const isWhole = () =>
    existsSync(archive) &&
    createHash("sha256").update(readFileSync(archive)).digest("hex") === GIT.sha256;
  if (!isWhole()) {
    const url = `https://www.kernel.org/pub/software/scm/git/${name}.tar.xz`;
    run("curl", ["-fL", "--retry", "3", "-o", archive, url]);
    if (!isWhole()) throw new Error(`${archive} isn't the Git it should be (its checksum).`);
  }
  const source = path.join(dir, abi);
  rmSync(source, { recursive: true, force: true });
  mkdirSync(source);
  run("tar", ["-xf", archive, "-C", source, "--strip-components=1"]);

  const { cc, ar, strip } = compilers(abi);
  // It only has to do what host/git.js asks of it: the web is git-remote-http's
  // (android/native/src/bin), and there are no scripts, manuals or translations.
  const without = ["CURL", "EXPAT", "OPENSSL", "GETTEXT", "ICONV", "PERL", "PYTHON", "TCLTK"];
  const settings = {
    ...{ uname_S: "Android", uname_M: ABIS[abi].machine },
    ...{ uname_O: "", uname_R: "", uname_P: "", uname_V: "" },
    ...{ CC: cc, AR: ar, STRIP: strip, PTHREAD_LIBS: "" },
    ...Object.fromEntries([...without, "RUST"].map((what) => [`NO_${what}`, "1"])),
    NO_INSTALL_HARDLINKS: "1",
    NO_REGEX: "NeedsStartEnd",
    HAVE_DEV_TTY: "1",
    CSPRNG_METHOD: "urandom",
    // The first is the shell while building, the second the one on Android.
    SHELL_PATH: "/bin/sh",
    SHELL_PATH_CQ_SQ: '"/system/bin/sh"',
    CFLAGS: `-Os -include ${path.join(root, "android/git/compat.h")}`,
  };
  const args = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
  run("make", ["-s", `-j${jobs}`, ...args, "git"], { cwd: source });
  run(strip, ["-o", to, path.join(source, "git")]);
  rmSync(source, { recursive: true, force: true });
}

function buildGitLfs(abi, to) {
  // Only for now: one that a cache brought back in parts would be taken for whole.
  const go = path.join(root, "target/android-git/go");
  rmSync(go, { recursive: true, force: true });
  run(
    "go",
    ["install", "-trimpath", "-ldflags=-s -w", `github.com/git-lfs/git-lfs/v3@${GIT_LFS}`],
    {
      env: {
        ...{ GOPATH: go, GOFLAGS: "-modcacherw", GOBIN: "" },
        ...{ GOOS: "android", GOARCH: ABIS[abi].go, CGO_ENABLED: "1", CC: compilers(abi).cc },
      },
    },
  );
  copyFileSync(path.join(go, "bin", `android_${ABIS[abi].go}`, "git-lfs"), to);
  rmSync(go, { recursive: true, force: true });
}

/**
 * Git and Git LFS for `abi`, built the first time: `{ git, lfs }`, their files.
 * Without Go there's no LFS, which only projects that use it miss.
 */
export function gitFor(abi) {
  const dir = path.join(root, "target/android-git/built");
  mkdirSync(dir, { recursive: true });
  const git = path.join(dir, `git-${GIT.version}-${abi}`);
  if (!existsSync(git)) buildGit(abi, git);
  const lfs = path.join(dir, `git-lfs-${GIT_LFS}-${abi}`);
  if (!existsSync(lfs)) {
    if (!has("go", "version")) {
      console.warn("Go isn't installed, so this build is without Git LFS.");
      return { git, lfs: null };
    }
    buildGitLfs(abi, lfs);
  }
  return { git, lfs };
}
