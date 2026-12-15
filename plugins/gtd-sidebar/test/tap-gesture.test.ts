import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  beginPress,
  shouldOpenOnClick,
  TAP_SLOP_PX,
  trackMove,
} from "../lib/tap-gesture.ts";

describe("tap vs drag", () => {
  it("treats a still press as a tap", () => {
    const press = beginPress(100, 100);
    trackMove(press, 100, 100);
    assert.equal(press.moved, false);
    assert.equal(shouldOpenOnClick(press, 1), true);
  });

  it("tolerates a shaky hand inside the slop", () => {
    const press = beginPress(100, 100);
    trackMove(press, 100 + TAP_SLOP_PX - 1, 100);
    assert.equal(shouldOpenOnClick(press, 1), true);
  });

  it("stops being a tap once the pointer travels", () => {
    const press = beginPress(100, 100);
    trackMove(press, 100 + TAP_SLOP_PX + 1, 100);
    assert.equal(press.moved, true);
    assert.equal(shouldOpenOnClick(press, 1), false);
  });

  // The bug this exists for: press, drag out to engage the host's split
  // gesture, change your mind, drag back, release where you started. Start and
  // end are identical, so only a path-based measure catches it.
  it("catches an aborted drag that returns to its origin", () => {
    const press = beginPress(100, 100);
    trackMove(press, 600, 140);
    trackMove(press, 100, 100);
    assert.equal(press.moved, true, "a press that left must not forget it");
    assert.equal(shouldOpenOnClick(press, 1), false);
  });

  it("measures diagonally, not per axis", () => {
    const press = beginPress(0, 0);
    // 8px on each axis is under the slop alone but ~11.3px apart.
    trackMove(press, 8, 8);
    assert.equal(press.moved, true);
  });

  it("always opens for a keyboard click, whatever pointer history is stale", () => {
    // Enter on the focused anchor reports detail 0 and carries no pointer
    // history. A press left behind by an earlier aborted drag must not
    // swallow it, or the row breaks for anyone not using a mouse.
    const stale = beginPress(0, 0);
    trackMove(stale, 900, 900);
    assert.equal(shouldOpenOnClick(stale, 0), true);
    assert.equal(shouldOpenOnClick(null, 0), true);
  });

  it("opens when there is no press at all", () => {
    assert.equal(shouldOpenOnClick(null, 1), true);
  });

  it("ignores moves once null", () => {
    assert.doesNotThrow(() => trackMove(null, 5, 5));
  });
});
