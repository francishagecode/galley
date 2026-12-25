// Builds the interface for the Android app: the same page as the desktop's,
// with android/web/host.js in it to do the work of Electron's main process.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = (file) => path.join(here, "web", file);

export default defineConfig(({ command, mode }) => ({
  root: path.join(here, ".."),
  clearScreen: false,
  resolve: {
    alias: [
      // What host/ uses of Node, in terms of the app's own files and programs.
      { find: "node:fs/promises", replacement: web("node/fs-promises.js") },
      { find: "node:fs", replacement: web("node/fs.js") },
      { find: "node:path", replacement: web("node/path.js") },
      { find: "node:os", replacement: web("node/os.js") },
      { find: "node:crypto", replacement: web("node/crypto.js") },
      { find: /^\.\/spawn\.js$/, replacement: web("spawn.js") },
    ],
  },
  plugins: [
    {
      name: "galley-android-host",
      // Ahead of the page's own script, which counts on `window.galley`.
      transformIndexHtml: {
        order: "pre",
        handler: (html) =>
          html
            .replace(
              '<script type="module" src="/src/main.js">',
              (mode === "production"
                ? ""
                : '<script type="module" src="/android/web/dev-app.js"></script>') +
                '<script type="module" src="/android/web/main.js">',
            )
            // Not the desktop's layout while the scripts load. No icon to look for either.
            .replace("<body>", '<body class="phone booting">')
            .replace("</head>", '<link rel="icon" href="data:," /></head>')
            .replace(
              "width=device-width, initial-scale=1.0",
              "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no",
            ),
      },
    },
  ],
  build: {
    outDir: path.join(here, "app/build/web"),
    emptyOutDir: true,
    // The WebView updates itself, on every Android version Galley runs on.
    target: "chrome111",
    chunkSizeWarningLimit: 2000,
  },
  // Vite would leave nothing of it in a build, and Git needs its settings.
  define: command === "build" ? { "process.env": "globalThis.process.env" } : {},
}));
