import assert from "node:assert/strict";
import test from "node:test";

import {
  BATTLE_SCREEN_STYLES,
  renderBattleScreen
} from "../packages/client/src/battle-screen.ts";
import { effectForms, effectInput } from "../packages/client/src/custom-effect-form.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { withStoredDeck } from "../packages/server/src/persistence.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import {
  checkCustomEffects,
  customEffectText
} from "../packages/shared/src/custom-effect.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectTarget
} from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import { mergeLastingEffect } from "../packages/shared/src/lasting-effect.ts";
import type { LastingEffect } from "../packages/shared/src/lasting-effect.ts";
import type {
  DomainEvent,
  GameCommand,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";

const NOW = "2026-12-28T00:00:00.000Z";

const lasting = (
  direction: "GAIN" | "LOSE",
  value: number,
  turns: number,
  resource: "HP" | "MP" | "MONEY" = "HP"
): CustomEffectAction =>
  ({ kind: "ADD_LASTING", resource, direction, value, turns });

const used = (
  target: CustomEffectTarget,
  actions: CustomEffectAction[]
): CustomEffect => ({ when: "USED", conditions: [], target, actions });

function goods(id: string, effects: CustomEffect[]): CustomCard {
  return {
    cardDefinitionId: `custom-${id}`,
    name: id,
    category: "GOODS",
    element: "PHYSICAL",
    price: 5,
    hp: 0,
    mp: 0,
    cure: "NONE",
    effects,
    imageId: null
  };
}

type Players = (Partial<Omit<PlayerState, "hand">> & { hand?: string[] })[];

/** Two or more players; hands name cards, and grants are harmless. */
function match(cards: CustomCard[], players: Players): MatchState {
  const deck = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t101",
    cards: [
      { cardDefinitionId: "bronze-club", weight: 1 },
      { cardDefinitionId: "leather-cap", weight: 1 }
    ],
    // A deck of schemaVersion 3 needs at least one card of its own.
    customCards: cards.length > 0 ? cards : [goods("spare", [used("SELF", [lasting("GAIN", 1, 1)])])]
  });
  if (!deck.ok) assert.fail(deck.errors.join("; "));
  const created = createMatch({
    matchId: "t101",
    seed: "t101",
    mode: "TRAINING",
    deck: deck.preset,
    endTimeThreshold: null,
    now: NOW,
    players: players.map((_, seat) => ({
      playerId: `p${seat}`,
      displayName: `P${seat}`,
      teamId: null,
      controller: "HUMAN" as const
    }))
  }).state;
  return {
    ...created,
    activePlayerId: "p0",
    turnOrder: players.map((_, seat) => `p${seat}`),
    turnCursor: 0,
    players: Object.fromEntries(
      players.map(({ hand = [], ...player }, seat) => [`p${seat}`, {
        ...created.players[`p${seat}`]!,
        hp: 40,
        mp: 10,
        money: 20,
        ...player,
        hand: hand.map((cardDefinitionId, index) => ({
          instanceId: `p${seat}-${index}`,
          cardDefinitionId,
          dreamDisguiseCardDefinitionId: null
        }))
      }])
    )
  };
}

function send(
  state: MatchState,
  command: Record<string, unknown>
): { state: MatchState; events: DomainEvent[] } {
  const result = handleCommand(state, {
    matchId: state.matchId,
    commandId: `c${state.revision}`,
    expectedRevision: state.revision,
    occurredAt: NOW,
    ...command
  } as unknown as GameCommand);
  if (!result.ok) assert.fail(`${result.code}: ${result.message}`);
  return result;
}

/** The first card of the active player, aimed at `target`. */
const use = (state: MatchState, target = "p1", actorId = "p0") =>
  send(state, {
    type: "DECLARE_ACTION",
    actorId,
    cardInstanceIds: [`${actorId}-0`],
    targetPlayerId: target
  });

const pray = (state: MatchState) =>
  send(state, { type: "PRAY", actorId: state.activePlayerId });

function answer(state: MatchState, cards: string[] = []) {
  assert.equal(state.pendingAction?.kind, "ATTACK");
  const { attack } = state.pendingAction as Extract<
    MatchState["pendingAction"],
    { kind: "ATTACK" }
  >;
  return send(state, {
    type: "DECLARE_REACTION",
    actorId: attack.targetPlayerId,
    reactionId: attack.reactionId,
    defenseCardInstanceIds: cards
  });
}

const changes = (events: readonly DomainEvent[]): string[] =>
  events.flatMap((event) =>
    event.type === "RESOURCE_CHANGED" && event.reason === "LASTING"
      ? [`${event.playerId} ${event.resource}${event.delta > 0 ? "+" : ""}${event.delta}`]
      : []
  );

const held = (state: MatchState, playerId: string): string[] =>
  (state.players[playerId]!.lastingEffects ?? []).map(
    ({ resource, direction, value, turns }) =>
      `${resource} ${direction} ${value}x${turns}`
  );

const effectsOfPlayer = (
  ...lastingEffects: LastingEffect[]
): { lastingEffects: LastingEffect[] } => ({ lastingEffects });

test("T-101 the action is validated and described", () => {
  const effect = used("SELF", [lasting("GAIN", 5, 3)]);
  assert.deepEqual(checkCustomEffects([effect], "GOODS").effects, [effect]);
  assert.equal(
    customEffectText(effect),
    "使ったとき、自分の番の終わりにHP+5（3回）"
  );
  assert.deepEqual(effectInput(effectForms([effect])[0]!), effect);
  for (const [changed, code] of [
    [{ value: 0 }, "CUSTOM_ACTION_LASTING_VALUE"],
    [{ value: 11 }, "CUSTOM_ACTION_LASTING_VALUE"],
    [{ turns: 0 }, "CUSTOM_ACTION_LASTING_TURNS"],
    [{ turns: 6 }, "CUSTOM_ACTION_LASTING_TURNS"],
    [{ turns: 1.5 }, "CUSTOM_ACTION_LASTING_TURNS"],
    [{ resource: "GF" }, "CUSTOM_ACTION_RESOURCE"],
    [{ direction: "UP" }, "CUSTOM_ACTION_DIRECTION"],
    [{ amount: 1 }, "CUSTOM_ACTION_UNKNOWN_FIELDS"]
  ] as [object, string][]) {
    const action = { ...lasting("GAIN", 5, 3), ...changed };
    const checked = checkCustomEffects(
      [{ ...effect, actions: [action] }],
      "GOODS"
    );
    assert.deepEqual(checked.issues.map((issue) => issue.code), [code]);
  }
});

test("T-101 it counts the turn ends of its receiver, this one included", () => {
  const card = goods("x", [used("SELF", [lasting("GAIN", 5, 2)])]);
  const first = use(match([card], [{ hand: ["custom-x"], hp: 10 }, {}]), "p0");
  assert.deepEqual(changes(first.events), ["p0 HP+5"]);
  assert.deepEqual(held(first.state, "p0"), ["HP GAIN 5x1"]);
  // The turn of another player does not count.
  const other = pray(first.state);
  assert.deepEqual(changes(other.events), []);
  const last = pray(other.state);
  assert.deepEqual(changes(last.events), ["p0 HP+5"]);
  assert.equal(last.state.players.p0!.hp, 20);
  assert.equal("lastingEffects" in last.state.players.p0!, false);
});

test("T-101 one kind does not add up, the larger total stays", () => {
  const effect = (value: number, turns: number): LastingEffect =>
    ({ resource: "HP", direction: "LOSE", value, turns });
  const current = [effect(3, 4)];
  assert.equal(mergeLastingEffect(current, effect(2, 5)), null);
  assert.equal(mergeLastingEffect(current, effect(4, 3)), null);
  assert.deepEqual(
    mergeLastingEffect(current, effect(5, 3)),
    [effect(5, 3)]
  );
  const gain: LastingEffect =
    { resource: "HP", direction: "GAIN", value: 1, turns: 1 };
  assert.deepEqual(mergeLastingEffect(current, gain), [gain, effect(3, 4)]);
});

test("T-101 a turn end acts in a fixed order and takes only what is there", () => {
  const all = (["MONEY", "MP", "HP"] as const).flatMap((resource) =>
    (["LOSE", "GAIN"] as const).map((direction): LastingEffect =>
      ({ resource, direction, value: direction === "GAIN" ? 1 : 10, turns: 2 })
    )
  );
  const state = match([], [{ ...effectsOfPlayer(...all), mp: 2, money: 0 }, {}]);
  const after = pray(state);
  assert.deepEqual(changes(after.events), [
    "p0 HP+1", "p0 HP-10", "p0 MP+1", "p0 MP-3", "p0 MONEY+1", "p0 MONEY-1"
  ]);
});

test("T-101 gains are not asked about, losses are and can be returned", () => {
  const gift = goods("x", [used("OPPONENT", [lasting("GAIN", 5, 3)])]);
  const given = use(match([gift], [{ hand: ["custom-x"] }, {}]));
  assert.equal(given.state.phase, "ACTION_SELECTION");
  assert.deepEqual(held(given.state, "p1"), ["HP GAIN 5x3"]);

  const curse = goods("x", [used("OPPONENT", [lasting("LOSE", 4, 3)])]);
  const asked = use(match([curse], [
    { hand: ["custom-x"] },
    { hand: ["leather-cap"] }
  ]));
  assert.equal(asked.state.phase, "REACTION_SELECTION");
  const offer = projectGameView(asked.state, "p1").self?.legalActions.find(
    ({ type }) => type === "DECLARE_REACTION"
  );
  // Armor cannot reduce what comes later.
  assert.ok(offer?.type === "DECLARE_REACTION");
  assert.deepEqual(offer.defenseCardInstanceIds, []);
  // Waiting for the answer survives storing and loading.
  const stored = withStoredDeck(JSON.parse(JSON.stringify(asked.state)));
  const accepted = answer(stored);
  assert.deepEqual(held(accepted.state, "p1"), ["HP LOSE 4x3"]);
  assert.deepEqual(changes(accepted.events), []);

  const reflected = use(match([curse], [
    { hand: ["custom-x"] },
    { hand: ["super-mirror"] }
  ]));
  let returned = answer(reflected.state, ["p1-0"]);
  if (returned.state.phase === "REACTION_SELECTION") {
    returned = answer(returned.state);
  }
  assert.deepEqual(held(returned.state, "p1"), []);
  // It came back on the turn of its user, so this turn end already counts.
  assert.deepEqual(held(returned.state, "p0"), ["HP LOSE 4x2"]);
});

test("T-101 dying of it follows the rules of a disease", () => {
  const poison: LastingEffect =
    { resource: "HP", direction: "LOSE", value: 10, turns: 3 };
  const revived = pray(match([], [
    { ...effectsOfPlayer(poison), hp: 3, hand: ["sun-amulet"] },
    {}
  ]));
  assert.equal(revived.state.players.p0!.alive, true);
  assert.equal(revived.state.players.p0!.hp, 10);
  assert.deepEqual(held(revived.state, "p0"), ["HP LOSE 10x2"]);

  // The bow keeps them from praying, so a goods card ends the turn.
  const idle = goods("idle", [used("SELF", [lasting("GAIN", 1, 1, "MONEY")])]);
  const dead = use(match([idle], [
    {
      ...effectsOfPlayer(poison),
      hp: 3,
      hand: ["custom-idle", "ascension-bow"]
    },
    {},
    {}
  ]), "p0");
  assert.equal(dead.state.players.p0!.alive, false);
  assert.equal("lastingEffects" in dead.state.players.p0!, false);
  assert.ok(!dead.events.some(
    ({ type }) => type === "ASCENSION_BOW_TRIGGERED"
  ));
});

test("T-101 removing every calamity leaves it", () => {
  const poison: LastingEffect =
    { resource: "HP", direction: "LOSE", value: 1, turns: 3 };
  const cure = goods("x", [
    used("SELF", [{ kind: "REMOVE_CALAMITIES", scope: "ALL" }])
  ]);
  const after = use(match([cure], [
    { ...effectsOfPlayer(poison), hand: ["custom-x"], calamities: { FOG: true } },
    {}
  ]), "p0");
  assert.deepEqual(held(after.state, "p0"), ["HP LOSE 1x2"]);
});

test("T-101 it is public, shown on screen and hidden by the fog", () => {
  const poison: LastingEffect =
    { resource: "HP", direction: "LOSE", value: 4, turns: 3 };
  const screen = (calamities: PlayerState["calamities"]): string => {
    const state = match([], [{ calamities }, effectsOfPlayer(poison)]);
    const view = projectGameView(state, "p0");
    assert.deepEqual(view.players[1]!.lastingEffects, [poison]);
    assert.equal("lastingEffects" in view.players[0]!, false);
    return renderBattleScreen(
      view,
      synchronizeUiState(initialUiState(), view)
    );
  };
  assert.match(screen({}), /HP-4（あと3回）/u);
  assert.doesNotMatch(screen({ FOG: true }), /HP-4（あと3回）/u);
});

test("T-101 a stored match with an impossible effect is refused", () => {
  const state = match([], [
    effectsOfPlayer(
      { resource: "HP", direction: "LOSE", value: 99, turns: 3 }
    ),
    {}
  ]);
  assert.throws(() => withStoredDeck(state), /lasting/u);
});

test("a narrow portrait row puts the lasting chips below HP and MP", () => {
  const narrow = BATTLE_SCREEN_STYLES.split(
    "@media (orientation: portrait) and (max-width: 700px) {"
  )[1];
  assert.match(narrow ?? "", /\.gf-player__lasting \{\s+position: static;\s+\}/u);
});

test("the note for a viewer without a hand spans the hand area", () => {
  assert.match(
    BATTLE_SCREEN_STYLES,
    /\.gf-hand \.gf-card-list > \.gf-empty \{\s+grid-column: 1 \/ -1;/u
  );
});

test("a wide row gives the lasting chips their own line", () => {
  assert.match(
    BATTLE_SCREEN_STYLES,
    /@media \(min-width: 701px\), \(orientation: landscape\) \{\s+\.gf-player:has\(\.gf-player__lasting\) \{\s+grid-template-rows: minmax\(0, 1fr\) auto;/u
  );
});
