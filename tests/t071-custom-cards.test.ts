import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  deckFromDraft,
  editDeckDraft,
  newDeckDraft
} from "../packages/client/src/deck-editor.ts";
import {
  exportDeckText,
  importDeckText,
  MAX_DECK_IMPORT_SIZE
} from "../packages/client/src/deck-store.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import {
  createMatch,
  handleCommand,
  isSupportiveDirectAction
} from "../packages/server/src/engine.ts";
import { OnlineRoomService } from "../packages/server/src/online-room.ts";
import type {
  OnlineRoomServiceSnapshot
} from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { FileMatchPersistence } from "../packages/server/src/persistence.ts";
import {
  projectDomainEvent,
  projectGameView
} from "../packages/server/src/projection.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { RuntimeMatchService } from "../packages/server/src/runtime-match.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import {
  MAX_COMMAND_BODY_BYTES,
  MAX_DECK_BODY_BYTES,
  serializedByteLength
} from "../packages/server/src/security.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  CARD_POOL_VERSION,
  JA_CARD_TEXT,
  NORMAL_GRANT_POOL,
  STANDARD_CARD_DEFINITIONS
} from "../packages/shared/src/cards.ts";
import type {
  CardTextCatalog,
  Element
} from "../packages/shared/src/card-types.ts";
import {
  CUSTOM_CARD_CALAMITIES,
  CUSTOM_CARD_ELEMENTS,
  customCardDefinition,
  customCardText,
  findCardDefinition
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomArmor,
  CustomCard,
  CustomGoods,
  CustomWeapon
} from "../packages/shared/src/custom-card.ts";
import {
  deckPresetIssues,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  CustomCardsDeckPreset,
  DeckCardEntry,
  DeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  CardInstance,
  CommandSuccess,
  EndTimeThreshold,
  GameCommand,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";
import type { LegalActionView } from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";

function weapon(overrides: Partial<CustomWeapon> = {}): CustomWeapon {
  return {
    cardDefinitionId: "custom-blade",
    name: "自作の剣",
    category: "WEAPON",
    element: "PHYSICAL",
    price: 7,
    attack: 9,
    additive: false,
    hitRate: 100,
    calamity: null,
    ...overrides
  };
}

function armor(overrides: Partial<CustomArmor> = {}): CustomArmor {
  return {
    cardDefinitionId: "custom-plate",
    name: "自作の鎧",
    category: "ARMOR",
    element: "PHYSICAL",
    price: 8,
    defense: 6,
    ...overrides
  };
}

function goods(overrides: Partial<CustomGoods> = {}): CustomGoods {
  return {
    cardDefinitionId: "custom-drink",
    name: "自作の薬",
    category: "GOODS",
    element: "PHYSICAL",
    price: 5,
    hp: 10,
    mp: 0,
    cure: "NONE",
    ...overrides
  };
}

function customDeck(
  customCards: CustomCard[],
  cards: DeckCardEntry[] = customCards.map(({ cardDefinitionId }) => ({
    cardDefinitionId,
    weight: 10
  }))
): CustomCardsDeckPreset {
  return {
    schemaVersion: 2,
    presetId: "user-custom",
    name: "自作デッキ",
    description: "",
    cardPoolVersion: CARD_POOL_VERSION,
    cards,
    customCards
  };
}

/** A deck whose only weak point is the given value of `customCards`. */
function codesOf(customCards: unknown): string[] {
  return deckPresetIssues({
    ...customDeck([]),
    cards: [{ cardDefinitionId: "bronze-club", weight: 1 }],
    customCards
  }).map(({ code }) => code);
}

function accepts(card: CustomCard): void {
  assert.deepEqual(codesOf([card]), [], JSON.stringify(card));
}

function rejects(card: object, code: string): void {
  assert.deepEqual(codesOf([card]), [code], JSON.stringify(card));
}

function without(card: object, key: string): object {
  return Object.fromEntries(
    Object.entries(card).filter(([candidate]) => candidate !== key)
  );
}

const MIXED_CARDS: CustomCard[] = [
  weapon(),
  weapon({ cardDefinitionId: "custom-add", name: "加算", attack: 4, additive: true }),
  weapon({ cardDefinitionId: "custom-fire", name: "火の剣", element: "FIRE", attack: 12 }),
  weapon({ cardDefinitionId: "custom-rain", name: "雨", element: "WATER", hitRate: 50, calamity: "FOG" }),
  weapon({ cardDefinitionId: "custom-storm", name: "嵐", element: "WOOD", hitRate: 75, calamity: "FEVER" }),
  weapon({ cardDefinitionId: "custom-ray", name: "光", element: "LIGHT", attack: 5, calamity: "FLASH" }),
  weapon({ cardDefinitionId: "custom-end", name: "闇", element: "DARK", attack: 2, hitRate: 25 }),
  weapon({ cardDefinitionId: "custom-sleep", name: "眠り", attack: 3, calamity: "DREAM" }),
  weapon({ cardDefinitionId: "custom-cloud", name: "雲", attack: 6, calamity: "DARK_CLOUD" }),
  armor(),
  armor({ cardDefinitionId: "custom-plate2", name: "鎧2", defense: 11 }),
  armor({ cardDefinitionId: "custom-wet", name: "水の鎧", element: "WATER" }),
  armor({ cardDefinitionId: "custom-holy", name: "光の鎧", element: "LIGHT", defense: 15 }),
  goods(),
  goods({ cardDefinitionId: "custom-drink2", name: "薬2", hp: 20 }),
  goods({ cardDefinitionId: "custom-mana", name: "魔力", hp: 0, mp: 15 }),
  goods({ cardDefinitionId: "custom-both", name: "両方", hp: 5, mp: 5, cure: "MILD" }),
  goods({ cardDefinitionId: "custom-pure", name: "清め", hp: 0, cure: "ALL" })
];
const MIXED_DECK = customDeck(MIXED_CARDS, [
  ...MIXED_CARDS.map(({ cardDefinitionId }) => ({ cardDefinitionId, weight: 10 })),
  ...["bronze-club", "iron-shield", "smile-dew", "exchange", "sell", "buy"].map(
    (cardDefinitionId) => ({ cardDefinitionId, weight: 5 })
  )
]);

function match(
  deck: DeckPreset,
  seed: string,
  playerCount = 2,
  endTimeThreshold: EndTimeThreshold | null = null
): MatchState {
  return createMatch({
    matchId: `t071-${seed}`,
    seed,
    mode: "TRAINING",
    deck,
    endTimeThreshold,
    now: NOW,
    players: Array.from({ length: playerCount }, (_, index) => ({
      playerId: `player-${index + 1}`,
      displayName: `Player ${index + 1}`,
      controller: "CPU" as const
    }))
  }).state;
}

function held(
  cardDefinitionId: string,
  dreamDisguiseCardDefinitionId: string | null = null
): CardInstance {
  return {
    instanceId: `i-${cardDefinitionId}`,
    cardDefinitionId,
    dreamDisguiseCardDefinitionId
  };
}

type Setup = { state: MatchState; actorId: string; targetId: string };

function setup(
  customCards: CustomCard[],
  actor: Partial<PlayerState>,
  target: Partial<PlayerState> = { hand: [] },
  seed = "setup"
): Setup {
  const state = match(
    customDeck(customCards, [
      { cardDefinitionId: "bronze-club", weight: 1 },
      { cardDefinitionId: "leather-cap", weight: 1 }
    ]),
    seed
  );
  const actorId = state.activePlayerId;
  assert.ok(actorId);
  const targetId = actorId === "player-1" ? "player-2" : "player-1";
  return {
    actorId,
    targetId,
    state: {
      ...state,
      players: {
        [actorId]: { ...state.players[actorId]!, ...actor },
        [targetId]: { ...state.players[targetId]!, ...target }
      }
    }
  };
}

type CommandBody<T> = T extends GameCommand
  ? Omit<T, "matchId" | "commandId" | "actorId" | "expectedRevision">
  : never;

function send(
  state: MatchState,
  actorId: string,
  body: CommandBody<GameCommand>
): CommandSuccess {
  const result = handleCommand(
    state,
    {
      ...body,
      matchId: state.matchId,
      commandId: `c-${state.revision}`,
      actorId,
      expectedRevision: state.revision
    } as GameCommand,
    "CPU"
  );
  if (!result.ok) throw new Error(`${body.type}: ${result.message}`);
  return result;
}

function declare(
  { state, actorId, targetId }: Setup,
  cardInstanceIds: string[],
  targetPlayerId = targetId
): CommandSuccess {
  return send(state, actorId, {
    type: "DECLARE_ACTION",
    cardInstanceIds,
    targetPlayerId
  });
}

function react(
  state: MatchState,
  playerId: string,
  defenseCardInstanceIds: string[] = []
): CommandSuccess {
  assert.equal(state.pendingAction?.kind, "ATTACK");
  if (state.pendingAction?.kind !== "ATTACK") throw new Error("No attack");
  return send(state, playerId, {
    type: "DECLARE_REACTION",
    reactionId: state.pendingAction.attack.reactionId,
    defenseCardInstanceIds
  });
}

function actionsOf(state: MatchState, playerId: string): LegalActionView[] {
  return projectGameView(state, playerId).self?.legalActions ?? [];
}

test("T-071 accepts every value in the documented ranges", () => {
  for (const attack of [1, 30]) accepts(weapon({ attack }));
  for (const price of [1, 30]) {
    accepts(weapon({ price }));
    accepts(armor({ price }));
  }
  for (const price of [1, 20]) accepts(goods({ price }));
  for (const element of CUSTOM_CARD_ELEMENTS.WEAPON) {
    accepts(weapon({ element }));
    accepts(weapon({ element, additive: true }));
  }
  for (const element of CUSTOM_CARD_ELEMENTS.ARMOR) accepts(armor({ element }));
  for (const hitRate of [25, 50, 75, 100] as const) accepts(weapon({ hitRate }));
  for (const calamity of [null, ...CUSTOM_CARD_CALAMITIES]) {
    accepts(weapon({ calamity, hitRate: 50 }));
  }
  for (const defense of [1, 30]) accepts(armor({ defense }));
  for (const hp of [0, 5, 20]) {
    for (const mp of [0, 5, 20]) {
      for (const cure of ["NONE", "MILD", "ALL"] as const) {
        if (hp + mp > 0 || cure !== "NONE") accepts(goods({ hp, mp, cure }));
      }
    }
  }
  for (const cardDefinitionId of ["custom-a", "custom-0", `custom-${"z".repeat(24)}`]) {
    accepts(weapon({ cardDefinitionId }));
  }
  for (const name of ["あ", "\u{1F5E1}".repeat(12), "<b>&\"'"]) {
    accepts(weapon({ name }));
  }
  assert.deepEqual(
    codesOf(Array.from({ length: 20 }, (_, index) =>
      weapon({ cardDefinitionId: `custom-${index}`, name: `剣${index}` })
    )),
    []
  );
});

test("T-071 rejects every value outside them", () => {
  const notInRange = (minimum: number, maximum: number): unknown[] =>
    [minimum - 1, maximum + 1, 1.5, "5", null, undefined, Number.NaN, Infinity];
  for (const attack of notInRange(1, 30)) {
    rejects({ ...weapon(), attack }, "CUSTOM_ATTACK");
  }
  for (const defense of notInRange(1, 30)) {
    rejects({ ...armor(), defense }, "CUSTOM_DEFENSE");
  }
  for (const price of notInRange(1, 30)) {
    rejects({ ...weapon(), price }, "CUSTOM_PRICE");
    rejects({ ...armor(), price }, "CUSTOM_PRICE");
  }
  for (const price of notInRange(1, 20)) {
    rejects({ ...goods(), price }, "CUSTOM_PRICE");
  }
  for (const amount of [-1, 1, 4, 21, 7.5, "5", null, undefined]) {
    rejects({ ...goods(), hp: amount }, "CUSTOM_HP");
    rejects({ ...goods(), mp: amount }, "CUSTOM_MP");
  }
  for (const cure of ["none", "", null, undefined, true]) {
    rejects({ ...goods(), cure }, "CUSTOM_CURE");
  }
  rejects(goods({ hp: 0 }), "CUSTOM_NO_EFFECT");
  for (const additive of [0, "true", null, undefined]) {
    rejects({ ...weapon(), additive }, "CUSTOM_ADDITIVE");
  }
  for (const hitRate of [0, 1, 60, 101, "50", null, undefined]) {
    rejects({ ...weapon(), hitRate }, "CUSTOM_HIT_RATE");
  }
  for (const calamity of ["cold", "", undefined, 0, ["COLD"]]) {
    rejects({ ...weapon(), calamity }, "CUSTOM_CALAMITY");
  }
  rejects(weapon({ additive: true, hitRate: 75 }), "CUSTOM_ADDITIVE_EFFECTS");
  rejects(weapon({ additive: true, calamity: "FOG" }), "CUSTOM_ADDITIVE_EFFECTS");
  for (const element of ["fire", "", null, undefined, "__proto__"]) {
    rejects({ ...weapon(), element }, "CUSTOM_ELEMENT");
  }
  rejects({ ...armor(), element: "DARK" }, "CUSTOM_ELEMENT");
  rejects({ ...goods(), element: "FIRE" }, "CUSTOM_ELEMENT");
  for (const category of ["MIRACLE", "TRADE", "DEMON", "constructor", null, undefined]) {
    rejects({ ...weapon(), category }, "CUSTOM_CATEGORY");
  }
});

test("T-071 rejects bad IDs, names and shapes", () => {
  for (const cardDefinitionId of [
    "bronze-club", "custom-", "custom-A", "custom-a-b", "custom-a\n",
    `custom-${"a".repeat(25)}`, "__proto__", "x".repeat(1_000_000), 1, undefined
  ]) {
    rejects({ ...weapon(), cardDefinitionId }, "CUSTOM_ID");
  }
  assert.ok(STANDARD_CARD_DEFINITIONS.every(
    ({ cardDefinitionId }) => !cardDefinitionId.startsWith("custom-")
  ));
  for (const name of [
    "", " ", " a", "a ", "a\nb", "\u200b", "a\u202eb", "a\ud800",
    "あ".repeat(13), "a".repeat(1_000_000), 1, undefined
  ]) {
    rejects({ ...weapon(), name }, "CUSTOM_NAME");
  }
  for (const name of ["たいまつ", "神の盾", "たい\u200bまつ", "たいまつ\u2800"]) {
    rejects(weapon({ name }), "CUSTOM_NAME_STANDARD");
  }
  assert.deepEqual(
    codesOf([weapon(), weapon({ name: "別" })]),
    ["CUSTOM_ID_DUPLICATED"]
  );
  assert.deepEqual(
    codesOf([weapon({ name: "剣1" }), armor({ name: "剣１" })]),
    ["CUSTOM_NAME_DUPLICATED"]
  );

  for (const card of [weapon(), armor(), goods()]) {
    rejects({ ...card, effect: "攻99" }, "CUSTOM_UNKNOWN_FIELDS");
    rejects({ ...card, instructions: [] }, "CUSTOM_UNKNOWN_FIELDS");
    rejects({ ...card, [Symbol("x")]: 1 }, "CUSTOM_UNKNOWN_FIELDS");
    rejects(
      JSON.parse(JSON.stringify(card).replace("{", '{"__proto__":{"a":1},')),
      "CUSTOM_UNKNOWN_FIELDS"
    );
    for (const key of Object.keys(card)) {
      assert.equal(codesOf([without(card, key)]).length, 1, key);
    }
  }
  rejects({ ...weapon(), defense: 5 }, "CUSTOM_UNKNOWN_FIELDS");
  // Inherited values do not count.
  assert.ok(codesOf([Object.create(weapon())]).includes("CUSTOM_ID"));

  assert.deepEqual(codesOf([null]), ["CUSTOM_NOT_OBJECT"]);
  for (const value of [undefined, null, {}, "x"]) {
    assert.deepEqual(codesOf(value), ["CUSTOM_CARDS_NOT_ARRAY"]);
  }
  assert.deepEqual(codesOf([]), ["CUSTOM_CARD_COUNT"]);
  assert.deepEqual(codesOf(new Array(1_000_000).fill({})), ["CUSTOM_CARD_COUNT"]);
  const second = deckPresetIssues(
    customDeck([weapon(), armor({ defense: 0 })])
  );
  assert.deepEqual(second, [{
    code: "CUSTOM_DEFENSE",
    message: "customCards[1].defense must be an integer from 1 to 30",
    index: 1
  }]);
});

test("T-071 a deck and its custom cards are checked together", () => {
  const standardWeapon = { cardDefinitionId: "bronze-club", weight: 1 };
  // Drafts are allowed, and a custom weapon satisfies the weapon rule.
  assert.equal(validateDeckPreset(customDeck([weapon()], [standardWeapon])).ok, true);
  assert.equal(validateDeckPreset(customDeck([weapon({ additive: true })])).ok, true);
  assert.deepEqual(
    deckPresetIssues(customDeck([armor()])).map(({ code }) => code),
    ["NO_STANDALONE_WEAPON"]
  );
  assert.deepEqual(
    deckPresetIssues(customDeck([weapon(), armor()], [
      { cardDefinitionId: "custom-plate", weight: 1 }
    ])).map(({ code }) => code),
    ["NO_STANDALONE_WEAPON"]
  );
  assert.deepEqual(
    deckPresetIssues(customDeck([weapon()], [
      { cardDefinitionId: "custom-blade", weight: 1 },
      { cardDefinitionId: "custom-other", weight: 1 },
      { cardDefinitionId: "custom-blade", weight: 1 }
    ])).map(({ code, index }) => [code, index]),
    [["ENTRY_CARD", 1], ["ENTRY_DUPLICATED", 2]]
  );

  // Version 1 has no custom cards at all.
  const { customCards: _cards, ...plain } = customDeck([weapon()], [standardWeapon]);
  assert.equal(validateDeckPreset({ ...plain, schemaVersion: 1 }).ok, true);
  assert.deepEqual(
    deckPresetIssues({ ...customDeck([weapon()], [standardWeapon]), schemaVersion: 1 })
      .map(({ code }) => code),
    ["UNKNOWN_FIELDS"]
  );
  assert.deepEqual(
    deckPresetIssues({ ...customDeck([weapon()]), schemaVersion: 1 })
      .map(({ code }) => code),
    ["UNKNOWN_FIELDS", "ENTRY_CARD", "NO_STANDALONE_WEAPON"]
  );
  assert.deepEqual(
    deckPresetIssues(plain).map(({ code }) => code),
    ["CUSTOM_CARDS_NOT_ARRAY"]
  );

  // The order and the key order of the input do not matter.
  const reversed = customDeck(
    [...MIXED_CARDS].reverse().map((card) =>
      Object.fromEntries(Object.entries(card).reverse()) as CustomCard
    ),
    [...MIXED_DECK.cards].reverse()
  );
  assert.equal(
    JSON.stringify(validateDeckPreset(reversed)),
    JSON.stringify(validateDeckPreset(MIXED_DECK))
  );
});

test("T-071 definitions and texts equal those of matching standard cards", () => {
  const texts: CardTextCatalog = JA_CARD_TEXT;
  const pairs: [string, CustomCard][] = [
    ["wonder-sword", weapon({ attack: 10, price: 4 })],
    ["blowgun", weapon({ attack: 1, price: 1, additive: true })],
    ["abyss-dart", weapon({ attack: 5, price: 15, additive: true, element: "DARK" })],
    ["petit-saturn", weapon({ attack: 20, price: 15, element: "EARTH", hitRate: 25 })],
    ["fog-fan", weapon({ attack: 3, price: 8, element: "WATER", hitRate: 50, calamity: "FOG" })],
    ["hell-scissors", weapon({ attack: 8, price: 15, calamity: "HELL_SICKNESS" })],
    ["gale-sword", weapon({ attack: 9, price: 10, calamity: "COLD" })],
    ["bogus-spear", weapon({ attack: 10, price: 10, calamity: "DREAM" })],
    ["hexagon-doom", weapon({ attack: 11, price: 15, calamity: "DARK_CLOUD" })],
    ["flash-dagger", weapon({ attack: 2, price: 15, element: "LIGHT", calamity: "FLASH" })],
    ["god-shield", armor({ defense: 30, price: 30 })],
    ["glittering-dress", armor({ defense: 10, price: 15, element: "LIGHT" })],
    ["romance-water", goods({ hp: 15, price: 5 })],
    ["heart-flower", goods({ hp: 0, mp: 10, price: 3 })],
    ["smile-shell", goods({ hp: 0, cure: "MILD", price: 5 })],
    ["heart-shell", goods({ hp: 0, cure: "ALL", price: 15 })]
  ];
  for (const [standardId, card] of pairs) {
    const standard = findCardDefinition(standardId);
    const custom = customCardDefinition(card);
    assert.ok(standard);
    for (const key of ["category", "element", "price", "instructions"] as const) {
      assert.deepEqual(custom[key], standard[key], standardId);
    }
    assert.deepEqual(customCardText(card), {
      name: card.name,
      effect: texts[`card.${standardId}`]?.effect
    });
  }
  assert.equal(
    customCardText(goods({ hp: 5, mp: 20, cure: "ALL" })).effect,
    "+HP5 / +MP20 / すべての / 災いを払う"
  );
  assert.equal(
    customCardText(weapon({ calamity: "FEVER" })).effect,
    "攻9 / ダメージで熱病"
  );
  assert.equal(
    customCardText(weapon({ calamity: "HEAVEN_SICKNESS" })).effect,
    "攻9 / ダメージで天国病"
  );
  // Every goods combination is a recovery item that can be used on anyone.
  for (const card of MIXED_CARDS) {
    assert.equal(
      isSupportiveDirectAction(customCardDefinition(card)),
      card.category === "GOODS"
    );
  }
});

test("T-071 custom weapons attack alone and add to other attacks", () => {
  const add = weapon({
    cardDefinitionId: "custom-add", name: "加算", attack: 4, additive: true
  });
  const start = setup([weapon({ element: "FIRE" }), add], {
    hand: [held("custom-blade"), held("custom-add"), held("blowgun")]
  });
  for (const [ids, power, element] of [
    [["custom-blade"], 9, "FIRE"],
    [["custom-add"], 4, "PHYSICAL"],
    [["custom-add", "blowgun"], 5, "PHYSICAL"],
    [["custom-blade", "custom-add"], 13, "PHYSICAL"]
  ] as [string[], number, Element][]) {
    const attack = declare(start, ids.map((id) => `i-${id}`));
    const pending = projectGameView(attack.state, null).pendingAttack;
    assert.equal(pending?.power, power);
    assert.equal(pending?.element, element);
    assert.deepEqual(pending?.sourceCardDefinitionIds, ids);
    const resolved = react(attack.state, start.targetId);
    assert.equal(resolved.state.players[start.targetId]?.hp, 40 - power);
  }
});

test("T-071 a custom hit rate attacks every enemy and can miss", () => {
  const outcomes = new Set<boolean>();
  for (let round = 0; round < 30; round += 1) {
    const start = setup(
      [weapon({ hitRate: 50 })],
      { hand: [held("custom-blade")] },
      { hand: [] },
      `hit-${round}`
    );
    const roll = declare(start, ["i-custom-blade"]).events.find(
      ({ type }) => type === "HIT_ROLLED"
    );
    assert.ok(roll?.type === "HIT_ROLLED");
    assert.equal(roll.hitRate, 50);
    outcomes.add(roll.hit);
  }
  assert.equal(outcomes.size, 2);
});

test("T-071 a custom calamity needs damage", () => {
  const shield = armor({ defense: 30 });
  for (const calamity of CUSTOM_CARD_CALAMITIES) {
    const start = setup(
      [weapon({ calamity }), shield],
      { hand: [held("custom-blade")] },
      { hand: [held("custom-plate")] }
    );
    const attack = declare(start, ["i-custom-blade"]);
    const appliedIn = (result: CommandSuccess): string[] =>
      result.events.flatMap((event) =>
        event.type === "CALAMITY_APPLIED" ? [event.calamity] : []
      );
    assert.deepEqual(appliedIn(react(attack.state, start.targetId)), [calamity]);
    assert.deepEqual(
      appliedIn(react(attack.state, start.targetId, ["i-custom-plate"])),
      []
    );
  }
});

test("T-071 custom armor follows the element matchups of standard armor", () => {
  for (const element of CUSTOM_CARD_ELEMENTS.WEAPON) {
    for (const defenseElement of CUSTOM_CARD_ELEMENTS.ARMOR) {
      const twin = STANDARD_CARD_DEFINITIONS.find((definition) =>
        definition.category === "ARMOR" &&
        definition.element === defenseElement &&
        definition.instructions.length === 1 &&
        definition.instructions[0]?.kind === "DEFENSE"
      );
      assert.ok(twin);
      const start = setup(
        [weapon({ element }), armor({ element: defenseElement })],
        { hand: [held("custom-blade")] },
        { hand: [held("custom-plate"), held(twin.cardDefinitionId)] }
      );
      const { state } = declare(start, ["i-custom-blade"]);
      const [reaction] = actionsOf(state, start.targetId);
      assert.ok(reaction?.type === "DECLARE_REACTION");
      const offered = reaction.defenseCardInstanceIds.includes("i-custom-plate");
      assert.equal(
        offered,
        reaction.defenseCardInstanceIds.includes(`i-${twin.cardDefinitionId}`)
      );
      if (!offered) continue;
      assert.equal(reaction.defenseValueByCardInstanceId["i-custom-plate"], 6);
      const resolved = react(state, start.targetId, ["i-custom-plate"]);
      assert.equal(
        resolved.state.players[start.targetId]?.hp,
        element === "DARK" ? 0 : 37
      );
    }
  }
});

test("T-071 custom goods resolve all their effects on the chosen player", () => {
  const tonic = goods({ hp: 5, mp: 20, cure: "MILD" });
  const hurt: Partial<PlayerState> = {
    hp: 10,
    mp: 1,
    calamities: { FEVER: true, FOG: true, DARK_CLOUD: true }
  };
  const self = setup([tonic], { ...hurt, hand: [held("custom-drink")] });
  const used = declare(self, ["i-custom-drink"], self.actorId);
  const other = setup([tonic], { hand: [held("custom-drink")] }, { ...hurt, hand: [] });
  const offered = declare(other, ["i-custom-drink"]);
  const given = react(offered.state, other.targetId);
  for (const player of [
    used.state.players[self.actorId],
    given.state.players[other.targetId]
  ]) {
    assert.equal(player?.hp, player?.playerId === self.actorId ? 15 : player?.hp);
    assert.equal(player?.mp, 21);
    assert.deepEqual(player?.calamities, { DARK_CLOUD: true });
  }
  assert.equal(given.state.players[other.targetId]?.hp, 15);

  const cure = setup([goods({ hp: 0, cure: "ALL" })], {
    ...hurt,
    hand: [held("custom-drink")]
  });
  const cured = declare(cure, ["i-custom-drink"], cure.actorId);
  assert.deepEqual(cured.state.players[cure.actorId]?.calamities, {});
  assert.equal(cured.state.players[cure.actorId]?.hp, 10);
});

test("T-071 custom cards are sold, bought, kept in an exchange and discarded", () => {
  const cards = [weapon(), armor(), goods()];
  for (const { cardDefinitionId, price } of cards) {
    const id = `i-${cardDefinitionId}`;
    const selling = setup(cards, { hand: [held("sell"), held(cardDefinitionId)] });
    const sale = send(selling.state, selling.actorId, {
      type: "SELL_CARD",
      cardInstanceId: "i-sell",
      productCardInstanceId: id,
      targetPlayerId: selling.targetId
    });
    assert.equal(
      projectGameView(sale.state, null).pendingAttack?.saleProduct?.cardDefinitionId,
      cardDefinitionId
    );
    const sold = react(sale.state, selling.targetId).state;
    assert.equal(sold.players[selling.actorId]?.money, 20 + price);
    assert.equal(sold.players[selling.targetId]?.money, 20 - price);
    assert.ok(sold.players[selling.targetId]?.hand.some(
      ({ instanceId }) => instanceId === id
    ));

    const buying = setup(cards, { hand: [held("buy")] }, { hand: [held(cardDefinitionId)] });
    const request = send(buying.state, buying.actorId, {
      type: "DECLARE_BUY",
      cardInstanceId: "i-buy",
      targetPlayerId: buying.targetId
    });
    const offer = react(request.state, buying.targetId).state;
    const trade = projectGameView(offer, null).pendingTrade;
    assert.equal(trade?.offeredCardDefinitionId, cardDefinitionId);
    assert.equal(trade?.price, price);
    const bought = send(offer, buying.actorId, {
      type: "CONFIRM_BUY",
      tradeId: trade?.tradeId ?? "",
      accept: true
    }).state;
    assert.equal(bought.players[buying.actorId]?.money, 20 - price);
    assert.ok(bought.players[buying.actorId]?.hand.some(
      ({ instanceId }) => instanceId === id
    ));

    const exchanging = setup(cards, { hand: [held("exchange"), held(cardDefinitionId)] });
    const before = exchanging.state.players[exchanging.actorId]!;
    const exchanged = send(exchanging.state, exchanging.actorId, {
      type: "EXCHANGE_RESOURCES",
      cardInstanceId: "i-exchange",
      hp: before.hp + before.money,
      mp: before.mp,
      money: 0
    }).state.players[exchanging.actorId];
    assert.equal(exchanged?.money, 0);
    assert.ok(exchanged?.hand.some(({ instanceId }) => instanceId === id));
  }

  // Only weapons cannot be thrown away, and only weapons prevent praying.
  const holder = setup(cards, {
    hand: cards.map(({ cardDefinitionId }) => held(cardDefinitionId))
  });
  const discard = actionsOf(holder.state, holder.actorId).find(
    ({ type }) => type === "DISCARD"
  );
  assert.deepEqual(
    discard?.type === "DISCARD" ? discard.cardInstanceIds : null,
    ["i-custom-plate", "i-custom-drink"]
  );
  assert.equal(
    actionsOf(holder.state, holder.actorId).some(({ type }) => type === "PRAY"),
    false
  );
});

test("T-071 matches in one process keep their own meaning of an ID", () => {
  const sharp = customDeck([weapon({ attack: 3, name: "弱い剣" })]);
  const blunt = customDeck([
    armor({ cardDefinitionId: "custom-blade", defense: 9, name: "強い鎧" }),
    weapon({ cardDefinitionId: "custom-other", attack: 20 })
  ]);
  const first = match(sharp, "same-id");
  const second = match(blunt, "same-id");
  const equip = (state: MatchState): Setup => {
    const actorId = state.activePlayerId!;
    const targetId = actorId === "player-1" ? "player-2" : "player-1";
    return {
      actorId,
      targetId,
      state: {
        ...state,
        players: {
          [actorId]: {
            ...state.players[actorId]!,
            hand: [held("custom-blade"), held("bronze-club")]
          },
          [targetId]: {
            ...state.players[targetId]!,
            hand: [held("custom-blade")]
          }
        }
      }
    };
  };
  const [left, right] = [equip(first), equip(second)];
  assert.equal(
    projectGameView(declare(left, ["i-custom-blade"]).state, null)
      .pendingAttack?.power,
    3
  );
  assert.throws(() => declare(right, ["i-custom-blade"]), /DECLARE_ACTION/u);
  const defended = declare(right, ["i-bronze-club"]);
  assert.equal(
    react(defended.state, right.targetId, ["i-custom-blade"])
      .state.players[right.targetId]?.hp,
    40
  );
  assert.throws(
    () => react(
      declare(left, ["i-bronze-club"]).state,
      left.targetId,
      ["i-custom-blade"]
    ),
    /cannot defend/u
  );
  assert.equal(projectGameView(first, null).customCards?.[0]?.name, "弱い剣");
  assert.equal(projectGameView(second, null).customCards?.[0]?.name, "強い鎧");
});

/** Plays on with every living player dreaming and collects the disguises. */
function dreamedPairs(deck: DeckPreset, rounds: number): Set<string> {
  const pairs = new Set<string>();
  for (let round = 0; round < rounds; round += 1) {
    let state = match(deck, `dream-${round}`);
    for (let step = 0; step < 40 && state.phase !== "MATCH_ENDED"; step += 1) {
      state = {
        ...state,
        players: Object.fromEntries(
          Object.entries(state.players).map(([playerId, player]) => [
            playerId,
            { ...player, hp: 40, calamities: { DREAM: true } }
          ])
        )
      };
      state = advanceCpuControllers(state, NOW, 1).state;
      for (const { hand } of Object.values(state.players)) {
        for (const { cardDefinitionId, dreamDisguiseCardDefinitionId } of hand) {
          if (dreamDisguiseCardDefinitionId !== null) {
            pairs.add(`${cardDefinitionId}>${dreamDisguiseCardDefinitionId}`);
          }
        }
      }
    }
  }
  return pairs;
}

test("T-071 a dream disguises custom cards without changing what is offered", () => {
  const pairs = [...dreamedPairs(MIXED_DECK, 25)].map(
    (pair) => pair.split(">") as [string, string]
  );
  const isCustom = (id: string): boolean => id.startsWith("custom-");
  assert.ok(pairs.some(([real, face]) => isCustom(real) && isCustom(face)));
  assert.ok(pairs.some(([real, face]) => isCustom(real) && !isCustom(face)));
  assert.ok(pairs.some(([real, face]) => !isCustom(real) && isCustom(face)));

  const deckIds = new Set(MIXED_DECK.cards.map((entry) => entry.cardDefinitionId));
  const others = [held("bronze-club"), held("custom-add"), held("sell")];
  const attackers = [
    weapon({ cardDefinitionId: "custom-ap", name: "無", attack: 20 }),
    ...(["FIRE", "WATER", "WOOD", "EARTH", "LIGHT", "DARK"] as const).map(
      (element) => weapon({
        cardDefinitionId: `custom-a${element.toLowerCase()}`,
        name: element,
        element
      })
    )
  ];
  for (const [real, face] of pairs) {
    assert.ok(deckIds.has(face), face);
    const seen = [
      { ...held(real, face), instanceId: "x" },
      { ...held(face), instanceId: "x" }
    ].map((card) => {
      const own = setup(MIXED_CARDS, {
        calamities: { DREAM: true },
        hand: [card, ...others]
      });
      const reactions = attackers.map((attacker) => {
        const attacked = setup(
          [
            ...MIXED_CARDS.filter(({ cardDefinitionId }) =>
              cardDefinitionId === real || cardDefinitionId === face
            ),
            attacker
          ],
          { hand: [held(attacker.cardDefinitionId)] },
          { calamities: { DREAM: true }, hand: [card] }
        );
        const { state } = declare(attacked, [`i-${attacker.cardDefinitionId}`]);
        return projectGameView(state, attacked.targetId).self;
      });
      return [projectGameView(own.state, own.actorId).self, ...reactions];
    });
    // The whole private view is that of a player really holding the face.
    assert.deepEqual(seen[0], seen[1], `${real} as ${face}`);
  }
});

test("T-071 the view lists the grantable custom cards for everybody", () => {
  const draft = goods({ cardDefinitionId: "custom-draft", name: "下書き" });
  const deck = customDeck(
    [draft, weapon(), armor()],
    [
      { cardDefinitionId: "custom-plate", weight: 1 },
      { cardDefinitionId: "custom-blade", weight: 99 }
    ]
  );
  const state = match(deck, "view");
  const views = ["player-1", "player-2", null].map((viewer) =>
    projectGameView(state, viewer)
  );
  for (const view of views) {
    assert.deepEqual(view.customCards, [weapon(), armor()]);
  }
  // Hands do not change it, and a spectator learns nothing about them.
  const emptied: MatchState = {
    ...state,
    players: Object.fromEntries(
      Object.entries(state.players).map(([id, player]) => [
        id,
        { ...player, hand: player.hand.map((card) => held(card.cardDefinitionId)).slice(0, 9) }
      ])
    )
  };
  assert.deepEqual(projectGameView(emptied, null), views[2]);
  assert.equal(views[2]?.self, null);
  const { customCards: _list, ...rest } = views[0]!;
  const opponentHand = state.players["player-2"]!.hand;
  for (const { instanceId } of opponentHand) {
    assert.equal(JSON.stringify(rest).includes(instanceId), false);
  }
  const granted = createMatch({
    matchId: "t071-events",
    seed: "events",
    deck,
    now: NOW,
    players: [
      { playerId: "player-1", displayName: "1" },
      { playerId: "player-2", displayName: "2" }
    ]
  }).events.filter(({ type }) => type === "CARD_GRANTED");
  assert.equal(granted.length, 18);
  assert.ok(granted.every((event) => projectDomainEvent(event, null) === null));

  // Changing a view cannot reach the match.
  views[0]!.customCards![0]!.name = "変更";
  assert.deepEqual(projectGameView(state, null).customCards, [weapon(), armor()]);

  for (const plain of [
    STANDARD_DECK_PRESET,
    customDeck([draft], [{ cardDefinitionId: "bronze-club", weight: 1 }])
  ]) {
    assert.equal("customCards" in projectGameView(match(plain, "none"), null), false);
  }
});

function submitOffers(state: MatchState): number {
  let submitted = 0;
  for (const playerId of Object.keys(state.players)) {
    for (const action of actionsOf(state, playerId)) {
      const commands: CommandBody<GameCommand>[] = [];
      switch (action.type) {
        case "DECLARE_ACTION":
          for (const targetPlayerId of action.targetPlayerIds) {
            for (const extra of [[], ...action.additiveCardInstanceIds.map((id) => [id])]) {
              commands.push({
                type: "DECLARE_ACTION",
                cardInstanceIds: [...action.cardInstanceIds, ...extra],
                targetPlayerId
              });
            }
          }
          break;
        case "DECLARE_REACTION":
          for (const ids of [
            [],
            ...action.defenseCardInstanceIds.map((id) => [id]),
            ...(action.maxDefenseCards === null
              ? [action.defenseCardInstanceIds]
              : [])
          ]) {
            commands.push({
              type: "DECLARE_REACTION",
              reactionId: action.reactionId,
              defenseCardInstanceIds: ids
            });
          }
          break;
        case "SELL_CARD":
          for (const productCardInstanceId of action.productCardInstanceIds) {
            for (const targetPlayerId of action.targetPlayerIds) {
              commands.push({
                type: "SELL_CARD",
                cardInstanceId: action.cardInstanceIds[0]!,
                productCardInstanceId,
                targetPlayerId
              });
            }
          }
          break;
        case "DISCARD":
        case "SACRIFICE":
          for (const cardInstanceId of action.cardInstanceIds) {
            commands.push({ type: action.type, cardInstanceIds: [cardInstanceId] });
          }
          break;
        case "PRAY":
          commands.push({ type: "PRAY" });
          break;
        default:
          break;
      }
      for (const command of commands) {
        send(state, playerId, command);
        submitted += 1;
      }
    }
  }
  return submitted;
}

test("T-071 the engine accepts every offered action", (context) => {
  let submitted = 0;
  for (let round = 0; round < 6; round += 1) {
    let state = match(MIXED_DECK, `offers-${round}`, 3);
    for (let step = 0; step < 60 && state.phase !== "MATCH_ENDED"; step += 1) {
      submitted += submitOffers(state);
      state = advanceCpuControllers(state, NOW, 1).state;
    }
  }
  assert.ok(submitted > 1_000);
  context.diagnostic(`offered actions submitted: ${submitted}`);
});

test("T-071 CPU-only matches with custom cards always finish", (context) => {
  const onlyCustom = customDeck(MIXED_CARDS);
  const withStandard = customDeck(MIXED_CARDS, [
    ...STANDARD_DECK_PRESET.cards,
    ...MIXED_CARDS.map(({ cardDefinitionId }) => ({ cardDefinitionId, weight: 10 }))
  ]);
  // Hardly anything gets through, so the end time has to decide these.
  const defensive = customDeck(
    [weapon({ attack: 1 }), armor({ defense: 30 }), goods({ hp: 20 })]
  );
  let matches = 0;
  let commands = 0;
  let longest = 0;
  const dealt = new Set<string>();
  for (const [name, deck] of Object.entries({
    onlyCustom, mixed: MIXED_DECK, withStandard, defensive
  })) {
    for (const playerCount of [2, 4]) {
      for (let round = 0; round < 20; round += 1) {
        const seed = `sweep-${name}-${playerCount}-${round}`;
        // A rejected CPU command makes this throw.
        const advanced = advanceCpuControllers(
          match(deck, seed, playerCount, deck === defensive ? 50 : null),
          NOW,
          20_000
        );
        assert.equal(advanced.state.phase, "MATCH_ENDED", seed);
        for (const event of advanced.events) {
          if (event.type === "CARD_GRANTED") dealt.add(event.card.cardDefinitionId);
        }
        matches += 1;
        commands += advanced.commands.length;
        longest = Math.max(longest, advanced.commands.length);
      }
    }
  }
  for (const { cardDefinitionId } of MIXED_CARDS) {
    assert.ok(dealt.has(cardDefinitionId), cardDefinitionId);
  }
  context.diagnostic(
    `${matches} matches, ${commands} commands, longest ${longest}`
  );
});

test("T-071 saved matches keep their custom cards", (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), "goodfield-t071-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const persistence = new FileMatchPersistence({ directory, clock: () => NOW });
  const created = createMatch({
    matchId: "t071-save",
    seed: "save",
    mode: "TRAINING",
    deck: MIXED_DECK,
    now: NOW,
    players: ["player-1", "player-2"].map((playerId) => ({
      playerId, displayName: playerId, controller: "CPU" as const
    }))
  });
  persistence.saveMatchCreated(created.state, created.events);
  const next = advanceCpuControllers(created.state, NOW, 5);
  const deck = structuredClone(created.state.deck) as CustomCardsDeckPreset;
  const changed = deck.customCards[0]!;
  assert.ok(changed.category !== "MIRACLE");
  changed.price += 1;
  assert.throws(
    () => persistence.saveTransition({ ...next.state, deck }, next.commands, next.events),
    /deck cannot change/u
  );
  persistence.saveTransition(next.state, next.commands, next.events);

  const restored = new GameCommandApi({
    clock: () => NOW,
    persistence: new FileMatchPersistence({ directory, clock: () => NOW })
  }).restoreMatch("t071-save");
  assert.deepEqual(restored, next.state);
  assert.deepEqual(
    advanceCpuControllers(restored!, NOW, 20_000).state,
    advanceCpuControllers(next.state, NOW, 20_000).state
  );
});

function services() {
  let counter = 0;
  const clock = (): string => NOW;
  const random = (size: number): Uint8Array => {
    counter += 1;
    return Uint8Array.from(
      { length: size },
      (_, index) => (counter * 31 + index) % 256
    );
  };
  const api = new GameCommandApi(clock);
  const sessions = new OnlineSessionStore({
    clock,
    random,
    secret: "session-secret-".padEnd(32, "s")
  });
  const rooms = new OnlineRoomService({
    matchService: new RuntimeMatchService({
      commandApi: api,
      realtimeHub: new RealtimeMatchHub({ clock }),
      clock,
      random
    }),
    sessions,
    clock,
    random,
    secret: "room-secret-".padEnd(32, "r")
  });
  return { api, sessions, rooms };
}

test("T-071 rooms show, restore and start a deck with custom cards", () => {
  const original = services();
  const draft = goods({ cardDefinitionId: "custom-draft", name: "下書き" });
  const deck = customDeck([weapon(), draft], [
    { cardDefinitionId: "custom-blade", weight: 1 }
  ]);
  const created = original.rooms.create({
    displayName: "Host",
    seatCount: 2,
    cpuCount: 1,
    deck: { kind: "CUSTOM", preset: deck }
  });
  const host = created.session.session;
  assert.equal("customCards" in created.room.deck, false);
  const details = original.rooms.deck(host);
  assert.deepEqual(details.cards, deck.cards);
  assert.deepEqual(details.customCards, [weapon()]);

  // Editing only a custom card makes it another deck.
  const edited = customDeck([weapon({ attack: 10 }), draft], deck.cards);
  const changed = original.rooms.setDeck(host, { kind: "CUSTOM", preset: edited });
  assert.notEqual(changed.deck.contentKey, created.room.deck.contentKey);

  const restored = services();
  restored.sessions.restoreState(original.sessions.exportState());
  restored.rooms.restoreState(
    JSON.parse(
      JSON.stringify(original.rooms.exportState())
    ) as OnlineRoomServiceSnapshot
  );
  assert.deepEqual(restored.rooms.deck(host), original.rooms.deck(host));
  restored.rooms.setReady(host, true);
  const started = restored.rooms.start(host);
  assert.deepEqual(restored.api.matchState(started.matchId)?.deck, edited);

  const official = original.rooms.create({
    displayName: "Host", seatCount: 2, cpuCount: 1
  });
  assert.equal(
    "customCards" in original.rooms.deck(official.session.session),
    false
  );
});

test("T-071 the client keeps custom cards when a deck is imported and edited", () => {
  const imported = importDeckText(exportDeckText(MIXED_DECK), "user-new");
  assert.ok(imported.ok);
  for (const draft of [
    editDeckDraft(imported.deck),
    newDeckDraft(imported.deck, [])
  ]) {
    const edited = deckFromDraft(draft, "user-new");
    assert.equal(validateDeckPreset(edited).ok, true);
    assert.deepEqual(edited.cards, imported.deck.cards);
    assert.equal(edited.schemaVersion, 2);
  }
  const bad = importDeckText(
    exportDeckText(customDeck([weapon(), armor({ defense: 31 })])),
    "user-new"
  );
  assert.deepEqual(bad, {
    ok: false,
    errors: [[
      "自作カードの2番目：防御は1～30の整数にしてください",
      "（止める・はね返すなどの部品がある防具は0も使えます）。"
    ].join("")]
  });
});

/** JSON with every character written as a \\u escape. */
function escapedJson(text: string): string {
  return `"${Array.from({ length: text.length }, (_, index) =>
    `\\u${text.charCodeAt(index).toString(16).padStart(4, "0")}`
  ).join("")}"`;
}

test("T-071 the largest valid deck fits the routes that accept one", async (context) => {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages")
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  const emoji = "\u{1F5E1}";
  const letters = "abcdefghijklmnopqrst";
  const largest = [...letters].map((letter, index) => weapon({
    cardDefinitionId: `custom-${letter.repeat(24)}`,
    name: `${emoji.repeat(11)}${String.fromCodePoint(0x1f600 + index)}`,
    price: 30,
    attack: 30,
    calamity: "HEAVEN_SICKNESS"
  }));
  const deck: CustomCardsDeckPreset = {
    ...customDeck(largest, [
      ...NORMAL_GRANT_POOL.map(({ key }) => ({ cardDefinitionId: key, weight: 100 })),
      ...largest.map(({ cardDefinitionId }) => ({ cardDefinitionId, weight: 100 }))
    ]),
    presetId: `user-${"a".repeat(35)}`,
    name: emoji.repeat(20),
    description: emoji.repeat(100),
    cardPoolVersion: emoji.repeat(64)
  };
  assert.equal(deck.cards.length, 257);
  assert.equal(validateDeckPreset(deck).ok, true);
  const escapeText = (json: string): string =>
    json.replace(/"[^"]*\p{Cs}[^"]*"|"[^"]*[^\u0000-\u007f][^"]*"/gu, (text) =>
      escapedJson(JSON.parse(text) as string)
    );
  const body = (request: object): string => escapeText(JSON.stringify(request));
  const selection = { kind: "CUSTOM", preset: deck };
  const displayName = emoji.repeat(20);
  const sizes: number[] = [];
  const post = async (
    route: string,
    text: string,
    headers: Record<string, string> = {}
  ): Promise<Response> => {
    sizes.push(Buffer.byteLength(text));
    return fetch(`${url}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, ...headers },
      body: text
    });
  };
  const created = await post("/api/matches", body({
    displayName, cpuCount: 8, mode: "TRAINING", endTimeThreshold: 150, deck: selection
  }));
  assert.equal(created.status, 201);
  const room = await post("/api/rooms", body({
    displayName,
    passphrase: emoji.repeat(40),
    seatCount: 9,
    cpuCount: 8,
    allowSpectators: false,
    endTimeThreshold: 150,
    deck: selection,
    requestId: "r".repeat(128)
  }));
  assert.equal(room.status, 201);
  const admission = await room.json() as {
    room: { roomId: string };
    csrfToken: string;
  };
  const credentials = {
    cookie: room.headers.get("set-cookie")?.split(";")[0] ?? "",
    "x-goodfield-csrf": admission.csrfToken
  };
  const deckRoute = `/api/rooms/${admission.room.roomId}/deck`;
  const changed = await post(deckRoute, body({ deck: selection }), credentials);
  assert.equal(changed.status, 200);
  for (const size of sizes) {
    assert.ok(size > MAX_COMMAND_BODY_BYTES && size <= MAX_DECK_BODY_BYTES, `${size}`);
  }
  context.diagnostic(`body bytes (match, room, deck): ${sizes.join(", ")}`);

  // Padding past the limit is refused there; other routes keep the old limit.
  const padded = (size: number): string => `{}${" ".repeat(size - 2)}`;
  for (const [route, limit, headers] of [
    ["/api/matches", MAX_DECK_BODY_BYTES, {}],
    ["/api/rooms", MAX_DECK_BODY_BYTES, {}],
    [deckRoute, MAX_DECK_BODY_BYTES, credentials],
    ["/api/rooms/join", MAX_COMMAND_BODY_BYTES, {}],
    [`/api/rooms/${admission.room.roomId}/ready`, MAX_COMMAND_BODY_BYTES, credentials]
  ] as [string, number, Record<string, string>][]) {
    assert.equal((await post(route, padded(limit + 1), headers)).status, 413, route);
    assert.notEqual((await post(route, padded(limit), headers)).status, 413, route);
  }

  // Storage and view sizes, for the record.
  const state = match(deck, "largest", 9);
  const directory = mkdtempSync(path.join(tmpdir(), "goodfield-t071-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const persistence = new FileMatchPersistence({ directory, clock: () => NOW });
  const standardState = match(STANDARD_DECK_PRESET, "largest", 9);
  const { events } = createMatch({
    matchId: state.matchId,
    seed: "largest",
    mode: "TRAINING",
    deck,
    now: NOW,
    players: Object.values(state.players)
  });
  persistence.saveMatchCreated(state, events);
  const view = projectGameView(state, "player-1");
  const viewCards = serializedByteLength(view.customCards);
  assert.ok(viewCards < 6_000, `${viewCards}`);
  assert.ok(exportDeckText(deck).length < MAX_DECK_IMPORT_SIZE);
  context.diagnostic(
    `deck ${serializedByteLength(state.deck)} (standard ${
      serializedByteLength(standardState.deck)
    }), state ${serializedByteLength(state)} (standard ${
      serializedByteLength(standardState)
    }), journal ${
      statSync(path.join(directory, readdirSync(directory)[0]!)).size
    }, view ${serializedByteLength(view)} of which custom cards ${viewCards}, export ${
      Buffer.byteLength(exportDeckText(deck))
    }`
  );
});
