// Typst Universe's list of packages, for the package picker and completion. It
// is downloaded when it's first asked for, and kept for a day.

import { promises as fs } from "node:fs";

const INDEX_URL = "https://packages.typst.org/preview/index.json";
const THUMBNAILS_URL = "https://packages.typst.org/preview/thumbnails";
const MAX_AGE = 24 * 3600e3;

/** Orders versions like "0.10.2" by their numbers. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const by = (x[i] || 0) - (y[i] || 0);
    if (by) return by;
  }
  return 0;
}

/**
 * The newest version of each package in the index that Typst's version `typst`
 * can use, by name. Those with a template to start a project from say where its
 * files are.
 */
export function newestPackages(index, typst = null) {
  const newest = new Map();
  for (const entry of index) {
    if (typeof entry?.name !== "string" || typeof entry.version !== "string") continue;
    const { compiler, template } = entry;
    if (typst && typeof compiler === "string" && compareVersions(compiler, typst) > 0) continue;
    const known = newest.get(entry.name);
    if (!known || compareVersions(entry.version, known.version) > 0) {
      newest.set(entry.name, {
        name: entry.name,
        version: entry.version,
        description: typeof entry.description === "string" ? entry.description : "",
        keywords: Array.isArray(entry.keywords) ? entry.keywords.join(" ") : "",
        ...(typeof template?.path === "string" && typeof template.entrypoint === "string"
          ? { template: { path: template.path, entrypoint: template.entrypoint } }
          : {}),
      });
    }
  }
  return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export class PackageIndex {
  /**
   * `file` is where the list is kept, `fetch` how it's downloaded, and
   * `typst()` gives the version of Typst that the packages are for.
   */
  constructor({ file, fetch, typst = () => null }) {
    this.file = file;
    this.fetch = fetch;
    this.typst = typst;
  }

  /** How old the list on disk is in ms; Infinity without one. */
  async age() {
    const info = await fs.stat(this.file).catch(() => null);
    return info ? Date.now() - info.mtimeMs : Infinity;
  }

  /** The packages. Without a connection, the list from last time does. */
  async list() {
    const age = await this.age();
    if (age > MAX_AGE) {
      try {
        const response = await this.fetch(INDEX_URL);
        if (!response.ok) throw new Error(`the server answered ${response.status}`);
        const text = await response.text();
        if (!Array.isArray(JSON.parse(text))) throw new Error("it isn't a list of packages");
        // Written aside first, so a crash halfway doesn't leave half a list.
        await fs.writeFile(`${this.file}.new`, text);
        await fs.rename(`${this.file}.new`, this.file);
      } catch (e) {
        if (age === Infinity) {
          throw new Error(`Couldn't get the list of packages: ${e.message}`, { cause: e });
        }
      }
    }
    return newestPackages(JSON.parse(await fs.readFile(this.file, "utf8")), await this.typst());
  }

  /** A picture of a template's first page, as a data URL; null if there's none. */
  async thumbnail({ name, version }) {
    const file = `${encodeURIComponent(name)}-${encodeURIComponent(version)}-small.webp`;
    const response = await this.fetch(`${THUMBNAILS_URL}/${file}`).catch(() => null);
    if (!response?.ok) return null;
    const image = Buffer.from(await response.arrayBuffer());
    return `data:image/webp;base64,${image.toString("base64")}`;
  }
}
