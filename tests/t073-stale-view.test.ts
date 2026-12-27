import assert from "node:assert/strict";
import test from "node:test";

import {
  RESPONSE_HOLD_MS,
  mountBattleScreen
} from "../packages/client/src/battle-screen.ts";
import {
  initialUiState,
  lockForCommand,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import type { MatchState } from "../packages/shared/src/model.ts";
import type { GameViewState } from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const START_MS = Date.parse(NOW);

function container(renders: string[]): HTMLElement {
  return {
    set innerHTML(html: string) {
      renders.push(html);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  } as unknown as HTMLElement;
}

// The defender's view before the attack, and once asked to defend.
function attackedViews(): { before: GameViewState; asked: GameViewState } {
  const created = createMatch({
    matchId: "stale-view",
    seed: "stale-view",
    now: NOW,
    players: [
      { playerId: "a", displayName: "A" },
      { playerId: "b", displayName: "B" }
    ]
  }).state;
  const actorId = created.activePlayerId!;
  const defenderId = actorId === "a" ? "b" : "a";
  const before: MatchState = {
    ...created,
    players: {
      ...created.players,
      [actorId]: {
        ...created.players[actorId]!,
        hand: [
          {
            instanceId: "club",
            cardDefinitionId: "bronze-club",
            dreamDisguiseCardDefinitionId: null
          }
        ]
      }
    }
  };
  const result = handleCommand(before, {
    type: "DECLARE_ACTION",
    matchId: before.matchId,
    commandId: "attack",
    actorId,
    expectedRevision: before.revision,
    occurredAt: NOW,
    cardInstanceIds: ["club"],
    learnedMiracleIds: [],
    targetPlayerId: defenderId
  });
  assert.ok(result.ok);
  return {
    before: projectGameView(before, defenderId),
    asked: projectGameView(result.state, defenderId)
  };
}

function mounted(view: GameViewState, locked = false) {
  const renders: string[] = [];
  const ui = synchronizeUiState(initialUiState(), view);
  const screen = mountBattleScreen(
    container(renders),
    view,
    locked ? lockForCommand(ui, "sent") : ui,
    {},
    { now: () => START_MS }
  );
  return { screen, last: () => renders.at(-1) ?? "" };
}

test("T-073 a command response older than the screen is ignored", () => {
  const { before, asked } = attackedViews();
  const { screen, last } = mounted(before);
  screen.updateView(asked);
  const defending = last();
  assert.equal(screen.getUiState().mode, "COMPOSING_REACTION");

  screen.updateView(before);
  assert.equal(last(), defending);
  assert.equal(screen.getUiState().revision, asked.revision);

  screen.rejectCommand(before);
  assert.equal(last(), defending);
  screen.dispose();
});

test("T-073 a realtime message older than the screen keeps the newer view", () => {
  const { before, asked } = attackedViews();
  const { screen, last } = mounted(before);
  screen.updateView(asked);
  const defending = last();
  for (const type of ["EVENT_BATCH", "FULL_SNAPSHOT"] as const) {
    screen.applyRealtimeMessage(
      type === "EVENT_BATCH"
        ? {
            type,
            matchId: before.matchId,
            afterEventSeq: 0,
            eventSeq: 1,
            events: [],
            snapshot: before
          }
        : {
            type,
            matchId: before.matchId,
            eventSeq: 1,
            reason: "INITIAL_SYNC",
            recentEvents: [],
            snapshot: before
          },
      START_MS
    );
    assert.equal(last(), defending, type);
  }
  screen.dispose();
});

test("T-073 a response for another match does not reach the screen", () => {
  const { before, asked } = attackedViews();
  const { screen, last } = mounted(before);
  const shown = last();
  screen.updateView({ ...asked, matchId: "previous-match" });
  assert.equal(last(), shown);
  screen.dispose();
});

test("T-073 a command that got no snapshot back unlocks the buttons", () => {
  const { asked } = attackedViews();
  const { screen } = mounted(asked, true);
  assert.equal(screen.getUiState().interactionLocked, true);
  screen.rejectCommand(null);
  assert.equal(screen.getUiState().interactionLocked, false);
  assert.equal(screen.getUiState().awaitingCommandId, null);
  assert.equal(screen.getUiState().mode, "COMPOSING_REACTION");
  screen.dispose();
});

test("T-073 a response ahead of the realtime stream waits for its events", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { before, asked } = attackedViews();
  const { screen } = mounted(before);
  screen.applyRealtimeMessage(
    {
      type: "FULL_SNAPSHOT",
      matchId: before.matchId,
      eventSeq: 1,
      reason: "INITIAL_SYNC",
      recentEvents: [],
      snapshot: before
    },
    START_MS
  );
  screen.updateView(asked);
  assert.equal(screen.getUiState().revision, before.revision);

  // Without the stream, the response is shown after a while.
  t.mock.timers.tick(RESPONSE_HOLD_MS);
  assert.equal(screen.getUiState().revision, asked.revision);
  screen.dispose();
});
