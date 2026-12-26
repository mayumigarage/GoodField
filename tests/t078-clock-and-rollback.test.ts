import assert from "node:assert/strict";
import test from "node:test";

import { mountBattleScreen } from "../packages/client/src/battle-screen.ts";
import {
  initialUiState,
  inputDeadlineRemainingSeconds,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import type {
  FullSnapshotReason,
  GameViewState,
  RealtimeFullSnapshot
} from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const SERVER_MS = Date.parse(NOW);

function view(): GameViewState {
  const { state } = createMatch({
    matchId: "t078",
    seed: "t078",
    mode: "ONLINE",
    now: NOW,
    players: ["a", "b"].map((playerId) => ({ playerId, displayName: playerId }))
  });
  return projectGameView(state, state.activePlayerId);
}

function snapshot(
  shown: GameViewState,
  reason: FullSnapshotReason,
  serverMs = SERVER_MS
): RealtimeFullSnapshot {
  return {
    type: "FULL_SNAPSHOT",
    matchId: shown.matchId,
    eventSeq: 1,
    reason,
    recentEvents: [],
    snapshot: shown,
    serverTime: new Date(serverMs).toISOString()
  };
}

function mounted(shown: GameViewState, clock: { ms: number }) {
  return mountBattleScreen(
    {
      set innerHTML(_html: string) {},
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    } as unknown as HTMLElement,
    shown,
    synchronizeUiState(initialUiState(), shown),
    {},
    { now: () => clock.ms }
  );
}

test("T-078 a device clock running ahead or behind keeps the full time", () => {
  const shown = view();
  assert.ok(shown.inputDeadlineAt);
  const fullSeconds = (Date.parse(shown.inputDeadlineAt) - SERVER_MS) / 1_000;
  for (const skewMs of [10 * 60_000, 40_000, -10 * 60_000]) {
    const clock = { ms: SERVER_MS + skewMs };
    const screen = mounted(shown, clock);
    try {
      // The clock may tick before the first message brings the server's time.
      screen.tick();
      screen.applyRealtimeMessage(snapshot(shown, "INITIAL_SYNC"));
      const ui = screen.getUiState();
      assert.equal(ui.mode, "COMPOSING_ACTION", `${skewMs}`);
      assert.equal(ui.interactionLocked, false);
      assert.equal(inputDeadlineRemainingSeconds(ui, clock.ms), fullSeconds);

      // The real deadline still closes the input.
      clock.ms += (fullSeconds + 20) * 1_000;
      screen.tick();
      assert.equal(screen.getUiState().interactionLocked, true);
      screen.applyRealtimeMessage(
        snapshot(shown, "INITIAL_SYNC", clock.ms - skewMs)
      );
      assert.equal(screen.getUiState().interactionLocked, true);
    } finally {
      screen.dispose();
    }
  }
});

test("T-078 a server that went back takes the screen with it", () => {
  const older = view();
  const newer = { ...older, revision: older.revision + 3 };
  const screen = mounted(newer, { ms: SERVER_MS });
  try {
    screen.applyRealtimeMessage(snapshot(older, "INITIAL_SYNC"));
    assert.equal(screen.getUiState().revision, newer.revision);
    screen.applyRealtimeMessage(snapshot(older, "CLIENT_AHEAD"));
    assert.equal(screen.getUiState().revision, older.revision);
    assert.equal(screen.getUiState().mode, "COMPOSING_ACTION");
  } finally {
    screen.dispose();
  }
});
