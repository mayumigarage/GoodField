import assert from "node:assert/strict";
import test from "node:test";

import {
  checkCustomCardForm,
  customCardForm,
  renderCustomCardForm
} from "../packages/client/src/custom-card-editor.ts";
import { DECK_ISSUE_TEXT, sameCustomCards } from "../packages/client/src/deck-view.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import type { DomainEvent, MatchState } from "../packages/shared/src/model.ts";
import type {
  CardTextCatalog,
  EffectInstruction
} from "../packages/shared/src/card-types.ts";
import {
  CARD_DEFINITIONS_BY_ID,
  JA_CARD_TEXT
} from "../packages/shared/src/cards.ts";
import {
  checkCustomCards,
  CUSTOM_CARD_SPECIALS,
  CUSTOM_CARD_SPECIALS_BY_KIND,
  CUSTOM_MIRACLE_ANSWERS,
  CUSTOM_WEAPON_ANSWERS,
  customCardDefinition,
  customCardKind,
  customCardText,
  versionedCustomCards
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomArmor,
  CustomCard,
  CustomCardKind,
  CustomCardSpecial,
  CustomGoods,
  CustomMiracle,
  CustomWeapon
} from "../packages/shared/src/custom-card.ts";
import type { CustomEffect } from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";

const V3 = { effects: [], imageId: null };
const weapon: CustomWeapon = {
  cardDefinitionId: "custom-weapon",
  name: "自作の剣",
  category: "WEAPON",
  element: "PHYSICAL",
  price: 10,
  attack: 8,
  additive: false,
  hitRate: 100,
  calamity: null,
  ...V3
};
const armor: CustomArmor = {
  cardDefinitionId: "custom-armor",
  name: "自作の盾",
  category: "ARMOR",
  element: "PHYSICAL",
  price: 10,
  defense: 5,
  ...V3
};
const goods: CustomGoods = {
  cardDefinitionId: "custom-goods",
  name: "自作の小物",
  category: "GOODS",
  element: "PHYSICAL",
  price: 5,
  hp: 0,
  mp: 0,
  cure: "NONE",
  ...V3
};
const miracleBase = {
  category: "MIRACLE",
  element: "PHYSICAL",
  mpCost: 6,
  ...V3
} as const;
const attackMiracle: CustomMiracle = {
  ...miracleBase,
  cardDefinitionId: "custom-storm",
  name: "自作の嵐",
  form: "ATTACK",
  attack: 8,
  hitRate: 100,
  calamity: null
};
const effectMiracle = {
  ...miracleBase,
  cardDefinitionId: "custom-prayer",
  name: "自作の祈り",
  form: "EFFECT",
  effects: [{
    when: "USED",
    conditions: [],
    target: "SELF",
    actions: [{ kind: "GRANT_CARDS", count: 1 }]
  }]
};
const defenseMiracle: CustomMiracle = {
  ...miracleBase,
  cardDefinitionId: "custom-wall",
  name: "自作の壁",
  form: "DEFENSE",
  specials: ["BLOCK_WEAPON"]
};
const supportMiracle: CustomMiracle = {
  ...miracleBase,
  cardDefinitionId: "custom-aura",
  name: "自作の気",
  form: "SUPPORT",
  specials: ["DOUBLE_ATTACK"]
};

const heal = (when: CustomEffect["when"]): CustomEffect => ({
  when,
  conditions: [],
  target: "SELF",
  actions: [{
    kind: "CHANGE_RESOURCE",
    resource: "MONEY",
    direction: "GAIN",
    amount: { base: "FIXED", value: 7 }
  }]
});

const codes = (card: unknown): string[] =>
  checkCustomCards([card], 3).issues.map(({ code }) => code);

function accepted(card: unknown): CustomCard {
  const checked = checkCustomCards([card], 3);
  assert.deepEqual(checked.issues, [], JSON.stringify(card));
  return checked.cards[0]!;
}

/** A valid card of each kind that can hold this special. */
function cardWith(kind: CustomCardKind, special: CustomCardSpecial): unknown {
  const specials = [special];
  switch (kind) {
    case "WEAPON":
      return special === "SET_ELEMENT"
        ? { ...weapon, element: "FIRE", additive: true, specials }
        : { ...weapon, specials };
    case "ARMOR":
      return special === "REFLECT_ANYTHING"
        ? { ...armor, defense: 0, specials }
        : { ...armor, specials };
    case "GOODS":
      return { ...goods, specials };
    case "ATTACK_MIRACLE":
      return { ...attackMiracle, specials };
    case "EFFECT_MIRACLE":
      return { ...effectMiracle, specials };
    case "DEFENSE_MIRACLE":
      return { ...defenseMiracle, specials };
    case "SUPPORT_MIRACLE":
      return { ...supportMiracle, specials };
  }
}

const KINDS = Object.keys(CUSTOM_CARD_SPECIALS_BY_KIND) as CustomCardKind[];

test("T-096 every special is accepted by its kinds and by no other", () => {
  for (const kind of KINDS) {
    for (const special of CUSTOM_CARD_SPECIALS) {
      const card = cardWith(kind, special);
      if (CUSTOM_CARD_SPECIALS_BY_KIND[kind].includes(special)) {
        const copy = accepted(card);
        assert.deepEqual(copy, card);
        assert.equal(customCardKind(copy), kind);
        assert.doesNotMatch(customCardText(copy).effect, /undefined/u);
      } else {
        assert.ok(
          codes(card).includes("CUSTOM_SPECIAL_CATEGORY"),
          `${kind} ${special}`
        );
      }
    }
  }
});

/** The standard card with each special, and a custom card made like it. */
const COUNTERPARTS: [string, unknown][] = [
  ["saw-boom-boom", { ...weapon, attack: 3, specials: ["ATTACK_TWICE"] }],
  ["ghost-sword", { ...weapon, attack: 7, specials: ["ABSORB_HP"] }],
  ["vine-shoot", {
    ...weapon, element: "WOOD", attack: 3, hitRate: 75, specials: ["ABSORB_HP"]
  }],
  ["absorption", {
    ...attackMiracle, element: "LIGHT", mpCost: 10, attack: 10,
    specials: ["ABSORB_HP"]
  }],
  ["evil-broadsword", {
    ...weapon, attack: 14, specials: ["DEAL_SAME_DAMAGE"]
  }],
  ["spiritual-staff", { ...weapon, attack: 12, specials: ["CUT_COST"] }],
  ["spiritual-socks", { ...armor, defense: 6, specials: ["CUT_COST"] }],
  ["spiritual-doll", { ...goods, specials: ["CUT_COST"] }],
  ["string-of-fate", { ...goods, specials: ["CALL_PHENOMENON"] }],
  ["bouncing-sword", { ...weapon, attack: 5, specials: ["BOUNCE_WEAPON"] }],
  ["reflection-sword", { ...weapon, attack: 10, specials: ["REFLECT_WEAPON"] }],
  ["moonlight-axe", { ...weapon, attack: 10, specials: ["REFLECT_MIRACLE"] }],
  ["angel-knife", { ...weapon, attack: 11, specials: ["BLOCK_MIRACLE"] }],
  ["sky-harpoon", {
    ...weapon, attack: 9, additive: true, specials: ["BOUNCE_MIRACLE"]
  }],
  ["sky-boots", { ...armor, defense: 1, specials: ["BOUNCE_MIRACLE"] }],
  ["moonlight-helm", { ...armor, defense: 8, specials: ["REFLECT_MIRACLE"] }],
  ["angel-shield", { ...armor, defense: 13, specials: ["BLOCK_MIRACLE"] }],
  ["rainbow-curtain", {
    ...armor, defense: 0, specials: ["FILTER_ATTACK_ELEMENT"]
  }],
  ["super-mirror", { ...armor, defense: 0, specials: ["REFLECT_ANYTHING"] }],
  ["wall", { ...defenseMiracle, specials: ["BLOCK_WEAPON"] }],
  ["turbulence", {
    ...defenseMiracle, mpCost: 5, specials: ["BOUNCE_MIRACLE"]
  }],
  ["aura", { ...supportMiracle, specials: ["DOUBLE_ATTACK"] }],
  ["mirage", {
    ...supportMiracle, mpCost: 5, specials: ["ATTACK_EVERY_ENEMY"]
  }]
];

test("T-096 specials become the instructions and texts of standard cards", () => {
  const texts: CardTextCatalog = JA_CARD_TEXT;
  const seen = new Set<string>();
  const compared = (id: string, value: unknown): EffectInstruction[] => {
    const standard = CARD_DEFINITIONS_BY_ID.get(id)!;
    const card = accepted(value);
    const definition = customCardDefinition(card);
    for (const special of card.specials ?? []) seen.add(special);
    assert.equal(definition.category, standard.category, id);
    assert.equal(definition.element, standard.element, id);
    if (card.category === "MIRACLE") {
      assert.equal(definition.mpCost, standard.mpCost, id);
    }
    const expected = texts[standard.nameTextKey.replace(/\.name$/u, "")]!;
    if (id === "evil-broadsword") {
      assert.equal(expected.effect, "攻14 / 使用者に同じダメージ");
      assert.equal(
        customCardText(card).effect,
        "攻14 / 使用者に攻撃力と同じダメージ"
      );
    } else if (id !== "dreaming-hat") {
      assert.equal(customCardText(card).effect, expected.effect, id);
    }
    return definition.instructions;
  };
  for (const [id, card] of COUNTERPARTS) {
    assert.deepEqual(
      compared(id, card),
      CARD_DEFINITIONS_BY_ID.get(id)!.instructions,
      id
    );
  }
  for (const [id, element, attack] of [
    ["FIRE", "火属性", 2],
    ["WATER", "水属性", 5]
  ] as const) {
    const standard = [...CARD_DEFINITIONS_BY_ID.values()].find(
      ({ instructions }) => instructions.some((instruction) =>
        instruction.kind === "SET_ELEMENT" && instruction.element === id
      )
    )!;
    const card = {
      ...weapon, element: id, attack, additive: true, specials: ["SET_ELEMENT"]
    };
    assert.deepEqual(
      compared(standard.cardDefinitionId, card),
      standard.instructions
    );
    assert.match(customCardText(accepted(card)).effect, new RegExp(element, "u"));
  }
  // The standard card also gives a dream, which its text joins to the redraw.
  const hat = CARD_DEFINITIONS_BY_ID.get("dreaming-hat")!;
  assert.deepEqual(
    compared("dreaming-hat", {
      ...armor, element: "WOOD", defense: 14, specials: ["REDRAW_HAND"]
    }),
    hat.instructions.filter(({ kind }) => kind !== "ADD_CALAMITY")
  );
  for (const special of CUSTOM_CARD_SPECIALS) {
    assert.ok(seen.has(special), special);
  }
});

test("T-096 texts follow the basic performance and precede the effects", () => {
  const card = accepted({
    ...weapon,
    calamity: "FOG",
    specials: ["DEAL_SAME_DAMAGE", "ATTACK_TWICE", "ABSORB_HP"],
    effects: [heal("DAMAGE_DEALT")]
  });
  assert.deepEqual(card.specials, [
    "ATTACK_TWICE", "ABSORB_HP", "DEAL_SAME_DAMAGE"
  ]);
  assert.equal(
    customCardText(card).effect,
    "攻8 / ダメージで霧 / 二回攻撃する / HPを吸収する / " +
      "使用者に攻撃力と同じダメージ / ダメージを与えたとき、自分の¥+7"
  );
  assert.equal(
    customCardText(accepted({
      ...armor,
      defense: 0,
      specials: ["REDRAW_HAND", "BLOCK_WEAPON", "FILTER_ATTACK_ELEMENT"]
    })).effect,
    "攻撃の属性を / こし取る / 無属性武器を止める / 使用者に神器一新"
  );
  assert.equal(
    customCardText(accepted({
      ...weapon, element: "EARTH", additive: true, specials: ["SET_ELEMENT"]
    })).effect,
    "+攻8 / 土属性に染める"
  );
});

test("T-096 the shape and the count of specials are checked", () => {
  for (const specials of [null, {}, "CUT_COST", 1]) {
    assert.deepEqual(codes({ ...weapon, specials }), [
      "CUSTOM_SPECIALS_NOT_ARRAY"
    ]);
  }
  assert.deepEqual(
    codes({
      ...weapon,
      specials: ["ATTACK_TWICE", "DOUBLE_ATTACK", "ABSORB_HP", "CUT_COST"]
    }),
    ["CUSTOM_SPECIAL_COUNT"]
  );
  for (const special of ["REVIVE", "CONSUME_ALL_MP", null, "toString", {}]) {
    assert.deepEqual(codes({ ...weapon, specials: [special] }), [
      "CUSTOM_SPECIAL_UNKNOWN"
    ]);
  }
  assert.deepEqual(
    codes({ ...weapon, specials: ["CUT_COST", "CUT_COST"] }),
    ["CUSTOM_SPECIAL_DUPLICATED"]
  );
  assert.deepEqual(
    checkCustomCards([{ ...weapon, specials: ["CUT_COST"] }], 2)
      .issues.map(({ code }) => code),
    ["CUSTOM_UNKNOWN_FIELDS"]
  );
  const inherited = Object.assign(
    Object.create({ specials: ["CUT_COST"] }) as object,
    weapon
  );
  assert.equal(accepted(inherited).specials, undefined);
});

test("T-096 combinations that would not work are refused", () => {
  const refused: [unknown, string[]][] = [
    ...[CUSTOM_WEAPON_ANSWERS, CUSTOM_MIRACLE_ANSWERS].flatMap(
      ([block, reflect, bounce]): [unknown, string[]][] =>
        [[block, reflect], [reflect, bounce], [block, bounce]].flatMap(
          (specials): [unknown, string[]][] =>
            [weapon, armor, defenseMiracle].map((card) => [
              { ...card, specials }, ["CUSTOM_SPECIAL_CONFLICT"]
            ])
        )
    ),
    [
      { ...defenseMiracle, specials: ["REFLECT_ANYTHING", "BLOCK_WEAPON"] },
      ["CUSTOM_SPECIAL_CONFLICT"]
    ],
    [
      {
        ...armor,
        defense: 0,
        specials: ["REFLECT_ANYTHING", "BOUNCE_MIRACLE"]
      },
      ["CUSTOM_SPECIAL_CONFLICT"]
    ],
    ...[25, 50, 75].flatMap((hitRate): [unknown, string[]][] =>
      [weapon, attackMiracle].map((card) => [
        { ...card, hitRate, specials: ["ATTACK_EVERY_ENEMY"] },
        ["CUSTOM_SPECIAL_HIT_RATE"]
      ])
    ),
    [
      { ...weapon, hitRate: 60, specials: ["ATTACK_EVERY_ENEMY"] },
      ["CUSTOM_HIT_RATE"]
    ],
    [
      { ...weapon, element: "FIRE", specials: ["SET_ELEMENT"] },
      ["CUSTOM_SPECIAL_ELEMENT"]
    ],
    ...["PHYSICAL", "LIGHT", "DARK"].map((element): [unknown, string[]] => [
      { ...weapon, element, additive: true, specials: ["SET_ELEMENT"] },
      ["CUSTOM_SPECIAL_ELEMENT"]
    ]),
    [
      { ...armor, specials: ["REFLECT_ANYTHING"] },
      ["CUSTOM_SPECIAL_REFLECT_ANYTHING"]
    ],
    [
      {
        ...armor,
        defense: 0,
        specials: ["REFLECT_ANYTHING", "FILTER_ATTACK_ELEMENT"],
        effects: [heal("DEFENDED")]
      },
      ["CUSTOM_SPECIAL_REFLECT_ANYTHING"]
    ],
    [{ ...armor, defense: 0 }, ["CUSTOM_DEFENSE"]],
    [{ ...armor, defense: 0, specials: ["CUT_COST"] }, ["CUSTOM_DEFENSE"]],
    [{ ...armor, defense: 0, specials: ["REDRAW_HAND"] }, ["CUSTOM_DEFENSE"]],
    [
      {
        ...armor,
        defense: 0,
        specials: ["BLOCK_MIRACLE"],
        effects: [heal("DEFENDED")]
      },
      ["CUSTOM_SPECIAL_NO_DEFENSE_EFFECTS"]
    ],
    [
      { ...armor, specials: ["CUT_COST", "REDRAW_HAND"] },
      ["CUSTOM_SPECIAL_COST_REDRAW"]
    ],
    ...["CUT_COST", "CALL_PHENOMENON"].flatMap(
      (special): [unknown, string[]][] => [
        { hp: 5 },
        { mp: 5 },
        { cure: "MILD" },
        { effects: [heal("USED")] },
        { specials: ["CUT_COST", "CALL_PHENOMENON"] }
      ].map((fields) => [
        { ...goods, specials: [special], ...fields },
        ["CUSTOM_SPECIAL_ALONE"]
      ])
    ),
    [goods, ["CUSTOM_NO_EFFECT"]],
    ...[defenseMiracle, supportMiracle].flatMap(
      (card): [unknown, string[]][] => {
        const without: Record<string, unknown> = { ...card };
        delete without.specials;
        return [
          [without, ["CUSTOM_SPECIAL_REQUIRED"]],
          [{ ...card, specials: [] }, ["CUSTOM_SPECIAL_REQUIRED"]],
          [{ ...card, element: "FIRE" }, ["CUSTOM_ELEMENT"]],
          [{ ...card, mpCost: 1 }, ["CUSTOM_MP_COST"]],
          [{ ...card, attack: 5 }, ["CUSTOM_UNKNOWN_FIELDS"]],
          [{ ...card, effects: [heal("USED")] }, ["CUSTOM_EFFECT_WHEN_CATEGORY"]]
        ];
      }
    ),
    [
      { ...defenseMiracle, effects: [heal("DEFENDED")] },
      ["CUSTOM_EFFECT_WHEN_CATEGORY"]
    ],
    [
      { ...supportMiracle, specials: ["ABSORB_HP"] },
      ["CUSTOM_SPECIAL_CATEGORY"]
    ]
  ];
  for (const [card, expected] of refused) {
    assert.deepEqual(codes(card), expected, JSON.stringify(card));
    for (const code of expected) {
      assert.ok(DECK_ISSUE_TEXT[code as keyof typeof DECK_ISSUE_TEXT]);
    }
  }
  for (const card of [
    { ...weapon, specials: ["BLOCK_WEAPON", "REFLECT_MIRACLE", "CUT_COST"] },
    { ...defenseMiracle, specials: ["REFLECT_WEAPON", "BOUNCE_MIRACLE"] },
    {
      ...supportMiracle,
      specials: ["DOUBLE_ATTACK", "ATTACK_EVERY_ENEMY"],
      effects: [heal("DAMAGE_DEALT"), heal("ATTACK_FINISHED")]
    },
    { ...armor, specials: ["BLOCK_WEAPON"], effects: [heal("DEFENDED")] },
    {
      ...armor,
      defense: 0,
      specials: ["FILTER_ATTACK_ELEMENT"],
      effects: [heal("DAMAGE_TAKEN")]
    },
    {
      ...armor,
      defense: 0,
      specials: ["FILTER_ATTACK_ELEMENT", "REFLECT_ANYTHING", "REDRAW_HAND"]
    }
  ]) accepted(card);
});

function deckOf(...customCards: CustomCard[]) {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t096",
    ...versionedCustomCards(customCards)
  });
  if (!checked.ok) assert.fail(checked.errors.join("\n"));
  return checked.preset;
}

test("T-096 cards without specials keep their exact serialization", () => {
  const plain: Partial<CustomWeapon> = { ...weapon };
  delete plain.effects;
  delete plain.imageId;
  const serialized = JSON.stringify(plain);
  for (const card of [weapon, { ...weapon, specials: [] }]) {
    const second = versionedCustomCards([card]);
    assert.equal(second.schemaVersion, 2);
    assert.equal(JSON.stringify(second.customCards[0]), serialized);
    const third = versionedCustomCards([card], 3);
    assert.equal(JSON.stringify(third.customCards[0]), JSON.stringify(weapon));
    assert.equal(JSON.stringify(accepted(card)), JSON.stringify(weapon));
  }
  assert.ok(sameCustomCards([weapon], [{ ...weapon, specials: [] }]));

  const special: CustomWeapon = { ...weapon, specials: ["CUT_COST"] };
  delete special.effects;
  delete special.imageId;
  const deck = deckOf(special);
  assert.equal(deck.schemaVersion, 3);
  assert.equal(sameCustomCards([weapon], [special]), false);
  // A stored deck is read back unchanged, and the order given is not kept.
  const order = (specials: CustomCardSpecial[]): string =>
    JSON.stringify(deckOf({ ...weapon, specials }));
  assert.equal(
    order(["ABSORB_HP", "ATTACK_TWICE"]),
    order(["ATTACK_TWICE", "ABSORB_HP"])
  );
  assert.deepEqual(validateDeckPreset(deck), { ok: true, preset: deck });
});

test("T-096 the editor keeps the specials of a loaded card", () => {
  const cards = KINDS.flatMap((kind) =>
    CUSTOM_CARD_SPECIALS_BY_KIND[kind].map((special) =>
      accepted(cardWith(kind, special))
    )
  );
  for (const card of cards) {
    const form = customCardForm(card, 3);
    const { result } = checkCustomCardForm(form, []);
    assert.deepEqual(result, { card, weight: 3 });
    const html = renderCustomCardForm(form, false);
    assert.match(html, new RegExp(`value="${form.kind}" selected`, "u"));
    if (card.category === "WEAPON") {
      assert.doesNotMatch(html, /DEFENSE_MIRACLE|SUPPORT_MIRACLE/u);
    }
  }
  assert.match(
    renderCustomCardForm(customCardForm(defenseMiracle, 1), false),
    /この種類のカードには効果を付けられません/u
  );
});

const NOW = "2026-07-24T00:00:00.000Z";
type Table = { state: MatchState; events: DomainEvent[] };

/** Three players at 40 HP and 30 MP; `me` is about to act. */
function table(
  customCards: CustomCard[],
  hands: Record<"me" | "foe", string[]>,
  learned: string[] = []
): Table {
  const players = ["me", "foe", "other"].map((playerId, seat) => ({
    playerId,
    displayName: playerId,
    seat,
    controller: "HUMAN" as const
  }));
  const { state } = createMatch({
    matchId: "t096",
    seed: "t096",
    mode: "TRAINING",
    endTimeThreshold: null,
    now: NOW,
    players,
    deck: deckOf(...customCards)
  });
  const next = structuredClone(state);
  for (const { playerId } of players) {
    Object.assign(next.players[playerId]!, {
      hp: 40,
      mp: 30,
      money: 20,
      calamities: {},
      guardian: null,
      hand: (hands[playerId as "me"] ?? []).map((cardDefinitionId, index) => ({
        instanceId: `${playerId}-${index}`,
        cardDefinitionId,
        dreamDisguiseCardDefinitionId: null
      })),
      learnedMiracles: playerId === "foe"
        ? learned.map((cardDefinitionId) => ({
            learnedMiracleId: `learned-${cardDefinitionId}`,
            cardDefinitionId
          }))
        : []
    });
  }
  return {
    state: {
      ...next,
      turnOrder: ["me", "foe", "other"],
      turnCursor: 0,
      activePlayerId: "me"
    },
    events: []
  };
}

function send(at: Table, command: Record<string, unknown>): string | null {
  const result = handleCommand(at.state, {
    matchId: at.state.matchId,
    commandId: `t096-${at.state.revision}`,
    expectedRevision: at.state.revision,
    occurredAt: NOW,
    ...command
  } as Parameters<typeof handleCommand>[1]);
  if (!result.ok) return JSON.stringify(result);
  at.state = result.state;
  at.events.push(...result.events);
  return null;
}

function attack(at: Table, cardCount: number): void {
  assert.equal(
    send(at, {
      type: "DECLARE_ACTION",
      actorId: "me",
      cardInstanceIds: Array.from({ length: cardCount }, (_, i) => `me-${i}`),
      learnedMiracleIds: [],
      targetPlayerId: "foe"
    }),
    null
  );
}

function answer(at: Table, cards: string[] = [], miracles: string[] = []): void {
  const pending = at.state.pendingAction;
  assert.ok(pending?.kind === "ATTACK");
  assert.equal(
    send(at, {
      type: "DECLARE_REACTION",
      actorId: pending.attack.targetPlayerId,
      reactionId: pending.attack.reactionId,
      defenseCardInstanceIds: cards,
      defenseLearnedMiracleIds: miracles
    }),
    null
  );
}

const typesOf = (at: Table): string[] => at.events.map(({ type }) => type);
const createdAttacks = (at: Table) =>
  at.events.flatMap((event) =>
    event.type === "ATTACK_CREATED" ? [event.attack] : []
  );

test("T-096 a filter works before the part that stops weapons", () => {
  const shield = accepted({
    ...armor,
    defense: 0,
    specials: ["FILTER_ATTACK_ELEMENT", "BLOCK_WEAPON"],
    effects: [heal("FULLY_BLOCKED")]
  });
  const fire = accepted({ ...weapon, element: "FIRE" });
  const at = table([shield, fire], {
    me: [fire.cardDefinitionId],
    foe: [shield.cardDefinitionId]
  });
  attack(at, 1);
  answer(at, ["foe-0"]);
  assert.ok(typesOf(at).includes("ATTACK_ELEMENT_FILTERED"));
  assert.ok(typesOf(at).includes("ATTACK_STOPPED"));
  assert.equal(at.state.players.foe!.hp, 40);
  assert.equal(at.state.players.foe!.money, 27);
});

test("T-096 a support miracle joins an attack and makes it physical", () => {
  const support = accepted({
    ...supportMiracle,
    specials: ["DOUBLE_ATTACK", "ATTACK_EVERY_ENEMY"],
    effects: [heal("ATTACK_FINISHED")]
  });
  const fire = accepted({
    ...weapon,
    element: "FIRE",
    specials: ["ATTACK_TWICE", "ABSORB_HP", "DEAL_SAME_DAMAGE"]
  });
  const at = table([support, fire], {
    me: [fire.cardDefinitionId, support.cardDefinitionId],
    foe: []
  });
  at.state.players.me!.hp = 10;
  attack(at, 2);
  const first = createdAttacks(at)[0]!;
  assert.deepEqual(
    [first.element, first.power, first.totalAttacks, first.totalTargets],
    ["PHYSICAL", 16, 2, 2]
  );
  for (let count = 0; count < 4; count += 1) answer(at);
  assert.equal(createdAttacks(at).length, 4);
  assert.equal(at.state.players.foe!.hp, 8);
  assert.equal(at.state.players.other!.hp, 8);
  // Healed first and then hurt by the same 16, so 10 HP is enough.
  assert.equal(at.state.players.me!.hp, 10);
  assert.equal(at.state.players.me!.mp, 24);
  assert.equal(at.state.players.me!.money, 27);
  // Alone it is no action.
  const alone = table([support], { me: [support.cardDefinitionId], foe: [] });
  assert.match(
    send(alone, {
      type: "DECLARE_ACTION",
      actorId: "me",
      cardInstanceIds: ["me-0"],
      learnedMiracleIds: [],
      targetPlayerId: "foe"
    }) ?? "",
    /INVALID_CARD_SELECTION/u
  );
});

test("T-096 a dyed attack keeps its element beside other cards", () => {
  const wand = accepted({
    ...weapon, element: "WOOD", additive: true, specials: ["SET_ELEMENT"]
  });
  const at = table([wand, supportMiracle], {
    me: ["bronze-club", wand.cardDefinitionId, "custom-aura"],
    foe: []
  });
  attack(at, 3);
  assert.equal(createdAttacks(at)[0]!.element, "WOOD");
});

test("T-096 a defense miracle answers from the hand and when learned", () => {
  const wall = accepted({
    ...defenseMiracle,
    specials: ["BLOCK_WEAPON", "REFLECT_MIRACLE"]
  });
  for (const learned of [false, true]) {
    for (const [attacker, event] of [
      [weapon, "ATTACK_STOPPED"],
      [attackMiracle, "ATTACK_REDIRECTED"]
    ] as const) {
      const at = table(
        [wall, attacker],
        {
          me: [attacker.cardDefinitionId],
          foe: learned ? [] : [wall.cardDefinitionId]
        },
        learned ? [wall.cardDefinitionId] : []
      );
      attack(at, 1);
      answer(
        at,
        learned ? [] : ["foe-0"],
        learned ? [`learned-${wall.cardDefinitionId}`] : []
      );
      assert.ok(typesOf(at).includes(event));
      assert.equal(at.state.players.foe!.mp, 24);
      assert.equal(at.state.players.foe!.learnedMiracles.length, 1);
    }
  }
});
