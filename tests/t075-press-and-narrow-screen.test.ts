import assert from "node:assert/strict";
import test from "node:test";

import {
  BATTLE_SCREEN_STYLES,
  CLICK_AFTER_RELEASE_MS,
  PRESS_HOLD_LIMIT_MS,
  PressGuard,
  mountBattleScreen,
  sameButtonAfterRedraw
} from "../packages/client/src/battle-screen.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const START_MS = Date.parse(NOW);

function guard() {
  let draws = 0;
  const pressGuard = new PressGuard(() => {
    draws += 1;
  });
  return { pressGuard, draws: () => draws };
}

test("T-075 a redraw waits for the click of a pressed button", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pressGuard, draws } = guard();
  pressGuard.requestDraw();
  assert.equal(draws(), 1);

  pressGuard.press(1);
  pressGuard.requestDraw();
  pressGuard.requestDraw();
  pressGuard.release(1);
  assert.equal(draws(), 1);
  assert.equal(pressGuard.end(), true);
  assert.equal(draws(), 2);

  // The click's own redraw is not held back, and nothing is drawn twice.
  pressGuard.requestDraw();
  assert.equal(draws(), 3);
  t.mock.timers.tick(PRESS_HOLD_LIMIT_MS * 2);
  assert.equal(draws(), 3);
});

test("T-075 a press without a waiting redraw leaves the click alone", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pressGuard, draws } = guard();
  pressGuard.press(1);
  pressGuard.release(1);
  assert.equal(pressGuard.end(), false);
  assert.equal(draws(), 0);
});

test("T-075 redraws go on after every press that brings no click", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const cancelled = guard();
  cancelled.pressGuard.press(1);
  cancelled.pressGuard.requestDraw();
  cancelled.pressGuard.cancel(1);
  assert.equal(cancelled.draws(), 1);

  const outside = guard();
  outside.pressGuard.press(1);
  outside.pressGuard.requestDraw();
  outside.pressGuard.release(1);
  t.mock.timers.tick(CLICK_AFTER_RELEASE_MS);
  assert.equal(outside.draws(), 1);

  // The release was never reported.
  const endless = guard();
  endless.pressGuard.press(1);
  endless.pressGuard.requestDraw();
  t.mock.timers.tick(PRESS_HOLD_LIMIT_MS - 1);
  assert.equal(endless.draws(), 0);
  t.mock.timers.tick(1);
  assert.equal(endless.draws(), 1);
  endless.pressGuard.requestDraw();
  assert.equal(endless.draws(), 2);
});

test("T-075 a second finger does not end the press of the first", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pressGuard, draws } = guard();
  pressGuard.press(1);
  pressGuard.requestDraw();
  pressGuard.cancel(2);
  pressGuard.release(2);
  t.mock.timers.tick(CLICK_AFTER_RELEASE_MS);
  assert.equal(draws(), 0);
  pressGuard.cancel(1);
  assert.equal(draws(), 1);
});

test("T-075 a disposed screen is not drawn by a press that was held", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pressGuard, draws } = guard();
  pressGuard.press(1);
  pressGuard.requestDraw();
  pressGuard.dispose();
  t.mock.timers.tick(PRESS_HOLD_LIMIT_MS);
  assert.equal(draws(), 0);
});

test("T-075 a held click goes only to the same, still enabled button", () => {
  const button = (dataset: Record<string, string>, disabled = false) => ({
    dataset,
    disabled
  });
  const pressed = button({ selectCard: "b" });
  const same = button({ selectCard: "b" });
  assert.equal(
    sameButtonAfterRedraw(pressed, [button({ selectCard: "a" }), same]),
    same
  );
  assert.equal(
    sameButtonAfterRedraw(pressed, [button({ selectCard: "b" }, true)]),
    null
  );
  // The same card is now offered for something else.
  assert.equal(
    sameButtonAfterRedraw(pressed, [button({ selectDefenseCard: "b" })]),
    null
  );
  assert.equal(sameButtonAfterRedraw(pressed, []), null);
});

test("T-075 pointing at a card changes the detail but not the hand", () => {
  const view = projectGameView(
    createMatch({
      matchId: "press",
      seed: "press",
      now: NOW,
      players: [
        { playerId: "a", displayName: "A" },
        { playerId: "b", displayName: "B" }
      ]
    }).state,
    "a"
  );
  const cardId = view.self!.hand[0]!.cardDefinitionId;
  const renders: string[] = [];
  const details: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const container = {
    set innerHTML(html: string) {
      renders.push(html);
    },
    querySelector: (selector: string) =>
      selector === ".gf-miracles"
        ? {
            insertAdjacentHTML: (_: string, html: string) => {
              details.push(html);
            }
          }
        : null,
    querySelectorAll: () => [],
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.set(type, listener);
    },
    removeEventListener: () => undefined
  } as unknown as HTMLElement;
  class FakeElement {
    closest() {
      return { dataset: { cardDefinitionId: cardId } };
    }
  }
  const globals = globalThis as { Element?: unknown };
  const original = globals.Element;
  globals.Element = FakeElement;
  try {
    const screen = mountBattleScreen(
      container,
      view,
      synchronizeUiState(initialUiState(), view),
      {},
      { now: () => START_MS }
    );
    assert.equal(renders.length, 1);
    listeners.get("mouseover")?.({ target: new FakeElement() });
    listeners.get("focusin")?.({ target: new FakeElement() });
    assert.equal(renders.length, 1);
    assert.equal(details.length, 1);
    assert.match(details[0]!, new RegExp(`data-card-definition-id="${cardId}"`));

    // A later redraw keeps the same detail.
    screen.updateView(view);
    assert.equal(renders.length, 2);
    assert.match(renders[1]!, /data-card-detail/u);
    screen.dispose();
  } finally {
    globals.Element = original;
  }
});

test("T-075 the board has an upright and a sideways phone layout", () => {
  assert.match(
    BATTLE_SCREEN_STYLES,
    /@media \(orientation: portrait\) and \(max-width: 700px\)/u
  );
  assert.match(
    BATTLE_SCREEN_STYLES,
    /@media \(orientation: landscape\) and \(max-width: 1079px\) and \(max-height: 500px\) \{\s*\.gf-battle-screen \{\s*inline-size: min\(1080px, 100%, 150svh\);/u
  );
  assert.match(BATTLE_SCREEN_STYLES, /--gf-px: min\(1px, 100cqi \/ 1080\);/u);
});
