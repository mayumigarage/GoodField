/** Custom cards that together have every special of CARD_SCHEMA.md 9.10. */
import type {
  CustomCard,
  CustomCardSpecial
} from "../../packages/shared/src/custom-card.ts";
import type { CustomEffect } from "../../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../../packages/shared/src/deck-preset.ts";

function loseHp(
  when: CustomEffect["when"],
  value: number
): CustomEffect {
  return {
    when,
    conditions: [],
    target: "OPPONENT",
    actions: [{
      kind: "CHANGE_RESOURCE",
      resource: "HP",
      direction: "LOSE",
      amount: { base: "FIXED", value }
    }]
  };
}

function card(
  id: string,
  specials: CustomCardSpecial[],
  fields: Record<string, unknown>,
  effects: CustomEffect[] = []
): CustomCard {
  return {
    cardDefinitionId: `custom-${id}`,
    name: id,
    element: "PHYSICAL",
    ...(fields.category === "MIRACLE" ? {} : { price: 5 }),
    ...fields,
    ...(specials.length > 0 ? { specials } : {}),
    effects,
    imageId: null
  } as CustomCard;
}

const weapon = (attack: number, additive = false) => ({
  category: "WEAPON", attack, additive, hitRate: 100, calamity: null
});
const armor = (defense: number) => ({ category: "ARMOR", defense });
const goods = { category: "GOODS", hp: 0, mp: 0, cure: "NONE" };
const miracle = (form: "DEFENSE" | "SUPPORT", mpCost: number) => ({
  category: "MIRACLE", form, mpCost
});

export const SPECIAL_CARDS: readonly CustomCard[] = [
  card("twin", ["ATTACK_TWICE"], weapon(4)),
  card("drain", ["DOUBLE_ATTACK", "ABSORB_HP", "DEAL_SAME_DAMAGE"], weapon(3)),
  card("sweep", ["ATTACK_EVERY_ENEMY"], weapon(2)),
  card("paint", ["SET_ELEMENT"], { ...weapon(1, true), element: "FIRE" }),
  card("wand", ["CUT_COST"], weapon(2, true)),
  card("parry", ["BLOCK_WEAPON", "REFLECT_MIRACLE"], weapon(2)),
  card(
    "sieve",
    ["FILTER_ATTACK_ELEMENT"],
    armor(0),
    [loseHp("DEFENDED", 1)]
  ),
  card("spring", ["BOUNCE_WEAPON", "BLOCK_MIRACLE", "REDRAW_HAND"], armor(0)),
  card("mirror", ["REFLECT_ANYTHING"], armor(0)),
  card("purse", ["CUT_COST"], armor(2)),
  card("coin", ["CUT_COST"], goods),
  card("storm", ["CALL_PHENOMENON"], goods),
  card("ward", ["REFLECT_WEAPON", "BOUNCE_MIRACLE"], miracle("DEFENSE", 4)),
  card("glass", ["REFLECT_ANYTHING"], miracle("DEFENSE", 6)),
  card("boost", ["DOUBLE_ATTACK"], miracle("SUPPORT", 3), [
    loseHp("DAMAGE_DEALT", 2)
  ]),
  card("spread", ["ATTACK_EVERY_ENEMY"], miracle("SUPPORT", 3)),
  card(
    "bolt",
    ["ATTACK_TWICE", "ABSORB_HP"],
    { ...miracle("SUPPORT", 5), form: "ATTACK", attack: 3, hitRate: 100,
      calamity: null }
  ),
  card("hex", [], goods, [loseHp("USED", 6)])
];

export function specialDeck(): DeckPreset {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-specials",
    cards: [
      { cardDefinitionId: "bronze-club", weight: 1 },
      { cardDefinitionId: "leather-cap", weight: 1 },
      ...SPECIAL_CARDS.map(({ cardDefinitionId }) => ({
        cardDefinitionId,
        weight: 1
      }))
    ],
    customCards: SPECIAL_CARDS
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return checked.preset;
}
