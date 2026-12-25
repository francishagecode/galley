// Starts Galley on the phone: first the app underneath (`window.galley`), then the
// window it shares with the desktop, and the phone's own interface around that.
import "./host.js";
import { boot, workspace } from "../../src/main.js";
import { createPhone } from "../../src/mobile/index.js";

createPhone(workspace);
await boot();
