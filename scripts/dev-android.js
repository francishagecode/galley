// `npm run dev:android`: the phone's interface in any browser, on the real
// engine, files and Git. Rust runs as a small server (android/native/examples/
// dev.rs) and the parts only Kotlin can do are stood in for (android/web/
// dev-app.js), so there's no need for an emulator or a device.
//
// Its projects are in target/android-dev, or in GALLEY_DEV_DIR.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, preview } from "vite";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Starts both servers; resolves to `{ url, dirs, close }`. With `built` the page is
 * built first, as it is for the app.
 */
export async function startAndroidDev({
  dir = path.join(root, "target/android-dev"),
  port = 1430,
  env = {},
  built = false,
} = {}) {
  const dirs = {
    data: path.join(dir, "data"),
    cache: path.join(dir, "cache"),
    home: path.join(dir, "data/home"),
    projects: path.join(dir, "data/Projects"),
    trash: path.join(dir, "data/Trash"),
    fonts: path.join(dir, "data/Fonts"),
  };
  for (const folder of Object.values(dirs)) mkdirSync(folder, { recursive: true });
  const setup = {
    dirs,
    version: "dev",
    env: { PATH: process.env.PATH, HOME: dirs.home, TMPDIR: dirs.cache, ...env },
  };

  const cargo = ["build", "-p", "galley-android", "--example", "dev"];
  execFileSync("cargo", cargo, { cwd: root, stdio: "inherit" });
  const nativePort = port + 1;
  const settings = { ...dirs, fonts: [dirs.fonts], env: setup.env };
  const rust = spawn(
    path.join(root, "target/debug/examples/dev"),
    [String(nativePort), JSON.stringify(settings)],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve, reject) => {
    rust.stdout.once("data", resolve);
    rust.once("exit", (code) => reject(new Error(`the native side ended (${code})`)));
  });

  const outDir = path.join(dir, "web");
  const serving = {
    port,
    strictPort: true,
    proxy: { "/native": `http://127.0.0.1:${nativePort}` },
  };
  const config = {
    configFile: path.join(root, "android/vite.config.js"),
    mode: "development",
    define: { __GALLEY_DEV_SETUP__: JSON.stringify(setup) },
    server: serving,
    preview: serving,
  };
  let server;
  if (built) {
    const options = { ...config, logLevel: "warn", build: { outDir } };
    await build(options);
    server = await preview(options);
  } else {
    server = await createServer(config);
    await server.listen();
  }
  return {
    dirs,
    url: server.resolvedUrls.local[0],
    async close() {
      rust.kill();
      await server.close();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url, dirs } = await startAndroidDev({ dir: process.env.GALLEY_DEV_DIR });
  console.log(`\n  Galley for Android: ${url}  (the browser's phone view suits it best)`);
  console.log(`  Projects: ${dirs.projects}\n`);
  process.on("SIGINT", () => process.exit());
}
