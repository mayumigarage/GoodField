import assert from "node:assert/strict";
import test from "node:test";

import {
  actionCardStatus,
  actionPreview,
  defenseCardStatus,
  defenseMiracleStatus,
  initialUiState,
  learnedMiracleStatus,
  prepareDeclareActionSubmission,
  prepareReactionSubmission,
  reactionPreview,
  selectActionCard,
  selectDefenseCard,
  selectDefenseMiracle,
  selectLearnedMiracle,
  selectTarget,
  synchronizeUiState,
  type UiInteractionState
} from "../packages/client/src/ui-machine.ts";
import { chooseCpuCommand } from "../packages/server/src/cpu.ts";
import {
  createMatch,
  handleCommand,
  pendingInputPlayerId
} from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import {
  NORMAL_GRANT_POOL,
  STANDARD_CARD_DEFINITIONS
} from "../packages/shared/src/cards.ts";
import type { CardDefinition } from "../packages/shared/src/card-types.ts";
import {
  OFFICIAL_DECK_PRESETS,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";
import type { GameViewState } from "../packages/shared/src/protocol.ts";
import { SPECIAL_CARDS, specialDeck } from "./fixtures/custom-special-cards.ts";

const NOW = "2026-12-27T00:00:00.000Z";

const SELF_TARGET = "自分への攻撃には追加できません";
const ONE_KIND = "止める・返す・弾くは1種類だけ選べます";
const NO_MP = "MPが不足しています";

/** A small seeded generator, for the hands of the test only. */
function numbers(seed: number): (below: number) => number {
  let value = seed;
  return (below) => {
    value = (Math.imul(value, 1_103_515_245) + 12_345) >>> 0;
    return (value >>> 8) % below;
  };
}

function start(seed: string, deck?: DeckPreset, playerCount = 3): MatchState {
  return createMatch({
    matchId: seed,
    seed,
    mode: "TRAINING",
    now: NOW,
    ...(deck ? { deck } : {}),
    players: Array.from({ length: playerCount }, (_, index) => ({
      playerId: `p${index + 1}`,
      displayName: `P${index + 1}`,
      controller: "HUMAN" as const
    }))
  }).state;
}

function withPlayer(
  state: MatchState,
  playerId: string,
  change: Partial<PlayerState>
): MatchState {
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: { ...state.players[playerId]!, ...change }
    }
  };
}

function card(cardDefinitionId: string, copy = 0): CardInstance {
  return {
    instanceId: `i-${cardDefinitionId}-${copy}`,
    cardDefinitionId,
    dreamDisguiseCardDefinitionId: null
  };
}

type Source = { id: string; learned: boolean };

function sourcesOf(view: GameViewState): Source[] {
  return [
    ...(view.self?.hand ?? []).map(({ instanceId }) => ({
      id: instanceId,
      learned: false
    })),
    ...(view.self?.learnedMiracles ?? []).map(({ learnedMiracleId }) => ({
      id: learnedMiracleId,
      learned: true
    }))
  ];
}

/** Presses a card only if its button is not disabled, like a browser. */
function press(
  ui: UiInteractionState,
  view: GameViewState,
  { id, learned }: Source,
  refusals: Map<string, number>
): UiInteractionState | null {
  const reacts = ui.mode === "COMPOSING_REACTION";
  const status = (reacts
    ? learned ? defenseMiracleStatus : defenseCardStatus
    : learned ? learnedMiracleStatus : actionCardStatus)(ui, view, id);
  if (!status.selectable) {
    const reason = status.invalidReason ?? "";
    refusals.set(reason, (refusals.get(reason) ?? 0) + 1);
    return null;
  }
  return (reacts
    ? learned ? selectDefenseMiracle : selectDefenseCard
    : learned ? selectLearnedMiracle : selectActionCard)(ui, id, view);
}

/** Every one- and two-source selection must be accepted once confirmable. */
function checkEverySelection(
  state: MatchState,
  refusals: Map<string, number>
): number {
  const playerId = pendingInputPlayerId(state);
  assert.ok(playerId);
  const view = projectGameView(state, playerId);
  const idle = synchronizeUiState(initialUiState(), view);
  if (!["COMPOSING_ACTION", "COMPOSING_REACTION"].includes(idle.mode)) return 0;
  const sources = sourcesOf(view);
  const enemy = view.players.find(
    (player) => player.alive && player.playerId !== playerId
  )?.playerId;
  const sent = new Set<string>();
  const confirm = (ui: UiInteractionState): void => {
    const prepared = ui.mode === "COMPOSING_REACTION"
      ? prepareReactionSubmission(ui, view, () => "confirm")
      : prepareDeclareActionSubmission(ui, view, () => "confirm");
    const preview = ui.mode === "COMPOSING_REACTION"
      ? reactionPreview(ui, view)
      : actionPreview(ui, view);
    if (!prepared) {
      const reason = preview.invalidReason ?? "";
      refusals.set(reason, (refusals.get(reason) ?? 0) + 1);
      return;
    }
    const key = JSON.stringify(prepared.command);
    if (sent.has(key)) return;
    sent.add(key);
    const result = handleCommand(state, prepared.command, "HUMAN");
    if (!result.ok) {
      const names = sources
        .filter(({ id }) => key.includes(id))
        .map(({ id }) => id);
      assert.fail(`${state.matchId}: ${result.message}: ${names} ${key}`);
    }
  };
  const confirmForTargets = (ui: UiInteractionState): void => {
    confirm(ui);
    if (ui.mode === "COMPOSING_REACTION") return;
    for (const target of [playerId, enemy]) {
      if (target) confirm(selectTarget(ui, target, view));
    }
  };
  for (const first of sources) {
    const one = press(idle, view, first, refusals);
    if (!one) continue;
    confirmForTargets(one);
    // The target can be chosen before the second source, too.
    const aimed = one.mode === "COMPOSING_REACTION"
      ? [one]
      : [one, selectTarget(one, playerId, view)];
    for (const from of aimed) {
      for (const second of sources) {
        const two = press(from, view, second, refusals);
        if (two) confirmForTargets(two);
      }
    }
  }
  return sent.size;
}

const RICH_POOL = STANDARD_CARD_DEFINITIONS.filter(
  ({ category, instructions }) =>
    ["WEAPON", "ARMOR", "GOODS", "MIRACLE"].includes(category) &&
    instructions.some(({ kind }) => kind === "SPECIAL" || kind === "HIT_RATE")
).map(({ cardDefinitionId }) => cardDefinitionId);

type Pools = {
  rich: readonly string[];
  any: readonly string[];
  miracles: readonly string[];
};

const STANDARD_POOLS: Pools = {
  rich: RICH_POOL,
  any: NORMAL_GRANT_POOL.map(({ key }) => key),
  miracles: STANDARD_CARD_DEFINITIONS
    .filter(({ category }) => category === "MIRACLE")
    .map(({ cardDefinitionId }) => cardDefinitionId)
};

/** The same input with a hand full of cards that combine in special ways. */
function withRichHand(
  state: MatchState,
  pick: (below: number) => number,
  pools: Pools = STANDARD_POOLS
): MatchState {
  const playerId = pendingInputPlayerId(state)!;
  return withPlayer(state, playerId, {
    mp: pick(16),
    hand: Array.from({ length: 8 }, (_, index) => {
      const pool = index < 6 ? pools.rich : pools.any;
      return card(pool[pick(pool.length)]!, index);
    }),
    learnedMiracles: Array.from({ length: 3 }, (_, index) => ({
      learnedMiracleId: `learned-${index}`,
      cardDefinitionId: pools.miracles[pick(pools.miracles.length)]!
    }))
  });
}

test("T-098 whatever the screen can confirm, the server accepts", () => {
  const refusals = new Map<string, number>();
  let confirmed = 0;
  let disguised = 0;
  let reactions = 0;
  const decks = [undefined, ...OFFICIAL_DECK_PRESETS.slice(-1)];
  const repeats = Number(process.env.GOODFIELD_AGREEMENT_REPEATS ?? 2);
  for (let round = 0; round < decks.length * repeats; round += 1) {
    const deck = decks[round % decks.length];
    const pick = numbers(98 + round);
    let state = start(`t098-${round}`, deck);
    if (Math.floor(round / decks.length) % 2 === 0) {
      // Dreaming players are granted cards with a false face.
      for (const playerId of Object.keys(state.players)) {
        state = withPlayer(state, playerId, { calamities: { DREAM: true } });
      }
    }
    for (let turn = 0; turn < 30 && state.phase !== "MATCH_ENDED"; turn += 1) {
      const playerId = pendingInputPlayerId(state);
      assert.ok(playerId);
      if (state.phase === "REACTION_SELECTION") reactions += 1;
      if (
        state.players[playerId]!.hand.some(
          ({ dreamDisguiseCardDefinitionId }) => dreamDisguiseCardDefinitionId
        )
      ) {
        disguised += 1;
      }
      confirmed += checkEverySelection(state, refusals);
      confirmed += checkEverySelection(withRichHand(state, pick), refusals);
      const command = chooseCpuCommand(projectGameView(state, playerId), {
        seed: `t098-${round}-${turn}`,
        occurredAt: NOW
      });
      assert.ok(command);
      const result = handleCommand(state, command, "HUMAN");
      assert.ok(result.ok);
      state = result.state;
    }
  }
  if (process.env.GOODFIELD_MEASURE) {
    console.log({ confirmed, disguised, reactions, refusals });
  }
  assert.ok(confirmed > 2_000, String(confirmed));
  assert.ok(disguised > 5 && reactions > 10, `${disguised} ${reactions}`);
  for (const reason of [SELF_TARGET, NO_MP, ONE_KIND]) {
    assert.ok((refusals.get(reason) ?? 0) > 0, reason);
  }
});

test("T-098 the same with custom cards that have every special", () => {
  const deck = specialDeck();
  const ids = SPECIAL_CARDS.map(({ cardDefinitionId }) => cardDefinitionId);
  const miracles = SPECIAL_CARDS
    .filter(({ category }) => category === "MIRACLE")
    .map(({ cardDefinitionId }) => cardDefinitionId);
  const pools: Pools = {
    rich: ids,
    any: [...ids, ...STANDARD_POOLS.rich],
    miracles
  };
  const refusals = new Map<string, number>();
  let confirmed = 0;
  let reactions = 0;
  for (let round = 0; round < 4; round += 1) {
    const pick = numbers(980 + round);
    let state = start(`t098-special-${round}`, deck);
    for (let turn = 0; turn < 30 && state.phase !== "MATCH_ENDED"; turn += 1) {
      const playerId = pendingInputPlayerId(state);
      assert.ok(playerId);
      if (state.phase === "REACTION_SELECTION") reactions += 1;
      // Half of the time the whole table dreams, from this input on.
      const dreaming = round % 2 === 0
        ? withPlayer(state, playerId, { calamities: { DREAM: true } })
        : state;
      confirmed += checkEverySelection(dreaming, refusals);
      const rich = withRichHand(dreaming, pick, pools);
      confirmed += checkEverySelection(rich, refusals);
      // The rich hand is only checked: its cards would repeat between players.
      const command = chooseCpuCommand(projectGameView(dreaming, playerId), {
        seed: `t098-special-${round}-${turn}`,
        occurredAt: NOW
      });
      assert.ok(command);
      const result = handleCommand(dreaming, command, "HUMAN");
      assert.ok(result.ok, result.ok ? "" : `${result.message} ${turn}`);
      state = result.state;
    }
  }
  assert.ok(confirmed > 2_000 && reactions > 10, `${confirmed} ${reactions}`);
});

type Selected = { state: MatchState; view: GameViewState; ui: UiInteractionState };

function acting(player: Partial<PlayerState>): Selected {
  const created = start("t098-fixed");
  const state = withPlayer(created, created.activePlayerId!, player);
  const view = projectGameView(state, state.activePlayerId);
  return { state, view, ui: synchronizeUiState(initialUiState(), view) };
}

const EVERY_ENEMY = STANDARD_CARD_DEFINITIONS.find(
  ({ category, instructions }) =>
    category !== "GUARDIAN_ACTION" &&
    instructions.some(
      (instruction) =>
        instruction.kind === "SPECIAL" &&
        instruction.operation === "ATTACK_EVERY_ENEMY"
    ) &&
    !instructions.some(
      (instruction) => instruction.kind === "ATTACK" && !instruction.additive
    )
)!.cardDefinitionId;

test("T-098 a card for all enemies does not join an attack at oneself", () => {
  const { state, view, ui } = acting({
    mp: 99,
    hand: [card("bronze-club"), card(EVERY_ENEMY)]
  });
  const self = state.activePlayerId!;
  const added = `i-${EVERY_ENEMY}-0`;
  const club = selectActionCard(ui, "i-bronze-club-0", view);
  const atSelf = selectTarget(club, self, view);
  assert.equal(actionPreview(atSelf, view).canSubmit, true);
  assert.deepEqual(actionCardStatus(atSelf, view, added), {
    selectable: false,
    selected: false,
    invalidReason: SELF_TARGET
  });
  assert.equal(
    selectActionCard(atSelf, added, view).selectionInvalidReason,
    SELF_TARGET
  );

  // The other way round, the player cannot be chosen any more.
  const everyone = selectActionCard(club, added, view);
  assert.equal(actionPreview(everyone, view).canSubmit, true);
  assert.equal(actionPreview(everyone, view).targetPlayerIds.includes(self), false);
  assert.equal(selectTarget(everyone, self, view), everyone);
});

test("T-098 miracles that cost too much together wait for a cost cutter", () => {
  const definitions: readonly CardDefinition[] = STANDARD_CARD_DEFINITIONS;
  const additive = definitions.filter(
    (definition) =>
      definition.category === "MIRACLE" &&
      (definition.mpCost ?? 0) > 0 &&
      definition.instructions.some(
        (instruction) => instruction.kind === "ATTACK" && instruction.additive
      )
  );
  const [first, second] = additive;
  assert.ok(first && second);
  const mp = Math.max(first.mpCost ?? 0, second.mpCost ?? 0);
  const ids = [first, second].map(({ cardDefinitionId }) => cardDefinitionId);
  const poor = acting({ mp, hand: ids.map((id) => card(id)) });
  const one = selectActionCard(poor.ui, `i-${ids[0]}-0`, poor.view);
  assert.equal(actionPreview(one, poor.view).canSubmit, true);
  assert.deepEqual(actionCardStatus(one, poor.view, `i-${ids[1]}-0`), {
    selectable: false,
    selected: false,
    invalidReason: NO_MP
  });

  const helped = acting({
    mp,
    hand: [...ids.map((id) => card(id)), card("spiritual-hood")]
  });
  let ui = selectActionCard(helped.ui, `i-${ids[0]}-0`, helped.view);
  ui = selectActionCard(ui, `i-${ids[1]}-0`, helped.view);
  assert.equal(actionPreview(ui, helped.view).invalidReason, NO_MP);
  assert.equal(
    prepareDeclareActionSubmission(ui, helped.view, () => "poor"),
    null
  );
  ui = selectActionCard(ui, "i-spiritual-hood-0", helped.view);
  const prepared = prepareDeclareActionSubmission(ui, helped.view, () => "cut");
  assert.ok(prepared);
  assert.equal(handleCommand(helped.state, prepared.command, "HUMAN").ok, true);
});

test("T-098 a defense has one kind of stop, reflection or bounce", () => {
  const withOperation = (operation: string): string =>
    STANDARD_CARD_DEFINITIONS.find(
      ({ category, instructions }) =>
        ["WEAPON", "ARMOR", "GOODS"].includes(category) &&
        instructions.some(
          (instruction) =>
            instruction.kind === "SPECIAL" && instruction.operation === operation
        )
    )?.cardDefinitionId ?? "";
  const kinds = ["BLOCK_WEAPON", "REFLECT_WEAPON", "BOUNCE_WEAPON"]
    .map(withOperation)
    .filter((id) => id !== "");
  assert.ok(kinds.length >= 2, String(kinds));
  const attack = acting({ hand: [card("bronze-club")] });
  const attacker = attack.state.activePlayerId!;
  const defender = Object.keys(attack.state.players).find(
    (id) => id !== attacker
  )!;
  const declared = handleCommand(
    withPlayer(attack.state, defender, {
      hand: kinds.map((id) => card(id)),
      calamities: {}
    }),
    {
      type: "DECLARE_ACTION",
      matchId: attack.state.matchId,
      commandId: "attack",
      actorId: attacker,
      expectedRevision: attack.state.revision,
      cardInstanceIds: ["i-bronze-club-0"],
      targetPlayerId: defender
    },
    "HUMAN"
  );
  assert.ok(declared.ok);
  const view = projectGameView(declared.state, defender);
  const idle = synchronizeUiState(initialUiState(), view);
  const one = selectDefenseCard(idle, `i-${kinds[0]}-0`, view);
  assert.equal(reactionPreview(one, view).canSubmit, true);
  assert.deepEqual(defenseCardStatus(one, view, `i-${kinds[1]}-0`), {
    selectable: false,
    selected: false,
    invalidReason: ONE_KIND
  });
  const both = {
    ...one,
    selectedDefenseCardIds: kinds.slice(0, 2).map((id) => `i-${id}-0`)
  };
  assert.equal(reactionPreview(both, view).invalidReason, ONE_KIND);
  assert.equal(prepareReactionSubmission(both, view, () => "both"), null);
});

test("T-098 a second primary attack does not join, even with 2倍", () => {
  const validation = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t098",
    cards: [
      ...STANDARD_DECK_PRESET.cards,
      { cardDefinitionId: "custom-twice", weight: 1 }
    ],
    customCards: [{
      cardDefinitionId: "custom-twice",
      name: "二倍の奇跡",
      category: "MIRACLE",
      element: "PHYSICAL",
      mpCost: 2,
      form: "ATTACK",
      attack: 2,
      hitRate: 100,
      calamity: null,
      specials: ["DOUBLE_ATTACK"],
      effects: [],
      imageId: null
    }]
  });
  assert.ok(validation.ok);
  const created = start("t098-primary", validation.preset);
  const state = withPlayer(created, created.activePlayerId!, {
    mp: 99,
    hand: [card("bronze-club")],
    learnedMiracles: [{
      learnedMiracleId: "learned-twice",
      cardDefinitionId: "custom-twice"
    }]
  });
  const view = projectGameView(state, state.activePlayerId);
  const ui = synchronizeUiState(initialUiState(), view);
  const club = selectActionCard(ui, "i-bronze-club-0", view);
  const reason = "主になる攻撃は1つだけ選べます";
  assert.deepEqual(learnedMiracleStatus(club, view, "learned-twice"), {
    selectable: false,
    selected: false,
    invalidReason: reason
  });
  assert.equal(
    selectLearnedMiracle(club, "learned-twice", view).selectionInvalidReason,
    reason
  );
});
