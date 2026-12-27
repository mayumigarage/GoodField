import assert from "node:assert/strict";
import test from "node:test";

import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  GameCommand,
  MatchState
} from "../packages/shared/src/model.ts";

const NOW = "2026-12-27T00:00:00.000Z";

// Selling and reflecting are both rare in the official decks, so this deck
// makes CPUs meet the reflected sale often.
function saleDeck(): DeckPreset {
  const validation = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t083",
    name: "t083",
    cards: ["bronze-club", "sell", "super-mirror"].map((cardDefinitionId) => ({
      cardDefinitionId,
      weight: 100
    }))
  });
  assert.ok(validation.ok);
  return validation.preset;
}

function cpuMatch(seed: string, deck?: DeckPreset): MatchState {
  return createMatch({
    matchId: seed,
    seed,
    mode: "TRAINING",
    ...(deck ? { deck } : {}),
    now: NOW,
    players: Array.from({ length: 6 }, (_, index) => ({
      playerId: `player-${index + 1}`,
      displayName: `Player ${index + 1}`,
      controller: "CPU" as const
    }))
  }).state;
}

function card(instanceId: string, cardDefinitionId: string): CardInstance {
  return { instanceId, cardDefinitionId, dreamDisguiseCardDefinitionId: null };
}

type Duel = { state: MatchState; actorId: string; targetId: string };

function duel(
  seed: string,
  actorHand: CardInstance[],
  targetHand: CardInstance[]
): Duel {
  const { state } = createMatch({
    matchId: seed,
    seed,
    mode: "TRAINING",
    now: NOW,
    players: ["a", "b"].map((playerId) => ({
      playerId,
      displayName: playerId
    }))
  });
  const actorId = state.activePlayerId!;
  const targetId = actorId === "a" ? "b" : "a";
  return {
    actorId,
    targetId,
    state: {
      ...state,
      players: {
        ...state.players,
        [actorId]: { ...state.players[actorId]!, hand: actorHand },
        [targetId]: { ...state.players[targetId]!, hand: targetHand }
      }
    }
  };
}

type Envelope = "matchId" | "commandId" | "expectedRevision" | "occurredAt";

type CommandBody = GameCommand extends infer Command
  ? Command extends GameCommand
    ? Omit<Command, Envelope>
    : never
  : never;

function send(state: MatchState, body: CommandBody) {
  return handleCommand(state, {
    ...body,
    matchId: state.matchId,
    commandId: `command-${state.revision}`,
    expectedRevision: state.revision,
    occurredAt: NOW
  } as GameCommand);
}

function accepted(state: MatchState, body: CommandBody) {
  const result = send(state, body);
  if (!result.ok) throw new Error(result.message);
  return result;
}

function react(state: MatchState, defenseCardInstanceIds: string[] = []) {
  assert.equal(state.pendingAction?.kind, "ATTACK");
  if (state.pendingAction?.kind !== "ATTACK") throw new Error("no attack");
  const { targetPlayerId, reactionId } = state.pendingAction.attack;
  return {
    type: "DECLARE_REACTION" as const,
    actorId: targetPlayerId,
    reactionId,
    defenseCardInstanceIds
  };
}

// The actor sells an artifact and the other player sends the sale back.
function reflectedSale(): Duel {
  const start = duel(
    "t083-sell",
    [
      card("sale", "sell"),
      card("product", "super-mirror"),
      card("spare", "super-mirror")
    ],
    [card("mirror", "super-mirror")]
  );
  const offered = accepted(start.state, {
    type: "SELL_CARD",
    actorId: start.actorId,
    cardInstanceId: "sale",
    productCardInstanceId: "product",
    targetPlayerId: start.targetId
  }).state;
  return { ...start, state: accepted(offered, react(offered, ["mirror"])).state };
}

test("T-083 CPU matches finish when a sale is reflected back", () => {
  for (const [seed, deck] of [
    ["wait-6-18", undefined],
    ["sell-2", saleDeck()],
    ["sell-3", saleDeck()]
  ] as const) {
    const advanced = advanceCpuControllers(cpuMatch(seed, deck), NOW, 20_000);
    assert.equal(advanced.state.phase, "MATCH_ENDED", seed);
  }
});

test("T-083 the artifact on sale cannot answer its own reflected sale", () => {
  const { state, actorId } = reflectedSale();
  const reaction = projectGameView(state, actorId).self?.legalActions.find(
    (action) => action.type === "DECLARE_REACTION"
  );
  assert.ok(reaction && reaction.type === "DECLARE_REACTION");
  assert.deepEqual(reaction.defenseCardInstanceIds, ["spare"]);
  assert.deepEqual(reaction.filterOnlyCardInstanceIds, []);
  assert.deepEqual(Object.keys(reaction.defenseValueByCardInstanceId), [
    "spare"
  ]);

  const before = structuredClone(state);
  const rejected = send(state, react(state, ["product"]));
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.code, "INVALID_CARD_SELECTION");
  assert.deepEqual(rejected.state, before);

  const forgiven = accepted(state, react(state)).state;
  assert.equal(forgiven.phase, "ACTION_SELECTION");
  assert.notEqual(forgiven.activePlayerId, actorId);
});

test("T-083 another reflection still delivers the sale", () => {
  const { state, targetId } = reflectedSale();
  const again = accepted(state, react(state, ["spare"])).state;
  const sold = accepted(again, react(again)).state;
  assert.ok(
    sold.players[targetId]!.hand.some(
      ({ instanceId }) => instanceId === "product"
    )
  );
});

test("T-083 a sale whose artifact is gone ends the turn", () => {
  const { state, actorId, targetId } = reflectedSale();
  const emptied: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actorId]: {
        ...state.players[actorId]!,
        hand: state.players[actorId]!.hand.filter(
          ({ instanceId }) => instanceId !== "product"
        )
      }
    }
  };
  const result = accepted(emptied, react(emptied));
  assert.ok(
    result.events.some(
      (event) =>
        event.type === "TRADE_RESOLVED" && event.resolution === "DECLINED"
    )
  );
  assert.equal(result.state.phase, "ACTION_SELECTION");
  assert.equal(result.state.activePlayerId, targetId);
  assert.equal(
    result.state.players[targetId]!.money,
    state.players[targetId]!.money
  );
});

// The purchase bounces twice, so both players draw before the offer is made.
function doubleReflectedPurchase(seed: string): Duel {
  const start = duel(
    seed,
    [card("purchase", "buy"), card("own-mirror", "super-mirror")],
    [card("mirror", "super-mirror"), card("goods", "bronze-club")]
  );
  const poor = start.state.players[start.actorId]!;
  let state: MatchState = {
    ...start.state,
    endTimeActive: true,
    players: {
      ...start.state.players,
      [start.actorId]: { ...poor, hp: 1, mp: 0, money: 100 }
    }
  };
  state = accepted(state, {
    type: "DECLARE_BUY",
    actorId: start.actorId,
    cardInstanceId: "purchase",
    targetPlayerId: start.targetId
  }).state;
  state = accepted(state, react(state, ["mirror"])).state;
  state = accepted(state, react(state, ["own-mirror"])).state;
  return { ...start, state };
}

test("T-083 a purchase that nobody could answer is declined", () => {
  for (const seed of ["t083-buy-1", "t083-buy-44"]) {
    const { state } = doubleReflectedPurchase(seed);
    const result = accepted(state, react(state));
    assert.ok(
      result.events.some(
        (event) =>
          event.type === "TRADE_RESOLVED" && event.resolution === "DECLINED"
      ),
      seed
    );
    assert.equal(
      result.events.some(({ type }) => type === "TRADE_OFFERED"),
      false,
      seed
    );
    assert.notEqual(result.state.phase, "TRADE_CONFIRMATION", seed);
  }
});
