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
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import { STANDARD_CARD_DEFINITIONS } from "../packages/shared/src/cards.ts";
import type { CardDefinition } from "../packages/shared/src/card-types.ts";
import type {
  AnyCustomCard,
  CustomMiracle
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectCondition
} from "../packages/shared/src/custom-effect.ts";
import { validateDeckPreset } from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  DomainEvent,
  GameCommand,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";

/*
 * Expected values come from docs/CARD_SCHEMA.md 9 and the standard miracles of
 * docs/GAME_RULE_SPEC.md, worked out by hand. Everybody starts a scene with
 * HP 40, MP 20 and ¥20, and p0 is to act.
 */

const NOW = "2026-12-27T00:00:00.000Z";
type AttackMiracle = Extract<CustomMiracle, { form: "ATTACK" }>;

const change = (
  value: number,
  resource: "HP" | "MP" | "MONEY" = "HP"
): CustomEffectAction => ({
  kind: "CHANGE_RESOURCE",
  resource,
  direction: value < 0 ? "LOSE" : "GAIN",
  amount: { base: "FIXED", value: Math.abs(value) }
});
const effect = (
  when: CustomEffect["when"],
  target: CustomEffect["target"],
  actions: CustomEffectAction[],
  conditions: CustomEffectCondition[] = []
): CustomEffect => ({ when, conditions, target, actions });

const strike = (
  id: string,
  overrides: Partial<AttackMiracle> = {}
): AttackMiracle => ({
  cardDefinitionId: `custom-${id}`,
  name: id,
  category: "MIRACLE",
  element: "PHYSICAL",
  mpCost: 5,
  form: "ATTACK",
  attack: 9,
  hitRate: 100,
  calamity: null,
  effects: [],
  imageId: null,
  ...overrides
});
const spell = (
  id: string,
  effects: CustomEffect[],
  mpCost = 5
): CustomMiracle => ({
  cardDefinitionId: `custom-${id}`,
  name: id,
  category: "MIRACLE",
  element: "PHYSICAL",
  mpCost,
  form: "EFFECT",
  effects,
  imageId: null
});

function deckOf(
  customCards: AnyCustomCard[],
  granted: string[] = ["bronze-club", "leather-cap"]
): DeckPreset {
  const checked = validateDeckPreset({
    schemaVersion: 3,
    presetId: "user-t086",
    name: "t086",
    description: "",
    cardPoolVersion: "t086",
    cards: granted.map((cardDefinitionId) => ({ cardDefinitionId, weight: 1 })),
    customCards
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return checked.preset;
}

type Seat = Omit<Partial<PlayerState>, "hand" | "learnedMiracles"> & {
  hand?: string[];
  learned?: string[];
};

class Scene {
  state: MatchState;
  events: DomainEvent[] = [];

  constructor(
    cards: AnyCustomCard[],
    seats: Seat[],
    { seed = "scene", granted }: { seed?: string; granted?: string[] } = {}
  ) {
    const created = createMatch({
      matchId: `t086-${seed}`,
      seed,
      mode: "TRAINING",
      deck: deckOf(cards, granted),
      endTimeThreshold: null,
      now: NOW,
      players: seats.map((_, seat) => ({
        playerId: `p${seat}`,
        displayName: `P${seat}`,
        teamId: null,
        controller: "HUMAN" as const
      }))
    }).state;
    this.state = {
      ...created,
      activePlayerId: "p0",
      turnOrder: seats.map((_, seat) => `p${seat}`),
      turnCursor: 0,
      players: Object.fromEntries(
        seats.map(({ hand = [], learned = [], ...seat }, index) => [`p${index}`, {
          ...created.players[`p${index}`]!,
          hp: 40,
          mp: 20,
          money: 20,
          ...seat,
          hand: hand.map((id): CardInstance => ({
            instanceId: `p${index}-${id}`,
            cardDefinitionId: id,
            dreamDisguiseCardDefinitionId: null
          })),
          learnedMiracles: learned.map((id) => ({
            learnedMiracleId: `p${index}-learned-${id}`,
            cardDefinitionId: id
          }))
        }])
      )
    };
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

  send(command: Record<string, unknown>): this {
    const result = this.attempt(command);
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    this.events.push(...result.events);
    this.state = result.state;
    return this;
  }

  action(cards: string[], learned: string[] = [], targetPlayerId = "p1") {
    return {
      type: "DECLARE_ACTION",
      actorId: "p0",
      cardInstanceIds: cards.map((id) => `p0-${id}`),
      learnedMiracleIds: learned.map((id) => `p0-learned-${id}`),
      targetPlayerId
    };
  }

  use(cards: string[], learned: string[] = [], target = "p1"): this {
    return this.send(this.action(cards, learned, target));
  }

  reaction(cards: string[]): Record<string, unknown> {
    const pending = this.state.pendingAction;
    if (pending?.kind !== "ATTACK") throw new Error("Nobody is asked");
    const actorId = pending.attack.targetPlayerId;
    return {
      type: "DECLARE_REACTION",
      actorId,
      reactionId: pending.attack.reactionId,
      defenseCardInstanceIds: cards.map((id) => `${actorId}-${id}`)
    };
  }

  answer(...cards: string[]): this {
    return this.send(this.reaction(cards));
  }

  /** Everybody still asked accepts. */
  settle(): this {
    while (this.state.phase === "REACTION_SELECTION") this.answer();
    return this;
  }

  player(playerId: string): PlayerState {
    return this.state.players[playerId]!;
  }

  power(): number {
    const pending = this.state.pendingAction;
    assert.ok(pending?.kind === "ATTACK");
    return pending.attack.power;
  }

  count(type: DomainEvent["type"], playerId = "p0"): number {
    return this.events.filter(
      (event) =>
        event.type === type &&
        (!("playerId" in event) || event.playerId === playerId)
    ).length;
  }

  /** HP, MP and money changes, triggers and what became of the attack. */
  lines(): string[] {
    return this.events.flatMap((event) => {
      switch (event.type) {
        case "RESOURCE_CHANGED":
          return [`${event.playerId} ${event.resource}${event.delta < 0 ? "" : "+"}${event.delta}`];
        case "DAMAGE_APPLIED":
          return [`damage ${event.playerId} ${event.amount}`];
        case "CUSTOM_EFFECT_TRIGGERED":
          return [`effect ${event.playerId} ${event.effectIndex}`];
        case "ATTACK_REDIRECTED":
          return [`${event.redirectType} ${event.actorId}`];
        case "ATTACK_STOPPED":
          return [`stopped ${event.playerId}`];
        case "HIT_ROLLED":
          return event.hit ? [] : ["missed"];
        default:
          return [];
      }
    });
  }
}

test("T-086 the first use learns the miracle and later ones cost MP only", () => {
  const scene = new Scene([strike("x")], [{ hand: ["custom-x"] }, {}])
    .use(["custom-x"]);
  assert.deepEqual(scene.player("p0").hand, []);
  assert.deepEqual(scene.player("p0").learnedMiracles, [{
    learnedMiracleId: "p0-custom-x:learned",
    cardDefinitionId: "custom-x"
  }]);
  assert.equal(scene.player("p0").mp, 15);
  assert.equal(scene.count("MIRACLE_LEARNED"), 1);
  scene.settle();
  assert.equal(scene.player("p1").hp, 31);
  // The used card is refilled.
  assert.equal(scene.player("p0").hand.length, 1);

  const again = new Scene([strike("x")], [{ learned: ["custom-x"] }, {}])
    .use([], ["custom-x"]).settle();
  assert.equal(again.player("p0").mp, 15);
  assert.equal(again.player("p1").hp, 31);
  assert.equal(again.count("MIRACLE_CAST"), 1);
  assert.equal(again.count("MIRACLE_LEARNED"), 0);
  assert.equal(again.player("p0").learnedMiracles.length, 1);
});

test("T-086 effect miracles are learned, cast again and refilled alike", () => {
  const blessing = spell("x", [effect("USED", "SELF", [change(7)])], 3);
  const first = new Scene([blessing], [{ hand: ["custom-x"] }, {}])
    .use(["custom-x"], [], "p0");
  assert.deepEqual(first.lines(), ["effect p0 0", "p0 HP+7"]);
  assert.equal(first.player("p0").mp, 17);
  assert.equal(first.player("p0").learnedMiracles.length, 1);
  assert.equal(first.count("CARD_GRANTED"), 1);
  const again = new Scene([blessing], [{ learned: ["custom-x"] }, {}])
    .use([], ["custom-x"], "p0");
  assert.deepEqual(again.lines(), ["effect p0 0", "p0 HP+7"]);
  assert.equal(again.player("p0").mp, 17);

  // The refill of a learned miracle is that of ＜泉＞ and ＜風＞.
  const curse = spell("y", [effect("USED", "OPPONENT", [change(-7)])]);
  for (const [custom, standard, target] of [
    ["custom-x", "spring", "p0"],
    ["custom-y", "wind", "p1"]
  ] as const) {
    const [mine, theirs] = [custom, standard].map((id) =>
      new Scene([blessing, curse], [{ learned: [id] }, {}])
        .use([], [id], target).settle().count("CARD_GRANTED")
    );
    assert.equal(mine, theirs, custom);
  }
});

test("T-086 MP is checked and paid before the effects", () => {
  const poor = new Scene([strike("x"), spell("y", [
    effect("USED", "SELF", [{
      kind: "CHANGE_RESOURCE",
      resource: "HP",
      direction: "GAIN",
      amount: { base: "OWN_MP", percent: 100 }
    }])
  ])], [{ mp: 4, hand: ["custom-x", "custom-y"], learned: ["custom-x"] }, {}]);
  for (const command of [
    poor.action(["custom-x"]),
    poor.action(["custom-y"], [], "p0"),
    poor.action([], ["custom-x"])
  ]) {
    const result = poor.attempt(command);
    assert.equal(result.ok ? "" : result.code, "INSUFFICIENT_MP");
  }
  const offers = projectGameView(poor.state, "p0").self!.legalActions;
  assert.ok(!offers.some(({ type }) => type === "DECLARE_ACTION"));
  poor.state = {
    ...poor.state,
    players: { ...poor.state.players, p0: { ...poor.player("p0"), mp: 7 } }
  };
  assert.deepEqual(
    poor.use(["custom-y"], [], "p0").lines(),
    ["effect p0 0", "p0 HP+2"]
  );
});

/** The custom miracle with the values of a standard one. */
function twinOf(definition: CardDefinition): AttackMiracle | null {
  const { instructions } = definition;
  const attack = instructions[0];
  if (
    definition.category !== "MIRACLE" ||
    attack?.kind !== "ATTACK" ||
    attack.additive ||
    instructions.some(({ kind }) => kind === "SPECIAL")
  ) {
    return null;
  }
  const rate = instructions.find(({ kind }) => kind === "HIT_RATE");
  const calamity = instructions.find(({ kind }) => kind === "ADD_CALAMITY");
  return strike("x", {
    element: definition.element,
    mpCost: definition.mpCost!,
    attack: attack.amount as number,
    hitRate: (rate?.kind === "HIT_RATE" ? rate.percent : 100) as 100,
    calamity: calamity?.kind === "ADD_CALAMITY" ? calamity.calamity : null
  });
}

test("T-086 an attack miracle plays exactly like its standard twin", () => {
  let twins = 0;
  for (const definition of STANDARD_CARD_DEFINITIONS as readonly CardDefinition[]) {
    const twin = twinOf(definition);
    if (!twin) continue;
    twins += 1;
    for (const learned of [false, true]) {
      for (const defense of [[], ["angel-shield"], ["moonlight-shield"], ["sky-shield"], ["super-mirror"], ["iron-shield"]]) {
        const [mine, theirs] = ["custom-x", definition.cardDefinitionId].map((id): string => {
          const scene: Scene = new Scene([twin], [
            { mp: 60, hand: ["meteor", ...(learned ? [] : [id])], learned: learned ? [id] : [] },
            { hand: defense },
            {}
          ]);
          const offers = projectGameView(scene.state, "p0").self!.legalActions;
          scene.use(["meteor", ...(learned ? [] : [id])], learned ? [id] : []);
          const reaction = scene.state.phase === "REACTION_SELECTION"
            ? projectGameView(scene.state, pendingInputPlayerId(scene.state)!)
            : null;
          if (
            defense.length > 0 &&
            pendingInputPlayerId(scene.state) === "p1" &&
            scene.state.phase === "REACTION_SELECTION" &&
            scene.attempt(scene.reaction(defense)).ok
          ) {
            scene.answer(...defense);
          }
          scene.settle();
          const text = JSON.stringify([
            offers, reaction, scene.events, scene.state.players, scene.state.rng
          ]);
          return text.replaceAll(id, "SAME");
        });
        assert.equal(mine, theirs, `${definition.cardDefinitionId} ${defense.join()}`);
      }
    }
  }
  assert.equal(twins, 13);
});

test("T-086 attack miracles combine like standard ones", () => {
  const cards = [
    strike("x"),
    strike("y", { hitRate: 75 }),
    spell("z", [effect("USED", "SELF", [change(1)])])
  ];
  const scene = (cardIds: string[], learned: string[]): Scene =>
    new Scene(cards, [{ hand: cardIds, learned, mp: 20 }, {}, {}]);
  // 9, +2 of ＜火の玉＞, +15 of エンゼルの弓, all doubled by ＜オーラ＞.
  const all = scene(["custom-x", "angel-bow"], ["fireball", "aura"])
    .use(["custom-x", "angel-bow"], ["fireball", "aura"]);
  assert.equal(all.power(), 52);
  assert.equal(all.player("p0").mp, 20 - 5 - 2 - 6);
  // 精霊のぬいぐるみ pays for every miracle.
  const free = scene(["spiritual-doll"], ["custom-x", "fireball"])
    .use(["spiritual-doll"], ["custom-x", "fireball"]);
  assert.equal(free.power(), 11);
  assert.equal(free.player("p0").mp, 20);
  // ＜蜃気楼＞ and a hit rate reach every enemy.
  for (const learned of [["custom-x", "mirage"], ["custom-y"]]) {
    const wide = scene([], learned).use([], learned);
    const hits = wide.settle().events.filter(({ type }) => type === "HIT_ROLLED");
    assert.equal(hits.length, 2);
  }
  // One attack has one leading source, and an effect miracle is never a part.
  for (const [cardIds, learned] of [
    [["custom-x", "bronze-club"], []],
    [[], ["custom-x", "ice"]],
    [["custom-x"], ["custom-y"]],
    [["custom-x"], ["custom-z"]]
  ] as [string[], string[]][]) {
    const refused = scene(cardIds, learned);
    const result = refused.attempt(refused.action(cardIds, learned));
    assert.equal(result.ok ? "" : result.code, "INVALID_CARD_SELECTION");
  }
});

test("T-086 cards against miracles answer an attack miracle", () => {
  const cards = [strike("x", {
    element: "LIGHT",
    effects: [
      effect("DAMAGE_DEALT", "OPPONENT", [change(-3, "MP")]),
      effect("ATTACK_FINISHED", "SELF", [change(2, "MONEY")])
    ]
  })];
  const attacked = (hand: string[]): Scene =>
    new Scene(cards, [{ hand: ["custom-x"] }, { hand }, {}]).use(["custom-x"]);
  assert.deepEqual(attacked([]).answer().lines(), [
    "damage p1 9", "effect p0 0", "p1 MP-3", "effect p0 1", "p0 MONEY+2"
  ]);
  assert.deepEqual(attacked(["angel-shield"]).answer("angel-shield").lines(), [
    "stopped p1", "effect p0 1", "p0 MONEY+2"
  ]);
  // Sent back to the first attacker, it has no "opponent" to lose MP.
  for (const card of ["moonlight-shield", "super-mirror"]) {
    assert.deepEqual(attacked([card]).answer(card).answer().lines(), [
      "REFLECT p1", "damage p0 9", "effect p0 1", "p0 MONEY+2"
    ]);
  }
  const bounced = attacked(["sky-shield"]).answer("sky-shield");
  assert.equal(bounced.lines()[0], "BOUNCE p1");
  // Without a defense against light, other armor cannot be used.
  const plain = attacked(["iron-shield"]);
  assert.equal(plain.attempt(plain.reaction(["iron-shield"])).ok, false);
});

test("T-086 a missed attack miracle only ends", () => {
  let missed = 0;
  for (let index = 0; index < 20; index += 1) {
    const scene = new Scene([strike("x", {
      hitRate: 25,
      effects: [
        effect("DAMAGE_DEALT", "SELF", [change(1)]),
        effect("ATTACK_FINISHED", "SELF", [change(2, "MONEY")])
      ]
    })], [{ hand: ["custom-x"] }, {}], { seed: `miss-${index}` })
      .use(["custom-x"]);
    if (scene.state.pendingAction !== null) continue;
    missed += 1;
    assert.deepEqual(scene.lines(), ["missed", "effect p0 1", "p0 MONEY+2"]);
    assert.equal(scene.player("p0").learnedMiracles.length, 1);
  }
  assert.ok(missed > 0);
});

test("T-086 effect miracles are answered one by one like goods", () => {
  const cards = [spell("x", [effect("USED", "ALL_ENEMIES", [change(-8)])])];
  const hand = ["iron-shield", "super-mirror", "angel-shield"];
  const cast = (): Scene =>
    new Scene(cards, [{ learned: ["custom-x"] }, { hand }, {}])
      .use([], ["custom-x"], "p0");
  const scene = cast();
  const view = projectGameView(scene.state, "p2");
  assert.equal(view.pendingAttack?.attackKind, "TARGETED_CARD");
  assert.equal(view.pendingAttack?.customEffect?.cardDefinitionId, "custom-x");
  assert.equal(view.pendingAttack?.customEffect?.total, 2);
  // 防具 reduces the HP loss, whatever else it does to miracles.
  assert.deepEqual(scene.answer("angel-shield").answer().lines(), [
    "effect p0 0", "p2 HP-8"
  ]);
  assert.equal(scene.count("ATTACK_STOPPED", "p1"), 0);
  assert.deepEqual(cast().answer("super-mirror").answer().answer().lines(), [
    "effect p0 0", "REFLECT p1", "p0 HP-8", "p2 HP-8"
  ]);
  // Nothing but a full reflection answers other effects.
  const fog = new Scene([spell("x", [
    effect("USED", "OPPONENT", [{ kind: "ADD_CALAMITY", calamity: "FOG" }])
  ])], [{ hand: ["custom-x"] }, { hand, learned: ["turbulence", "wall"] }])
    .use(["custom-x"]);
  const offered = projectGameView(fog.state, "p1").self!.legalActions[0];
  assert.ok(offered?.type === "DECLARE_REACTION");
  assert.deepEqual(offered.defenseCardInstanceIds, ["p1-super-mirror"]);
  assert.deepEqual(offered.defenseLearnedMiracleIds, []);
  assert.equal(fog.answer().player("p1").calamities.FOG, true);
});

test("T-086 effect miracles choose an enemy only for the opponent", () => {
  const targets = (effects: CustomEffect[]): string[] => {
    const scene = new Scene([spell("x", effects)], [
      { hand: ["custom-x"], learned: ["custom-x"] }, {}, {}
    ]);
    const offers = projectGameView(scene.state, "p0").self!.legalActions.flatMap(
      (action) => (action.type === "DECLARE_ACTION" ? [action.targetPlayerIds] : [])
    );
    assert.equal(offers.length, 2);
    assert.deepEqual(offers[0], offers[1]);
    for (const target of ["p0", "p1", "p2"]) {
      const result = scene.attempt(scene.action(["custom-x"], [], target));
      assert.equal(result.ok, offers[0]!.includes(target));
    }
    return offers[0]!;
  };
  assert.deepEqual(targets([effect("USED", "OPPONENT", [change(-1)])]), ["p1", "p2"]);
  assert.deepEqual(targets([
    effect("USED", "SELF", [change(1)], [
      { kind: "CALAMITY", who: "OPPONENT", calamity: "ANY", has: false }
    ])
  ]), ["p1", "p2"]);
  assert.deepEqual(targets([effect("USED", "EVERYONE", [change(-1)])]), ["p0"]);
});

test("T-086 a cost cutter pays for one effect miracle", () => {
  const cards = [spell("x", [effect("USED", "SELF", [change(4)])], 30)];
  const scene = new Scene(cards, [
    { hand: ["custom-x", "spiritual-doll"], learned: ["custom-x"] }, {}
  ]);
  const offers = projectGameView(scene.state, "p0").self!.legalActions
    .filter(({ type }) => type === "DECLARE_ACTION");
  assert.equal(offers.length, 2);
  scene.use(["custom-x", "spiritual-doll"], [], "p0");
  assert.equal(scene.player("p0").mp, 20);
  assert.equal(scene.player("p0").hp, 44);
  assert.equal(scene.count("CARD_GRANTED"), 2);
});

test("T-086 a miracle without a price is traded, kept and discarded", () => {
  const cards = [strike("x"), spell("y", [effect("USED", "SELF", [change(1)])])];
  const ids = ["custom-x", "custom-y"];
  for (const id of ids) {
    const sold = new Scene(cards, [{ hand: ["sell", id] }, {}, {}]).send({
      type: "SELL_CARD",
      actorId: "p0",
      cardInstanceId: "p0-sell",
      productCardInstanceId: `p0-${id}`,
      targetPlayerId: "p1"
    }).settle();
    assert.equal(sold.player("p1").money, 20);
    assert.equal(sold.player("p0").money, 20);
    assert.ok(sold.player("p1").hand.some((card) => card.cardDefinitionId === id));
    assert.deepEqual(sold.player("p1").learnedMiracles, []);

    const bought = new Scene(cards, [{ hand: ["buy"] }, { hand: [id] }, {}]).send({
      type: "DECLARE_BUY",
      actorId: "p0",
      cardInstanceId: "p0-buy",
      targetPlayerId: "p1"
    }).answer();
    const trade = projectGameView(bought.state, "p0").self!.tradeConfirmation;
    assert.equal(trade?.price, 0);
    assert.equal(trade?.canAfford, true);
    bought.send({
      type: "CONFIRM_BUY", actorId: "p0", tradeId: trade!.tradeId, accept: true
    });
    assert.ok(bought.player("p0").hand.some((card) => card.cardDefinitionId === id));
    assert.deepEqual(bought.player("p0").learnedMiracles, []);

    const dropped = new Scene(cards, [{ hand: [id] }, {}]);
    dropped.send({ type: "DISCARD", actorId: "p0", cardInstanceIds: [`p0-${id}`] });
    assert.deepEqual(dropped.player("p0").hand, []);
    assert.deepEqual(dropped.player("p0").learnedMiracles, []);

    const exchanged = new Scene(cards, [{ hand: ["exchange", id] }, {}]).send({
      type: "EXCHANGE_RESOURCES", actorId: "p0", cardInstanceId: "p0-exchange",
      hp: 30, mp: 30, money: 20
    });
    assert.ok(exchanged.player("p0").hand.some((card) => card.cardDefinitionId === id));
  }
  // Holding only miracles still allows praying.
  assert.ok(new Scene(cards, [{ hand: ids }, {}])
    .attempt({ type: "PRAY", actorId: "p0" }).ok);
});

test("T-086 no miracle is ever a dream, nor the face of one", () => {
  const cards: AnyCustomCard[] = [
    strike("x"),
    spell("y", [effect("USED", "SELF", [change(1)])]),
    {
      cardDefinitionId: "custom-w", name: "w", category: "WEAPON",
      element: "PHYSICAL", price: 5, attack: 5, additive: false, hitRate: 100,
      calamity: null, effects: [], imageId: null
    }
  ];
  const isMiracle = (id: string): boolean => !["bronze-club", "custom-w"].includes(id);
  let miracles = 0;
  let disguised = 0;
  for (let index = 0; index < 60; index += 1) {
    const scene = new Scene(cards, [
      { calamities: { DREAM: true }, hand: ["custom-y"] }, {}
    ], {
      seed: `dream-${index}`,
      granted: ["bronze-club", "custom-w", "custom-x", "custom-y", "ice", "spring"]
    }).use(["custom-y"], [], "p0");
    for (const event of scene.events) {
      if (event.type !== "CARD_GRANTED") continue;
      const { cardDefinitionId, dreamDisguiseCardDefinitionId: face } = event.card;
      if (isMiracle(cardDefinitionId)) {
        miracles += 1;
        assert.equal(face, null);
      } else if (face !== null) {
        disguised += 1;
        assert.ok(!isMiracle(face));
      }
    }
  }
  assert.ok(miracles > 0);
  assert.ok(disguised > 0);
});

test("T-086 custom miracles are forgotten, even the one being cast", () => {
  const forget = effect("USED", "SELF", [{ kind: "FORGET_MIRACLES", count: 2 }]);
  const scene = new Scene(
    [spell("x", [forget, effect("USED", "SELF", [change(3)])]), strike("y")],
    [{ hand: ["custom-x"], learned: ["custom-y"] }, {}, {}]
  ).use(["custom-x"], [], "p0");
  assert.deepEqual(scene.player("p0").learnedMiracles, []);
  assert.deepEqual(scene.lines(), ["effect p0 0", "effect p0 1", "p0 HP+3"]);
  const removed = scene.events.filter(({ type }) => type === "LEARNED_MIRACLE_REMOVED");
  assert.equal(removed.length, 2);
  for (const event of removed) {
    assert.notEqual(projectDomainEvent(event, "p0"), null);
    assert.equal(projectDomainEvent(event, "p1"), null);
    assert.equal(projectDomainEvent(event, null), null);
  }
  // 女神の石けん washes custom miracles away as well.
  const soap = STANDARD_CARD_DEFINITIONS.find(({ instructions }) =>
    JSON.stringify(instructions).includes("REMOVE_USED_MIRACLES")
  )!.cardDefinitionId;
  const washed = new Scene([strike("y")], [
    { hand: [soap] }, { learned: ["custom-y"] }
  ]).use([soap]).answer();
  assert.deepEqual(washed.player("p1").learnedMiracles, []);
});

test("T-086 others see as little of a custom miracle as of a standard one", () => {
  const cards = [strike("x"), strike("other")];
  const views = ["custom-x", "ice"].map((id) => {
    const scene = new Scene(cards, [{}, { hand: [id], learned: [id] }, {}]);
    return ["p0", "p2", null].map((viewer) => projectGameView(scene.state, viewer));
  });
  assert.deepEqual(views[0], views[1]);
  for (const view of views[0]!) {
    const other = view.players.find(({ playerId }) => playerId === "p1");
    assert.equal(other?.handCount, 1);
    assert.equal(other?.learnedMiracleCount, 1);
    assert.ok(!JSON.stringify(view).includes("custom-x"));
  }
});

test("T-086 a stored match goes on the same way at every question", () => {
  const cards = [
    strike("x", {
      hitRate: 75,
      effects: [
        effect("DAMAGE_DEALT", "ALL_ENEMIES", [change(-3)]),
        effect("ATTACK_FINISHED", "RANDOM_PLAYER", [change(-2)])
      ]
    }),
    spell("y", [
      effect("USED", "ALL_ENEMIES", [change(-6), { kind: "STEAL_CARDS", count: 1 }]),
      effect("USED", "RANDOM_ENEMY", [change(-2, "MP")])
    ])
  ];
  const seats: Seat[] = [
    { hand: ["super-mirror"], learned: ["custom-x", "custom-y"] },
    { hand: ["super-mirror", "iron-shield"] },
    { hand: ["iron-shield", "bronze-club"] }
  ];
  for (const [id, target] of [["custom-x", "p1"], ["custom-y", "p0"]] as const) {
    const plain = new Scene(cards, seats, { seed: "stored" }).use([], [id], target);
    const resumed = new Scene(cards, seats, { seed: "stored" }).use([], [id], target);
    let questions = 0;
    while (plain.state.phase === "REACTION_SELECTION") {
      questions += 1;
      assert.ok(questions < 20);
      resumed.state = withStoredDeck(
        JSON.parse(JSON.stringify(resumed.state)) as MatchState
      );
      const asked = pendingInputPlayerId(plain.state)!;
      const offer = projectGameView(plain.state, asked).self!.legalActions[0];
      assert.ok(offer?.type === "DECLARE_REACTION");
      const choice = offer.defenseCardInstanceIds.slice(0, 1).map((name) => name.slice(3));
      plain.answer(...choice);
      resumed.answer(...choice);
      assert.deepEqual(resumed.events, plain.events);
      assert.deepEqual(resumed.state.players, plain.state.players);
      assert.deepEqual(resumed.state.rng, plain.state.rng);
    }
    assert.ok(questions >= 2, id);
  }
});

test("T-086 miracles used in a confusion ask nobody about their effects", () => {
  const cards = [spell("x", [effect("USED", "ALL_ENEMIES", [change(-1)])], 2)];
  let found = 0;
  for (let index = 0; index < 100 && found === 0; index += 1) {
    const scene = new Scene(cards, [
      { hp: 99, hand: ["string-of-fate"], learned: ["custom-x"] }, { hp: 99 }, { hp: 99 }
    ], { seed: `confusion-${index}` }).use(["string-of-fate"], [], "p0");
    if (!scene.lines().includes("effect p0 0")) continue;
    found += 1;
    assert.equal(scene.state.customEffectRun, undefined);
    const start = scene.lines().indexOf("effect p0 0");
    assert.deepEqual(scene.lines().slice(start, start + 3), [
      "effect p0 0", "p1 HP-1", "p2 HP-1"
    ]);
    assert.ok(scene.count("MP_SPENT") > 0);
  }
  assert.equal(found, 1);
});

test("T-086 CPU matches with many miracles are decided and repeat", () => {
  const cards = [
    strike("x", { mpCost: 2, effects: [effect("DAMAGE_DEALT", "SELF", [change(4, "MP")])] }),
    spell("y", [effect("USED", "OPPONENT", [change(-9)])], 2)
  ];
  const play = (seed: string): MatchState => {
    let { state } = createMatch({
      matchId: seed, seed, mode: "TRAINING", now: NOW, endTimeThreshold: 50,
      deck: deckOf(cards, ["bronze-club", "custom-x", "custom-y"]),
      players: [0, 1, 2].map((seat) => ({
        playerId: `p${seat}`, displayName: `P${seat}`, teamId: null,
        controller: "CPU" as const
      }))
    });
    for (let step = 0; step < 3_000 && !state.result; step += 1) {
      state = advanceCpuControllers(state, NOW, 1).state;
    }
    return state;
  };
  for (const seed of ["cpu-1", "cpu-2", "cpu-3"]) {
    const first = play(seed);
    assert.ok(first.result, seed);
    assert.deepEqual(play(seed), first);
  }
});
