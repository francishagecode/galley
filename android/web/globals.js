// What Node has everywhere and the shared code in host/ counts on. Imported
// before any of it.
import { Buffer } from "buffer/";
import { setup } from "./native.js";

globalThis.Buffer = Buffer;
globalThis.process = {
  platform: "android",
  env: { ...setup.env },
  cwd: () => "/",
};
