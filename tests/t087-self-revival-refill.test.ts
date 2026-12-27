import assert from "node:assert/strict";
import test from "node:test";

import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import type { CardInstance } from "../packages/shared/src/model.ts";

const NOW = "2026-12-27T00:00:00.000Z";

function card(instanceId: string, cardDefinitionId: string): CardInstance {
  return { instanceId, cardDefinitionId, dreamDisguiseCardDefinitionId: null };
}

function grantsAfterSelfAttack(hp: number): string[] {
  const { state } = createMatch({
    matchId: "t087",
    seed: "t087",
    mode: "TRAINING",
    now: NOW,
    players: ["a", "b"].map((playerId) => ({ playerId, displayName: playerId }))
  });
  const actorId = state.activePlayerId!;
  const result = handleCommand(
    {
      ...state,
      players: {
        ...state.players,
        [actorId]: {
          ...state.players[actorId]!,
          hp,
          hand: [card("club", "gold-club"), card("amulet", "sun-amulet")]
        }
      }
    },
    {
      type: "DECLARE_ACTION",
      matchId: state.matchId,
      commandId: "self-attack",
      expectedRevision: state.revision,
      occurredAt: NOW,
      actorId,
      cardInstanceIds: ["club"],
      targetPlayerId: actorId
    }
  );
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.equal(result.state.players[actorId]!.alive, true);
  return result.events.flatMap((event) =>
    event.type === "CARD_GRANTED" ? [event.playerId] : []
  );
}

test("T-087 an amulet used up by attacking oneself is refilled", () => {
  // BATTLE_SYSTEM_SPEC.md 8: one card for the weapon and one for the amulet.
  assert.equal(grantsAfterSelfAttack(1).length, 2);
  assert.equal(grantsAfterSelfAttack(99).length, 1);
});
