import type { CustomCard } from "../../shared/src/custom-card.ts";
import type {
  CustomEffectAction,
  CustomEffectAmount
} from "../../shared/src/custom-effect.ts";

/** Cards to start from instead of an empty form. Each plays differently. */
export type CustomCardExample = {
  /** What the example is good for, in a few words. */
  note: string;
  card: CustomCard;
};

const fixed = (value: number): CustomEffectAmount => ({ base: "FIXED", value });
const change = (
  resource: "HP" | "MP" | "MONEY",
  direction: "GAIN" | "LOSE",
  amount: number | CustomEffectAmount
): CustomEffectAction => ({
  kind: "CHANGE_RESOURCE",
  resource,
  direction,
  amount: typeof amount === "number" ? fixed(amount) : amount
});

export const CUSTOM_CARD_EXAMPLES: readonly CustomCardExample[] = [
  {
    note: "攻めながら回復する武器",
    card: {
      cardDefinitionId: "custom-example1",
      name: "吸血の牙",
      category: "WEAPON",
      element: "PHYSICAL",
      price: 12,
      attack: 8,
      additive: false,
      hitRate: 100,
      calamity: null,
      effects: [{
        when: "DAMAGE_DEALT",
        conditions: [],
        target: "SELF",
        actions: [
          change("HP", "GAIN", { base: "DAMAGE", percent: 50 })
        ]
      }],
      imageId: null
    }
  },
  {
    note: "ピンチのときだけ強い武器",
    card: {
      cardDefinitionId: "custom-example2",
      name: "背水の刃",
      category: "WEAPON",
      element: "FIRE",
      price: 10,
      attack: 7,
      additive: false,
      hitRate: 100,
      calamity: null,
      effects: [{
        when: "ATTACK_FINISHED",
        conditions: [{
          kind: "RESOURCE",
          who: "SELF",
          resource: "HP",
          compare: "AT_MOST",
          value: 10
        }],
        target: "ALL_ENEMIES",
        actions: [change("HP", "LOSE", 10)]
      }],
      imageId: null
    }
  },
  {
    note: "ほかの武器に足して¥を稼ぐ",
    card: {
      cardDefinitionId: "custom-example3",
      name: "盗賊の短剣",
      category: "WEAPON",
      element: "PHYSICAL",
      price: 6,
      attack: 3,
      additive: true,
      hitRate: 100,
      calamity: null,
      effects: [{
        when: "DAMAGE_DEALT",
        conditions: [],
        target: "OPPONENT",
        actions: [
          { kind: "STEAL_RESOURCE", resource: "MONEY", amount: fixed(5) }
        ]
      }],
      imageId: null
    }
  },
  {
    note: "攻撃した人にやり返す防具",
    card: {
      cardDefinitionId: "custom-example4",
      name: "いばらの鎧",
      category: "ARMOR",
      element: "WOOD",
      price: 8,
      defense: 6,
      effects: [{
        when: "DEFENDED",
        conditions: [],
        target: "OPPONENT",
        actions: [change("HP", "LOSE", 4)]
      }],
      imageId: null
    }
  },
  {
    note: "防ぎきると力がたまる防具",
    card: {
      cardDefinitionId: "custom-example5",
      name: "瞑想の盾",
      category: "ARMOR",
      element: "WATER",
      price: 9,
      defense: 9,
      effects: [{
        when: "FULLY_BLOCKED",
        conditions: [],
        target: "SELF",
        actions: [change("MP", "GAIN", 8)]
      }],
      imageId: null
    }
  },
  {
    note: "手札が少ないときの立て直し",
    card: {
      cardDefinitionId: "custom-example6",
      name: "起死回生の袋",
      category: "GOODS",
      element: "PHYSICAL",
      price: 10,
      hp: 0,
      mp: 0,
      cure: "NONE",
      effects: [{
        when: "USED",
        conditions: [
          { kind: "HAND_COUNT", compare: "AT_MOST", value: 5 }
        ],
        target: "SELF",
        actions: [{ kind: "GRANT_CARDS", count: 3 }]
      }],
      imageId: null
    }
  },
  {
    note: "だれに当たるか分からない賭け",
    card: {
      cardDefinitionId: "custom-example7",
      name: "気まぐれ爆弾",
      category: "GOODS",
      element: "PHYSICAL",
      price: 7,
      hp: 0,
      mp: 0,
      cure: "NONE",
      effects: [{
        when: "USED",
        conditions: [],
        target: "RANDOM_PLAYER",
        actions: [change("HP", "LOSE", 20)]
      }],
      imageId: null
    }
  },
  {
    note: "敵の手札をくずす雑貨",
    card: {
      cardDefinitionId: "custom-example8",
      name: "すり替えの手袋",
      category: "GOODS",
      element: "PHYSICAL",
      price: 9,
      hp: 0,
      mp: 0,
      cure: "NONE",
      effects: [{
        when: "USED",
        conditions: [],
        target: "OPPONENT",
        actions: [
          { kind: "STEAL_CARDS", count: 1 },
          { kind: "DISCARD_CARDS", count: 1 }
        ]
      }],
      imageId: null
    }
  },
  {
    note: "霧を広げる攻撃の奇跡",
    card: {
      cardDefinitionId: "custom-example9",
      name: "濃霧の波",
      category: "MIRACLE",
      element: "WATER",
      mpCost: 8,
      form: "ATTACK",
      attack: 6,
      hitRate: 75,
      calamity: null,
      effects: [{
        when: "ATTACK_FINISHED",
        conditions: [{ kind: "CHANCE", percent: 50 }],
        target: "ALL_ENEMIES",
        actions: [{ kind: "ADD_CALAMITY", calamity: "FOG" }]
      }],
      imageId: null
    }
  },
  {
    note: "みんなで分け合う回復の奇跡",
    card: {
      cardDefinitionId: "custom-example10",
      name: "恵みの雨",
      category: "MIRACLE",
      element: "PHYSICAL",
      mpCost: 6,
      form: "EFFECT",
      effects: [
        {
          when: "USED",
          conditions: [],
          target: "EVERYONE",
          actions: [change("HP", "GAIN", 5)]
        },
        {
          when: "USED",
          conditions: [],
          target: "SELF",
          actions: [{ kind: "REMOVE_CALAMITIES", scope: "ALL" }]
        }
      ],
      imageId: null
    }
  },
  {
    note: "武器も奇跡も退ける防御の奇跡",
    card: {
      cardDefinitionId: "custom-example11",
      name: "水鏡の結界",
      category: "MIRACLE",
      element: "PHYSICAL",
      mpCost: 7,
      form: "DEFENSE",
      specials: ["REFLECT_WEAPON", "BLOCK_MIRACLE"],
      effects: [],
      imageId: null
    }
  },
  {
    note: "一緒に使う武器を強くする奇跡",
    card: {
      cardDefinitionId: "custom-example12",
      name: "猛りの号令",
      category: "MIRACLE",
      element: "PHYSICAL",
      mpCost: 8,
      form: "SUPPORT",
      specials: ["DOUBLE_ATTACK"],
      effects: [],
      imageId: null
    }
  }
];
