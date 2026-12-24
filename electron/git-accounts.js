// Sign-ins for Git servers, one per host: a user name and a token or password.
// Kept encrypted by the system's keychain; without one (some Linux setups)
// they're only kept until Galley quits, never written out in the clear.
import { safeStorage } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

export class AccountStore {
  constructor(file) {
    this.file = file;
    this.session = new Map(); // host → { username, secret }, when they can't be saved
    this.saved = {}; // host → { username, secret: encrypted, base64 }
    try {
      this.saved = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // None yet.
    }
  }

  #canSave() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    // "Encrypted" with a password that's the same everywhere.
    return process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text";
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
      const secret = safeStorage.decryptString(Buffer.from(saved.secret, "base64"));
      return { username: saved.username, secret };
    } catch {
      return null; // the keychain is locked, or isn't the one it was saved with
    }
  }

  /** Keeps a sign-in; whether it will still be there after a restart. */
  set(host, { username, secret }) {
    this.remove(host);
    if (this.#canSave()) {
      try {
        const encrypted = safeStorage.encryptString(secret).toString("base64");
        this.saved[host] = { username, secret: encrypted };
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
