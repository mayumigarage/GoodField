import assert from "node:assert/strict";
import test from "node:test";

import { chooseCpuCommand } from "../packages/server/src/cpu.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import { OFFICIAL_DECK_PRESETS } from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";
import type { LegalActionView } from "../packages/shared/src/protocol.ts";

const NOW = "2026-07-26T00:00:00.000Z";

type DeclareActionView = Extract<LegalActionView, { type: "DECLARE_ACTION" }>;
type DeclareReactionView = Extract<
  LegalActionView,
  { type: "DECLARE_REACTION" }
>;
type Setup = { state: MatchState; actorId: string; targetId: string };

function card(
  cardDefinitionId: string,
  dreamDisguiseCardDefinitionId: string | null = null
): CardInstance {
  return {
    instanceId: `i-${cardDefinitionId}`,
    cardDefinitionId,
    dreamDisguiseCardDefinitionId
  };
}

function setup(
  actor: Partial<PlayerState>,
  target: Partial<PlayerState> = { hand: [] }
): Setup {
  const { state } = createMatch({
    matchId: "t068",
    seed: "t068",
    mode: "TRAINING",
    now: NOW,
    players: ["alice", "bob"].map((playerId) => ({
      playerId,
      displayName: playerId,
      controller: "CPU" as const
    }))
  });
  const actorId = state.activePlayerId;
  assert.ok(actorId);
  const targetId = actorId === "alice" ? "bob" : "alice";
  return {
    actorId,
    targetId,
    state: {
      ...state,
      players: {
        ...state.players,
        [actorId]: { ...state.players[actorId]!, ...actor },
        [targetId]: { ...state.players[targetId]!, ...target }
      }
    }
  };
}

function legalActions(state: MatchState, playerId: string): LegalActionView[] {
  return projectGameView(state, playerId).self?.legalActions ?? [];
}

function declareViews({ state, actorId }: Setup): DeclareActionView[] {
  return legalActions(state, actorId).filter(
    (action): action is DeclareActionView => action.type === "DECLARE_ACTION"
  );
}

function declare(
  { state, actorId, targetId }: Setup,
  cardInstanceIds: string[],
  learnedMiracleIds: string[] = []
) {
  return handleCommand(state, {
    type: "DECLARE_ACTION",
    matchId: state.matchId,
    commandId: "declare",
    actorId,
    expectedRevision: state.revision,
    cardInstanceIds,
    learnedMiracleIds,
    targetPlayerId: targetId
  }, "CPU");
}

function attacked(attackCardId: string, target: Partial<PlayerState>): Setup {
  const start = setup({ hand: [card(attackCardId)] }, target);
  const result = declare(start, [`i-${attackCardId}`]);
  if (!result.ok) throw new Error(result.message);
  assert.equal(result.state.phase, "REACTION_SELECTION");
  return { ...start, state: result.state };
}

function reactionView({ state, targetId }: Setup): DeclareReactionView {
  const reaction = legalActions(state, targetId).find(
    (action): action is DeclareReactionView =>
      action.type === "DECLARE_REACTION"
  );
  assert.ok(reaction);
  return reaction;
}

test("T-068 counter rings are never offered as a declared attack", () => {
  for (const ringId of ["mars-ring", "saturn-ring"]) {
    const start = setup({ hand: [card(ringId), card("bronze-club")] });
    assert.deepEqual(
      declareViews(start).map(({ cardInstanceIds, additiveCardInstanceIds }) => [
        cardInstanceIds,
        additiveCardInstanceIds
      ]),
      [[["i-bronze-club"], []]]
    );
    const rejected = declare(start, [`i-${ringId}`]);
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, "INVALID_CARD_SELECTION");

    // The ring keeps its real use: answering an attack.
    const defended = attacked("bronze-club", { hand: [card(ringId)] });
    assert.deepEqual(reactionView(defended).defenseCardInstanceIds, [
      `i-${ringId}`
    ]);
  }
});

test("T-068 cost-cutting armor pays for attack miracles as offered", () => {
  for (const armorId of [
    "spiritual-socks",
    "spiritual-hood",
    "spiritual-sash"
  ]) {
    const fromHand = setup({ mp: 0, hand: [card("flame"), card(armorId)] });
    const learned = setup({
      mp: 0,
      hand: [card(armorId)],
      learnedMiracles: [
        { learnedMiracleId: "flame:learned", cardDefinitionId: "flame" }
      ]
    });
    for (const start of [fromHand, learned]) {
      const [offer, ...others] = declareViews(start);
      assert.ok(offer);
      assert.deepEqual(others, []);
      assert.ok(offer.cardInstanceIds.includes(`i-${armorId}`));
      const result = declare(
        start,
        offer.cardInstanceIds,
        offer.learnedMiracleIds
      );
      assert.equal(result.ok, true);
      if (!result.ok || result.state.pendingAction?.kind !== "ATTACK") return;
      assert.equal(result.state.pendingAction.attack.power, 10);
      assert.equal(result.state.pendingAction.attack.attackKind, "MIRACLE");
      const actor = result.state.players[start.actorId];
      assert.equal(actor?.mp, 0);
      // The armor is spent like any other source.
      assert.equal(
        actor?.hand.some(({ instanceId }) => instanceId === `i-${armorId}`),
        false
      );
      assert.equal(
        result.events.some(({ type }) => type === "MP_SPENT"),
        false
      );
    }
  }
});

test("T-068 ordinary armor still cannot join an attack", () => {
  const start = setup({ hand: [card("bronze-club"), card("iron-shield")] });
  const rejected = declare(start, ["i-bronze-club", "i-iron-shield"]);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.code, "INVALID_CARD_SELECTION");
});

test("T-068 CPUs do not defend with a card that needs the element filter", () => {
  // icicle is a water attack: iron-shield only works beside the curtain.
  const start = attacked("icicle", {
    hand: [card("rainbow-curtain"), card("iron-shield")]
  });
  const reaction = reactionView(start);
  assert.deepEqual(reaction.filterOnlyCardInstanceIds, ["i-iron-shield"]);

  for (let round = 0; round < 20; round += 1) {
    const command = chooseCpuCommand(
      projectGameView(start.state, start.targetId),
      { seed: `t068-filter-${round}`, occurredAt: NOW }
    );
    assert.equal(command?.type, "DECLARE_REACTION");
    if (command?.type !== "DECLARE_REACTION") return;
    assert.deepEqual(command.defenseCardInstanceIds, ["i-rainbow-curtain"]);
    assert.equal(handleCommand(start.state, command, "CPU").ok, true);
  }

  // The combination itself stays available to players who select both.
  const combined = handleCommand(start.state, {
    type: "DECLARE_REACTION",
    matchId: start.state.matchId,
    commandId: "combined",
    actorId: start.targetId,
    expectedRevision: start.state.revision,
    reactionId: reaction.reactionId,
    defenseCardInstanceIds: ["i-rainbow-curtain", "i-iron-shield"]
  }, "CPU");
  assert.equal(combined.ok, true);
});

test("T-068 a second primary attack is only offered beside an additive lead", () => {
  const start = setup({
    hand: [card("bronze-club"), card("blowgun"), card("spiritual-staff")]
  });
  const additivesOf = (instanceId: string): string[] | undefined =>
    declareViews(start).find(
      ({ cardInstanceIds }) => cardInstanceIds[0] === instanceId
    )?.additiveCardInstanceIds;
  assert.deepEqual(additivesOf("i-bronze-club"), ["i-blowgun"]);
  assert.deepEqual(additivesOf("i-blowgun"), ["i-spiritual-staff"]);
  assert.equal(
    declare(start, ["i-bronze-club", "i-spiritual-staff"]).ok,
    false
  );
  assert.equal(declare(start, ["i-blowgun", "i-spiritual-staff"]).ok, true);
});

test("T-068 a direct miracle is offered at most one cost cutter", () => {
  const hand = [
    card("spring"),
    card("spiritual-doll"),
    card("spiritual-hood")
  ];
  const [poor] = declareViews(setup({ mp: 0, hand }));
  assert.deepEqual(poor?.cardInstanceIds, ["i-spring", "i-spiritual-doll"]);
  assert.deepEqual(poor?.additiveCardInstanceIds, []);
  const [rich] = declareViews(setup({ mp: 50, hand }));
  assert.deepEqual(rich?.cardInstanceIds, ["i-spring"]);
  assert.deepEqual(rich?.additiveCardInstanceIds, [
    "i-spiritual-doll",
    "i-spiritual-hood"
  ]);
});

test("T-068 a dream disguise does not change the offered attacks", () => {
  const offers = [
    [card("spiritual-hood"), card("flame")],
    [card("spiritual-hood", "spiritual-sash"), card("flame")]
  ].map((hand) =>
    declareViews(setup({ mp: 0, calamities: { DREAM: true }, hand }))
  );
  assert.equal(offers[0]?.length, 1);
  assert.deepEqual(offers[1], offers[0]);
  assert.equal(JSON.stringify(offers[1]).includes("sash"), false);
});

test("T-068 CPU-only matches always finish", () => {
  for (const deck of OFFICIAL_DECK_PRESETS) {
    for (const playerCount of [2, 4]) {
      for (let round = 0; round < 20; round += 1) {
        const seed = `t068-${deck.presetId}-${playerCount}-${round}`;
        const { state } = createMatch({
          matchId: seed,
          seed,
          mode: "TRAINING",
          deck,
          now: NOW,
          players: Array.from({ length: playerCount }, (_, index) => ({
            playerId: `player-${index + 1}`,
            displayName: `Player ${index + 1}`,
            controller: "CPU" as const
          }))
        });
        const advanced = advanceCpuControllers(state, NOW, 20_000);
        assert.equal(advanced.state.phase, "MATCH_ENDED", seed);
      }
    }
  }
});
