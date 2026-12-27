import type {
  CustomCard,
  CustomCardSpecial
} from "../../shared/src/custom-card.ts";
import { MAX_CUSTOM_EFFECT_AMOUNT } from "../../shared/src/custom-effect.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectAmount
} from "../../shared/src/custom-effect.ts";

/**
 * A rough guide to how strong a custom card is (docs/CARD_SCHEMA.md 9.8). One
 * point is worth 1 HP of one enemy. It is shown while editing and limits
 * nothing.
 */
export type CustomCardStrength = {
  /** Rounded; negative when the card mostly hurts its owner. */
  score: number;
  label: "自分に不利" | "ひかえめ" | "ふつう" | "強い" | "とても強い";
};

/** The number of enemies that the guide assumes. */
const ENEMIES = 2;
const CALAMITY_POINTS = 8;
const RESOURCE_POINTS = { HP: 1, MP: 0.7, MONEY: 0.5 } as const;
const MP_COST_POINTS = 0.5;

const WHEN_RATES: Readonly<Record<CustomEffect["when"], number>> = {
  USED: 1,
  DAMAGE_DEALT: 0.8,
  ATTACK_FINISHED: 1,
  DEFENDED: 1,
  FULLY_BLOCKED: 0.5,
  DAMAGE_TAKEN: 0.5
};
/** A condition other than a chance is assumed to hold about this often. */
const CONDITION_RATE = 0.6;

/** How many times the effect is expected to reach its owner and the enemies. */
const TARGET_COUNTS: Readonly<
  Record<CustomEffect["target"], { self: number; enemies: number }>
> = {
  SELF: { self: 1, enemies: 0 },
  OPPONENT: { self: 0, enemies: 1 },
  ALL_ENEMIES: { self: 0, enemies: ENEMIES },
  EVERYONE: { self: 1, enemies: ENEMIES },
  RANDOM_ENEMY: { self: 0, enemies: 1 },
  RANDOM_PLAYER: {
    self: 1 / (ENEMIES + 1),
    enemies: ENEMIES / (ENEMIES + 1)
  }
};

/** What an amount that is measured in the match is assumed to be. */
const BASE_VALUES = {
  DAMAGE: 8,
  OWN_MP: 10,
  TARGET_CALAMITIES: 1,
  SURVIVORS: ENEMIES + 1
} as const;

/*
 * The coefficients of the specials are rough first guesses; change them here.
 */
/** How many times as much an attack with this special does. */
const SPECIAL_ATTACK_RATES: Partial<Record<CustomCardSpecial, number>> = {
  ATTACK_TWICE: 2,
  DOUBLE_ATTACK: 2,
  ATTACK_EVERY_ENEMY: ENEMIES
};
/** The points of the specials that do not depend on an attack. */
const SPECIAL_POINTS: Partial<Record<CustomCardSpecial, number>> = {
  CUT_COST: 5,
  SET_ELEMENT: 3,
  FILTER_ATTACK_ELEMENT: 4,
  BLOCK_WEAPON: 6,
  REFLECT_WEAPON: 9,
  BOUNCE_WEAPON: 7,
  BLOCK_MIRACLE: 6,
  REFLECT_MIRACLE: 9,
  BOUNCE_MIRACLE: 7,
  REFLECT_ANYTHING: 16,
  REDRAW_HAND: 3,
  CALL_PHENOMENON: 10
};
/** The attack that a support miracle is assumed to help. */
const HELPED_ATTACK = 8;
const ABSORB_RATE = 0.8;
const SELF_DAMAGE_RATE = 1;

function specialPoints(card: CustomCard): number {
  const specials = card.specials ?? [];
  const rate = specials.reduce(
    (result, special) => result * (SPECIAL_ATTACK_RATES[special] ?? 1),
    1
  );
  const attacks = card.category === "WEAPON" ||
    (card.category === "MIRACLE" && card.form === "ATTACK");
  const power = attacks
    ? card.attack
    : card.category === "MIRACLE" && card.form === "SUPPORT"
      ? HELPED_ATTACK
      : 0;
  const extra = (attacks ? basicPoints(card) : power) * (rate - 1);
  const absorbed = specials.includes("ABSORB_HP")
    ? power * rate * ABSORB_RATE
    : 0;
  const hurt = specials.includes("DEAL_SAME_DAMAGE")
    ? power * rate * SELF_DAMAGE_RATE
    : 0;
  return specials.reduce(
    (sum, special) => sum + (SPECIAL_POINTS[special] ?? 0),
    extra + absorbed - hurt
  );
}

function amountValue(amount: CustomEffectAmount): number {
  return amount.base === "FIXED"
    ? amount.value
    : Math.min(
        MAX_CUSTOM_EFFECT_AMOUNT,
        Math.floor((BASE_VALUES[amount.base] * amount.percent) / 100)
      );
}

/** Points for whoever it happens to, and for the owner who takes something. */
function actionPoints(
  action: CustomEffectAction
): { receiver: number; taker: number } {
  const given = (receiver: number): { receiver: number; taker: number } =>
    ({ receiver, taker: 0 });
  switch (action.kind) {
    case "CHANGE_RESOURCE": {
      const points =
        amountValue(action.amount) * RESOURCE_POINTS[action.resource];
      return given(action.direction === "GAIN" ? points : -points);
    }
    case "STEAL_RESOURCE": {
      const points =
        amountValue(action.amount) * RESOURCE_POINTS[action.resource];
      return { receiver: -points, taker: points };
    }
    case "ADD_CALAMITY":
      return given(-CALAMITY_POINTS);
    case "REMOVE_CALAMITIES":
      return given(action.scope === "ALL" ? 8 : 4);
    case "DISCARD_CARDS":
      return given(-5 * action.count);
    case "STEAL_CARDS":
      return { receiver: -5 * action.count, taker: 5 * action.count };
    case "GRANT_CARDS":
      return given(5 * action.count);
    case "FORGET_MIRACLES":
      return given(-5 * action.count);
    case "ASSIGN_GUARDIAN":
      return given(10);
    case "DISMISS_GUARDIAN":
      return given(-5);
    case "ADD_LASTING": {
      const points =
        action.value * action.turns * RESOURCE_POINTS[action.resource];
      return given(action.direction === "GAIN" ? points : -points);
    }
  }
}

function effectPoints(effect: CustomEffect): number {
  const { self, enemies } = TARGET_COUNTS[effect.target];
  const points = effect.actions.reduce((sum, action) => {
    const { receiver, taker } = actionPoints(action);
    // Nobody steals from oneself.
    return sum + enemies * (taker - receiver) + (taker > 0 ? 0 : self * receiver);
  }, 0);
  return effect.conditions.reduce(
    (result, condition) =>
      result *
      (condition.kind === "CHANCE" ? condition.percent / 100 : CONDITION_RATE),
    points * WHEN_RATES[effect.when]
  );
}

function basicPoints(card: CustomCard): number {
  switch (card.category) {
    case "ARMOR":
      return card.defense;
    case "GOODS":
      return card.hp * RESOURCE_POINTS.HP +
        card.mp * RESOURCE_POINTS.MP +
        { NONE: 0, MILD: 4, ALL: 8 }[card.cure];
    case "WEAPON":
    case "MIRACLE": {
      if (card.category === "MIRACLE" && card.form !== "ATTACK") return 0;
      // Light cannot be blocked with armor and dark ascends its target.
      const elementRate =
        card.element === "DARK" ? 2 : card.element === "LIGHT" ? 1.5 : 1;
      // An attack that can miss is aimed at every enemy.
      const hits = (card.hitRate / 100) * (card.hitRate < 100 ? ENEMIES : 1);
      return hits *
        (card.attack * elementRate +
          (card.calamity === null
            ? 0
            : CALAMITY_POINTS * WHEN_RATES.DAMAGE_DEALT));
    }
  }
}

export function customCardStrength(card: CustomCard): CustomCardStrength {
  const points =
    basicPoints(card) +
    specialPoints(card) +
    (card.effects ?? []).reduce((sum, effect) => sum + effectPoints(effect), 0) -
    (card.category === "MIRACLE" ? card.mpCost * MP_COST_POINTS : 0);
  // Adding zero turns a rounded -0 into 0.
  const score = Math.round(points) + 0;
  return {
    score,
    label:
      score < 0
        ? "自分に不利"
        : score < 10
          ? "ひかえめ"
          : score < 20
            ? "ふつう"
            : score < 40
              ? "強い"
              : "とても強い"
  };
}
