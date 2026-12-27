import assert from "node:assert/strict";
import test from "node:test";

import { CARD_POOL_VERSION } from "../packages/shared/src/cards.ts";
import {
  checkCustomCards,
  customCardDefinition,
  customCardText
} from "../packages/shared/src/custom-card.ts";
import type {
  AnyCustomCard,
  CustomCard,
  CustomCardKind,
  CustomMiracle
} from "../packages/shared/src/custom-card.ts";
import {
  checkCustomEffects,
  CUSTOM_EFFECT_ACTION_KINDS,
  CUSTOM_EFFECT_AMOUNT_BASES,
  CUSTOM_EFFECT_CALAMITIES,
  CUSTOM_EFFECT_CHANCES,
  CUSTOM_EFFECT_COMPARES,
  CUSTOM_EFFECT_CONDITION_CALAMITIES,
  CUSTOM_EFFECT_CONDITION_KINDS,
  CUSTOM_EFFECT_DIRECTIONS,
  CUSTOM_EFFECT_PERCENTS,
  CUSTOM_EFFECT_RESOURCES,
  CUSTOM_EFFECT_SCOPES,
  CUSTOM_EFFECT_TARGETS,
  CUSTOM_EFFECT_WHENS,
  CUSTOM_EFFECT_WHENS_BY_CATEGORY,
  CUSTOM_EFFECT_WHOS,
  customEffectText
} from "../packages/shared/src/custom-effect.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectCondition,
  CustomEffectWhen
} from "../packages/shared/src/custom-effect.ts";
import {
  customCardsOf,
  deckPresetIssues,
  grantableCustomCards,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";

const gain: CustomEffectAction = {
  kind: "CHANGE_RESOURCE",
  resource: "HP",
  direction: "GAIN",
  amount: { base: "FIXED", value: 10 }
};

function effect(overrides: Partial<CustomEffect> = {}): CustomEffect {
  return {
    when: "USED",
    conditions: [],
    target: "SELF",
    actions: [gain],
    ...overrides
  };
}

function categoryOf(when: CustomEffectWhen): CustomCardKind {
  return when === "USED"
    ? "GOODS"
    : when === "DAMAGE_DEALT" || when === "ATTACK_FINISHED"
      ? "WEAPON"
      : "ARMOR";
}

/** The issue codes of one untrusted effect on the card its moment needs. */
function codes(
  value: unknown,
  category: CustomCardKind = "GOODS"
): string[] {
  return checkCustomEffects([value], category).issues.map(({ code }) => code);
}

function accepts(value: CustomEffect): void {
  const checked = checkCustomEffects([value], categoryOf(value.when));
  assert.deepEqual(checked.issues, []);
  assert.deepEqual(checked.effects, [value]);
  const text = customEffectText(value);
  assert.doesNotMatch(text, /undefined|NaN|null|\[object/u);
  assert.ok(text.length > 0);
}

const conditionCodes = (
  conditions: unknown[],
  overrides: Record<string, unknown> = {}
): string[] => codes({ ...effect(), conditions, ...overrides });

const actionCodes = (
  action: unknown,
  overrides: Record<string, unknown> = {},
  category: CustomCardKind = "GOODS"
): string[] =>
  codes({ ...effect(), actions: [action], ...overrides }, category);

test("T-080 every moment and target is accepted where it applies", () => {
  for (const when of CUSTOM_EFFECT_WHENS) {
    for (const target of CUSTOM_EFFECT_TARGETS) {
      const value = effect({ when, target });
      if (when === "ATTACK_FINISHED" && target === "OPPONENT") {
        assert.deepEqual(codes(value, "WEAPON"), [
          "CUSTOM_EFFECT_NO_OPPONENT_TARGET"
        ]);
      } else {
        accepts(value);
      }
    }
    for (const category of [
      "WEAPON", "ARMOR", "GOODS", "ATTACK_MIRACLE", "EFFECT_MIRACLE",
      "DEFENSE_MIRACLE", "SUPPORT_MIRACLE"
    ] as const) {
      const allowed = (
        CUSTOM_EFFECT_WHENS_BY_CATEGORY[category] as readonly string[]
      ).includes(when);
      assert.deepEqual(
        codes(effect({ when }), category),
        allowed ? [] : ["CUSTOM_EFFECT_WHEN_CATEGORY"]
      );
    }
  }
});

test("T-080 every condition is accepted", () => {
  const conditions: CustomEffectCondition[] = [];
  for (const who of CUSTOM_EFFECT_WHOS) {
    for (const resource of CUSTOM_EFFECT_RESOURCES) {
      for (const compare of CUSTOM_EFFECT_COMPARES) {
        for (const value of [0, 99]) {
          conditions.push({
            kind: "RESOURCE", who, resource, compare, value
          });
        }
      }
    }
    for (const calamity of CUSTOM_EFFECT_CONDITION_CALAMITIES) {
      for (const has of [true, false]) {
        conditions.push({ kind: "CALAMITY", who, calamity, has });
      }
    }
  }
  for (const compare of CUSTOM_EFFECT_COMPARES) {
    conditions.push(
      { kind: "HAND_COUNT", compare, value: 0 },
      { kind: "HAND_COUNT", compare, value: 18 }
    );
  }
  conditions.push(
    { kind: "SURVIVORS", value: 2 },
    { kind: "SURVIVORS", value: 8 },
    { kind: "GF_COUNT", value: 1 },
    { kind: "GF_COUNT", value: 200 },
    { kind: "END_TIME", active: true },
    { kind: "END_TIME", active: false },
    ...CUSTOM_EFFECT_CHANCES.map(
      (percent): CustomEffectCondition => ({ kind: "CHANCE", percent })
    )
  );
  assert.deepEqual(
    new Set(conditions.map(({ kind }) => kind)),
    new Set(CUSTOM_EFFECT_CONDITION_KINDS)
  );
  for (const condition of conditions) {
    accepts(effect({ conditions: [condition] }));
  }
});

test("T-080 every action and amount is accepted", () => {
  const actions: CustomEffectAction[] = [];
  for (const resource of CUSTOM_EFFECT_RESOURCES) {
    for (const value of [1, 30]) {
      const amount = { base: "FIXED" as const, value };
      for (const direction of CUSTOM_EFFECT_DIRECTIONS) {
        actions.push({
          kind: "CHANGE_RESOURCE", resource, direction, amount
        });
      }
      actions.push({ kind: "STEAL_RESOURCE", resource, amount });
    }
    for (const direction of CUSTOM_EFFECT_DIRECTIONS) {
      actions.push(
        { kind: "ADD_LASTING", resource, direction, value: 1, turns: 1 },
        { kind: "ADD_LASTING", resource, direction, value: 10, turns: 5 }
      );
    }
  }
  for (const calamity of CUSTOM_EFFECT_CALAMITIES) {
    actions.push({ kind: "ADD_CALAMITY", calamity });
  }
  for (const scope of CUSTOM_EFFECT_SCOPES) {
    actions.push({ kind: "REMOVE_CALAMITIES", scope });
  }
  for (const [kind, max] of [
    ["DISCARD_CARDS", 3],
    ["STEAL_CARDS", 2],
    ["GRANT_CARDS", 3],
    ["FORGET_MIRACLES", 2]
  ] as const) {
    actions.push({ kind, count: 1 }, { kind, count: max });
  }
  actions.push({ kind: "ASSIGN_GUARDIAN" }, { kind: "DISMISS_GUARDIAN" });
  assert.deepEqual(
    new Set(actions.map(({ kind }) => kind)),
    new Set(CUSTOM_EFFECT_ACTION_KINDS)
  );
  for (const action of actions) {
    accepts(effect({ target: "OPPONENT", actions: [action] }));
  }
  for (const base of CUSTOM_EFFECT_AMOUNT_BASES) {
    if (base === "FIXED") continue;
    for (const percent of CUSTOM_EFFECT_PERCENTS) {
      for (const when of CUSTOM_EFFECT_WHENS) {
        const value = effect({
          when,
          actions: [{
            kind: "CHANGE_RESOURCE",
            resource: "MP",
            direction: "LOSE",
            amount: { base, percent }
          }]
        });
        if (
          base !== "DAMAGE" ||
          when === "DAMAGE_DEALT" ||
          when === "DAMAGE_TAKEN"
        ) {
          accepts(value);
        } else {
          assert.deepEqual(codes(value, categoryOf(when)), [
            "CUSTOM_AMOUNT_NO_DAMAGE"
          ]);
        }
      }
    }
  }
});

test("T-080 values outside the ranges are refused", () => {
  const resource = (value: unknown): unknown => ({
    kind: "RESOURCE", who: "SELF", resource: "HP", compare: "AT_MOST", value
  });
  for (const value of [-1, -0, 100, 1.5, "1", null]) {
    assert.deepEqual(conditionCodes([resource(value)]), [
      "CUSTOM_CONDITION_VALUE"
    ]);
  }
  for (const [kind, values] of [
    ["SURVIVORS", [1, 9]],
    ["GF_COUNT", [0, 201]]
  ] as const) {
    for (const value of values) {
      assert.deepEqual(conditionCodes([{ kind, value }]), [
        "CUSTOM_CONDITION_VALUE"
      ]);
    }
  }
  for (const value of [-1, 19]) {
    assert.deepEqual(
      conditionCodes([{ kind: "HAND_COUNT", compare: "AT_MOST", value }]),
      ["CUSTOM_CONDITION_VALUE"]
    );
  }
  for (const percent of [0, 5, 15, 100]) {
    assert.deepEqual(conditionCodes([{ kind: "CHANCE", percent }]), [
      "CUSTOM_CONDITION_PERCENT"
    ]);
  }
  for (const [kind, counts] of [
    ["DISCARD_CARDS", [0, 4]],
    ["STEAL_CARDS", [0, 3]],
    ["GRANT_CARDS", [0, 4]],
    ["FORGET_MIRACLES", [0, 3]]
  ] as const) {
    for (const count of counts) {
      assert.deepEqual(
        actionCodes({ kind, count }, { target: "OPPONENT" }),
        ["CUSTOM_ACTION_CARD_COUNT"]
      );
    }
  }
  for (const value of [0, 31, -0, 2.5]) {
    assert.deepEqual(
      actionCodes({ ...gain, amount: { base: "FIXED", value } }),
      ["CUSTOM_AMOUNT_VALUE"]
    );
  }
  for (const percent of [0, 10, 150, 1000]) {
    assert.deepEqual(
      actionCodes({ ...gain, amount: { base: "OWN_MP", percent } }),
      ["CUSTOM_AMOUNT_PERCENT"]
    );
  }
});

test("T-080 counts, shapes and unknown fields are refused", () => {
  assert.deepEqual(checkCustomEffects([], "GOODS").effects, []);
  const listCodes = (value: unknown): string[] =>
    checkCustomEffects(value, "GOODS").issues.map(({ code }) => code);
  assert.deepEqual(listCodes(null), ["CUSTOM_EFFECTS_NOT_ARRAY"]);
  assert.deepEqual(
    listCodes(Array.from({ length: 3 }, () => effect())),
    []
  );
  assert.deepEqual(
    listCodes(Array.from({ length: 4 }, () => effect())),
    ["CUSTOM_EFFECT_COUNT"]
  );
  assert.deepEqual(codes(null), ["CUSTOM_EFFECT_NOT_OBJECT"]);
  assert.deepEqual(codes(Object.create(effect())), [
    "CUSTOM_EFFECT_WHEN",
    "CUSTOM_EFFECT_TARGET",
    "CUSTOM_CONDITIONS_NOT_ARRAY",
    "CUSTOM_ACTIONS_NOT_ARRAY"
  ]);
  assert.deepEqual(codes({ ...effect(), extra: 1 }), [
    "CUSTOM_EFFECT_UNKNOWN_FIELDS"
  ]);
  const time = { kind: "END_TIME", active: true };
  assert.deepEqual(conditionCodes([time, time, time]), [
    "CUSTOM_CONDITION_COUNT"
  ]);
  assert.deepEqual(conditionCodes([null]), ["CUSTOM_CONDITION_NOT_OBJECT"]);
  assert.deepEqual(conditionCodes([{ kind: "MOON" }]), [
    "CUSTOM_CONDITION_KIND"
  ]);
  assert.deepEqual(conditionCodes([{ ...time, value: 1 }]), [
    "CUSTOM_CONDITION_UNKNOWN_FIELDS"
  ]);
  assert.deepEqual(conditionCodes([{ kind: "END_TIME", active: 1 }]), [
    "CUSTOM_CONDITION_ACTIVE"
  ]);
  assert.deepEqual(conditionCodes([{ kind: "CALAMITY" }]), [
    "CUSTOM_CONDITION_WHO",
    "CUSTOM_CONDITION_CALAMITY",
    "CUSTOM_CONDITION_HAS"
  ]);
  assert.deepEqual(conditionCodes([{ kind: "RESOURCE" }]), [
    "CUSTOM_CONDITION_WHO",
    "CUSTOM_CONDITION_RESOURCE",
    "CUSTOM_CONDITION_COMPARE",
    "CUSTOM_CONDITION_VALUE"
  ]);
  for (const actions of [[], [gain, gain, gain, gain]]) {
    assert.deepEqual(codes({ ...effect(), actions }), [
      "CUSTOM_ACTION_COUNT"
    ]);
  }
  assert.deepEqual(actionCodes(null), ["CUSTOM_ACTION_NOT_OBJECT"]);
  assert.deepEqual(actionCodes({ kind: "REVIVE" }), ["CUSTOM_ACTION_KIND"]);
  assert.deepEqual(actionCodes({ kind: "ASSIGN_GUARDIAN", count: 1 }), [
    "CUSTOM_ACTION_UNKNOWN_FIELDS"
  ]);
  assert.deepEqual(actionCodes({ kind: "CHANGE_RESOURCE" }), [
    "CUSTOM_ACTION_RESOURCE",
    "CUSTOM_ACTION_DIRECTION",
    "CUSTOM_AMOUNT_NOT_OBJECT"
  ]);
  assert.deepEqual(actionCodes({ kind: "ADD_CALAMITY" }), [
    "CUSTOM_ACTION_CALAMITY"
  ]);
  assert.deepEqual(actionCodes({ kind: "REMOVE_CALAMITIES" }), [
    "CUSTOM_ACTION_SCOPE"
  ]);
  assert.deepEqual(actionCodes({ ...gain, amount: { base: "GOLD" } }), [
    "CUSTOM_AMOUNT_BASE"
  ]);
  for (const amount of [
    { base: "FIXED", value: 1, percent: 50 },
    { base: "OWN_MP", percent: 50, value: 1 }
  ]) {
    assert.deepEqual(actionCodes({ ...gain, amount }), [
      "CUSTOM_AMOUNT_UNKNOWN_FIELDS"
    ]);
  }
  const checked = checkCustomEffects(
    [effect(), { ...effect(), actions: [gain, { kind: "REVIVE" }] }],
    "GOODS"
  );
  assert.equal(checked.effects, null);
  assert.equal(checked.issues[0]?.effectIndex, 1);
  assert.equal(checked.issues[0]?.actionIndex, 1);
});

test("T-080 combinations that cannot work are refused", () => {
  assert.deepEqual(
    codes(
      effect({
        when: "ATTACK_FINISHED",
        conditions: [{
          kind: "CALAMITY", who: "OPPONENT", calamity: "FOG", has: true
        }]
      }),
      "WEAPON"
    ),
    ["CUSTOM_CONDITION_NO_OPPONENT"]
  );
  for (const action of [
    { kind: "STEAL_CARDS", count: 1 },
    { kind: "STEAL_RESOURCE", resource: "HP", amount: gain.amount }
  ]) {
    assert.deepEqual(actionCodes(action), ["CUSTOM_EFFECT_STEAL_FROM_SELF"]);
  }
  const resource = (
    who: string,
    name: string,
    compare: string,
    value: number
  ): unknown => ({ kind: "RESOURCE", who, resource: name, compare, value });
  const hand = (compare: string, value: number): unknown =>
    ({ kind: "HAND_COUNT", compare, value });
  const calamity = (name: string, has: boolean, who = "SELF"): unknown =>
    ({ kind: "CALAMITY", who, calamity: name, has });
  const end = (active: boolean): unknown => ({ kind: "END_TIME", active });
  const chance = (percent: number): unknown => ({ kind: "CHANCE", percent });
  const impossible = [
    [
      resource("SELF", "HP", "AT_MOST", 10),
      resource("SELF", "HP", "AT_LEAST", 20)
    ],
    [hand("AT_LEAST", 5), hand("AT_MOST", 4)],
    [end(true), end(false)],
    [calamity("FOG", true), calamity("FOG", false)],
    [calamity("ANY", false), calamity("FOG", true)],
    [calamity("FOG", true), calamity("ANY", false)],
    [calamity("ANY", true), calamity("ANY", false)],
    [calamity("COLD", true), calamity("FEVER", true)]
  ];
  for (const conditions of impossible) {
    assert.deepEqual(conditionCodes(conditions), [
      "CUSTOM_CONDITION_IMPOSSIBLE"
    ]);
  }
  const possible = [
    [
      resource("SELF", "HP", "AT_MOST", 20),
      resource("SELF", "HP", "AT_LEAST", 20)
    ],
    [
      resource("SELF", "HP", "AT_MOST", 10),
      resource("OPPONENT", "HP", "AT_LEAST", 20)
    ],
    [
      resource("SELF", "HP", "AT_MOST", 10),
      resource("SELF", "MP", "AT_LEAST", 20)
    ],
    [hand("AT_LEAST", 4), hand("AT_MOST", 4)],
    [calamity("ANY", true), calamity("FOG", false)],
    [calamity("ANY", true), calamity("FOG", true)],
    [calamity("FOG", true), calamity("DREAM", true)],
    [calamity("COLD", true), calamity("FEVER", false)],
    [calamity("FOG", true), calamity("FOG", false, "OPPONENT")]
  ];
  for (const conditions of possible) {
    assert.deepEqual(conditionCodes(conditions), []);
  }
  assert.deepEqual(conditionCodes([end(true), end(true)]), [
    "CUSTOM_CONDITION_DUPLICATED"
  ]);
  assert.deepEqual(conditionCodes([chance(50), chance(50)]), [
    "CUSTOM_CONDITION_DUPLICATED"
  ]);
  assert.deepEqual(conditionCodes([chance(50), chance(60)]), [
    "CUSTOM_CONDITION_CHANCE_TWICE"
  ]);
});

const weapon: CustomCard = {
  cardDefinitionId: "custom-blade",
  name: "自作の剣",
  category: "WEAPON",
  element: "PHYSICAL",
  price: 7,
  attack: 9,
  additive: false,
  hitRate: 75,
  calamity: null
};

const goods: CustomCard = {
  cardDefinitionId: "custom-drink",
  name: "自作の薬",
  category: "GOODS",
  element: "PHYSICAL",
  price: 5,
  hp: 0,
  mp: 0,
  cure: "NONE",
  effects: [effect()],
  imageId: null
};

function deck(schemaVersion: number, customCards: unknown[]): unknown {
  return {
    schemaVersion,
    presetId: "user-effects",
    name: "効果デッキ",
    description: "",
    cardPoolVersion: CARD_POOL_VERSION,
    cards: [
      { cardDefinitionId: "bronze-club", weight: 1 },
      { cardDefinitionId: "custom-drink", weight: 1 }
    ],
    customCards
  };
}

test("T-080 effects and images belong to schema version 3 only", () => {
  const codesOf = (value: unknown): string[] =>
    deckPresetIssues(value).map(({ code }) => code);
  assert.deepEqual(codesOf(deck(3, [goods])), []);
  assert.deepEqual(codesOf(deck(2, [goods])), [
    "CUSTOM_UNKNOWN_FIELDS",
    "CUSTOM_NO_EFFECT"
  ]);
  const plain = { ...goods, hp: 10 };
  delete plain.effects;
  delete plain.imageId;
  assert.deepEqual(codesOf(deck(2, [plain])), []);
  assert.deepEqual(codesOf(deck(3, [plain])), [
    "CUSTOM_EFFECTS_NOT_ARRAY",
    "CUSTOM_IMAGE_ID"
  ]);
  assert.deepEqual(codesOf(deck(1, [goods])).slice(0, 2), [
    "UNKNOWN_FIELDS",
    "ENTRY_CARD"
  ]);
  assert.deepEqual(codesOf(deck(4, [goods])).includes("SCHEMA_VERSION"), true);
  const imageId = "0123456789abcdef".repeat(4);
  assert.deepEqual(codesOf(deck(3, [{ ...goods, imageId }])), []);
  assert.deepEqual(codesOf(deck(2, [{ ...plain, imageId }])), [
    "CUSTOM_UNKNOWN_FIELDS"
  ]);
  for (const wrong of [
    "abc", "", imageId.toUpperCase(), `${imageId}0`, imageId.slice(1),
    ` ${imageId}`, `${imageId}\n`, "g".repeat(64), 0, false, [imageId], {}
  ]) {
    assert.deepEqual(
      codesOf(deck(3, [{ ...goods, imageId: wrong }])),
      ["CUSTOM_IMAGE_ID"],
      JSON.stringify(wrong)
    );
  }
  assert.deepEqual(codesOf(deck(3, [{ ...goods, effects: [] }])), [
    "CUSTOM_NO_EFFECT"
  ]);
  // A version 3 deck whose cards use neither is still a deck.
  assert.deepEqual(
    codesOf(deck(3, [{ ...plain, effects: [], imageId: null }])),
    []
  );
  const issue = deckPresetIssues(
    deck(3, [{ ...goods, effects: [effect({ when: "DEFENDED" })] }])
  )[0];
  assert.equal(issue?.code, "CUSTOM_EFFECT_WHEN_CATEGORY");
  assert.equal(issue?.index, 0);
  const validation = validateDeckPreset(
    deck(3, [{ ...goods, effects: [effect({ when: "DEFENDED" })] }])
  );
  assert.equal(validation.ok, false);
  assert.match(
    validation.ok ? "" : validation.errors.join(),
    /customCards\[0\]\.effects\[0\]\.when/u
  );
});

test("T-080 a card without effects keeps its version 2 form", () => {
  const checked = checkCustomCards([weapon]);
  assert.deepEqual(checked.issues, []);
  assert.equal(JSON.stringify(checked.cards[0]), JSON.stringify(weapon));
  const definition = customCardDefinition(weapon);
  assert.equal(Object.hasOwn(definition, "effects"), false);
  assert.equal(
    Object.hasOwn(
      customCardDefinition({ ...weapon, effects: [], imageId: null }),
      "effects"
    ),
    false
  );
});

test("T-080 effects are copied with a fixed key order", () => {
  const source = structuredClone(goods) as CustomCard;
  const shuffled = JSON.parse(JSON.stringify(source, [
    "cardDefinitionId", "name", "category", "element", "price", "hp", "mp",
    "cure", "imageId", "effects", "actions", "amount", "value", "base",
    "direction", "resource", "kind", "target", "conditions", "when"
  ])) as CustomCard;
  const validation = validateDeckPreset(deck(3, [shuffled]));
  assert.ok(validation.ok);
  assert.equal(validation.preset.schemaVersion, 3);
  const other = validateDeckPreset(deck(3, [source]));
  assert.ok(other.ok);
  // The content key is a hash of this serialization.
  assert.equal(
    JSON.stringify(validation.preset),
    JSON.stringify(other.preset)
  );
  const copied = customCardsOf(validation.preset)[0]!;
  const granted = grantableCustomCards(validation.preset).customCards![0]!;
  const definition = customCardDefinition(copied);
  shuffled.effects![0]!.actions.push(gain);
  (granted.effects![0]!.actions[0] as { kind: string }).kind = "x";
  definition.effects![0]!.actions.pop();
  assert.deepEqual(copied.effects, [effect()]);
  assert.deepEqual(definition.instructions, []);
});

test("T-080 effect texts say what the effect does", () => {
  const texts: [CustomEffect, string][] = [
    [
      effect({
        when: "DAMAGE_DEALT",
        conditions: [
          { kind: "CHANCE", percent: 50 },
          {
            kind: "RESOURCE",
            who: "SELF",
            resource: "HP",
            compare: "AT_MOST",
            value: 15
          }
        ],
        target: "OPPONENT",
        actions: [{
          kind: "CHANGE_RESOURCE",
          resource: "MP",
          direction: "LOSE",
          amount: { base: "FIXED", value: 10 }
        }]
      }),
      "ダメージを与えたとき、自分のHPが15以下なら50%で、相手のMP-10"
    ],
    [
      effect({ conditions: [{ kind: "CHANCE", percent: 30 }] }),
      "使ったとき、30%で、自分のHP+10"
    ],
    [
      effect({
        when: "DAMAGE_TAKEN",
        conditions: [
          { kind: "CALAMITY", who: "OPPONENT", calamity: "ANY", has: false },
          { kind: "END_TIME", active: true }
        ],
        target: "OPPONENT",
        actions: [
          {
            kind: "STEAL_RESOURCE",
            resource: "MONEY",
            amount: { base: "DAMAGE", percent: 200 }
          },
          { kind: "ADD_CALAMITY", calamity: "FOG" }
        ]
      }),
      "防御に使いダメージを受けたとき、相手が災いを受けていない、かつ終末の時なら、" +
        "相手から¥を{受けたダメージ×2（最大30）}奪う、相手に霧"
    ],
    [
      effect({
        when: "ATTACK_FINISHED",
        target: "RANDOM_ENEMY",
        actions: [
          { kind: "DISCARD_CARDS", count: 2 },
          { kind: "REMOVE_CALAMITIES", scope: "MILD" }
        ]
      }),
      "攻撃が終わったとき、無作為な敵1人の神器を無作為に2個捨てる、" +
        "その人の風邪 熱病 霧 閃光の災いを払う"
    ],
    [
      effect({
        when: "FULLY_BLOCKED",
        conditions: [{ kind: "SURVIVORS", value: 3 }],
        target: "EVERYONE",
        actions: [
          { kind: "GRANT_CARDS", count: 1 },
          { kind: "DISMISS_GUARDIAN" }
        ]
      }),
      "防御に使いダメージが0だったとき、生き残りが3人以下なら、" +
        "みんなは神器を1個授かる、みんなの守護神が去る"
    ]
  ];
  for (const [value, text] of texts) {
    assert.equal(customEffectText(value), text);
  }
  assert.equal(
    customCardText({ ...weapon, effects: [texts[0]![0], texts[3]![0]] }).effect,
    `攻9 / 命中75% / ${texts[0]![1]} / ${texts[3]![1]}`
  );
  assert.equal(customCardText(goods).effect, "使ったとき、自分のHP+10");
});

const attackMiracle: CustomMiracle = {
  cardDefinitionId: "custom-storm",
  name: "自作の嵐",
  category: "MIRACLE",
  element: "WATER",
  mpCost: 6,
  form: "ATTACK",
  attack: 9,
  hitRate: 75,
  calamity: "FOG",
  effects: [],
  imageId: null
};
const effectMiracle: CustomMiracle = {
  cardDefinitionId: "custom-prayer",
  name: "自作の祈り",
  category: "MIRACLE",
  element: "PHYSICAL",
  mpCost: 2,
  form: "EFFECT",
  effects: [effect()],
  imageId: null
};

test("T-080 miracles are checked field by field", () => {
  const codesOf = (card: unknown, schemaVersion: 2 | 3 = 3): string[] =>
    checkCustomCards([card], schemaVersion).issues.map(({ code }) => code);
  const accepted: AnyCustomCard[] = [
    attackMiracle,
    effectMiracle,
    { ...effectMiracle, mpCost: 30, effects: [effect(), effect(), effect()] },
    {
      ...attackMiracle,
      effects: [
        effect({ when: "DAMAGE_DEALT", target: "OPPONENT" }),
        effect({ when: "ATTACK_FINISHED" })
      ]
    },
    ...(
      ["PHYSICAL", "FIRE", "WATER", "WOOD", "EARTH", "LIGHT", "DARK"] as const
    ).map((element) => ({ ...attackMiracle, element })),
    { ...attackMiracle, attack: 1, hitRate: 100, calamity: null },
    { ...attackMiracle, attack: 30, hitRate: 25 }
  ];
  for (const card of accepted) {
    const checked = checkCustomCards([card], 3);
    assert.deepEqual(checked.issues, []);
    assert.deepEqual(checked.cards, [card]);
  }
  const refused: [unknown, string[]][] = [
    ...[1, 31, 2.5, "5", null, undefined].flatMap(
      (mpCost): [unknown, string[]][] => [
        [{ ...attackMiracle, mpCost }, ["CUSTOM_MP_COST"]],
        [{ ...effectMiracle, mpCost }, ["CUSTOM_MP_COST"]]
      ]
    ),
    ...["SHIELD", null, undefined].map((form): [unknown, string[]] => [
      { ...attackMiracle, form }, ["CUSTOM_FORM"]
    ]),
    [{ ...attackMiracle, attack: 0 }, ["CUSTOM_ATTACK"]],
    [{ ...attackMiracle, attack: 31 }, ["CUSTOM_ATTACK"]],
    [{ ...attackMiracle, hitRate: 60 }, ["CUSTOM_HIT_RATE"]],
    [{ ...attackMiracle, calamity: "RAIN" }, ["CUSTOM_CALAMITY"]],
    [{ ...attackMiracle, price: 5 }, ["CUSTOM_UNKNOWN_FIELDS"]],
    [{ ...attackMiracle, additive: false }, ["CUSTOM_UNKNOWN_FIELDS"]],
    [{ ...attackMiracle, imageId: "x" }, ["CUSTOM_IMAGE_ID"]],
    [{ ...effectMiracle, element: "FIRE" }, ["CUSTOM_ELEMENT"]],
    [{ ...effectMiracle, attack: 5 }, ["CUSTOM_UNKNOWN_FIELDS"]],
    [{ ...effectMiracle, effects: [] }, ["CUSTOM_NO_EFFECT"]],
    [
      { ...effectMiracle, effects: Array(4).fill(effect()) },
      ["CUSTOM_EFFECT_COUNT"]
    ],
    [{ ...attackMiracle, effects: [effect()] }, ["CUSTOM_EFFECT_WHEN_CATEGORY"]],
    [
      { ...effectMiracle, effects: [effect({ when: "DAMAGE_DEALT" })] },
      ["CUSTOM_EFFECT_WHEN_CATEGORY"]
    ],
    [{ ...weapon, form: "ATTACK", effects: [], imageId: null }, [
      "CUSTOM_UNKNOWN_FIELDS"
    ]]
  ];
  for (const [card, expected] of refused) {
    assert.deepEqual(codesOf(card), expected, JSON.stringify(card));
  }
  assert.deepEqual(codesOf(attackMiracle, 2), ["CUSTOM_CATEGORY"]);
});

test("T-080 a deck with miracles is a version 3 deck of up to 20 cards", () => {
  const miracles = Array.from({ length: 20 }, (_, index) => ({
    ...(index % 2 === 0 ? attackMiracle : effectMiracle),
    cardDefinitionId: `custom-m${index}`,
    name: `奇跡${index}`
  }));
  const issues = (cards: unknown[], entry: string, version = 3): string[] =>
    deckPresetIssues({
      ...deck(version, cards) as object,
      cards: [
        ...(entry === "" ? [] : [{ cardDefinitionId: entry, weight: 1 }]),
        { cardDefinitionId: "custom-m0", weight: 1 }
      ]
    }).map(({ code }) => code);
  assert.deepEqual(issues(miracles, "bronze-club"), []);
  assert.deepEqual(
    issues([...miracles, { ...weapon, effects: [], imageId: null }], "bronze-club")[0],
    "CUSTOM_CARD_COUNT"
  );
  // As in the standard catalog, only a weapon makes sure that the match ends.
  assert.deepEqual(issues(miracles, ""), ["NO_STANDALONE_WEAPON"]);
  assert.ok(issues(miracles, "bronze-club", 2).includes("CUSTOM_CATEGORY"));
});

test("T-080 miracles are defined and described like the standard ones", () => {
  assert.deepEqual(customCardDefinition(attackMiracle), {
    cardDefinitionId: "custom-storm",
    category: "MIRACLE",
    element: "WATER",
    nameTextKey: "card.custom-storm.name",
    effectTextKey: "card.custom-storm.effect",
    mpCost: 6,
    instructions: [
      { kind: "ATTACK", amount: 9, additive: false },
      { kind: "HIT_RATE", percent: 75 },
      { kind: "ADD_CALAMITY", calamity: "FOG", timing: "ON_DAMAGE" }
    ]
  });
  assert.deepEqual(customCardDefinition(effectMiracle).instructions, []);
  assert.deepEqual(customCardDefinition(effectMiracle).effects, [effect()]);
  assert.equal(
    customCardText({
      ...attackMiracle,
      effects: [effect({ when: "ATTACK_FINISHED" })]
    }).effect,
    "攻9 / 命中75% / ダメージで霧 / 攻撃が終わったとき、自分のHP+10"
  );
  assert.equal(customCardText(effectMiracle).effect, "使ったとき、自分のHP+10");
});
