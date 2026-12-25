// The dictionaries Chromium checks spelling with. It downloads them (from
// Google), and would get the system language's as soon as Galley starts, so it's
// told to use none until the settings ask for one.

const baseOf = (code) => code.split("-")[0];

/** The best of `available` language codes for `wanted` ones, the first that has any, or null. */
export function matchLanguage(wanted, available) {
  for (const code of wanted) {
    const match =
      available.find((it) => it === code) ??
      available.find((it) => it === baseOf(code)) ??
      available.find((it) => baseOf(it) === baseOf(code));
    if (match) return match;
  }
  return null;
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
   * (none on a Mac, where the system does all this) and the one in use, which is
   * null if there's no dictionary for it.
   */
  async use({ on, language = "" }) {
    const available = this.session.availableSpellCheckerLanguages;
    if (!available.length) return { available, language: null };
    // "en" is what the user has of it: British English, say.
    const own = this.system().filter((code) => !language || baseOf(code) === language);
    const code = on ? matchLanguage([...own, language || "en-US"], available) : null;
    if (!code) {
      this.session.setSpellCheckerLanguages([]);
      return { available, language: null };
    }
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
