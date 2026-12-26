import assert from "node:assert/strict";
import test from "node:test";

import { renderBattleScreen } from "../packages/client/src/battle-screen.ts";
import { createLocalMatchTransport } from "../packages/client/src/browser-app.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import { parseCreateRuntimeMatchRequest } from "../packages/server/src/runtime-match.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  deckSelectionFor,
  resolveDeckSelection,
  STANDARD_DECK_PRESET
} from "../packages/shared/src/deck-preset.ts";
import { NORMAL_GRANT_POOL } from "../packages/shared/src/cards.ts";
import type { EndTimeThreshold } from "../packages/shared/src/model.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const PLAYERS = ["a", "b"].map((playerId) => ({
  playerId,
  displayName: playerId,
  controller: "CPU" as const
}));

function header(endTimeThreshold: EndTimeThreshold | null): string {
  const { state } = createMatch({
    matchId: "t074-header",
    seed: "t074-header",
    mode: "TRAINING",
    endTimeThreshold,
    now: NOW,
    players: PLAYERS
  });
  const view = projectGameView(state, "a");
  return renderBattleScreen(view, synchronizeUiState(initialUiState(), view));
}

test("T-074 training asks the server for the end time it advertises", async () => {
  let body: unknown;
  const transport = createLocalMatchTransport(async (_input, init) => {
    body = JSON.parse(String(init?.body));
    return Response.json({ ok: false, message: "stop" }, { status: 400 });
  });
  await assert.rejects(
    transport.createMatch("Alice", 3, deckSelectionFor(STANDARD_DECK_PRESET))
  );
  assert.equal(parseCreateRuntimeMatchRequest(body).endTimeThreshold, 75);
});

test("T-074 the battle header shows the match's own end time", () => {
  assert.match(header(75), /終末 G\.F\.75/u);
  assert.doesNotMatch(header(null), /終末 G\.F\./u);
});

test("T-074 a deck of almost only armor ends once the end time comes", () => {
  const resolved = resolveDeckSelection({
    kind: "CUSTOM",
    preset: {
      ...STANDARD_DECK_PRESET,
      presetId: "user-armor",
      name: "防具まつり",
      cards: [
        ...NORMAL_GRANT_POOL
          .filter(({ value }) => value.category === "ARMOR")
          .map(({ key }) => ({ cardDefinitionId: key, weight: 100 })),
        { cardDefinitionId: "bronze-club", weight: 1 }
      ]
    }
  });
  assert.ok(resolved.ok);
  const { state } = createMatch({
    matchId: "t074-armor",
    seed: "t074-armor",
    mode: "TRAINING",
    endTimeThreshold: 75,
    deck: resolved.preset,
    now: NOW,
    players: PLAYERS
  });
  const result = advanceCpuControllers(state, NOW, 5_000);
  assert.equal(result.state.phase, "MATCH_ENDED");
  assert.equal(result.state.endTimeActive, true);
  assert.ok(result.state.gfCount >= 75);
  const demons = result.events.filter(({ type }) => type.startsWith("DEMON"));
  assert.ok(demons.length > 0);
  let gfCount = 0;
  for (const event of result.events) {
    if ("gfCount" in event) gfCount = Number(event.gfCount);
    if (event.type.startsWith("DEMON")) assert.ok(gfCount >= 75);
  }
});
