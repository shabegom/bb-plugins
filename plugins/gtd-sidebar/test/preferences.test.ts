import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeExpandedParentIds,
  decodeHiddenProjectIds,
  decodeOpenShelves,
  encodeStringArray,
  MAX_EXPANDED_PARENTS,
  sameIds,
  withExpandedParent,
} from "../lib/preferences.ts";

describe("preference decoding", () => {
  // The whole point of these decoders. They run inside `useState` initializers
  // and render-phase memos, where a throw makes bb retire the plugin for the
  // session and fall back to its built-in list — and a poisoned row would do
  // that on every mount, surviving reload and reinstall.
  it("never throws, whatever is stored", () => {
    const hostile = [
      undefined,
      "",
      "   ",
      "not json",
      "null",
      "true",
      "42",
      '"a string"',
      "{}",
      '{"hiddenProjectIds":["p1"]}',
      "[",
      "[1, 2, 3]",
      "[null]",
      '["ok", 5, null, {"nested": true}]',
      '["\\u0000"]',
    ];
    for (const raw of hostile) {
      assert.doesNotThrow(() => decodeHiddenProjectIds(raw), `hidden: ${String(raw)}`);
      assert.doesNotThrow(() => decodeOpenShelves(raw), `shelves: ${String(raw)}`);
    }
  });

  it("keeps the strings and drops everything else in a mixed array", () => {
    assert.deepEqual(decodeHiddenProjectIds('["b", 5, null, "a", {}]'), ["a", "b"]);
  });

  it("deduplicates and sorts, so an unchanged set compares equal", () => {
    assert.deepEqual(decodeHiddenProjectIds('["b", "a", "b"]'), ["a", "b"]);
    assert.ok(sameIds(decodeHiddenProjectIds('["b","a"]'), decodeHiddenProjectIds('["a","b"]')));
  });

  it("drops blank and whitespace-only ids rather than storing an unmatchable one", () => {
    assert.deepEqual(decodeHiddenProjectIds('["", "  ", "p1"]'), ["p1"]);
  });

  it("trims, so a padded id still matches the project it names", () => {
    assert.deepEqual(decodeHiddenProjectIds('[" p1 "]'), ["p1"]);
  });

  it("narrows shelves to the ones that exist, in a fixed order", () => {
    assert.deepEqual(decodeOpenShelves('["settled","snoozed"]'), ["snoozed", "settled"]);
    assert.deepEqual(decodeOpenShelves('["snoozed","bogus"]'), ["snoozed"]);
    assert.deepEqual(decodeOpenShelves("[]"), []);
  });

  it("round-trips through the encoder", () => {
    const ids = ["proj_b", "proj_a"];
    assert.deepEqual(decodeHiddenProjectIds(encodeStringArray(ids)), ["proj_a", "proj_b"]);
  });

  it("bounds a hostile list rather than pasting it into a Set on every render", () => {
    const huge = JSON.stringify(Array.from({ length: 5000 }, (_, index) => `p${index}`));
    assert.equal(decodeHiddenProjectIds(huge).length, 500);
  });
});

describe("sameIds", () => {
  it("is false when one set is a prefix of the other", () => {
    assert.equal(sameIds(["a"], ["a", "b"]), false);
    assert.equal(sameIds(["a", "b"], ["a"]), false);
  });

  it("is true for equal sorted sets, which is what suppresses a redundant write", () => {
    assert.equal(sameIds([], []), true);
    assert.equal(sameIds(["a", "b"], ["a", "b"]), true);
  });
});

describe("withExpandedParent", () => {
  const alive = () => true;

  it("adds the new parent", () => {
    assert.deepEqual(withExpandedParent([], "p1", alive), ["p1"]);
  });

  it("does not duplicate a parent already expanded", () => {
    const next = withExpandedParent(["p1"], "p1", alive);
    assert.deepEqual(next, ["p1"]);
  });

  /**
   * The regression this function exists for: writing past the cap used to lose
   * whichever id sorted last, so expanding a 51st parent wrote a value the
   * decoder then threw the new id out of. The disclosure never opened, and
   * clicking it again did exactly the same thing.
   */
  it("keeps the newly expanded parent when the set is full", () => {
    const full = Array.from({ length: MAX_EXPANDED_PARENTS }, (_, i) => `thr_${String(i).padStart(3, "0")}`);
    // Sorts after every existing id, which is the case that used to be dropped.
    const next = withExpandedParent(full, "thr_zzz", alive);
    assert.equal(next.length, MAX_EXPANDED_PARENTS);
    assert.ok(next.includes("thr_zzz"));
    const survived = decodeExpandedParentIds(encodeStringArray(next));
    assert.equal(survived.length, MAX_EXPANDED_PARENTS);
    assert.ok(survived.includes("thr_zzz"), "the id the user just clicked must survive the decoder");
  });

  it("spends dead parents before live ones to make room", () => {
    const full = Array.from({ length: MAX_EXPANDED_PARENTS }, (_, i) => `thr_${String(i).padStart(3, "0")}`);
    const dead = new Set(["thr_000", "thr_001"]);
    const next = withExpandedParent(full, "thr_zzz", (id) => !dead.has(id));
    assert.ok(next.includes("thr_zzz"));
    assert.ok(!next.includes("thr_000"));
    assert.ok(!next.includes("thr_001"));
    // Every live id kept, since dropping the two dead ones was enough.
    assert.ok(next.includes("thr_002"));
    assert.equal(next.length, MAX_EXPANDED_PARENTS - 1);
  });
});
