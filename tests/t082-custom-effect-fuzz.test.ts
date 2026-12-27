import assert from "node:assert/strict";
import test from "node:test";

import {
  createMatch,
  handleCommand,
  pendingInputPlayerId
} from "../packages/server/src/engine.ts";
import { withStoredDeck } from "../packages/server/src/persistence.ts";
import {
  projectDomainEvent,
  projectGameView
} from "../packages/server/src/projection.ts";
import { assertNoServerSecrets } from "../packages/server/src/security.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  CUSTOM_CARD_CURES,
  CUSTOM_CARD_ELEMENTS,
  CUSTOM_CARD_HIT_RATES,
  CUSTOM_CARD_SPECIALS_BY_KIND,
  CUSTOM_MIRACLE_ANSWERS,
  CUSTOM_SPECIAL_MIRACLE_FORMS,
  CUSTOM_WEAPON_ANSWERS,
  checkCustomCards,
  CUSTOM_MIRACLE_ELEMENTS,
  CUSTOM_MIRACLE_FORMS,
  CUSTOM_MIRACLE_MP_COST
} from "../packages/shared/src/custom-card.ts";
import { LASTING_EFFECT_RANGES } from "../packages/shared/src/lasting-effect.ts";
import type { CustomCardKind } from "../packages/shared/src/custom-card.ts";
import {
  CUSTOM_EFFECT_ACTION_KINDS,
  CUSTOM_EFFECT_AMOUNT_BASES,
  CUSTOM_EFFECT_CALAMITIES,
  CUSTOM_EFFECT_CARD_COUNTS,
  CUSTOM_EFFECT_CHANCES,
  CUSTOM_EFFECT_COMPARES,
  CUSTOM_EFFECT_CONDITION_CALAMITIES,
  CUSTOM_EFFECT_CONDITION_KINDS,
  CUSTOM_EFFECT_CONDITION_RANGES,
  CUSTOM_EFFECT_DIRECTIONS,
  CUSTOM_EFFECT_PERCENTS,
  CUSTOM_EFFECT_RESOURCES,
  CUSTOM_EFFECT_SCOPES,
  CUSTOM_EFFECT_TARGETS,
  CUSTOM_EFFECT_WHENS_BY_CATEGORY,
  CUSTOM_EFFECT_WHOS,
  checkCustomEffects,
  customEffectText
} from "../packages/shared/src/custom-effect.ts";
import type { CustomEffect } from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  DomainEvent,
  EndTimeThreshold,
  GameCommand,
  MatchState
} from "../packages/shared/src/model.ts";
import { createRng, nextUint32 } from "../packages/shared/src/rng.ts";

const NOW = "2026-12-27T00:00:00.000Z";
/** GOODFIELD_FUZZ_CARDS=4000 checks thousands of cards. */
const CARD_COUNT = Number(process.env.GOODFIELD_FUZZ_CARDS ?? 300);
const CARDS_PER_DECK = 20;
const MAX_COMMANDS = 120;
/** Rare cards that cross the effects: replies, revivals and confusion. */
const LIKELY_CARD_IDS = [
  "super-mirror",
  "sun-amulet",
  "ascension-bow",
  "dreaming-hat",
  "string-of-fate",
  "mars-ring",
  "saturn-ring"
];
/**
 * A confusion resolves up to 27 actions within one command. With the largest
 * effects that is more than this, but no such command came up in 20,000 cards.
 */
const MAX_EVENTS_PER_COMMAND = 1_500;

type Random = {
  below(limit: number): number;
  pick<T>(values: readonly T[]): T;
};

function random(seed: string): Random {
  let state = createRng(seed);
  const below = (limit: number): number => {
    const next = nextUint32(state);
    state = next.state;
    return next.value % limit;
  };
  return { below, pick: (values) => values[below(values.length)]! };
}

function between(rng: Random, range: { min: number; max: number }): number {
  return range.min + rng.below(range.max - range.min + 1);
}

function randomCondition(rng: Random): unknown {
  const kind = rng.pick(CUSTOM_EFFECT_CONDITION_KINDS);
  const compare = rng.pick(CUSTOM_EFFECT_COMPARES);
  const who = rng.pick(CUSTOM_EFFECT_WHOS);
  switch (kind) {
    case "RESOURCE":
      return {
        kind, who, compare,
        resource: rng.pick(CUSTOM_EFFECT_RESOURCES),
        value: rng.below(60)
      };
    case "CALAMITY":
      return {
        kind, who,
        calamity: rng.pick(CUSTOM_EFFECT_CONDITION_CALAMITIES),
        has: rng.below(2) === 0
      };
    case "HAND_COUNT":
      return { kind, compare, value: between(rng, CUSTOM_EFFECT_CONDITION_RANGES[kind]) };
    case "SURVIVORS":
      return { kind, value: between(rng, CUSTOM_EFFECT_CONDITION_RANGES[kind]) };
    case "GF_COUNT":
      return { kind, value: 1 + rng.below(30) };
    case "END_TIME":
      return { kind, active: rng.below(2) === 0 };
    case "CHANCE":
      return { kind, percent: rng.pick(CUSTOM_EFFECT_CHANCES) };
  }
}

function randomAmount(rng: Random): unknown {
  const base = rng.pick(CUSTOM_EFFECT_AMOUNT_BASES);
  return base === "FIXED"
    ? { base, value: 1 + rng.below(30) }
    : { base, percent: rng.pick(CUSTOM_EFFECT_PERCENTS) };
}

function randomAction(rng: Random): unknown {
  const kind = rng.pick(CUSTOM_EFFECT_ACTION_KINDS);
  switch (kind) {
    case "CHANGE_RESOURCE":
      return {
        kind,
        resource: rng.pick(CUSTOM_EFFECT_RESOURCES),
        direction: rng.pick(CUSTOM_EFFECT_DIRECTIONS),
        amount: randomAmount(rng)
      };
    case "STEAL_RESOURCE":
      return {
        kind,
        resource: rng.pick(CUSTOM_EFFECT_RESOURCES),
        amount: randomAmount(rng)
      };
    case "ADD_CALAMITY":
      return { kind, calamity: rng.pick(CUSTOM_EFFECT_CALAMITIES) };
    case "REMOVE_CALAMITIES":
      return { kind, scope: rng.pick(CUSTOM_EFFECT_SCOPES) };
    case "DISCARD_CARDS":
    case "STEAL_CARDS":
    case "GRANT_CARDS":
    case "FORGET_MIRACLES":
      return { kind, count: between(rng, CUSTOM_EFFECT_CARD_COUNTS[kind]) };
    case "ASSIGN_GUARDIAN":
    case "DISMISS_GUARDIAN":
      return { kind };
    case "ADD_LASTING":
      return {
        kind,
        resource: rng.pick(CUSTOM_EFFECT_RESOURCES),
        direction: rng.pick(CUSTOM_EFFECT_DIRECTIONS),
        value: between(rng, LASTING_EFFECT_RANGES.value),
        turns: between(rng, LASTING_EFFECT_RANGES.turns)
      };
  }
}

/** Draws until the validation accepts the effect. */
function randomEffect(
  rng: Random,
  kind: CustomCardKind
): CustomEffect {
  for (;;) {
    const checked = checkCustomEffects([{
      when: rng.pick(CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind]),
      conditions: Array.from({ length: rng.pick([0, 0, 0, 1, 2]) }, () =>
        randomCondition(rng)
      ),
      target: rng.pick(CUSTOM_EFFECT_TARGETS),
      actions: Array.from({ length: 1 + rng.below(3) }, () => randomAction(rng))
    }], kind);
    if (checked.effects?.[0]) return checked.effects[0];
  }
}

/** Draws specials until the validation accepts the card with them. */
function withSpecials(
  rng: Random,
  kind: CustomCardKind,
  card: Record<string, unknown>
): unknown {
  const usable = CUSTOM_CARD_SPECIALS_BY_KIND[kind];
  const required = kind === "DEFENSE_MIRACLE" || kind === "SUPPORT_MIRACLE";
  for (;;) {
    const count = rng.pick(required ? [1, 1, 2] : [0, 0, 1, 2, 3]);
    if (count === 0 || usable.length === 0) return card;
    const specials = new Set(
      Array.from({ length: count }, () => rng.pick(usable))
    );
    const answers = [
      ...CUSTOM_WEAPON_ANSWERS,
      ...CUSTOM_MIRACLE_ANSWERS,
      "REFLECT_ANYTHING",
      "FILTER_ATTACK_ELEMENT"
    ].some((answer) => specials.has(answer as never));
    const bare =
      // Armor without a defense is rare enough to need help.
      kind === "ARMOR" && answers && rng.below(2) === 0
        ? { ...card, defense: 0, effects: [] }
        : kind === "GOODS"
          ? { ...card, hp: 0, mp: 0, cure: "NONE", effects: [] }
          : card;
    const candidate = { ...bare, specials: [...specials] };
    const checked = checkCustomCards([candidate], 3);
    if (checked.issues.length === 0) return checked.cards[0];
  }
}

function randomMiracle(rng: Random, index: number): unknown {
  const form = rng.pick([
    ...CUSTOM_MIRACLE_FORMS,
    ...CUSTOM_SPECIAL_MIRACLE_FORMS
  ]);
  return withSpecials(rng, `${form}_MIRACLE`, {
    cardDefinitionId: `custom-f${index}`,
    name: `無作為${index}`,
    category: "MIRACLE",
    element: rng.pick<string>(CUSTOM_MIRACLE_ELEMENTS[form]),
    // Mostly cheap, so that they are also cast again.
    mpCost: rng.pick([2, 2, 3, 5, CUSTOM_MIRACLE_MP_COST.max]),
    form,
    ...(form === "ATTACK"
      ? {
          attack: 1 + rng.below(12),
          hitRate: rng.pick(CUSTOM_CARD_HIT_RATES),
          calamity:
            rng.below(3) > 0 ? null : rng.pick(CUSTOM_EFFECT_CALAMITIES)
        }
      : {}),
    effects: form === "DEFENSE"
      ? []
      : Array.from({ length: 1 + rng.below(3) }, () =>
          randomEffect(rng, `${form}_MIRACLE`)
        ),
    imageId: null
  });
}

function randomCard(rng: Random, index: number): unknown {
  // The first one is a weapon, which every deck needs.
  const category =
    index === 0
      ? "WEAPON"
      : rng.pick(["WEAPON", "ARMOR", "GOODS", "MIRACLE"] as const);
  if (category === "MIRACLE") return randomMiracle(rng, index);
  const additive = category === "WEAPON" && index > 0 && rng.below(4) === 0;
  const card = {
    cardDefinitionId: `custom-f${index}`,
    name: `無作為${index}`,
    category,
    element: rng.pick(CUSTOM_CARD_ELEMENTS[category]),
    price: 1 + rng.below(20),
    ...(category === "WEAPON"
      ? {
          attack: 1 + rng.below(12),
          additive,
          hitRate: additive ? 100 : rng.pick(CUSTOM_CARD_HIT_RATES),
          calamity:
            additive || rng.below(3) > 0
              ? null
              : rng.pick(CUSTOM_EFFECT_CALAMITIES)
        }
      : category === "ARMOR"
        ? { defense: 1 + rng.below(12) }
        : {
            hp: rng.pick([0, 0, 5, 12]),
            mp: rng.pick([0, 0, 5, 12]),
            cure: rng.pick(CUSTOM_CARD_CURES)
          }),
    effects: Array.from({ length: 1 + rng.below(3) }, () =>
      randomEffect(rng, category)
    ),
    imageId: null
  };
  // The first one has to stay a primary weapon.
  return index === 0 ? card : withSpecials(rng, category, card);
}

function randomDeck(rng: Random): DeckPreset {
  const customCards = Array.from({ length: CARDS_PER_DECK }, (_, index) =>
    randomCard(rng, index)
  );
  const validation = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-fuzz",
    cards: [
      // Cards that send anything back are rare, so they are made likely here.
      ...STANDARD_DECK_PRESET.cards.map((entry) =>
        LIKELY_CARD_IDS.includes(entry.cardDefinitionId)
          ? { ...entry, weight: 20 }
          : entry
      ),
      ...customCards.map((_, index) => ({
        cardDefinitionId: `custom-f${index}`,
        weight: 40
      }))
    ],
    customCards
  });
  if (!validation.ok) throw new Error(validation.errors.join("; "));
  return validation.preset;
}

/** What storage that does not keep the key order gives back. */
function stored(state: MatchState): MatchState {
  const reordered = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reordered)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([left], [right]) => (left < right ? 1 : -1))
              .map(([key, child]) => [key, reordered(child)])
          )
        : value;
  return withStoredDeck(
    JSON.parse(JSON.stringify(reordered(state))) as MatchState
  );
}

function comparable(events: readonly DomainEvent[]): unknown {
  return events.map((event) =>
    event.type === "CALAMITIES_REMOVED"
      ? { ...event, calamities: [...event.calamities].sort() }
      : event
  );
}

/**
 * CPUs never add a card to an attack, so one is added for them now and then.
 * Additions that the server refuses are the screen's business (t098).
 */
function composedAttack(
  state: MatchState,
  rng: Random
): MatchState | null {
  const actorId = pendingInputPlayerId(state);
  if (!actorId || rng.below(2) === 0) return null;
  const view = projectGameView(state, actorId);
  for (const action of view.self?.legalActions ?? []) {
    if (action.type !== "DECLARE_ACTION") continue;
    const target = action.targetPlayerIds.find((id) => id !== actorId);
    const additions = [
      ...action.additiveCardInstanceIds.map((id) => [[id], []]),
      ...action.additiveLearnedMiracleIds.map((id) => [[], [id]])
    ] as [string[], string[]][];
    if (!target || additions.length === 0) continue;
    const [cardIds, miracleIds] = rng.pick(additions);
    const result = handleCommand(state, {
      matchId: state.matchId,
      commandId: `composed-${state.revision}`,
      actorId,
      expectedRevision: state.revision,
      type: "DECLARE_ACTION",
      cardInstanceIds: [...new Set([...action.cardInstanceIds, ...cardIds])],
      learnedMiracleIds: [
        ...new Set([...action.learnedMiracleIds, ...miracleIds])
      ],
      targetPlayerId: target
    }, "CPU");
    if (result.ok) return result.state;
  }
  return null;
}

/** Every single choice the view offers has to be accepted. */
function assertOffersAccepted(state: MatchState): number {
  const actorId = pendingInputPlayerId(state);
  if (!actorId) return 0;
  const view = projectGameView(state, actorId);
  assertNoServerSecrets(view);
  const base = {
    matchId: state.matchId,
    commandId: "offer",
    actorId,
    expectedRevision: state.revision
  };
  const commands: GameCommand[] = [];
  for (const action of view.self?.legalActions ?? []) {
    if (action.type === "DECLARE_ACTION") {
      for (const targetPlayerId of action.targetPlayerIds) {
        commands.push({
          ...base,
          type: action.type,
          cardInstanceIds: action.cardInstanceIds,
          learnedMiracleIds: action.learnedMiracleIds,
          targetPlayerId
        });
      }
    } else if (action.type === "DECLARE_REACTION") {
      const cards = action.defenseCardInstanceIds.filter(
        (id) => !action.filterOnlyCardInstanceIds?.includes(id)
      );
      const miracles = action.defenseLearnedMiracleIds.filter(
        (id) => !action.filterOnlyLearnedMiracleIds?.includes(id)
      );
      for (const [cardIds, miracleIds] of [
        [[], []],
        ...cards.map((id) => [[id], []]),
        ...miracles.map((id) => [[], [id]])
      ] as [string[], string[]][]) {
        commands.push({
          ...base,
          type: action.type,
          reactionId: action.reactionId,
          defenseCardInstanceIds: cardIds,
          defenseLearnedMiracleIds: miracleIds
        });
      }
    }
  }
  for (const command of commands) {
    const result = handleCommand(state, command, "CPU");
    assert.ok(result.ok, result.ok ? "" : `${result.code} ${JSON.stringify(command)}`);
  }
  return commands.length;
}

test("T-082 matches with random valid cards go on, repeat and resume", (context) => {
  const decks = Math.ceil(CARD_COUNT / CARDS_PER_DECK);
  let mostEvents = 0;
  let commandCount = 0;
  let offerCount = 0;
  let ended = 0;
  let resumedQuestions = 0;
  const seen = new Set<string>();
  const castAgain = new Set<string>();
  for (let index = 0; index < decks; index += 1) {
    const seed = `t082-${index}`;
    const rng = random(seed);
    const deck = randomDeck(rng);
    if (deck.schemaVersion !== 1) {
      for (const effect of deck.customCards.flatMap(({ effects }) => effects ?? [])) {
        assert.ok(customEffectText(effect).length > 0);
      }
    }
    const playerCount = 2 + (index % 8);
    const created = createMatch({
      matchId: seed,
      seed,
      mode: "TRAINING",
      deck,
      now: NOW,
      endTimeThreshold:
        ([null, 1, 50, 75] as (EndTimeThreshold | null)[])[index % 4]!,
      players: Array.from({ length: playerCount }, (_, seat) => ({
        playerId: `p${seat}`,
        displayName: `P${seat}`,
        teamId: index % 5 === 4 && playerCount > 3 ? `team-${seat % 2}` : null,
        controller: "CPU" as const
      }))
    });
    let state = created.state;
    let resumed = stored(created.state);
    for (let turn = 0; turn < MAX_COMMANDS && !state.result; turn += 1) {
      // The same offers are not worth checking after every command.
      if (state.customEffectRun || turn % 10 === 0) {
        offerCount += assertOffersAccepted(state);
      }
      if (state.customEffectRun) resumedQuestions += 1;
      const composed = composedAttack(state, random(`${seed}-${turn}`));
      if (composed) {
        const same = composedAttack(resumed, random(`${seed}-${turn}`));
        assert.ok(same, seed);
        state = { ...composed, processedCommands: {}, randomLog: [] };
        resumed = stored({ ...same, processedCommands: {}, randomLog: [] });
        continue;
      }
      const advanced = advanceCpuControllers(state, NOW, 1);
      const again = advanceCpuControllers(resumed, NOW, 1);
      assert.equal(advanced.commands.length, 1, `${seed} is stuck at ${turn}`);
      assert.deepEqual(again.commands, advanced.commands, seed);
      assert.deepEqual(comparable(again.events), comparable(advanced.events), seed);
      assert.deepEqual(again.state.rng, advanced.state.rng, seed);
      mostEvents = Math.max(mostEvents, advanced.events.length);
      commandCount += 1;
      for (const event of advanced.events) {
        seen.add(event.type);
        if (
          event.type === "MIRACLE_CAST" &&
          event.cardDefinitionId.startsWith("custom-")
        ) {
          const card = deck.schemaVersion === 1
            ? undefined
            : deck.customCards.find(
                ({ cardDefinitionId }) => cardDefinitionId === event.cardDefinitionId
              );
          castAgain.add("form" in card! ? String(card.form) : "");
        }
        if (
          event.type === "CARD_TRANSFERRED" &&
          event.visibility.scope === "PLAYERS"
        ) {
          assert.equal(projectDomainEvent(event, null), null);
        }
      }
      // Earlier commands are irrelevant here and only slow down the copies.
      state = { ...advanced.state, processedCommands: {}, randomLog: [] };
      resumed = stored({
        ...again.state,
        processedCommands: {},
        randomLog: []
      });
      for (const { hp, mp, money, hand } of Object.values(state.players)) {
        assert.ok([hp, mp, money].every((value) => value >= 0 && value <= 99));
        assert.ok(hand.length <= 18);
      }
      assert.equal(
        state.customEffectRun !== undefined,
        state.pendingAction?.kind === "ATTACK" &&
          state.pendingAction.deferredTargetedCardEffect?.kind === "CUSTOM_EFFECT"
      );
    }
    if (state.result) ended += 1;
  }
  assert.ok(mostEvents <= MAX_EVENTS_PER_COMMAND, `${mostEvents}`);
  assert.ok(seen.has("CUSTOM_EFFECT_TRIGGERED"));
  assert.ok(seen.has("LASTING_EFFECTS_CHANGED"));
  assert.ok(resumedQuestions > 0);
  // CPUs cast no support miracle again: those only join composed attacks.
  // Defense miracles come up again only among thousands of cards.
  assert.ok(castAgain.has("ATTACK") && castAgain.has("EFFECT"));
  if (CARD_COUNT >= 4_000) assert.ok(castAgain.has("DEFENSE"));
  context.diagnostic(
    `${decks * CARDS_PER_DECK} cards, ${decks} matches (${ended} decided), ` +
    `${commandCount} commands, ${offerCount} offers, ` +
    `${resumedQuestions} resumed questions, at most ${mostEvents} events per command`
  );
});
