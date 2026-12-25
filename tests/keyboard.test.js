// android/web/keyboard.js: asking again for a keyboard that doesn't come.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { createKeyboard } from "../android/web/keyboard.js";

let asked, tell, keyboard, isComing, writing;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  asked = [];
  writing = true;
  globalThis.document = { activeElement: { matches: () => writing } };
  ({ keyboard, isComing } = createKeyboard({
    call: (command, { show }) => asked.push(show),
    listen: (type, listener) => (tell = (open) => listener({ open })),
  }));
});
afterEach(() => {
  mock.timers.reset();
  delete globalThis.document;
});

test("a keyboard that comes is asked for once", () => {
  keyboard(true);
  tell(true);
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true]);
});

test("one that doesn't is asked for again, but not forever", () => {
  keyboard(true);
  mock.timers.tick(1500);
  assert.deepEqual(asked, [true, true]);
  mock.timers.tick(1500);
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true, true, true]);
});

test("it's not asked for again once there's nothing to write in", () => {
  keyboard(true);
  writing = false;
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true]);
});

test("one that's put away stays away", () => {
  keyboard(true);
  tell(true);
  tell(false);
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true]);
  keyboard(true);
  keyboard(false);
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true, true, false]);
});

test("the one before, on its way out, isn't taken for this one", () => {
  tell(true); // over what's written; then a menu opens, and closes at once
  keyboard(true);
  tell(false);
  assert.ok(isComing());
  tell(true);
  assert.ok(!isComing());
  mock.timers.tick(10_000);
  assert.deepEqual(asked, [true]);
  tell(false); // and this is by whoever writes
  assert.ok(!isComing());
});

test("it's no longer coming after the last try", () => {
  keyboard(true);
  for (let i = 0; i < 3; i++) mock.timers.tick(1500);
  assert.ok(!isComing());
});
