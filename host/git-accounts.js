// Sign-ins for Git servers, one per host: a user name and a token or password.
// Kept encrypted by the system's keychain; without one (some Linux setups)
// they're only kept until Galley quits, never written out in the clear.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export class AccountStore {
  /**
   * `vault` is the system's keychain: `available()`, `encrypt(text)` to a string
   * that's safe to write down, and `decrypt(string)` back.
   */
  constructor(file, vault) {
    this.file = file;
    this.vault = vault;
    this.session = new Map(); // host → { username, secret }, when they can't be saved
    this.saved = {}; // host → { username, secret: encrypted, base64 }
    try {
      this.saved = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // None yet.
    }
  }

  #write() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.saved, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  get(host) {
    const held = this.session.get(host);
    if (held) return held;
    const saved = Object.hasOwn(this.saved, host) ? this.saved[host] : null;
    if (!saved) return null;
    try {
      return { username: saved.username, secret: this.vault.decrypt(saved.secret) };
    } catch {
      return null; // the keychain is locked, or isn't the one it was saved with
    }
  }

  /** Keeps a sign-in; whether it will still be there after a restart. */
  set(host, { username, secret }) {
    this.remove(host);
    if (this.vault.available()) {
      try {
        this.saved[host] = { username, secret: this.vault.encrypt(secret) };
        this.#write();
        return true;
      } catch (e) {
        console.warn("saving the sign-in failed:", e);
        delete this.saved[host];
      }
    }
    this.session.set(host, { username, secret });
    return false;
  }

  remove(host) {
    this.session.delete(host);
    if (!Object.hasOwn(this.saved, host)) return;
    delete this.saved[host];
    this.#write();
  }

  list() {
    const hosts = new Set([...Object.keys(this.saved), ...this.session.keys()]);
    return [...hosts].sort().map((host) => ({
      host,
      username: (this.session.get(host) ?? this.saved[host]).username,
      saved: !this.session.has(host),
    }));
  }
}
