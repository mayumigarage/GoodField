import assert from "node:assert/strict";
import test from "node:test";

import {
  createMatch,
  handleCommand
} from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import type {
  CardInstance,
  DomainEvent,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";
import { specialDeck } from "./fixtures/custom-special-cards.ts";

/* Every expected value comes from docs/CARD_SCHEMA.md 9.10, worked by hand. */

const NOW = "2026-12-28T00:00:00.000Z";
const DECK = specialDeck();

const custom = (id: string, copy = 0): CardInstance => ({
  instanceId: `${id}-${copy}`,
  cardDefinitionId: id === "bronze-club" ? id : `custom-${id}`,
  dreamDisguiseCardDefinitionId: null
});
const miracle = (id: string) => ({
  learnedMiracleId: `l-${id}`,
  cardDefinitionId: `custom-${id}`
});

type Scene = {
  state: MatchState;
  events: DomainEvent[];
  /** The player who moves first, then the others in seat order. */
  a: string;
  b: string;
  c: string;
};

function set(scene: Scene, id: string, change: Partial<PlayerState>): void {
  scene.state = {
    ...scene.state,
    players: {
      ...scene.state.players,
      [id]: { ...scene.state.players[id]!, ...change }
    }
  };
}

function scene(seed: string): Scene {
  const state = createMatch({
    matchId: seed,
    seed,
    mode: "TRAINING",
    deck: DECK,
    now: NOW,
    players: [0, 1, 2].map((seat) => ({
      playerId: `p${seat}`,
      displayName: `P${seat}`,
      controller: "HUMAN" as const
    }))
  }).state;
  const a = state.activePlayerId!;
  const [b, c] = Object.keys(state.players).filter((id) => id !== a).sort();
  const result: Scene = { state, events: [], a, b: b!, c: c! };
  for (const id of Object.keys(state.players)) {
    set(result, id, { hp: 40, mp: 30, money: 20, hand: [] });
  }
  return result;
}

type Choice = { cards?: readonly string[]; miracles?: readonly string[] };

function send(now: Scene, command: Record<string, unknown>): boolean {
  const result = handleCommand(
    now.state,
    {
      matchId: now.state.matchId,
      commandId: `c${now.state.revision}`,
      expectedRevision: now.state.revision,
      ...command
    } as never,
    "HUMAN"
  );
  if (!result.ok) return false;
  now.state = result.state;
  now.events = [...result.events];
  return true;
}

function act(now: Scene, choice: Choice, target: string, actor = now.a): boolean {
  return send(now, {
    type: "DECLARE_ACTION",
    actorId: actor,
    cardInstanceIds: (choice.cards ?? []).map((id) => `${id}-0`),
    learnedMiracleIds: (choice.miracles ?? []).map((id) => `l-${id}`),
    targetPlayerId: target
  });
}

function react(now: Scene, choice: Choice = {}): boolean {
  const pending = now.state.pendingAction;
  assert.ok(pending?.kind === "ATTACK");
  return send(now, {
    type: "DECLARE_REACTION",
    actorId: pending.attack.targetPlayerId,
    reactionId: pending.attack.reactionId,
    defenseCardInstanceIds: (choice.cards ?? []).map((id) => `${id}-0`),
    defenseLearnedMiracleIds: (choice.miracles ?? []).map((id) => `l-${id}`)
  });
}

function ofType<T extends DomainEvent["type"]>(
  now: Scene,
  type: T
): Extract<DomainEvent, { type: T }>[] {
  return now.events.filter(
    (event): event is Extract<DomainEvent, { type: T }> => event.type === type
  );
}

const player = (now: Scene, id: string): PlayerState => now.state.players[id]!;
const attackOf = (now: Scene) => {
  assert.ok(now.state.pendingAction?.kind === "ATTACK");
  return now.state.pendingAction.attack;
};

test("T-099 two attacks, each answered on its own", () => {
  const now = scene("twice");
  set(now, now.a, { hand: [custom("twin")] });
  assert.ok(act(now, { cards: ["twin"] }, now.b));
  assert.equal(attackOf(now).totalAttacks, 2);
  assert.ok(react(now));
  assert.equal(player(now, now.b).hp, 36);
  assert.ok(react(now));
  assert.equal(player(now, now.b).hp, 32);
});

test("T-099 double power, absorption and the same damage to the user", () => {
  const now = scene("drain");
  set(now, now.a, { hand: [custom("drain")] });
  assert.ok(act(now, { cards: ["drain"] }, now.b));
  assert.equal(attackOf(now).power, 6);
  assert.ok(react(now));
  assert.equal(player(now, now.b).hp, 34);
  // Absorbs 6 and then takes the attack power, 6.
  assert.equal(player(now, now.a).hp, 40);
});

test("T-099 weapons and support miracles that attack every enemy", () => {
  for (const choice of [
    { cards: ["sweep"] },
    { cards: ["bronze-club"], miracles: ["spread"] }
  ]) {
    const now = scene("every");
    set(now, now.a, {
      hand: (choice.cards ?? []).map((id) => custom(id)),
      learnedMiracles: [miracle("spread")]
    });
    assert.ok(!act(now, choice, now.a), "never at oneself");
    assert.ok(act(now, choice, now.b));
    const targets = [attackOf(now).targetPlayerId];
    assert.ok(react(now));
    targets.push(attackOf(now).targetPlayerId);
    assert.ok(react(now));
    assert.deepEqual(targets.sort(), [now.b, now.c]);
  }
});

test("T-099 a support miracle doubles, costs MP and brings its effect", () => {
  const now = scene("boost");
  set(now, now.a, { hand: [custom("bronze-club"), custom("boost")] });
  assert.ok(!act(now, { cards: ["boost"] }, now.b), "not on its own");
  assert.ok(act(now, { cards: ["bronze-club", "boost"] }, now.b));
  const { power } = attackOf(now);
  assert.equal(power % 2, 0);
  assert.equal(player(now, now.a).mp, 27);
  assert.deepEqual(
    player(now, now.a).learnedMiracles.map((m) => m.cardDefinitionId),
    ["custom-boost"]
  );
  assert.ok(react(now));
  // The receiver has answered the attack, so its effect does not ask again.
  assert.equal(player(now, now.b).hp, 40 - power - 2);
});

test("T-099 painting the whole attack, and filtering it off again", () => {
  const now = scene("paint");
  set(now, now.a, { hand: [custom("bronze-club"), custom("paint")] });
  set(now, now.b, { hand: [custom("sieve")] });
  assert.ok(act(now, { cards: ["bronze-club", "paint"] }, now.b));
  assert.equal(attackOf(now).element, "FIRE");
  assert.ok(react(now, { cards: ["sieve"] }));
  assert.equal(ofType(now, "ATTACK_ELEMENT_FILTERED").length, 1);
  // Its own effect after defending, which the attacker can still answer.
  assert.equal(attackOf(now).targetPlayerId, now.a);
});

test("T-099 weapons are stopped, sent back or bounced", () => {
  const stopped = scene("block");
  set(stopped, stopped.a, { hand: [custom("twin")] });
  set(stopped, stopped.b, { hand: [custom("parry")] });
  assert.ok(act(stopped, { cards: ["twin"] }, stopped.b));
  assert.ok(react(stopped, { cards: ["parry"] }));
  assert.equal(ofType(stopped, "ATTACK_STOPPED").length, 1);
  assert.equal(player(stopped, stopped.b).hp, 40);

  const bounced = scene("bounce");
  set(bounced, bounced.a, { hand: [custom("twin")] });
  set(bounced, bounced.b, { hand: [custom("spring")] });
  assert.ok(act(bounced, { cards: ["twin"] }, bounced.b));
  assert.ok(react(bounced, { cards: ["spring"] }));
  const [redirect] = ofType(bounced, "ATTACK_REDIRECTED");
  assert.equal(redirect?.redirectType, "BOUNCE");
});

test("T-099 a defense miracle is cast from the hand and again for MP", () => {
  const now = scene("ward");
  set(now, now.a, { hand: [custom("twin")] });
  set(now, now.b, { hand: [custom("ward")] });
  assert.ok(act(now, { cards: ["twin"] }, now.b));
  assert.ok(react(now, { cards: ["ward"] }));
  assert.equal(player(now, now.b).mp, 26);
  assert.equal(attackOf(now).targetPlayerId, now.a);
  assert.ok(react(now));
  assert.equal(player(now, now.a).hp, 36);
  // It was learned, so it can be cast again against the second attack.
  set(now, now.b, { learnedMiracles: [miracle("ward")], mp: 3 });
  assert.ok(!react(now, { miracles: ["ward"] }), "4 MP are needed");
  set(now, now.b, { mp: 4 });
  assert.ok(react(now, { miracles: ["ward"] }));
  assert.equal(player(now, now.b).mp, 0);
});

test("T-099 anything sends the effects of custom cards back", () => {
  for (const [id, choice, mp] of [
    ["mirror", { cards: ["mirror"] }, 30],
    ["glass", { miracles: ["glass"] }, 24]
  ] as const) {
    const now = scene(`anything-${id}`);
    set(now, now.a, { hand: [custom("hex")] });
    set(now, now.b, {
      hand: id === "mirror" ? [custom(id)] : [],
      learnedMiracles: id === "glass" ? [miracle(id)] : []
    });
    assert.ok(act(now, { cards: ["hex"] }, now.b));
    assert.ok(react(now, choice));
    assert.equal(player(now, now.b).mp, mp);
    assert.equal(attackOf(now).targetPlayerId, now.a);
    assert.ok(react(now));
    assert.equal(player(now, now.a).hp, 34);
    assert.equal(player(now, now.b).hp, 40);
  }
});

test("T-099 miracles cost nothing next to a card that cuts costs", () => {
  for (const cutter of ["wand", "purse", "coin"]) {
    const now = scene(`cut-${cutter}`);
    set(now, now.a, {
      mp: 0,
      hand: [custom(cutter)],
      learnedMiracles: [miracle("bolt")]
    });
    assert.ok(act(now, { cards: [cutter], miracles: ["bolt"] }, now.b), cutter);
    assert.equal(player(now, now.a).mp, 0);
    assert.equal(attackOf(now).totalAttacks, 2);
  }
  const now = scene("cut-reaction");
  set(now, now.a, { hand: [custom("twin")] });
  set(now, now.b, { mp: 0, hand: [custom("purse"), custom("ward")] });
  assert.ok(act(now, { cards: ["twin"] }, now.b));
  assert.ok(react(now, { cards: ["purse", "ward"] }));
  assert.equal(player(now, now.b).mp, 0);
});

test("T-099 the hand is redrawn after defending, unseen by the others", () => {
  const now = scene("redraw");
  set(now, now.a, { hand: [custom("twin")] });
  set(now, now.b, {
    hand: [custom("spring"), custom("coin"), custom("storm")]
  });
  assert.ok(act(now, { cards: ["twin"] }, now.b));
  assert.ok(react(now, { cards: ["spring"] }));
  const hand = player(now, now.b).hand.map((card) => card.instanceId);
  assert.ok(!hand.includes("coin-0") && !hand.includes("storm-0"), `${hand}`);
  const seen = JSON.stringify(projectGameView(now.state, now.c));
  for (const id of hand) assert.ok(!seen.includes(`"${id}"`), id);
});

test("T-099 goods that call a phenomenon", () => {
  const now = scene("storm");
  set(now, now.a, { hand: [custom("storm")] });
  assert.ok(act(now, { cards: ["storm"] }, now.a));
  assert.equal(ofType(now, "PHENOMENON_SELECTED").length, 1);
  assert.deepEqual(
    player(now, now.a).hand.filter((card) => card.instanceId === "storm-0"),
    []
  );
});

test("T-099 a confused player's doubled attack is doubled, and repeats", () => {
  let doubled = 0;
  for (let seed = 0; seed < 200 && doubled < 3; seed += 1) {
    const now = scene(`confusion-${seed}`);
    // 大混乱 is one of several phenomena, so most seeds draw another one.
    set(now, now.a, { hand: [custom("storm")] });
    set(now, now.b, { hand: [custom("drain", 1)] });
    set(now, now.c, { hand: [custom("drain", 2)] });
    const before = structuredClone(now.state);
    assert.ok(act(now, { cards: ["storm"] }, now.a));
    const events = now.events;
    for (const event of events) {
      if (
        event.type === "ATTACK_CREATED" &&
        event.attack.sourceCardDefinitionIds[0] === "custom-drain"
      ) {
        assert.equal(event.attack.power, 6);
        assert.equal(event.attack.totalAttacks, 1);
        doubled += 1;
      }
    }
    now.state = before;
    assert.ok(act(now, { cards: ["storm"] }, now.a));
    assert.deepEqual(now.events, events);
  }
  assert.ok(doubled > 0);
});
