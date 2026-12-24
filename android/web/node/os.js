// `node:os`, the parts the shared code uses.
import { setup } from "../native.js";

export default {
  homedir: () => setup.dirs.home,
  tmpdir: () => setup.dirs.cache,
};
