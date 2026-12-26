import assert from "node:assert/strict";
import test from "node:test";

import { mountBattleScreen } from "../packages/client/src/battle-screen.ts";
import { effectScenarios } from "../packages/client/src/effects-gallery-scenarios.ts";
import { soundEffectForEvent } from "../packages/client/src/sound-effects.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import type { DomainEvent } from "../packages/shared/src/model.ts";

const base = {
  revision: 1,
  occurredAt: "2026-11-28T00:00:00.000Z",
  visibility: { scope: "PUBLIC" as const }
};

type Heard = { file: string; atMs: number };

// Plays one batch on a real battle screen and records what is heard, and when.
function listen(events: DomainEvent[]): Heard[] {
  const { view } = effectScenarios()[0]!.build(0);
  const heard: Heard[] = [];
  let clockMs = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "Audio");
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    value: class {
      volume = 0;
      private readonly source: string;
      constructor(source: string) {
        this.source = source;
      }
      play(): void {
        heard.push({
          file: this.source.replace("/sounds/", ""),
          atMs: clockMs
        });
      }
    }
  });
  const container = {
    set innerHTML(_html: string) {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  } as unknown as HTMLElement;
  const screen = mountBattleScreen(
    container,
    view,
    synchronizeUiState(initialUiState(), view),
    {},
    { now: () => clockMs }
  );
  try {
    screen.applyRealtimeMessage({
      type: "EVENT_BATCH",
      matchId: view.matchId,
      afterEventSeq: 0,
      eventSeq: events.at(-1)!.eventSeq,
      events,
      snapshot: view
    });
    while (!screen.isPresentationSettled()) {
      clockMs += 100;
      screen.tick(clockMs);
    }
  } finally {
    screen.dispose();
    if (original) Object.defineProperty(globalThis, "Audio", original);
    else Reflect.deleteProperty(globalThis, "Audio");
  }
  return heard;
}

const files = (heard: Heard[]): string[] => heard.map(({ file }) => file);

const turnOpened = (eventSeq: number, playerId: string): DomainEvent => ({
  ...base,
  eventSeq,
  type: "TURN_OPENED",
  playerId
});

const declared = (eventSeq: number): DomainEvent => ({
  ...base,
  eventSeq,
  type: "ACTION_DECLARED",
  playerId: "rival",
  actionType: "DECLARE_ACTION",
  targetPlayerId: "rival",
  actionCardDefinitionIds: ["spring"]
});

const cast = (eventSeq: number, playerId = "rival"): DomainEvent => ({
  ...base,
  eventSeq,
  type: "MIRACLE_CAST",
  playerId,
  learnedMiracleId: "learned",
  cardDefinitionId: "spring"
});

const removed = (
  eventSeq: number,
  reason: "CARD_EFFECT" | "HAND_REDRAW" = "CARD_EFFECT"
): DomainEvent => ({
  ...base,
  eventSeq,
  type: "ARTIFACT_REMOVED",
  playerId: "me",
  cardInstanceId: `card-${eventSeq}`,
  cardDefinitionId: "leather-cap",
  reason
});

test("events without a picture are still heard", () => {
  assert.deepEqual(files(listen([turnOpened(1, "me")])), ["client_turn.mp3"]);
  assert.deepEqual(files(listen([turnOpened(1, "rival")])), []);
  assert.deepEqual(
    files(
      listen([
        {
          ...base,
          eventSeq: 1,
          type: "MIRACLE_LEARNED",
          playerId: "me",
          cardInstanceId: "card",
          miracle: { learnedMiracleId: "learned", cardDefinitionId: "spring" }
        }
      ])
    ),
    ["mystery.mp3"]
  );
  assert.deepEqual(
    files(
      listen([
        {
          ...base,
          eventSeq: 1,
          type: "INPUT_TIMED_OUT",
          playerId: "me",
          inputDeadlineAt: base.occurredAt
        }
      ])
    ),
    ["alert.mp3"]
  );
});

test("a turn is announced after the effects before it have played", () => {
  const heard = listen([declared(1), turnOpened(2, "me")]);
  assert.deepEqual(files(heard), ["card.mp3", "client_turn.mp3"]);
  assert.ok(heard[1]!.atMs > heard[0]!.atMs);
});

test("removals reached together are heard once, and a redraw only as itself", () => {
  assert.deepEqual(files(listen([removed(1), removed(2), removed(3)])), [
    "item_remove.mp3"
  ]);
  assert.deepEqual(
    files(listen([removed(1, "HAND_REDRAW"), removed(2, "HAND_REDRAW")])),
    []
  );
});

test("a declared miracle is not doubled, but a miracle on its own sounds", () => {
  assert.equal(soundEffectForEvent(cast(2), "me", [declared(1)]), null);
  assert.equal(soundEffectForEvent(cast(3), "me", [declared(1), cast(2)]), null);
  // Another player's declaration does not cover a defense's miracle.
  assert.equal(soundEffectForEvent(cast(2, "me"), "me", [declared(1)]), "card");
  assert.equal(soundEffectForEvent(cast(1), "me"), "card");
  assert.deepEqual(files(listen([declared(1), cast(2)])), ["card.mp3"]);
});
