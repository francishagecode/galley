// Starts Galley on the phone: first the app underneath (`window.galley`), then the
// window it shares with the desktop, and the phone's own interface around that.
import "./host.js";

const { boot, workspace } = await import("../../src/main.js");
const { createPhone } = await import("../../src/mobile/index.js");

createPhone(workspace);
await boot();
