// The dictionaries Chromium checks spelling with. It downloads them (from
// Google), and would get the system language's as soon as Galley starts, so it's
// told to use none until the settings ask for one.

/** The best of `available` language codes for `wanted` ones, the first that has any. */
export function matchLanguage(wanted, available) {
  for (const code of wanted) {
    const [language] = code.split("-");
    const match =
      available.find((it) => it === code) ??
      available.find((it) => it === language) ??
      available.find((it) => it.split("-")[0] === language);
    if (match) return match;
  }
  return available.includes("en-US") ? "en-US" : (available[0] ?? null);
}

export class Dictionaries {
  /** `session` is Electron's, and `system` gives the languages the user prefers. */
  constructor(session, system) {
    this.session = session;
    this.system = system;
    this.ready = new Set();
    session.setSpellCheckerLanguages([]);
    session.on("spellcheck-dictionary-initialized", (_event, code) => this.ready.add(code));
  }

  /**
   * Checks spelling in `language` ("" for the system's) if `on`, once its
   * dictionary is there. Resolves to the languages there are to choose from
   * (none on a Mac, where the system does all this) and the one in use.
   */
  async use({ on, language = "" }) {
    const available = this.session.availableSpellCheckerLanguages;
    if (!available.length) return { available, language: null };
    if (!on) {
      this.session.setSpellCheckerLanguages([]);
      return { available, language: null };
    }
    const code = matchLanguage(language ? [language] : this.system(), available);
    const loaded = this.loaded(code);
    this.session.setSpellCheckerLanguages([code]);
    await loaded;
    return { available, language: code };
  }

  loaded(code) {
    if (this.ready.has(code)) return null;
    const { session } = this;
    return new Promise((resolve, reject) => {
      const stop = () => {
        session.off("spellcheck-dictionary-initialized", done);
        session.off("spellcheck-dictionary-download-failure", failed);
      };
      const done = (_event, which) => which === code && (stop(), resolve());
      const failed = (_event, which) =>
        which === code && (stop(), reject(new Error("The dictionary couldn't be downloaded.")));
      session.on("spellcheck-dictionary-initialized", done);
      session.on("spellcheck-dictionary-download-failure", failed);
    });
  }
}
