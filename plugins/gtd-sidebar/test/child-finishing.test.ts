import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newlyFinishedIds, runningIds } from "../lib/child-finishing.ts";

const row = (id: string, running: boolean, needsYou = false) => ({ id, running, needsYou });

describe("newlyFinishedIds", () => {
  it("reports a child that was running and no longer is", () => {
    assert.deepEqual(newlyFinishedIds(new Set(["a"]), [row("a", false)]), ["a"]);
  });
  it("ignores children that are still running", () => {
    assert.deepEqual(newlyFinishedIds(new Set(["a"]), [row("a", true)]), []);
  });
  it("ignores children that were never running", () => {
    assert.deepEqual(newlyFinishedIds(new Set(), [row("a", false)]), []);
  });
  it("does not celebrate a child that now needs the user", () => {
    assert.deepEqual(newlyFinishedIds(new Set(["a"]), [row("a", false, true)]), []);
  });
  it("does not fire on first render", () => {
    assert.deepEqual(newlyFinishedIds(new Set(), [row("a", true), row("b", false)]), []);
  });
});

describe("runningIds", () => {
  it("excludes children holding a question", () => {
    assert.deepEqual([...runningIds([row("a", true), row("b", true, true), row("c", false)])], ["a"]);
  });
});
