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
import {
  advanceCpuControllers,
  processInputDeadline
} from "../packages/server/src/session.ts";
import type {
  CustomArmor,
  CustomCard,
  CustomGoods,
  CustomWeapon
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectAmount,
  CustomEffectCondition
} from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  DomainEvent,
  GameCommand,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";

/*
 * Every expected value here comes from docs/CARD_SCHEMA.md 9.2 to 9.6, worked
 * out by hand. A scene writes down what happens in short lines: "effect p0 x#0"
 * is the first effect of custom-x, "ask p1 1/2" the first of two questions.
 */

const NOW = "2026-12-27T00:00:00.000Z";
const fixed = (value: number): CustomEffectAmount => ({ base: "FIXED", value });
const lose = (
  value: number | CustomEffectAmount,
  resource: "HP" | "MP" | "MONEY" = "HP"
): CustomEffectAction => ({
  kind: "CHANGE_RESOURCE",
  resource,
  direction: "LOSE",
  amount: typeof value === "number" ? fixed(value) : value
});
const gain = (
  value: number | CustomEffectAmount,
  resource: "HP" | "MP" | "MONEY" = "HP"
): CustomEffectAction => ({
  kind: "CHANGE_RESOURCE",
  resource,
  direction: "GAIN",
  amount: typeof value === "number" ? fixed(value) : value
});
const steal = (
  value: number,
  resource: "HP" | "MP" | "MONEY" = "HP"
): CustomEffectAction => ({
  kind: "STEAL_RESOURCE",
  resource,
  amount: fixed(value)
});

function effect(
  when: CustomEffect["when"],
  target: CustomEffect["target"],
  actions: CustomEffectAction[],
  conditions: CustomEffectCondition[] = []
): CustomEffect {
  return { when, conditions, target, actions };
}
const used = (
  target: CustomEffect["target"],
  actions: CustomEffectAction[],
  conditions: CustomEffectCondition[] = []
): CustomEffect => effect("USED", target, actions, conditions);

function weapon(
  id: string,
  effects: CustomEffect[],
  overrides: Partial<CustomWeapon> = {}
): CustomCard {
  return {
    cardDefinitionId: `custom-${id}`,
    name: id,
    category: "WEAPON",
    element: "PHYSICAL",
    price: 5,
    attack: 9,
    additive: false,
    hitRate: 100,
    calamity: null,
    effects,
    imageId: null,
    ...overrides
  };
}

function armor(
  id: string,
  effects: CustomEffect[],
  overrides: Partial<CustomArmor> = {}
): CustomCard {
  return {
    cardDefinitionId: `custom-${id}`,
    name: id,
    category: "ARMOR",
    element: "PHYSICAL",
    price: 5,
    defense: 3,
    effects,
    imageId: null,
    ...overrides
  };
}

function goods(
  id: string,
  effects: CustomEffect[],
  overrides: Partial<CustomGoods> = {}
): CustomCard {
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
    imageId: null,
    ...overrides
  };
}

/** Only harmless cards are granted, so that no draw changes a scene. */
function deckOf(customCards: CustomCard[]): DeckPreset {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t081",
    cards: [
      { cardDefinitionId: "bronze-club", weight: 1 },
      { cardDefinitionId: "leather-cap", weight: 1 }
    ],
    customCards
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return checked.preset;
}

function describe(event: DomainEvent, state: MatchState): string | null {
  switch (event.type) {
    case "CUSTOM_EFFECT_TRIGGERED": {
      const chance =
        event.chanceSucceeded === null
          ? ""
          : event.chanceSucceeded ? " hit" : " miss";
      const card = event.cardDefinitionId.replace("custom-", "");
      return `effect ${event.playerId} ${card}#${event.effectIndex}${chance}`;
    }
    case "REACTION_REQUESTED": {
      const deferred =
        state.pendingAction?.kind === "ATTACK"
          ? state.pendingAction.deferredTargetedCardEffect
          : null;
      return deferred?.kind === "CUSTOM_EFFECT"
        ? `ask ${event.playerId} ${deferred.position}/${deferred.total}`
        : `react ${event.playerId}`;
    }
    case "ATTACK_REDIRECTED":
      return `back ${event.actorId}>${event.targetPlayerId}`;
    case "ATTACK_STOPPED":
      return `stopped ${event.playerId}`;
    case "HIT_ROLLED":
      return event.hit ? null : "missed";
    case "DAMAGE_APPLIED":
      return `damage ${event.playerId} ${event.amount}`;
    case "RESOURCE_CHANGED":
      return `${event.playerId} ${event.resource}${event.delta < 0 ? "" : "+"}${event.delta}`;
    case "CALAMITY_APPLIED":
      return `${event.playerId} +${event.calamity}`;
    case "CALAMITIES_REMOVED":
      return `${event.playerId} -${[...event.calamities].sort().join()}`;
    case "ARTIFACT_REMOVED":
      return `${event.playerId} drops`;
    case "CARD_TRANSFERRED":
      return `card ${event.fromPlayerId}>${event.toPlayerId}`;
    case "CARD_GRANTED":
      return `${event.playerId} draws`;
    case "LEARNED_MIRACLE_REMOVED":
      return `${event.playerId} forgets`;
    case "GUARDIAN_ASSIGNED":
      return `${event.playerId} guarded`;
    case "GUARDIAN_DEPARTED":
      return `${event.playerId} unguarded`;
    case "HAND_REDRAWN":
      return `${event.playerId} redraws`;
    case "REVIVAL_RESOLVED":
      return `${event.playerId} revives`;
    case "ASCENSION_BOW_TRIGGERED":
      return `bow ${event.playerId}>${event.targetPlayerId}`;
    case "PLAYER_ASCENDED":
      return `${event.playerId} ascends`;
    case "REACTION_CHAIN_ABORTED":
      return "chain ends";
    case "MATCH_ENDED":
      return "over";
    default:
      return null;
  }
}

type SceneOptions = {
  cards: CustomCard[];
  /** One entry per seat; `hand` names cards, which become p0-iron-shield-0. */
  players: (Omit<Partial<PlayerState>, "hand"> & { hand?: string[] })[];
  seed?: string;
  mode?: "TRAINING" | "ONLINE";
  state?: Partial<MatchState>;
};

const idOf = (playerId: string, card: string, index = 0): string =>
  `${playerId}-${card}-${index}`;

class Scene {
  state: MatchState;
  events: DomainEvent[] = [];
  private lines: string[] = [];
  private ended = false;

  constructor(options: SceneOptions) {
    const { players } = options;
    const created = createMatch({
      matchId: `t081-${options.seed ?? "scene"}`,
      seed: options.seed ?? "scene",
      mode: options.mode ?? "TRAINING",
      deck: deckOf(options.cards),
      endTimeThreshold: null,
      now: NOW,
      players: players.map(({ teamId }, seat) => ({
        playerId: `p${seat}`,
        displayName: `P${seat}`,
        teamId: teamId ?? null,
        controller: "HUMAN" as const
      }))
    }).state;
    const ids = players.map((_, seat) => `p${seat}`);
    this.state = {
      ...created,
      activePlayerId: "p0",
      turnOrder: ids,
      turnCursor: 0,
      ...options.state,
      players: Object.fromEntries(
        players.map(({ hand = [], ...player }, seat) => {
          const playerId = ids[seat]!;
          const counts = new Map<string, number>();
          return [playerId, {
            ...created.players[playerId]!,
            hp: 40,
            mp: 10,
            money: 20,
            ...player,
            hand: hand.map((card): CardInstance => {
              const index = counts.get(card) ?? 0;
              counts.set(card, index + 1);
              return {
                instanceId: idOf(playerId, card, index),
                cardDefinitionId: card,
                dreamDisguiseCardDefinitionId: null
              };
            })
          }];
        })
      )
    };
  }

  /** Writes down the events until the turn ends. */
  record(before: MatchState, events: readonly DomainEvent[], after: MatchState): void {
    this.events.push(...events);
    for (const event of events) {
      if (this.ended) break;
      if (event.type === "TURN_CLOSED") {
        this.lines.push("end");
        this.ended = true;
        break;
      }
      const line = describe(event, after.pendingAction ? after : before);
      if (line) this.lines.push(line);
    }
    this.state = after;
  }

  send(command: Record<string, unknown>): this {
    const result = this.attempt(command);
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    this.record(this.state, result.events, result.state);
    return this;
  }

  attempt(command: Record<string, unknown>) {
    return handleCommand(this.state, {
      matchId: this.state.matchId,
      commandId: `c${this.state.revision}`,
      expectedRevision: this.state.revision,
      occurredAt: NOW,
      ...command
    } as unknown as GameCommand);
  }

  use(cards: string[], targetPlayerId = "p1", actorId = "p0"): this {
    return this.send({
      type: "DECLARE_ACTION",
      actorId,
      cardInstanceIds: cards.map((card) => idOf(actorId, card)),
      targetPlayerId
    });
  }

  reaction(cards: string[], miracles: string[] = []): Record<string, unknown> {
    const { pendingAction } = this.state;
    if (pendingAction?.kind !== "ATTACK") throw new Error("Nobody is asked");
    const actorId = pendingAction.attack.targetPlayerId;
    const counts = new Map<string, number>();
    return {
      type: "DECLARE_REACTION",
      actorId,
      reactionId: pendingAction.attack.reactionId,
      defenseCardInstanceIds: cards.map((card) => {
        if (/-\d+$/.test(card)) return `${actorId}-${card}`;
        const index = counts.get(card) ?? 0;
        counts.set(card, index + 1);
        return idOf(actorId, card, index);
      }),
      defenseLearnedMiracleIds: miracles
    };
  }

  /** The asked player answers; nothing means to accept. */
  answer(...cards: string[]): this {
    return this.send(this.reaction(cards));
  }

  refuses(...cards: string[]): this {
    const result = this.attempt(this.reaction(cards));
    assert.equal(result.ok ? "accepted" : result.code, "INVALID_CARD_SELECTION");
    return this;
  }

  /** What happened since the last look. */
  saw(expected: string[]): this {
    assert.deepEqual(this.lines, expected);
    this.lines = [];
    return this;
  }

  asked(): string | null {
    return this.state.customEffectRun ? pendingInputPlayerId(this.state) : null;
  }

  question() {
    const pending = this.state.pendingAction;
    if (
      pending?.kind !== "ATTACK" ||
      pending.deferredTargetedCardEffect?.kind !== "CUSTOM_EFFECT"
    ) {
      throw new Error("No custom effect waits");
    }
    return pending.deferredTargetedCardEffect;
  }

  hand(playerId: string): string[] {
    return this.state.players[playerId]!.hand.map(({ instanceId }) => instanceId);
  }

  offer(playerId: string) {
    const action = projectGameView(this.state, playerId).self?.legalActions.find(
      ({ type }) => type === "DECLARE_REACTION"
    );
    if (action?.type !== "DECLARE_REACTION") throw new Error("No reaction");
    return action;
  }
}

/** p0 uses one goods card called x. */
function useGoods(
  effects: CustomEffect[],
  players: SceneOptions["players"],
  options: Partial<SceneOptions> & { goods?: Partial<CustomGoods>; at?: string } = {}
): Scene {
  const { goods: basics, at, ...rest } = options;
  const [owner, ...others] = players;
  return new Scene({
    cards: [goods("x", effects, basics)],
    players: [{ ...owner, hand: ["custom-x", ...(owner?.hand ?? [])] }, ...others],
    ...rest
  }).use(["custom-x"], at);
}

const MIRACLES = ["spring", "tone", "release"].map((cardDefinitionId) => ({
  learnedMiracleId: `learned-${cardDefinitionId}`,
  cardDefinitionId
}));
const GUARDIAN = { guardianId: "g", guardianName: "月神" };

test("T-081 every action does what the table says", () => {
  const cases: {
    actions: CustomEffectAction[];
    target?: Partial<PlayerState>;
    hand?: string[];
    ownerHand?: string[];
    lines: string[];
    asks?: boolean;
  }[] = [
    { actions: [lose(7)], lines: ["p1 HP-7"] },
    { actions: [lose(7, "MP")], lines: ["p1 MP-7"] },
    { actions: [lose(7, "MONEY")], lines: ["p1 MONEY-7"] },
    { actions: [lose(30, "MP")], lines: ["p1 MP-10"] },
    { actions: [lose(3, "MP")], target: { mp: 0 }, lines: [] },
    { actions: [gain(7)], lines: ["p1 HP+7"], asks: false },
    { actions: [gain(7, "MP")], lines: ["p1 MP+7"], asks: false },
    { actions: [gain(7, "MONEY")], lines: ["p1 MONEY+7"], asks: false },
    { actions: [steal(7)], lines: ["p1 HP-7", "p0 HP+7"] },
    { actions: [steal(30, "MP")], lines: ["p1 MP-10", "p0 MP+10"] },
    { actions: [steal(30, "MONEY")], lines: ["p1 MONEY-20", "p0 MONEY+20"] },
    { actions: [steal(3, "MONEY")], target: { money: 0 }, lines: [] },
    {
      actions: [{ kind: "REMOVE_CALAMITIES", scope: "MILD" }],
      target: { calamities: { FOG: true, COLD: true, DREAM: true } },
      lines: ["p1 -COLD,FOG"],
      asks: false
    },
    {
      actions: [{ kind: "REMOVE_CALAMITIES", scope: "ALL" }],
      target: { calamities: { FOG: true, DREAM: true } },
      lines: ["p1 -DREAM,FOG"],
      asks: false
    },
    {
      actions: [{ kind: "DISCARD_CARDS", count: 3 }],
      hand: ["bronze-club", "leather-cap"],
      lines: ["p1 drops", "p1 drops"]
    },
    {
      actions: [{ kind: "STEAL_CARDS", count: 2 }],
      hand: ["bronze-club", "bronze-club", "bronze-club"],
      lines: ["card p1>p0", "card p1>p0"]
    },
    {
      actions: [{ kind: "STEAL_CARDS", count: 2 }],
      hand: ["bronze-club", "bronze-club"],
      ownerHand: Array(17).fill("leather-cap") as string[],
      lines: ["card p1>p0"]
    },
    {
      actions: [{ kind: "GRANT_CARDS", count: 3 }],
      lines: ["p1 draws", "p1 draws", "p1 draws"],
      asks: false
    },
    {
      actions: [{ kind: "FORGET_MIRACLES", count: 2 }],
      target: { learnedMiracles: MIRACLES },
      lines: ["p1 forgets", "p1 forgets"]
    },
    { actions: [{ kind: "ASSIGN_GUARDIAN" }], lines: ["p1 guarded"], asks: false },
    {
      actions: [{ kind: "DISMISS_GUARDIAN" }],
      target: { guardian: GUARDIAN },
      lines: ["p1 unguarded"]
    },
    { actions: [{ kind: "DISMISS_GUARDIAN" }], lines: [] },
    ...(["COLD", "FEVER", "HELL_SICKNESS", "HEAVEN_SICKNESS", "FOG", "FLASH",
      "DREAM", "DARK_CLOUD"] as const).map((calamity) => ({
      actions: [{ kind: "ADD_CALAMITY" as const, calamity }],
      lines: [`p1 +${calamity}`]
    })),
    // The order of the actions is the written one.
    {
      actions: [gain(1, "MP"), lose(2), gain(3, "MONEY")],
      lines: ["p1 MP+1", "p1 HP-2", "p1 MONEY+3"]
    }
  ];
  for (const { actions, target, hand = [], ownerHand = [], lines, asks = true } of cases) {
    const scene = useGoods(
      [used("OPPONENT", actions)],
      [{ hand: ownerHand }, { ...target, hand }, {}]
    );
    if (asks) scene.saw(["effect p0 x#0", "ask p1 1/1"]).answer().saw([...lines, "p0 draws", "end"]);
    else scene.saw(["effect p0 x#0", ...lines, "p0 draws", "end"]);
  }
});

test("T-081 amounts are measured, rounded down and kept from 0 to 30", () => {
  const amount = (
    base: "OWN_MP" | "TARGET_CALAMITIES" | "SURVIVORS",
    percent: 50 | 100 | 200 | 500,
    expected: number,
    owner: Partial<PlayerState> = {}
  ): void => {
    useGoods(
      [used("OPPONENT", [lose({ base, percent }, "MONEY")])],
      [{ ...owner, hand: [] }, { money: 50, calamities: { FOG: true, FLASH: true } }, {}]
    ).answer().saw([
      "effect p0 x#0", "ask p1 1/1",
      ...(expected > 0 ? [`p1 MONEY-${expected}`] : []),
      "p0 draws", "end"
    ]);
  };
  amount("OWN_MP", 50, 3, { mp: 7 });
  amount("OWN_MP", 100, 7, { mp: 7 });
  amount("OWN_MP", 500, 30, { mp: 7 });
  amount("OWN_MP", 50, 0, { mp: 1 });
  amount("TARGET_CALAMITIES", 500, 10);
  amount("TARGET_CALAMITIES", 50, 1);
  amount("SURVIVORS", 200, 6);
  amount("SURVIVORS", 50, 1);

  for (const [percent, expected] of [[50, 4], [100, 9], [200, 18], [500, 30]] as const) {
    new Scene({
      cards: [weapon("w", [effect("DAMAGE_DEALT", "SELF", [gain({ base: "DAMAGE", percent }, "MONEY")])])],
      players: [{ hand: ["custom-w"] }, {}, {}]
    }).use(["custom-w"]).answer().saw([
      "react p1", "damage p1 9", "effect p0 w#0", `p0 MONEY+${expected}`,
      "p0 draws", "end"
    ]);
  }
  // Received damage, after the defense: 9 - 3.
  new Scene({
    cards: [
      weapon("w", []),
      armor("a", [effect("DAMAGE_TAKEN", "SELF", [gain({ base: "DAMAGE", percent: 100 }, "MP")])])
    ],
    players: [{ hand: ["custom-w"] }, { hand: ["custom-a"] }, {}]
  }).use(["custom-w"]).answer("custom-a").saw([
    "react p1", "damage p1 6", "effect p1 a#0", "p1 MP+6",
    "p0 draws", "p1 draws", "end"
  ]);
});

test("T-081 every condition is checked at its limits", () => {
  const holds = (
    condition: CustomEffectCondition,
    expected: boolean,
    owner: SceneOptions["players"][number] = {},
    opponent: SceneOptions["players"][number] = {},
    state: Partial<MatchState> = {},
    others: SceneOptions["players"] = [{}]
  ): void => {
    const scene = useGoods(
      [used("SELF", [gain(1, "MONEY")], [condition])],
      [owner, opponent, ...others],
      { state, at: "who" in condition && condition.who === "OPPONENT" ? "p1" : "p0" }
    );
    const triggered = scene.events.some(({ type }) => type === "CUSTOM_EFFECT_TRIGGERED");
    assert.equal(triggered, expected, JSON.stringify(condition));
    assert.equal(scene.asked(), null);
  };
  const keys = { HP: "hp", MP: "mp", MONEY: "money" } as const;
  for (const resource of ["HP", "MP", "MONEY"] as const) {
    for (const who of ["SELF", "OPPONENT"] as const) {
      const check = (compare: "AT_LEAST" | "AT_MOST", actual: number, expected: boolean): void => {
        const subject = { [keys[resource]]: actual };
        const other = { [keys[resource]]: expected ? (compare === "AT_LEAST" ? 1 : 90) : 15 };
        holds(
          { kind: "RESOURCE", who, resource, compare, value: 15 },
          expected,
          who === "SELF" ? subject : other,
          who === "SELF" ? other : subject
        );
      };
      check("AT_LEAST", 15, true);
      check("AT_LEAST", 14, false);
      check("AT_MOST", 15, true);
      check("AT_MOST", 16, false);
    }
  }
  for (const who of ["SELF", "OPPONENT"] as const) {
    const check = (
      calamity: "FOG" | "ANY",
      has: boolean,
      calamities: PlayerState["calamities"],
      expected: boolean
    ): void => {
      const condition = { kind: "CALAMITY", who, calamity, has } as const;
      if (who === "SELF") holds(condition, expected, { calamities });
      else holds(condition, expected, {}, { calamities });
    };
    check("FOG", true, { FOG: true }, true);
    check("FOG", true, { FLASH: true }, false);
    check("FOG", false, { FLASH: true }, true);
    check("FOG", false, { FOG: true }, false);
    check("ANY", true, { FLASH: true }, true);
    check("ANY", true, {}, false);
    check("ANY", false, {}, true);
    check("ANY", false, { FLASH: true }, false);
  }
  // The used card has already left the hand.
  const two = { hand: ["bronze-club", "bronze-club"] };
  holds({ kind: "HAND_COUNT", compare: "AT_LEAST", value: 2 }, true, two);
  holds({ kind: "HAND_COUNT", compare: "AT_LEAST", value: 3 }, false, two);
  holds({ kind: "HAND_COUNT", compare: "AT_MOST", value: 2 }, true, two);
  holds({ kind: "HAND_COUNT", compare: "AT_MOST", value: 1 }, false, two);
  holds({ kind: "SURVIVORS", value: 3 }, true);
  holds({ kind: "SURVIVORS", value: 2 }, false);
  holds({ kind: "SURVIVORS", value: 2 }, true, {}, {}, {}, [{ alive: false, hp: 0 }]);
  holds({ kind: "GF_COUNT", value: 9 }, true, {}, {}, { gfCount: 9 });
  holds({ kind: "GF_COUNT", value: 9 }, false, {}, {}, { gfCount: 8 });
  for (const active of [true, false]) {
    for (const endTimeActive of [true, false]) {
      holds({ kind: "END_TIME", active }, active === endTimeActive, {}, {}, { endTimeActive });
    }
  }
});

test("T-081 a chance is drawn last and only when it matters", () => {
  const chance = { kind: "CHANCE", percent: 50 } as const;
  const rolls = (scene: Scene): number =>
    scene.state.randomLog.filter(({ context }) => context === "CUSTOM_EFFECT_CHANCE").length;
  const outcomes = new Set<string>();
  for (let index = 0; index < 20; index += 1) {
    const scene = useGoods(
      [used("OPPONENT", [lose(1)], [chance])],
      [{}, {}, {}],
      { seed: `chance-${index}` }
    );
    assert.equal(rolls(scene), 1);
    if (scene.asked()) {
      outcomes.add("hit");
      scene.saw(["effect p0 x#0 hit", "ask p1 1/1"]);
    } else {
      // Nobody is asked about something that does not happen.
      outcomes.add("miss");
      scene.saw(["effect p0 x#0 miss", "p0 draws", "end"]);
    }
  }
  assert.deepEqual([...outcomes].sort(), ["hit", "miss"]);
  // The other condition fails, in whatever order they are written.
  const rich = { kind: "RESOURCE", who: "SELF", resource: "MONEY", compare: "AT_LEAST", value: 90 } as const;
  for (const conditions of [[chance, rich], [rich, chance]]) {
    const scene = useGoods([used("ALL_ENEMIES", [lose(1)], conditions)], [{}, {}, {}], { at: "p0" });
    assert.equal(rolls(scene), 0);
    scene.saw(["p0 draws", "end"]);
  }
});

test("T-081 every target is reached from the owner on in seat order", () => {
  const fromSeatTwo = (target: CustomEffect["target"]): Scene => {
    const scene = new Scene({
      cards: [goods("x", [used(target, [gain(1), gain(2, "MP")])])],
      players: [{ teamId: "b" }, { teamId: "a" }, { teamId: "a", hand: ["custom-x"] }, { teamId: "b" }],
      state: { activePlayerId: "p2", turnCursor: 2 }
    });
    return scene.use(["custom-x"], target === "OPPONENT" ? "p0" : "p2", "p2");
  };
  const lines = (...ids: string[]): string[] => [
    "effect p2 x#0",
    ...ids.flatMap((id) => [`${id} HP+1`, `${id} MP+2`]),
    "p2 draws",
    "end"
  ];
  fromSeatTwo("SELF").saw(lines("p2"));
  fromSeatTwo("OPPONENT").saw(lines("p0"));
  fromSeatTwo("ALL_ENEMIES").saw(lines("p3", "p0"));
  fromSeatTwo("EVERYONE").saw(lines("p2", "p3", "p0", "p1"));

  const reached = (target: "RANDOM_ENEMY" | "RANDOM_PLAYER"): string[] => {
    const found = new Set<string>();
    for (let index = 0; index < 40; index += 1) {
      const scene = useGoods(
        [used(target, [gain(1)])],
        [{}, {}, { alive: false, hp: 0 }, {}],
        { seed: `random-${index}`, at: "p0" }
      );
      const changed = scene.events.filter(({ type }) => type === "RESOURCE_CHANGED");
      assert.equal(changed.length, 1);
      for (const event of changed) if ("playerId" in event) found.add(String(event.playerId));
    }
    return [...found].sort();
  };
  assert.deepEqual(reached("RANDOM_ENEMY"), ["p1", "p3"]);
  assert.deepEqual(reached("RANDOM_PLAYER"), ["p0", "p1", "p3"]);
});

test("T-081 cards and effects apply in order and check conditions just before", () => {
  const poor = { kind: "RESOURCE", who: "SELF", resource: "MONEY", compare: "AT_MOST", value: 20 } as const;
  // The first effect makes the condition of the second one fail.
  useGoods([
    used("SELF", [gain(1, "MONEY")], [poor]),
    used("SELF", [gain(2, "MONEY")], [poor]),
    used("SELF", [gain(3, "MONEY")])
  ], [{}, {}], { at: "p0" }).saw([
    "effect p0 x#0", "p0 MONEY+1", "effect p0 x#2", "p0 MONEY+3", "p0 draws", "end"
  ]);
  // Checked once per effect: the first enemy's loss does not stop the second.
  const drained = { kind: "RESOURCE", who: "SELF", resource: "MP", compare: "AT_MOST", value: 10 } as const;
  useGoods([used("ALL_ENEMIES", [steal(4, "MP")], [drained])], [{}, {}, {}], { at: "p0" })
    .answer().answer().saw([
      "effect p0 x#0", "ask p1 1/2", "p1 MP-4", "p0 MP+4",
      "ask p2 2/2", "p2 MP-4", "p0 MP+4", "p0 draws", "end"
    ]);
  // Additional weapons bring their effects, in the order of the cards.
  const attack = (order: string[]): Scene =>
    new Scene({
      cards: [
        weapon("w", [effect("DAMAGE_DEALT", "SELF", [gain(1)])]),
        weapon("plus", [
          effect("DAMAGE_DEALT", "OPPONENT", [lose(2, "MP")]),
          effect("ATTACK_FINISHED", "SELF", [gain(3)])
        ], { attack: 2, additive: true })
      ],
      players: [{ hand: ["custom-w", "custom-plus"] }, {}, {}]
    }).use(order).answer();
  attack(["custom-w", "custom-plus"]).saw([
    "react p1", "damage p1 11", "effect p0 w#0", "p0 HP+1",
    "effect p0 plus#0", "p1 MP-2", "effect p0 plus#1", "p0 HP+3",
    "p0 draws", "p0 draws", "end"
  ]);
  attack(["custom-plus", "custom-w"]).saw([
    "react p1", "damage p1 11", "effect p0 plus#0", "p1 MP-2",
    "effect p0 w#0", "p0 HP+1", "effect p0 plus#1", "p0 HP+3",
    "p0 draws", "p0 draws", "end"
  ]);
});

const REWARD = effect("DAMAGE_DEALT", "SELF", [gain(1)]);
const TOLL = effect("DAMAGE_DEALT", "OPPONENT", [lose(2, "MONEY")]);
const DONE = effect("ATTACK_FINISHED", "SELF", [gain(5, "MP")]);
const ARMOR_EFFECTS = [
  effect("DEFENDED", "SELF", [gain(1, "MONEY")]),
  effect("FULLY_BLOCKED", "SELF", [gain(2, "MONEY")]),
  effect("DAMAGE_TAKEN", "SELF", [gain(3, "MONEY")])
];

test("T-081 an attack triggers its moments in the order of 9.4", () => {
  const cards = [
    weapon("w", [REWARD, TOLL, DONE], { calamity: "FOG" }),
    armor("weak", ARMOR_EFFECTS),
    armor("hard", ARMOR_EFFECTS, { defense: 9 })
  ];
  const attacked = (defense: string[], extra: Partial<PlayerState> = {}): Scene =>
    new Scene({
      cards,
      players: [{ hand: ["custom-w"] }, { ...extra, hand: defense }, {}]
    }).use(["custom-w"]);
  // Damage, standard extra, DAMAGE_DEALT, self effects, armor, counter. The
  // ring gives twice the damage as MP.
  attacked(["custom-weak", "fever-mask", "neptune-ring"])
    .answer("custom-weak", "neptune-ring").saw([
      "react p1", "damage p1 6", "p1 +FOG",
      "effect p0 w#0", "p0 HP+1", "effect p0 w#1", "p1 MONEY-2",
      "effect p1 weak#0", "p1 MONEY+1", "effect p1 weak#2", "p1 MONEY+3",
      "p1 MP+12",
      "effect p0 w#2", "p0 MP+5", "p0 draws", "p1 draws", "p1 draws", "end"
    ]);
  // No damage: no DAMAGE_DEALT, but the end of the attack still counts.
  attacked(["custom-hard"]).answer("custom-hard").saw([
    "react p1", "damage p1 0", "effect p1 hard#0", "p1 MONEY+1",
    "effect p1 hard#1", "p1 MONEY+2", "effect p0 w#2", "p0 MP+5",
    "p0 draws", "p1 draws", "end"
  ]);
  // Stopping counts as a complete block.
  const wall = { learnedMiracleId: "wall", cardDefinitionId: "wall" };
  const stopped = attacked(["custom-weak"], { mp: 99, learnedMiracles: [wall] });
  stopped.send(stopped.reaction(["custom-weak"], ["wall"])).saw([
    "react p1", "stopped p1", "effect p1 weak#0", "p1 MONEY+1",
    "effect p1 weak#1", "p1 MONEY+2", "effect p0 w#2", "p0 MP+5",
    "p0 draws", "p1 draws", "end"
  ]);
  // A reflection wastes the armor used with it. The attacker is hurt by the
  // own attack, so "the opponent" does not exist and only the rest happens.
  attacked(["super-mirror", "custom-weak"]).answer("super-mirror", "custom-weak").answer().saw([
    "react p1", "back p1>p0", "react p0", "damage p0 9", "p0 +FOG",
    "effect p0 w#0", "p0 HP+1", "effect p0 w#2", "p0 MP+5",
    "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
});

test("T-081 self effects of the defense come before its custom effects", () => {
  new Scene({
    cards: [
      weapon("w", [], { element: "WATER" }),
      armor("a", [effect("DEFENDED", "OPPONENT", [gain(1)])], { element: "FIRE" })
    ],
    players: [{ hand: ["custom-w"] }, { hand: ["custom-a", "fever-mask", "saturn-ring"] }, {}]
  }).use(["custom-w"]).answer("fever-mask", "custom-a").saw([
    "react p1", "damage p1 0", "p1 +FEVER", "effect p1 a#0", "p0 HP+1",
    "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
});

test("T-081 the standard counter follows once the questions are answered", () => {
  new Scene({
    cards: [
      weapon("w", [effect("DAMAGE_DEALT", "ALL_ENEMIES", [lose(1, "MP")]), DONE]),
      armor("a", [effect("DAMAGE_TAKEN", "OPPONENT", [lose(2, "MONEY")])])
    ],
    players: [{ hand: ["custom-w"] }, { hand: ["custom-a", "venus-ring"] }, {}]
  }).use(["custom-w"]).answer("custom-a", "venus-ring").answer().answer().answer().saw([
    "react p1", "damage p1 6", "effect p0 w#0", "p1 MP-1", "ask p2 1/1", "p2 MP-1",
    "effect p1 a#0", "ask p0 1/1", "p0 MONEY-2",
    "react p0", "p0 MONEY-6", "p1 MONEY+6", "effect p0 w#1", "p0 MP+5",
    "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
});

test("T-081 armor effects also answer a guardian and the turn goes on", () => {
  for (let index = 0; ; index += 1) {
    assert.ok(index < 200);
    const scene = new Scene({
      cards: [armor("a", [effect("DEFENDED", "ALL_ENEMIES", [lose(1)])])],
      players: [
        { hand: ["bronze-club", "custom-a"] },
        { guardian: GUARDIAN },
        {}
      ],
      seed: `guardian-${index}`
    }).use(["bronze-club"], "p2").answer();
    if (scene.state.pendingAction?.kind !== "ATTACK") continue;
    scene.answer("custom-a");
    const start = scene.events.length;
    assert.equal(scene.asked(), "p1");
    scene.answer();
    assert.equal(scene.asked(), "p2");
    scene.answer();
    const lines = scene.events.slice(start).map((event) => describe(event, scene.state));
    assert.deepEqual(lines.filter((line) => line?.includes("HP")), ["p1 HP-1", "p2 HP-1"]);
    assert.equal(scene.state.phase, "ACTION_SELECTION");
    assert.equal(scene.state.activePlayerId, "p1");
    break;
  }
});

test("T-081 a missed attack only ends", () => {
  for (let index = 0; ; index += 1) {
    assert.ok(index < 50);
    const scene = new Scene({
      cards: [weapon("w", [REWARD, DONE], { hitRate: 25 })],
      players: [{ hand: ["custom-w"] }, {}, {}],
      seed: `miss-${index}`
    }).use(["custom-w"]);
    if (scene.state.phase === "REACTION_SELECTION") continue;
    // Weapons with a hit rate aim at every enemy, but end only once.
    scene.saw(["missed", "missed", "effect p0 w#1", "p0 MP+5", "p0 draws", "end"]);
    break;
  }
});

test("T-081 the opponent is who was hurt or who aimed the attack last", () => {
  const cards = [
    weapon("w", [effect("DAMAGE_DEALT", "OPPONENT", [lose(2, "MP")])]),
    armor("a", [effect("DEFENDED", "OPPONENT", [lose(3, "MONEY")])])
  ];
  // p1 bounces the attack to somebody else: p2 is hurt and answers p1.
  let checked = 0;
  for (let index = 0; index < 60 && checked < 3; index += 1) {
    const scene = new Scene({
      cards,
      players: [{ hand: ["custom-w", "custom-a"] }, { hand: ["bouncing-sword"] }, { hand: ["custom-a"] }],
      seed: `bounce-${index}`
    }).use(["custom-w"]).answer("bouncing-sword");
    const target = pendingInputPlayerId(scene.state);
    if (target === "p2") {
      scene.answer("custom-a").saw([
        "react p1", "back p1>p2", "react p2", "damage p2 6",
        "effect p0 w#0", "p2 MP-2", "effect p2 a#0", "ask p1 1/1"
      ]).answer().saw([
        "p1 MONEY-3", "p0 draws", "p1 draws", "p2 draws", "end"
      ]);
      checked += 1;
    } else if (scene.state.phase === "REACTION_SELECTION") {
      // Back at the attacker: nothing reaches "the opponent" of the weapon,
      // while the one of the armor is p1.
      scene.answer("custom-a").saw([
        "react p1", "back p1>p0", "react p0", "damage p0 6",
        "effect p0 a#0", "ask p1 1/1"
      ]).answer();
      checked += 1;
    } else {
      // It fell on the one who bounced it, who gets no second answer.
      scene.saw([
        "react p1", "back p1>p1", "damage p1 9", "effect p0 w#0", "p1 MP-2",
        "p0 draws", "p1 draws", "end"
      ]);
      checked += 1;
    }
  }
  assert.equal(checked, 3);
});

test("T-081 an attack on oneself has no opponent", () => {
  new Scene({
    cards: [weapon("w", [TOLL, REWARD, effect("DAMAGE_DEALT", "ALL_ENEMIES", [lose(1)])])],
    players: [{ hand: ["custom-w"] }, {}, {}]
  }).use(["custom-w"], "p0").answer().answer().saw([
    "damage p0 9", "effect p0 w#1", "p0 HP+1",
    "effect p0 w#2", "ask p1 1/2", "p1 HP-1", "ask p2 2/2", "p2 HP-1",
    "p0 draws", "end"
  ]);
});

test("T-081 attacks on everyone and repeated attacks trigger once per hit", () => {
  const plus = weapon("plus", [REWARD, DONE], { attack: 1, additive: true });
  const everyone = new Scene({
    cards: [plus],
    players: [{ mp: 99, hand: ["bronze-club", "custom-plus", "mirage"] }, {}, { hp: 1 }, {}]
  }).use(["bronze-club", "custom-plus", "mirage"]);
  everyone.answer().answer().answer();
  const lines = everyone.events.map((event) => describe(event, everyone.state));
  assert.equal(lines.filter((line) => line === "effect p0 plus#0").length, 3);
  assert.equal(lines.filter((line) => line === "effect p0 plus#1").length, 1);
  assert.ok(lines.indexOf("effect p0 plus#1") > lines.lastIndexOf("effect p0 plus#0"));

  const twice = new Scene({
    cards: [plus],
    players: [{ hand: ["saw-boom-boom", "custom-plus"] }, {}, {}]
  }).use(["saw-boom-boom", "custom-plus"]).answer().answer();
  twice.saw([
    "react p1", "damage p1 4", "effect p0 plus#0", "p0 HP+1",
    "react p1", "damage p1 4", "effect p0 plus#0", "p0 HP+1",
    "effect p0 plus#1", "p0 MP+5", "p0 draws", "p0 draws", "end"
  ]);
});

test("T-081 effects skip the ascended and stop with their owner or the match", () => {
  // p2 is gone after the first effect, so the second one only finds p1.
  useGoods([
    used("ALL_ENEMIES", [lose(5), lose(1, "MP")]),
    used("ALL_ENEMIES", [lose(1, "MONEY")])
  ], [{}, {}, { hp: 5 }, {}], { at: "p0" }).answer().answer().answer().saw([
    "effect p0 x#0", "ask p1 1/3", "p1 HP-5", "p1 MP-1",
    "ask p2 2/3", "p2 HP-5", "p2 ascends",
    "ask p3 3/3", "p3 HP-5", "p3 MP-1",
    "effect p0 x#1", "p1 MONEY-1", "p3 MONEY-1", "p0 draws", "end"
  ]);
  // The owner ascends: neither the rest of the effect nor the next one.
  const fallen = useGoods([
    used("EVERYONE", [lose(5), lose(1, "MP")]),
    used("SELF", [gain(9, "MONEY")])
  ], [{ hp: 5 }, {}, {}], { at: "p0" });
  fallen.saw(["effect p0 x#0", "p0 HP-5", "p0 ascends", "end"]);
  // The last enemy ascends.
  useGoods([
    used("OPPONENT", [lose(5)]),
    used("SELF", [gain(9, "MONEY")])
  ], [{}, { hp: 5 }]).answer().saw([
    "effect p0 x#0", "ask p1 1/1", "p1 HP-5", "p1 ascends", "over"
  ]);
  // An attack that decides the match, and one that kills its receiver.
  const cards = [
    weapon("w", [effect("DAMAGE_DEALT", "OPPONENT", [lose(1, "MP")]), REWARD]),
    armor("a", ARMOR_EFFECTS)
  ];
  const last = new Scene({ cards, players: [{ hand: ["custom-w"] }, { hp: 5 }] })
    .use(["custom-w"]).answer();
  assert.ok(!last.events.some(({ type }) => type === "CUSTOM_EFFECT_TRIGGERED"));
  assert.equal(last.state.result?.kind, "WIN");
  new Scene({ cards, players: [{ hand: ["custom-w"] }, { hp: 5, hand: ["custom-a"] }, {}] })
    .use(["custom-w"]).answer("custom-a").saw([
      "react p1", "damage p1 6", "p1 ascends", "effect p0 w#1", "p0 HP+1",
      "p0 draws", "end"
    ]);
  // A revival goes on with the effect and is refilled after everything.
  useGoods([used("OPPONENT", [lose(5), lose(2, "MP")])], [
    {}, { hp: 5, hand: ["sun-amulet"] }, {}
  ]).answer().saw([
    "effect p0 x#0", "ask p1 1/1", "p1 HP-5", "p1 revives", "p1 MP-2",
    "p0 draws", "p1 draws", "end"
  ]);
});

test("T-081 effects do not trigger other custom effects", () => {
  // Being hurt by an effect does not count as defending or dealing damage.
  new Scene({
    cards: [
      weapon("w", [effect("DAMAGE_DEALT", "ALL_ENEMIES", [lose(4)])]),
      armor("a", ARMOR_EFFECTS)
    ],
    players: [{ hand: ["custom-w"] }, {}, { hand: ["custom-a", "saturn-ring"] }]
  }).use(["custom-w"]).answer().answer("custom-a").saw([
    "react p1", "damage p1 9", "effect p0 w#0", "p1 HP-4", "ask p2 1/1",
    "p2 HP-1", "p0 draws", "p2 draws", "end"
  ]);
});

test("T-081 armor reduces HP loss until its defense is used up", () => {
  // 5 + 1 of defense against 4, 4 and a theft of 4.
  useGoods([
    used("OPPONENT", [lose(4), lose(3, "MP"), lose(4)]),
    used("OPPONENT", [steal(4), { kind: "ADD_CALAMITY", calamity: "FOG" }])
  ], [{}, { hand: ["iron-armor", "aqua-shoes"] }, {}])
    .answer("iron-armor", "aqua-shoes").saw([
      "effect p0 x#0", "ask p1 1/1", "p1 MP-3", "p1 HP-2",
      "effect p0 x#1", "p1 HP-4", "p0 HP+4", "p1 +FOG",
      "p0 draws", "p1 draws", "p1 draws", "end"
    ]);
  // Only what is really lost is stolen, after the defense and at most the HP.
  useGoods([used("OPPONENT", [steal(9)])], [{}, { hand: ["iron-armor"] }, {}])
    .answer("iron-armor").saw([
      "effect p0 x#0", "ask p1 1/1", "p1 HP-4", "p0 HP+4",
      "p0 draws", "p1 draws", "end"
    ]);
  useGoods([used("OPPONENT", [steal(9)])], [{}, { hp: 3 }, {}]).answer().saw([
    "effect p0 x#0", "ask p1 1/1", "p1 HP-3", "p0 HP+3", "p1 ascends",
    "p0 draws", "end"
  ]);
  // Defense does not protect anybody from their own effect.
  useGoods([
    used("ALL_ENEMIES", [lose(2)]),
    used("EVERYONE", [lose(2)])
  ], [{ hand: ["iron-armor"] }, { hand: ["super-mirror"] }], { at: "p0" })
    .answer("super-mirror").answer("iron-armor").saw([
      "effect p0 x#0", "ask p1 1/1", "back p1>p0", "ask p0 1/1",
      "effect p0 x#1", "p0 HP-2", "ask p0 1/1"
    ]).answer().saw(["p0 draws", "p0 draws", "p1 draws", "end"]);
});

test("T-081 which cards can answer", () => {
  const hand = ["iron-armor", "sword-shield", "super-mirror", "angel-shield", "bouncing-sword", "mercury-ring", "bronze-club"];
  const shields = ["iron-armor", "sword-shield", "super-mirror", "angel-shield"];
  const offered = (scene: Scene): string[] =>
    scene.offer("p1").defenseCardInstanceIds.map((id) => id.slice(3, -2));
  const harmful = useGoods([used("OPPONENT", [lose(4)])], [{}, { hand }, {}]);
  assert.equal(harmful.question().armorUsable, true);
  assert.deepEqual(offered(harmful), shields);
  assert.equal(harmful.offer("p1").defenseValueByCardInstanceId?.["p1-iron-armor-0"], 5);
  assert.equal(harmful.offer("p1").canForgive, true);
  for (const card of ["bouncing-sword", "mercury-ring", "bronze-club"]) harmful.refuses(card);
  // Without a loss of HP there is nothing to reduce.
  for (const action of [
    lose(4, "MP"), steal(4, "MONEY"), { kind: "STEAL_CARDS", count: 1 }
  ] as CustomEffectAction[]) {
    const other = useGoods([
      used("OPPONENT", [action]), used("SELF", [lose(1)])
    ], [{}, { hand }, {}]);
    assert.equal(other.question().armorUsable, false);
    assert.deepEqual(offered(other), ["super-mirror"]);
    other.refuses("iron-armor").refuses("super-mirror", "iron-armor");
  }
  // A later effect of the same card counts as well.
  const later = useGoods([
    used("OPPONENT", [lose(1, "MP")]), used("ALL_ENEMIES", [steal(1)])
  ], [{}, { hand }, {}]);
  assert.equal(later.question().armorUsable, true);

  const flash = useGoods([used("OPPONENT", [lose(9)])], [
    {}, { calamities: { FLASH: true }, hand: ["iron-armor", "leather-cap"] }, {}
  ]);
  assert.equal(flash.offer("p1").maxDefenseCards, 1);
  flash.refuses("iron-armor", "leather-cap").answer("iron-armor").saw([
    "effect p0 x#0", "ask p1 1/1", "p1 HP-4", "p0 draws", "p1 draws", "end"
  ]);
});

test("T-081 everybody answers once per card and the answer stays", () => {
  useGoods([
    used("ALL_ENEMIES", [lose(1)]),
    used("OPPONENT", [lose(2, "MP")]),
    used("EVERYONE", [lose(3, "MONEY")])
  ], [{}, {}, {}]).answer().answer().saw([
    "effect p0 x#0", "ask p1 1/2", "p1 HP-1", "ask p2 2/2", "p2 HP-1",
    "effect p0 x#1", "p1 MP-2",
    "effect p0 x#2", "p0 MONEY-3", "p1 MONEY-3", "p2 MONEY-3",
    "p0 draws", "end"
  ]);
  // Whoever sent the first effect back sends the next one back too. The owner
  // answers each time it returns.
  useGoods([
    used("OPPONENT", [lose(4)]),
    used("OPPONENT", [steal(5, "MONEY")])
  ], [{ hand: ["iron-shield"] }, { hand: ["super-mirror"] }, {}])
    .answer("super-mirror").answer("iron-shield").answer().saw([
      "effect p0 x#0", "ask p1 1/1", "back p1>p0", "ask p0 1/1",
      "effect p0 x#1", "ask p0 1/1", "p0 MONEY-5", "p1 MONEY+5",
      "p0 draws", "p0 draws", "p1 draws", "end"
    ]);
  // Good effects are not asked about, even next to harmful ones for others.
  useGoods([
    used("ALL_ENEMIES", [gain(1), { kind: "GRANT_CARDS", count: 1 }])
  ], [{}, {}, {}], { at: "p0" }).saw([
    "effect p0 x#0", "p1 HP+1", "p1 draws", "p2 HP+1", "p2 draws", "p0 draws", "end"
  ]);
});

test("T-081 the receiver of an attack is not asked again about it", () => {
  const cards = [weapon("w", [
    effect("DAMAGE_DEALT", "ALL_ENEMIES", [lose(1)]),
    effect("ATTACK_FINISHED", "ALL_ENEMIES", [lose(2, "MP")])
  ])];
  // The end of the attack is a process of its own and asks everybody anew.
  new Scene({ cards, players: [{ hand: ["custom-w"] }, {}, {}] })
    .use(["custom-w"]).answer().answer().answer().answer().saw([
      "react p1", "damage p1 9", "effect p0 w#0", "p1 HP-1", "ask p2 1/1",
      "p2 HP-1", "effect p0 w#1", "ask p1 1/2", "p1 MP-2", "ask p2 2/2",
      "p2 MP-2", "p0 draws", "end"
    ]);
});

test("T-081 answers last for the armor of the same attack", () => {
  const scene = new Scene({
    cards: [
      weapon("w", [effect("DAMAGE_DEALT", "ALL_ENEMIES", [lose(1, "MP")])]),
      armor("a", [effect("DEFENDED", "ALL_ENEMIES", [lose(4)])])
    ],
    players: [{ hand: ["custom-w"] }, { hand: ["custom-a"] }, { hand: ["iron-gauntlet"] }]
  }).use(["custom-w"]).answer("custom-a");
  // p2 answers only once, so the coming loss of HP has to count already.
  assert.equal(scene.question().armorUsable, true);
  scene.answer("iron-gauntlet").saw([
    "react p1", "damage p1 6", "effect p0 w#0", "p1 MP-1", "ask p2 1/1", "p2 MP-1",
    "effect p1 a#0", "p2 HP-1", "ask p0 1/1"
  ]);
});

test("T-081 effects can be sent back and forth", () => {
  const theft = [used("OPPONENT", [steal(6), { kind: "STEAL_CARDS", count: 1 }])];
  // The one who sends it back gets the loot of the owner.
  useGoods(theft, [
    { hand: ["bronze-club"] }, { hand: ["super-mirror", "iron-armor"] }, {}
  ]).answer("super-mirror", "iron-armor").answer().saw([
    "effect p0 x#0", "ask p1 1/1", "back p1>p0", "ask p0 1/1",
    "p0 HP-6", "p1 HP+6", "card p0>p1",
    "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
  // Twice back: p1 is the receiver again and p0 the thief.
  useGoods(theft, [
    { hand: ["super-mirror"] }, { hand: ["super-mirror", "iron-shield", "bronze-club"] }, {}
  ]).answer("super-mirror").answer("super-mirror").answer("iron-shield").saw([
    "effect p0 x#0", "ask p1 1/1", "back p1>p0", "ask p0 1/1",
    "back p0>p1", "ask p1 1/1", "p1 HP-2", "p0 HP+2", "card p1>p0",
    "p0 draws", "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
});

test("T-081 a chain of 512 reflections ends the effect for that player", () => {
  const mirrors = Array(256).fill("super-mirror") as string[];
  const scene = useGoods([
    used("OPPONENT", [lose(6)]), used("SELF", [gain(1)])
  ], [{ hand: mirrors }, { hand: mirrors }, {}]);
  let answers = 0;
  while (scene.asked()) {
    answers += 1;
    // The record of earlier commands only slows this down.
    scene.state = { ...scene.state, processedCommands: {} };
    const counted = scene.hand(scene.asked()!)[0]!;
    scene.answer(counted.slice(3));
  }
  assert.equal(answers, 512);
  const lines = scene.events.map((event) => describe(event, scene.state));
  const end = lines.indexOf("chain ends");
  assert.ok(end > 0);
  assert.ok(!lines.includes("p1 HP-6") && !lines.includes("p0 HP-6"));
  assert.deepEqual(lines.slice(end).filter((line) => line).slice(0, 3), [
    "chain ends", "effect p0 x#1", "p0 HP+1"
  ]);
});

test("T-081 armor used against an effect only has its standard self effects", () => {
  new Scene({
    cards: [
      goods("x", [used("OPPONENT", [lose(20)])]),
      armor("a", ARMOR_EFFECTS)
    ],
    players: [{ hand: ["custom-x"] }, { hand: ["custom-a", "dreaming-hat", "bronze-club"] }, {}]
  }).use(["custom-x"]).answer("custom-a", "dreaming-hat").saw([
    "effect p0 x#0", "ask p1 1/1", "p1 HP-3", "p1 +DREAM", "p1 redraws",
    "p1 drops", "p1 draws", "p0 draws", "p1 draws", "p1 draws", "end"
  ]);
});

test("T-081 the ascension bow answers whoever took the HP", () => {
  for (let index = 0; ; index += 1) {
    assert.ok(index < 50);
    const scene = useGoods([used("OPPONENT", [lose(9)])], [
      { hp: 5, hand: ["ascension-bow"] }, { hand: ["super-mirror"] }, {}
    ], { seed: `bow-${index}` }).answer("super-mirror").answer();
    const line = "bow p0>p1";
    const lines = scene.events.map((event) => describe(event, scene.state));
    assert.ok(lines.includes(line));
    if (!lines.includes("p1 HP-30")) continue;
    assert.ok(lines.indexOf("p1 HP-30") < lines.indexOf("p0 ascends"));
    break;
  }
});

test("T-081 goods choose an enemy, anybody or nobody", () => {
  const targets = (card: CustomCard): string[] => {
    const scene = new Scene({
      cards: [card],
      players: [{ teamId: "a", hand: ["custom-x"] }, { teamId: "b" }, { teamId: "a" }, { teamId: "b" }]
    });
    const action = projectGameView(scene.state, "p0").self?.legalActions.find(
      (candidate) =>
        candidate.type === "DECLARE_ACTION" &&
        candidate.cardInstanceIds.includes("p0-custom-x-0")
    );
    const offered = action?.type === "DECLARE_ACTION" ? action.targetPlayerIds : [];
    for (const targetPlayerId of ["p0", "p1", "p2", "p3"]) {
      const result = scene.attempt({
        type: "DECLARE_ACTION",
        actorId: "p0",
        cardInstanceIds: ["p0-custom-x-0"],
        targetPlayerId
      });
      assert.equal(result.ok, offered.includes(targetPlayerId), targetPlayerId);
    }
    return [...offered].sort();
  };
  const sick = { kind: "CALAMITY", who: "OPPONENT", calamity: "ANY", has: true } as const;
  assert.deepEqual(targets(goods("x", [used("OPPONENT", [lose(1)])])), ["p1", "p3"]);
  assert.deepEqual(targets(goods("x", [used("SELF", [gain(1)], [sick])])), ["p1", "p3"]);
  assert.deepEqual(targets(goods("x", [used("OPPONENT", [lose(1)])], { hp: 5 })), ["p1", "p3"]);
  assert.deepEqual(targets(goods("x", [used("ALL_ENEMIES", [lose(1)])], { hp: 5 })), ["p0", "p1", "p2", "p3"]);
  assert.deepEqual(targets(goods("x", [used("ALL_ENEMIES", [lose(1)])])), ["p0"]);

  // With "the opponent", the basic values are for the user.
  const basics = { hp: 5, mp: 6, cure: "ALL" } as const;
  useGoods([used("OPPONENT", [lose(1)])], [{ calamities: { FOG: true } }, {}, {}], { goods: basics })
    .answer().saw([
      "p0 HP+5", "p0 MP+6", "p0 -FOG", "effect p0 x#0", "ask p1 1/1", "p1 HP-1",
      "p0 draws", "end"
    ]);
  // Without, they go to the chosen player, who answers like to a standard card.
  useGoods([used("SELF", [gain(1, "MONEY")])], [{}, {}, {}], { goods: { hp: 5 } })
    .answer().saw([
      "ask p1 1/1", "p1 HP+5", "effect p0 x#0", "p0 MONEY+1", "p0 draws", "end"
    ]);
  useGoods([used("ALL_ENEMIES", [lose(1)])], [{}, {}, {}], { goods: { hp: 5 }, at: "p0" })
    .answer().answer().saw([
      "p0 HP+5", "effect p0 x#0", "ask p1 1/2", "p1 HP-1", "ask p2 2/2",
      "p2 HP-1", "p0 draws", "end"
    ]);
});

test("T-081 granting in the end time can bring a demon", () => {
  const found = Array.from({ length: 60 }, (_, index) =>
    useGoods([used("SELF", [{ kind: "GRANT_CARDS", count: 3 }])], [{ hp: 99 }, {}], {
      seed: `demon-${index}`, at: "p0", state: { endTimeActive: true }
    })
  ).some(({ events }) => {
    const triggered = events.findIndex(({ type }) => type === "CUSTOM_EFFECT_TRIGGERED");
    const demon = events.findIndex(({ type }) => type === "DEMON_APPEARED");
    return triggered >= 0 && demon > triggered;
  });
  assert.ok(found);
});

test("T-081 the time to answer depends on how many are asked", () => {
  const deadline = (
    target: CustomEffect["target"],
    mode: "ONLINE" | "TRAINING" = "ONLINE"
  ): number | null => {
    const { state } = useGoods([used(target, [lose(1)])], [{}, {}, {}], {
      mode, at: target === "OPPONENT" ? "p1" : "p0", seed: `time-${target}`
    });
    assert.ok(state.customEffectRun, target);
    return state.inputDeadlineAt === null
      ? null
      : (Date.parse(state.inputDeadlineAt) - Date.parse(NOW)) / 1000;
  };
  assert.equal(deadline("OPPONENT"), 65);
  assert.equal(deadline("RANDOM_ENEMY"), 65);
  assert.equal(deadline("ALL_ENEMIES"), 45);
  assert.equal(deadline("EVERYONE"), 45);
  assert.equal(deadline("ALL_ENEMIES", "TRAINING"), null);
});

test("T-081 the CPU answers for someone who ran out of time", () => {
  const scene = useGoods([
    used("ALL_ENEMIES", [lose(1)]),
    used("ALL_ENEMIES", [lose(1, "MP")])
  ], [{}, {}, {}], { mode: "ONLINE", at: "p0" });
  const early = processInputDeadline(scene.state, "2026-12-27T00:00:44.999Z");
  assert.equal(early.timedOutPlayerId, null);
  const late = processInputDeadline(scene.state, "2026-12-27T00:00:45.000Z");
  assert.equal(late.timedOutPlayerId, "p1");
  scene.record(scene.state, late.events, late.state);
  scene.saw([
    "effect p0 x#0", "ask p1 1/2", "p1 HP-1", "ask p2 2/2"
  ]);
  assert.equal(scene.state.players.p1?.controller, "CPU");
  assert.equal(scene.asked(), "p2");
  assert.equal(scene.state.inputDeadlineAt, "2026-12-27T00:01:30.000Z");
  scene.answer().saw([
    "p2 HP-1", "effect p0 x#1", "p1 MP-1", "p2 MP-1", "p0 draws", "end"
  ]);
  // Asked again as a CPU, nobody waits for the player.
  const again = useGoods([used("OPPONENT", [lose(1)])], [
    {}, { controller: "CPU", disconnected: true }, {}
  ], { mode: "ONLINE" });
  assert.equal(again.state.inputDeadlineAt, null);
  const advanced = advanceCpuControllers(again.state, NOW, 1);
  assert.equal(advanced.commands.length, 1);
  assert.equal(advanced.state.customEffectRun, undefined);
});

test("T-081 cards stay secret from those they do not concern", () => {
  const scene = new Scene({
    cards: [goods("x", [used("OPPONENT", [
      { kind: "STEAL_CARDS", count: 1 },
      { kind: "DISCARD_CARDS", count: 1 },
      { kind: "FORGET_MIRACLES", count: 1 }
    ])])],
    players: [{ hand: ["custom-x"] }, { learnedMiracles: MIRACLES, hand: ["bronze-club", "bronze-club"] }, {}]
  });
  const p1 = scene.state.players.p1!;
  scene.state = {
    ...scene.state,
    players: {
      ...scene.state.players,
      p1: { ...p1, hand: p1.hand.map((card) => ({ ...card, dreamDisguiseCardDefinitionId: "gold-club" })) }
    }
  };
  scene.use(["custom-x"]).answer();
  const viewers = (type: DomainEvent["type"]): string[] => {
    const event = scene.events.find((candidate) => candidate.type === type);
    assert.ok(event, type);
    return ["p0", "p1", "p2", null]
      .filter((viewer) => projectDomainEvent(event, viewer) !== null)
      .map(String);
  };
  assert.deepEqual(viewers("CARD_TRANSFERRED"), ["p0", "p1"]);
  assert.deepEqual(viewers("ARTIFACT_REMOVED"), ["p1"]);
  assert.deepEqual(viewers("LEARNED_MIRACLE_REMOVED"), ["p1"]);
  assert.deepEqual(viewers("CUSTOM_EFFECT_TRIGGERED"), ["p0", "p1", "p2", "null"]);
  // The stolen card shows its true face, the discarded one keeps the dream.
  const stolen = scene.events.find(({ type }) => type === "CARD_TRANSFERRED");
  assert.ok(stolen?.type === "CARD_TRANSFERRED");
  assert.equal(stolen.card.cardDefinitionId, "bronze-club");
  assert.equal(stolen.card.dreamDisguiseCardDefinitionId, null);
  const removed = scene.events.find(({ type }) => type === "ARTIFACT_REMOVED");
  assert.ok(removed?.type === "ARTIFACT_REMOVED");
  assert.equal(removed.cardDefinitionId, "gold-club");
  // Others only see the numbers.
  const view = projectGameView(scene.state, "p2");
  const seen = view.players.find(({ playerId }) => playerId === "p1");
  assert.equal(seen?.handCount, 0);
  assert.equal(seen?.learnedMiracleCount, 2);
  assert.ok(!JSON.stringify(view).includes(stolen.card.instanceId));
});

test("T-081 a waiting question tells nobody what the asked player holds", () => {
  const views = [[], ["super-mirror"], ["iron-armor", "sword-shield"]].map((hand) => {
    const { state } = useGoods([used("ALL_ENEMIES", [lose(4)])], [
      {}, { hand: [...hand, ...Array(3 - hand.length).fill("bronze-club") as string[]] }, {}
    ], { at: "p0" });
    return [null, "p0", "p2"].map((viewer) => projectGameView(state, viewer));
  });
  assert.deepEqual(views[1], views[0]);
  assert.deepEqual(views[2], views[0]);
  for (const view of views[0]!) {
    assert.equal(view.pendingAttack?.targetPlayerId, "p1");
    assert.deepEqual(view.pendingAttack?.customEffect, {
      ownerId: "p0",
      cardDefinitionId: "custom-x",
      effectIndex: 0,
      position: 1,
      total: 2,
      armorUsable: true,
      inputThinkMs: 30_000
    });
    assert.ok(!("customEffectRun" in view));
  }
});

/** Storage that turns the order of every key around. */
function reordered<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reordered) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).reverse().map(([key, child]) => [key, reordered(child)])
  ) as T;
}

/** Questions in the middle of an attack, from both the weapon and the armor. */
function longScene(): Scene {
  return new Scene({
    cards: [
      weapon("w", [
        effect("DAMAGE_DEALT", "ALL_ENEMIES", [steal(3), { kind: "DISCARD_CARDS", count: 1 }]),
        effect("ATTACK_FINISHED", "RANDOM_PLAYER", [lose(2)])
      ]),
      armor("a", [effect("DEFENDED", "ALL_ENEMIES", [lose(9), { kind: "STEAL_CARDS", count: 1 }])])
    ],
    players: [
      { hand: ["custom-w", "super-mirror", "iron-armor", "iron-shield"] },
      { hand: ["custom-a", "saturn-ring", "bronze-club", "leather-cap"] },
      { hp: 8, hand: ["sun-amulet", "super-mirror", "bronze-club"] }
    ]
  }).use(["custom-w"]).answer("custom-a");
}

test("T-081 a match stored at any question goes on the same way", () => {
  const plain = longScene();
  const resumed = longScene();
  let questions = 0;
  while (plain.state.phase === "REACTION_SELECTION") {
    assert.ok(questions < 20);
    questions += 1;
    resumed.state = withStoredDeck(
      JSON.parse(JSON.stringify(reordered(resumed.state))) as MatchState
    );
    const actorId = pendingInputPlayerId(plain.state)!;
    const card = plain.offer(actorId).defenseCardInstanceIds[0];
    const cards = card ? [card.slice(3)] : [];
    plain.answer(...cards);
    resumed.answer(...cards);
    assert.deepEqual(resumed.events, plain.events);
    assert.deepEqual(resumed.state.rng, plain.state.rng);
    assert.deepEqual(resumed.state.players, plain.state.players);
  }
  assert.ok(questions >= 4, String(questions));
});

test("T-081 the winners do not depend on the stored order of the players", () => {
  const scene = useGoods([used("OPPONENT", [lose(9)])], [
    { teamId: "a" }, { teamId: "b", hp: 1 }, { teamId: "a" }
  ]);
  scene.state = withStoredDeck(reordered(scene.state));
  scene.answer();
  assert.deepEqual(scene.state.result, {
    kind: "WIN", winnerPlayerIds: ["p0", "p2"], winnerTeamId: "a"
  });
});

test("T-081 a broken stored question is refused", () => {
  const { state } = longScene();
  assert.ok(state.customEffectRun);
  assert.doesNotThrow(() => withStoredDeck(state));
  const breaks: Record<string, (broken: any) => void> = {
    "no run": (broken) => { delete broken.customEffectRun; },
    "no question": (broken) => { broken.pendingAction = null; },
    "other phase": (broken) => { broken.phase = "ACTION_SELECTION"; },
    "other series": (broken) => { broken.customEffectRun.seriesId = "other"; },
    "unknown owner": (broken) => { broken.customEffectRun.ownerId = "p9"; },
    "unknown target": (broken) => { broken.customEffectRun.targetIds = ["p9"]; },
    "no targets": (broken) => { broken.customEffectRun.targetIds = null; },
    "target index": (broken) => { broken.customEffectRun.targetIndex = 9; },
    "step index": (broken) => { broken.customEffectRun.stepIndex = 9; },
    "unknown card": (broken) => { broken.customEffectRun.steps[0].cardDefinitionId = "custom-z"; },
    "unknown effect": (broken) => { broken.customEffectRun.steps[0].effectIndex = 7; },
    "negative defense": (broken) => { broken.customEffectRun.answers.p1 = { reflects: false, defense: -1 }; },
    "broken answers": (broken) => { broken.customEffectRun.answers = []; },
    "no attack to return to": (broken) => { broken.customEffectRun.suspendedAttack = null; },
    "unknown continuation": (broken) => { broken.customEffectRun.then = { kind: "OTHER" }; },
    "unknown defender": (broken) => { broken.customEffectRun.then.defense.defenderId = "p9"; },
    "unknown defense card": (broken) => { broken.customEffectRun.then.defense.cardDefinitionIds = ["custom-z"]; },
    "no defense cards": (broken) => { delete broken.customEffectRun.then.defense.cardDefinitionIds; },
    "broken damage": (broken) => { broken.customEffectRun.then.defense.receivedDamage = "9"; },
    "broken grants": (broken) => { broken.customEffectRun.then = { kind: "COMPLETE_GOODS", grantCount: "1" }; }
  };
  for (const [name, change] of Object.entries(breaks)) {
    const broken = structuredClone(state);
    change(broken);
    assert.throws(() => withStoredDeck(broken), name);
  }
});

test("T-081 goods used in a confusion ask nobody", () => {
  let found = 0;
  for (let index = 0; index < 400 && found === 0; index += 1) {
    const scene = new Scene({
      cards: [goods("x", [used("OPPONENT", [lose(1)]), used("ALL_ENEMIES", [lose(1, "MP")])])],
      players: [{ hp: 99, hand: ["string-of-fate", "custom-x", "custom-x"] }, { hp: 99, hand: ["custom-x"] }, { hp: 99 }],
      seed: `confusion-${index}`
    }).use(["string-of-fate"], "p0");
    const chosen = scene.events.some(
      (event) =>
        event.type === "CONFUSION_ACTION_SELECTED" &&
        event.actionType === "DIRECT" &&
        event.sourceCardDefinitionId === "custom-x"
    );
    if (!chosen) continue;
    found += 1;
    assert.equal(scene.asked(), null);
    const lines = scene.events.map((event) => describe(event, scene.state));
    const start = lines.findIndex((line) => line?.endsWith("x#0"));
    const following = lines.slice(start).filter((line) => line !== null).slice(0, 5);
    assert.match(following[1]!, /^p\d HP-1$/);
    assert.match(following[2]!, /x#1$/);
    assert.match(following[3]!, /^p\d MP-1$/);
    assert.match(following[4]!, /^p\d MP-1$/);
  }
  assert.equal(found, 1);
});
