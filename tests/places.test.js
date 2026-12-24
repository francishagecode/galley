// Going back to where a jump set off from.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { createPlaces } from "../src/places.js";

describe("jumping back and forward", () => {
  let now, places;
  const jump = (path, offset) => {
    places.leave();
    now = { path, offset };
  };
  beforeEach(() => {
    now = { path: "a", offset: 0 };
    places = createPlaces({ here: () => now, go: (place) => (now = place) });
  });

  it("goes back the way it came, and forward again", () => {
    jump("a", 1000);
    jump("b", 5);
    places.back();
    assert.deepEqual(now, { path: "a", offset: 1000 });
    places.back();
    assert.deepEqual(now, { path: "a", offset: 0 });
    assert.equal(places.canGoBack(), false);
    places.forward();
    places.forward();
    assert.deepEqual(now, { path: "b", offset: 5 });
    assert.equal(places.canGoForward(), false);
  });

  it("forgets the way forward after another jump", () => {
    jump("a", 1000);
    places.back();
    jump("c", 0);
    assert.equal(places.canGoForward(), false);
  });

  it("skips places the cursor is already at", () => {
    jump("a", 1000);
    now = { path: "a", offset: 20 };
    places.back(); // 0 is right here, and there's nothing before it
    assert.deepEqual(now, { path: "a", offset: 20 });
  });
});
