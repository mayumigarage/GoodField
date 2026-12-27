import type {
  Calamity,
  CardDefinition,
  CardTextCatalog,
  EffectInstruction,
  Element,
  SpecialEffectOperation
} from "./card-types.ts";
import {
  CARD_DEFINITIONS_BY_ID,
  JA_CARD_TEXT,
  STANDARD_CARD_DEFINITIONS
} from "./cards.ts";
import {
  checkCustomEffects,
  CUSTOM_CALAMITY_NAMES,
  CUSTOM_EFFECT_CALAMITIES,
  customEffectText
} from "./custom-effect.ts";
import type {
  CustomEffect,
  CustomEffectIssue,
  CustomEffectIssueCode
} from "./custom-effect.ts";
import { isCustomImageId } from "./custom-image.ts";
import {
  displayNameKey,
  hasUnknownKeys,
  isDisplayName,
  isIntegerBetween,
  isRecord,
  ownValue
} from "./input-checks.ts";

export const MAX_CUSTOM_CARDS = 20;
export const MAX_CUSTOM_CARD_NAME_LENGTH = 12;
export const MAX_CUSTOM_CARD_POWER = 30;
export const MAX_CUSTOM_EQUIPMENT_PRICE = 30;
export const MAX_CUSTOM_GOODS_PRICE = 20;
export const MIN_CUSTOM_RECOVERY = 5;
export const MAX_CUSTOM_RECOVERY = 20;
export const CUSTOM_CARD_HIT_RATES = [25, 50, 75, 100] as const;
export const CUSTOM_CARD_CURES = ["NONE", "MILD", "ALL"] as const;
export const CUSTOM_CARD_CALAMITIES = CUSTOM_EFFECT_CALAMITIES;
/**
 * The elements each category can have. As in the standard catalog, no dark
 * card has a defense value and every goods card is physical.
 */
export const CUSTOM_CARD_ELEMENTS = {
  WEAPON: ["PHYSICAL", "FIRE", "WATER", "WOOD", "EARTH", "LIGHT", "DARK"],
  ARMOR: ["PHYSICAL", "FIRE", "WATER", "WOOD", "EARTH", "LIGHT"],
  GOODS: ["PHYSICAL"]
} as const satisfies Record<string, readonly Element[]>;

/** The forms that work without specials. */
export const CUSTOM_MIRACLE_FORMS = ["ATTACK", "EFFECT"] as const;
/** The forms that consist of specials: answers to attacks, or help for one. */
export const CUSTOM_SPECIAL_MIRACLE_FORMS = ["DEFENSE", "SUPPORT"] as const;
const ALL_MIRACLE_FORMS = [
  ...CUSTOM_MIRACLE_FORMS,
  ...CUSTOM_SPECIAL_MIRACLE_FORMS
] as const;
export const CUSTOM_MIRACLE_MP_COST = { min: 2, max: 30 } as const;
export const CUSTOM_MIRACLE_ELEMENTS = {
  ATTACK: CUSTOM_CARD_ELEMENTS.WEAPON,
  EFFECT: ["PHYSICAL"],
  DEFENSE: ["PHYSICAL"],
  SUPPORT: ["PHYSICAL"]
} as const satisfies Record<CustomMiracleForm, readonly Element[]>;

export const MAX_CUSTOM_CARD_SPECIALS = 3;
/**
 * The effects of standard cards that a custom card can have (docs/CARD_SCHEMA.md
 * 9.10), in the order in which every card keeps them. It follows the rules: an
 * attack is filtered before it is stopped, and a hand is redrawn after that.
 */
export const CUSTOM_CARD_SPECIALS = [
  "ATTACK_TWICE",
  "DOUBLE_ATTACK",
  "ATTACK_EVERY_ENEMY",
  "ABSORB_HP",
  "DEAL_SAME_DAMAGE",
  "CUT_COST",
  "SET_ELEMENT",
  "FILTER_ATTACK_ELEMENT",
  "BLOCK_WEAPON",
  "REFLECT_WEAPON",
  "BOUNCE_WEAPON",
  "BLOCK_MIRACLE",
  "REFLECT_MIRACLE",
  "BOUNCE_MIRACLE",
  "REFLECT_ANYTHING",
  "REDRAW_HAND",
  "CALL_PHENOMENON"
] as const satisfies readonly (SpecialEffectOperation | "SET_ELEMENT")[];
export type CustomCardSpecial = (typeof CUSTOM_CARD_SPECIALS)[number];

/** A card has at most one of these. */
export const CUSTOM_WEAPON_ANSWERS = [
  "BLOCK_WEAPON",
  "REFLECT_WEAPON",
  "BOUNCE_WEAPON"
] as const satisfies readonly CustomCardSpecial[];
/** A card has at most one of these. */
export const CUSTOM_MIRACLE_ANSWERS = [
  "BLOCK_MIRACLE",
  "REFLECT_MIRACLE",
  "BOUNCE_MIRACLE"
] as const satisfies readonly CustomCardSpecial[];

/** The specials each kind of card can have. */
export const CUSTOM_CARD_SPECIALS_BY_KIND: Readonly<
  Record<CustomCardKind, readonly CustomCardSpecial[]>
> = {
  WEAPON: [
    "ATTACK_TWICE",
    "DOUBLE_ATTACK",
    "ATTACK_EVERY_ENEMY",
    "ABSORB_HP",
    "DEAL_SAME_DAMAGE",
    "CUT_COST",
    "SET_ELEMENT",
    ...CUSTOM_WEAPON_ANSWERS,
    ...CUSTOM_MIRACLE_ANSWERS
  ],
  ARMOR: [
    "CUT_COST",
    "FILTER_ATTACK_ELEMENT",
    ...CUSTOM_WEAPON_ANSWERS,
    ...CUSTOM_MIRACLE_ANSWERS,
    "REFLECT_ANYTHING",
    "REDRAW_HAND"
  ],
  GOODS: ["CUT_COST", "CALL_PHENOMENON"],
  ATTACK_MIRACLE: [
    "ATTACK_TWICE",
    "DOUBLE_ATTACK",
    "ATTACK_EVERY_ENEMY",
    "ABSORB_HP",
    "DEAL_SAME_DAMAGE"
  ],
  EFFECT_MIRACLE: [],
  DEFENSE_MIRACLE: [
    ...CUSTOM_WEAPON_ANSWERS,
    ...CUSTOM_MIRACLE_ANSWERS,
    "REFLECT_ANYTHING"
  ],
  SUPPORT_MIRACLE: ["DOUBLE_ATTACK", "ATTACK_EVERY_ENEMY"]
};

/** The elements that an additive weapon can give to the whole attack. */
export const CUSTOM_SET_ELEMENTS = [
  "FIRE",
  "WATER",
  "WOOD",
  "EARTH"
] as const satisfies readonly Element[];

const CUSTOM_CARD_ID_PATTERN = /^custom-[a-z0-9]{1,24}$/u;

export type CustomCardCategory = keyof typeof CUSTOM_CARD_ELEMENTS;
export type CustomMiracleForm = (typeof ALL_MIRACLE_FORMS)[number];
/** What decides the fields and the moments of a card. */
export type CustomCardKind =
  | CustomCardCategory
  | `${CustomMiracleForm}_MIRACLE`;

type CustomCardOf<C extends CustomCardCategory, Fields> = {
  /** Unique only within its deck: another deck may use it differently. */
  cardDefinitionId: string;
  name: string;
  category: C;
  element: (typeof CUSTOM_CARD_ELEMENTS)[C][number];
  price: number;
  /** Only in a schemaVersion 3 deck; absent, never empty, without any. */
  specials?: CustomCardSpecial[];
  /** Required in a schemaVersion 3 deck and absent from a version 2 one. */
  effects?: CustomEffect[];
  /** Like `effects`. The SHA-256 of the picture, or null for the common art. */
  imageId?: string | null;
} & Fields;

export type CustomWeapon = CustomCardOf<"WEAPON", {
  attack: number;
  /** 「+攻」. Additive weapons always hit and carry no calamity. */
  additive: boolean;
  hitRate: (typeof CUSTOM_CARD_HIT_RATES)[number];
  /** Applied to a player whom the attack damages. */
  calamity: Calamity | null;
}>;

export type CustomArmor = CustomCardOf<"ARMOR", {
  /** 0 only for armor that stops, sends back or filters an attack. */
  defense: number;
}>;

export type CustomGoods = CustomCardOf<"GOODS", {
  hp: number;
  mp: number;
  cure: (typeof CUSTOM_CARD_CURES)[number];
}>;

type CustomMiracleOf<F extends CustomMiracleForm, Fields> = {
  cardDefinitionId: string;
  name: string;
  category: "MIRACLE";
  element: (typeof CUSTOM_MIRACLE_ELEMENTS)[F][number];
  mpCost: number;
  /**
   * An attack like that of a weapon, only the assembled effects, an answer to
   * attacks, or help for the attack of another card.
   */
  form: F;
  specials?: CustomCardSpecial[];
  effects: CustomEffect[];
  imageId: string | null;
} & Fields;

/** Only in a schemaVersion 3 deck. Like a standard miracle it has no price. */
export type CustomMiracle =
  | CustomMiracleOf<
      "ATTACK",
      Pick<CustomWeapon, "attack" | "hitRate" | "calamity">
    >
  | CustomMiracleOf<"EFFECT", unknown>
  | CustomMiracleOf<"DEFENSE" | "SUPPORT", { specials: CustomCardSpecial[] }>;

/** A card made by a player from fixed fields, never from raw instructions. */
export type CustomCard =
  | CustomWeapon
  | CustomArmor
  | CustomGoods
  | CustomMiracle;
/** The name from before miracles joined CustomCard. */
export type AnyCustomCard = CustomCard;

export type CustomCardIssueCode =
  | "CUSTOM_CARDS_NOT_ARRAY"
  | "CUSTOM_CARD_COUNT"
  | "CUSTOM_NOT_OBJECT"
  | "CUSTOM_UNKNOWN_FIELDS"
  | "CUSTOM_ID"
  | "CUSTOM_ID_DUPLICATED"
  | "CUSTOM_NAME"
  | "CUSTOM_NAME_DUPLICATED"
  | "CUSTOM_NAME_STANDARD"
  | "CUSTOM_CATEGORY"
  | "CUSTOM_ELEMENT"
  | "CUSTOM_PRICE"
  | "CUSTOM_ATTACK"
  | "CUSTOM_ADDITIVE"
  | "CUSTOM_HIT_RATE"
  | "CUSTOM_CALAMITY"
  | "CUSTOM_ADDITIVE_EFFECTS"
  | "CUSTOM_DEFENSE"
  | "CUSTOM_HP"
  | "CUSTOM_MP"
  | "CUSTOM_CURE"
  | "CUSTOM_NO_EFFECT"
  | "CUSTOM_IMAGE_ID"
  | "CUSTOM_MP_COST"
  | "CUSTOM_FORM"
  | "CUSTOM_SPECIALS_NOT_ARRAY"
  | "CUSTOM_SPECIAL_COUNT"
  | "CUSTOM_SPECIAL_UNKNOWN"
  | "CUSTOM_SPECIAL_DUPLICATED"
  | "CUSTOM_SPECIAL_CATEGORY"
  | "CUSTOM_SPECIAL_REQUIRED"
  | "CUSTOM_SPECIAL_CONFLICT"
  | "CUSTOM_SPECIAL_COST_REDRAW"
  | "CUSTOM_SPECIAL_HIT_RATE"
  | "CUSTOM_SPECIAL_ELEMENT"
  | "CUSTOM_SPECIAL_REFLECT_ANYTHING"
  | "CUSTOM_SPECIAL_NO_DEFENSE_EFFECTS"
  | "CUSTOM_SPECIAL_ALONE"
  | CustomEffectIssueCode;

/**
 * `index` is the position in `customCards`; the other indexes are those of an
 * effect issue.
 */
export type CustomCardIssue = {
  code: CustomCardIssueCode;
  message: string;
  index?: number;
} & Pick<CustomEffectIssue, "effectIndex" | "conditionIndex" | "actionIndex">;

/** The deck schema versions that can define custom cards. */
export type CustomCardsSchemaVersion = 2 | 3;

export type CustomCardsCheck = {
  issues: CustomCardIssue[];
  /** The cards without issues. */
  cards: CustomCard[];
  /** The category of every usable ID, also of cards that have other issues. */
  categories: ReadonlyMap<string, CustomCard["category"] | null>;
};

const BASE_KEYS = ["cardDefinitionId", "name", "category", "element"] as const;
const FIELD_KEYS: Readonly<Record<CustomCardKind, readonly string[]>> = {
  WEAPON: [...BASE_KEYS, "price", "attack", "additive", "hitRate", "calamity"],
  ARMOR: [...BASE_KEYS, "price", "defense"],
  GOODS: [...BASE_KEYS, "price", "hp", "mp", "cure"],
  ATTACK_MIRACLE: [
    ...BASE_KEYS, "mpCost", "form", "attack", "hitRate", "calamity"
  ],
  EFFECT_MIRACLE: [...BASE_KEYS, "mpCost", "form"],
  DEFENSE_MIRACLE: [...BASE_KEYS, "mpCost", "form"],
  SUPPORT_MIRACLE: [...BASE_KEYS, "mpCost", "form"]
};
const EFFECT_FIELD_KEYS = ["effects", "imageId", "specials"] as const;

const TEXTS: CardTextCatalog = JA_CARD_TEXT;

function standardName(definition: CardDefinition): string {
  return TEXTS[definition.nameTextKey.replace(/\.name$/u, "")]?.name ?? "";
}

const STANDARD_NAME_KEYS: ReadonlySet<string> = new Set(
  STANDARD_CARD_DEFINITIONS.map((definition) =>
    displayNameKey(standardName(definition))
  )
);

function oneOf<T>(values: readonly T[], value: unknown): T | undefined {
  return values.find((candidate) => candidate === value);
}

function isRecovery(value: unknown): value is number {
  return (
    isIntegerBetween(value, 0, 0) ||
    isIntegerBetween(value, MIN_CUSTOM_RECOVERY, MAX_CUSTOM_RECOVERY)
  );
}

type Report = (code: CustomCardIssueCode, problem: string) => void;

function checkAttack(
  value: Record<string, unknown>,
  report: Report
): Pick<CustomWeapon, "attack" | "hitRate" | "calamity"> | null {
  const attack = ownValue(value, "attack");
  const hitRate = oneOf(CUSTOM_CARD_HIT_RATES, ownValue(value, "hitRate"));
  const calamityValue = ownValue(value, "calamity");
  const calamity =
    calamityValue === null
      ? null
      : oneOf(CUSTOM_CARD_CALAMITIES, calamityValue);
  const attackIsValid = isIntegerBetween(attack, 1, MAX_CUSTOM_CARD_POWER);
  if (!attackIsValid) {
    report(
      "CUSTOM_ATTACK",
      `.attack must be an integer from 1 to ${MAX_CUSTOM_CARD_POWER}`
    );
  }
  if (hitRate === undefined) {
    report("CUSTOM_HIT_RATE", ".hitRate must be 25, 50, 75 or 100");
  }
  if (calamity === undefined) {
    report("CUSTOM_CALAMITY", ".calamity must be null or a calamity");
  }
  return attackIsValid && hitRate !== undefined && calamity !== undefined
    ? { attack, hitRate, calamity }
    : null;
}

function checkWeapon(
  value: Record<string, unknown>,
  report: Report
): Pick<CustomWeapon, "attack" | "additive" | "hitRate" | "calamity"> | null {
  const fields = checkAttack(value, report);
  const additive = ownValue(value, "additive");
  if (typeof additive !== "boolean") {
    report("CUSTOM_ADDITIVE", ".additive must be a boolean");
    return null;
  }
  if (fields === null) return null;
  const { attack, hitRate, calamity } = fields;
  if (additive && (hitRate !== 100 || calamity !== null)) {
    report(
      "CUSTOM_ADDITIVE_EFFECTS",
      " is additive, so its hitRate must be 100 and its calamity null"
    );
    return null;
  }
  return { attack, additive, hitRate, calamity };
}

/** Whether armor with these specials is of use without a defense value. */
function worksWithoutDefense(specials: readonly CustomCardSpecial[]): boolean {
  return (
    specials.includes("FILTER_ATTACK_ELEMENT") ||
    specials.includes("REFLECT_ANYTHING") ||
    CUSTOM_WEAPON_ANSWERS.some((answer) => specials.includes(answer)) ||
    CUSTOM_MIRACLE_ANSWERS.some((answer) => specials.includes(answer))
  );
}

function checkArmor(
  value: Record<string, unknown>,
  report: Report,
  specials: readonly CustomCardSpecial[]
): Pick<CustomArmor, "defense"> | null {
  const defense = ownValue(value, "defense");
  const minimum = worksWithoutDefense(specials) ? 0 : 1;
  if (isIntegerBetween(defense, minimum, MAX_CUSTOM_CARD_POWER)) {
    return { defense };
  }
  report(
    "CUSTOM_DEFENSE",
    `.defense must be an integer from ${minimum} to ${MAX_CUSTOM_CARD_POWER}`
  );
  return null;
}

function checkGoods(
  value: Record<string, unknown>,
  report: Report,
  hasEffects: boolean
): Pick<CustomGoods, "hp" | "mp" | "cure"> | null {
  const hp = ownValue(value, "hp");
  const mp = ownValue(value, "mp");
  const cure = oneOf(CUSTOM_CARD_CURES, ownValue(value, "cure"));
  const range =
    `must be 0 or an integer from ${MIN_CUSTOM_RECOVERY} to ${MAX_CUSTOM_RECOVERY}`;
  if (!isRecovery(hp)) report("CUSTOM_HP", `.hp ${range}`);
  if (!isRecovery(mp)) report("CUSTOM_MP", `.mp ${range}`);
  if (cure === undefined) {
    report("CUSTOM_CURE", ".cure must be NONE, MILD or ALL");
  }
  if (!isRecovery(hp) || !isRecovery(mp) || cure === undefined) return null;
  if (hp === 0 && mp === 0 && cure === "NONE" && !hasEffects) {
    report("CUSTOM_NO_EFFECT", " must have at least one effect");
    return null;
  }
  return { hp, mp, cure };
}

function checkMiracle(
  value: Record<string, unknown>,
  report: Report,
  form: CustomMiracleForm,
  hasEffects: boolean
): Record<string, unknown> | null {
  const mpCost = ownValue(value, "mpCost");
  const { min, max } = CUSTOM_MIRACLE_MP_COST;
  const mpCostIsValid = isIntegerBetween(mpCost, min, max);
  if (!mpCostIsValid) {
    report("CUSTOM_MP_COST", `.mpCost must be an integer from ${min} to ${max}`);
  }
  if (form === "DEFENSE" || form === "SUPPORT") {
    return mpCostIsValid ? { mpCost, form } : null;
  }
  if (form === "EFFECT") {
    if (!hasEffects) {
      report("CUSTOM_NO_EFFECT", " must have at least one effect");
    }
    return mpCostIsValid && hasEffects ? { mpCost, form } : null;
  }
  const attack = checkAttack(value, report);
  return mpCostIsValid && attack ? { mpCost, form, ...attack } : null;
}

/**
 * Validates the untrusted `specials` of a card and puts them in their order.
 * Null means that they could not be read; what they break is only reported.
 */
function checkSpecials(
  value: unknown,
  kind: CustomCardKind,
  report: Report
): CustomCardSpecial[] | null {
  if (value !== undefined && !Array.isArray(value)) {
    report("CUSTOM_SPECIALS_NOT_ARRAY", ".specials must be an array");
    return null;
  }
  const values: readonly unknown[] = value ?? [];
  if (values.length > MAX_CUSTOM_CARD_SPECIALS) {
    report(
      "CUSTOM_SPECIAL_COUNT",
      `.specials must have at most ${MAX_CUSTOM_CARD_SPECIALS} entries`
    );
    return null;
  }
  const found = new Set<CustomCardSpecial>();
  let readable = true;
  for (let index = 0; index < values.length; index += 1) {
    const special = oneOf(CUSTOM_CARD_SPECIALS, values[index]);
    if (special === undefined) {
      report("CUSTOM_SPECIAL_UNKNOWN", `.specials[${index}] is not a special`);
      readable = false;
    } else if (found.has(special)) {
      report("CUSTOM_SPECIAL_DUPLICATED", `.specials[${index}] is duplicated`);
    } else {
      if (!CUSTOM_CARD_SPECIALS_BY_KIND[kind].includes(special)) {
        report(
          "CUSTOM_SPECIAL_CATEGORY",
          `.specials[${index}] cannot belong to a card of kind ${kind}`
        );
      }
      found.add(special);
    }
  }
  if (!readable) return null;
  if (
    found.size === 0 &&
    (kind === "DEFENSE_MIRACLE" || kind === "SUPPORT_MIRACLE")
  ) {
    report("CUSTOM_SPECIAL_REQUIRED", ".specials must not be empty");
  }
  const weaponAnswers = CUSTOM_WEAPON_ANSWERS.filter((answer) =>
    found.has(answer)
  ).length;
  const miracleAnswers = CUSTOM_MIRACLE_ANSWERS.filter((answer) =>
    found.has(answer)
  ).length;
  if (
    weaponAnswers > 1 ||
    miracleAnswers > 1 ||
    (found.has("REFLECT_ANYTHING") && weaponAnswers + miracleAnswers > 0)
  ) {
    report(
      "CUSTOM_SPECIAL_CONFLICT",
      ".specials must answer weapons and miracles in one way each"
    );
  }
  if (found.has("CUT_COST") && found.has("REDRAW_HAND")) {
    // Armor that only pays for a miracle would not redraw the hand.
    report(
      "CUSTOM_SPECIAL_COST_REDRAW",
      ".specials cannot have both CUT_COST and REDRAW_HAND"
    );
  }
  return CUSTOM_CARD_SPECIALS.filter((special) => found.has(special));
}

/** What the specials of a card do not allow in its other fields. */
function checkSpecialFields(
  value: Record<string, unknown>,
  report: Report,
  kind: CustomCardKind,
  specials: readonly CustomCardSpecial[],
  hasEffects: boolean
): void {
  const has = (special: CustomCardSpecial): boolean =>
    specials.includes(special) &&
    CUSTOM_CARD_SPECIALS_BY_KIND[kind].includes(special);
  const hitRate = ownValue(value, "hitRate");
  if (
    has("ATTACK_EVERY_ENEMY") &&
    oneOf(CUSTOM_CARD_HIT_RATES, hitRate) !== undefined &&
    hitRate !== 100
  ) {
    // Such an attack is aimed at every enemy already.
    report(
      "CUSTOM_SPECIAL_HIT_RATE",
      ".hitRate must be 100 with ATTACK_EVERY_ENEMY"
    );
  }
  if (
    has("SET_ELEMENT") &&
    (ownValue(value, "additive") !== true ||
      oneOf<Element>(
        CUSTOM_SET_ELEMENTS,
        ownValue(value, "element") as Element
      ) === undefined)
  ) {
    report(
      "CUSTOM_SPECIAL_ELEMENT",
      ` must be additive and ${CUSTOM_SET_ELEMENTS.join(", ")} with SET_ELEMENT`
    );
  }
  const defense = ownValue(value, "defense");
  if (kind === "ARMOR" && has("REFLECT_ANYTHING")) {
    // It always sends the attack back, so nothing else would ever happen.
    if (defense !== 0 || hasEffects) {
      report(
        "CUSTOM_SPECIAL_REFLECT_ANYTHING",
        " must have defense 0 and no effects with REFLECT_ANYTHING"
      );
    }
  } else if (
    kind === "ARMOR" &&
    defense === 0 &&
    hasEffects &&
    worksWithoutDefense(specials) &&
    !has("FILTER_ATTACK_ELEMENT")
  ) {
    report(
      "CUSTOM_SPECIAL_NO_DEFENSE_EFFECTS",
      " must have no effects without a defense or FILTER_ATTACK_ELEMENT"
    );
  }
  if (
    kind === "GOODS" &&
    (has("CUT_COST") || has("CALL_PHENOMENON")) &&
    (specials.length > 1 ||
      hasEffects ||
      ownValue(value, "hp") !== 0 ||
      ownValue(value, "mp") !== 0 ||
      ownValue(value, "cure") !== "NONE")
  ) {
    report("CUSTOM_SPECIAL_ALONE", " can have nothing else beside its special");
  }
}

/** The kind of a finished card. */
export function customCardKind(card: CustomCard): CustomCardKind {
  return card.category === "MIRACLE" ? `${card.form}_MIRACLE` : card.category;
}

/** The elements that a card of this kind can have. */
export function customCardElements(kind: CustomCardKind): readonly Element[] {
  switch (kind) {
    case "ATTACK_MIRACLE":
      return CUSTOM_MIRACLE_ELEMENTS.ATTACK;
    case "EFFECT_MIRACLE":
      return CUSTOM_MIRACLE_ELEMENTS.EFFECT;
    case "DEFENSE_MIRACLE":
      return CUSTOM_MIRACLE_ELEMENTS.DEFENSE;
    case "SUPPORT_MIRACLE":
      return CUSTOM_MIRACLE_ELEMENTS.SUPPORT;
    default:
      return CUSTOM_CARD_ELEMENTS[kind];
  }
}

/**
 * The cards in the oldest schema version, from the minimum on, that can hold
 * all of them. Version 3 requires `effects` and `imageId` on every card and
 * version 2 has neither. An empty list of specials is left out of both.
 */
export function versionedCustomCards(
  cards: readonly CustomCard[],
  minimumVersion: CustomCardsSchemaVersion = 2
): { schemaVersion: CustomCardsSchemaVersion; customCards: CustomCard[] } {
  const isPlain = (card: CustomCard): boolean =>
    card.category !== "MIRACLE" &&
    !card.effects?.length &&
    !card.specials?.length &&
    (card.imageId ?? null) === null;
  if (minimumVersion === 3 || !cards.every(isPlain)) {
    return {
      schemaVersion: 3,
      customCards: cards.map((card) => {
        const complete = {
          ...card,
          effects: card.effects ?? [],
          imageId: card.imageId ?? null
        };
        if (!complete.specials?.length) {
          delete (complete as Partial<CustomCard>).specials;
        }
        return complete;
      })
    };
  }
  return {
    schemaVersion: 2,
    customCards: cards.map((card) => {
      const plain = { ...card } as Partial<CustomCard>;
      delete plain.effects;
      delete plain.imageId;
      delete plain.specials;
      return plain as CustomCard;
    })
  };
}

function kindOf(
  category: CustomCard["category"],
  form: CustomMiracleForm | undefined
): CustomCardKind | null {
  if (category !== "MIRACLE") return category;
  if (form === undefined) return null;
  return `${form}_MIRACLE`;
}

/** Validates the untrusted `customCards` of a deck and copies its cards. */
export function checkCustomCards(
  value: unknown,
  schemaVersion: CustomCardsSchemaVersion = 2
): CustomCardsCheck {
  const issues: CustomCardIssue[] = [];
  const cards: CustomCard[] = [];
  const categories = new Map<string, CustomCard["category"] | null>();
  if (!Array.isArray(value)) {
    issues.push({
      code: "CUSTOM_CARDS_NOT_ARRAY",
      message: "customCards must be an array"
    });
    return { issues, cards, categories };
  }
  if (value.length < 1 || value.length > MAX_CUSTOM_CARDS) {
    issues.push({
      code: "CUSTOM_CARD_COUNT",
      message: `customCards must have 1 to ${MAX_CUSTOM_CARDS} entries`
    });
    return { issues, cards, categories };
  }
  const nameKeys = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const issueCountBefore = issues.length;
    const report: Report = (code, problem) => {
      issues.push({
        code,
        message: `customCards[${index}]${problem}`,
        index
      });
    };
    const entry: unknown = value[index];
    if (!isRecord(entry)) {
      report("CUSTOM_NOT_OBJECT", " must be an object");
      continue;
    }
    const categoryValue = ownValue(entry, "category");
    const category =
      categoryValue === "WEAPON" ||
      categoryValue === "ARMOR" ||
      categoryValue === "GOODS" ||
      (categoryValue === "MIRACLE" && schemaVersion === 3)
        ? categoryValue
        : null;

    const cardDefinitionId = ownValue(entry, "cardDefinitionId");
    if (
      typeof cardDefinitionId !== "string" ||
      !CUSTOM_CARD_ID_PATTERN.test(cardDefinitionId) ||
      CARD_DEFINITIONS_BY_ID.has(cardDefinitionId)
    ) {
      report(
        "CUSTOM_ID",
        ".cardDefinitionId must be custom- and 1 to 24 characters of a-z or 0-9"
      );
    } else if (categories.has(cardDefinitionId)) {
      report("CUSTOM_ID_DUPLICATED", ".cardDefinitionId is duplicated");
    } else {
      categories.set(cardDefinitionId, category);
    }

    const name = ownValue(entry, "name");
    if (!isDisplayName(name, MAX_CUSTOM_CARD_NAME_LENGTH)) {
      report(
        "CUSTOM_NAME",
        `.name must be 1 to ${MAX_CUSTOM_CARD_NAME_LENGTH} characters with something visible and without surrounding spaces, control or bidirectional characters`
      );
    } else {
      const key = displayNameKey(name);
      if (STANDARD_NAME_KEYS.has(key)) {
        report("CUSTOM_NAME_STANDARD", ".name is the name of a standard card");
      } else if (nameKeys.has(key)) {
        report("CUSTOM_NAME_DUPLICATED", ".name is duplicated");
      }
      nameKeys.add(key);
    }

    if (category === null) {
      report(
        "CUSTOM_CATEGORY",
        schemaVersion === 3
          ? ".category must be WEAPON, ARMOR, GOODS or MIRACLE"
          : ".category must be WEAPON, ARMOR or GOODS"
      );
      continue;
    }
    const form =
      category === "MIRACLE"
        ? oneOf(ALL_MIRACLE_FORMS, ownValue(entry, "form"))
        : undefined;
    const kind = kindOf(category, form);
    if (kind === null) {
      report(
        "CUSTOM_FORM",
        `.form must be ${ALL_MIRACLE_FORMS.join(", ")}`
      );
      continue;
    }
    const allowedKeys =
      schemaVersion === 3
        ? [...FIELD_KEYS[kind], ...EFFECT_FIELD_KEYS]
        : FIELD_KEYS[kind];
    if (hasUnknownKeys(entry, allowedKeys)) {
      report("CUSTOM_UNKNOWN_FIELDS", " has unknown fields");
    }
    const elements = customCardElements(kind);
    const element = oneOf(elements, ownValue(entry, "element"));
    if (element === undefined) {
      report("CUSTOM_ELEMENT", `.element must be ${elements.join(", ")}`);
    }
    const price = ownValue(entry, "price");
    const maximumPrice =
      category === "GOODS"
        ? MAX_CUSTOM_GOODS_PRICE
        : MAX_CUSTOM_EQUIPMENT_PRICE;
    if (
      category !== "MIRACLE" &&
      !isIntegerBetween(price, 1, maximumPrice)
    ) {
      report(
        "CUSTOM_PRICE",
        `.price must be an integer from 1 to ${maximumPrice}`
      );
    }
    let effectFields:
      | { effects: CustomEffect[]; imageId: string | null }
      | null = null;
    let hasEffects = false;
    let hasSpecials = false;
    let specials: CustomCardSpecial[] = [];
    if (schemaVersion === 3) {
      const effectsValue = ownValue(entry, "effects");
      // Broken effects are reported as such, not also as a missing effect.
      hasEffects = Array.isArray(effectsValue) && effectsValue.length > 0;
      const checked = checkCustomEffects(effectsValue, kind);
      for (const { message, ...issue } of checked.issues) {
        issues.push({
          ...issue,
          message: `customCards[${index}].${message}`,
          index
        });
      }
      const imageId = ownValue(entry, "imageId");
      if (imageId !== null && !isCustomImageId(imageId)) {
        report(
          "CUSTOM_IMAGE_ID",
          ".imageId must be null or a SHA-256 in lowercase hexadecimal"
        );
      } else if (checked.effects) {
        effectFields = { effects: checked.effects, imageId };
      }
      const specialsValue = ownValue(entry, "specials");
      // As with effects, broken specials are not also reported as missing.
      hasSpecials = Array.isArray(specialsValue) && specialsValue.length > 0;
      specials = checkSpecials(specialsValue, kind, report) ?? [];
      checkSpecialFields(entry, report, kind, specials, hasEffects);
    }
    const fields =
      category === "WEAPON"
        ? checkWeapon(entry, report)
        : category === "ARMOR"
          ? checkArmor(entry, report, specials)
          : category === "GOODS"
            ? checkGoods(entry, report, hasEffects || hasSpecials)
            : checkMiracle(entry, report, form!, hasEffects);
    if (fields !== null && issues.length === issueCountBefore) {
      cards.push({
        cardDefinitionId,
        name,
        category,
        element,
        ...(category === "MIRACLE" ? {} : { price }),
        ...fields,
        ...(specials.length > 0 ? { specials } : {}),
        ...effectFields
      } as CustomCard);
    }
  }
  return { issues, cards, categories };
}

function attackInstructions(
  { attack, hitRate, calamity }: Pick<
    CustomWeapon,
    "attack" | "hitRate" | "calamity"
  >,
  additive: boolean
): EffectInstruction[] {
  return [
    { kind: "ATTACK", amount: attack, additive },
    ...(hitRate === 100
      ? []
      : [{ kind: "HIT_RATE" as const, percent: hitRate }]),
    ...(calamity === null
      ? []
      : [{
          kind: "ADD_CALAMITY" as const,
          calamity,
          timing: "ON_DAMAGE" as const
        }])
  ];
}

function basicInstructions(card: CustomCard): EffectInstruction[] {
  switch (card.category) {
    case "WEAPON":
      return attackInstructions(card, card.additive);
    case "MIRACLE":
      return card.form === "ATTACK" ? attackInstructions(card, false) : [];
    case "ARMOR":
      return card.defense === 0
        ? []
        : [{ kind: "DEFENSE", amount: card.defense }];
    case "GOODS":
      return [
        ...(card.hp === 0
          ? []
          : [{ kind: "BOOST_HP" as const, amount: card.hp }]),
        ...(card.mp === 0
          ? []
          : [{ kind: "BOOST_MP" as const, amount: card.mp }]),
        ...(card.cure === "NONE"
          ? []
          : [{ kind: "REMOVE_CALAMITIES" as const, scope: card.cure }])
      ];
  }
}

/** As in the standard catalog, the specials follow the basic performance. */
function customCardInstructions(card: CustomCard): EffectInstruction[] {
  return [
    ...basicInstructions(card),
    ...(card.specials ?? []).map((special): EffectInstruction =>
      special === "SET_ELEMENT"
        ? { kind: special, element: card.element }
        : { kind: "SPECIAL", operation: special }
    )
  ];
}

/** The definition the rules engine plays, like that of a standard card. */
export function customCardDefinition(card: CustomCard): CardDefinition {
  return {
    cardDefinitionId: card.cardDefinitionId,
    category: card.category,
    element: card.element,
    nameTextKey: `card.${card.cardDefinitionId}.name`,
    effectTextKey: `card.${card.cardDefinitionId}.effect`,
    ...(card.category === "MIRACLE"
      ? { mpCost: card.mpCost }
      : { price: card.price }),
    instructions: customCardInstructions(card),
    ...(card.effects?.length
      ? { effects: structuredClone(card.effects) }
      : {})
  };
}

/** The wording of the standard catalog, where a slash also breaks a line. */
export const CUSTOM_CARD_SPECIAL_TEXTS: Readonly<
  Record<Exclude<CustomCardSpecial, "SET_ELEMENT">, string>
> = {
  ATTACK_TWICE: "二回攻撃する",
  DOUBLE_ATTACK: "攻撃力を倍にする",
  ATTACK_EVERY_ENEMY: "すべての敵に / 攻撃する",
  ABSORB_HP: "HPを吸収する",
  // The catalog omits that it is the power, whatever damage was dealt.
  DEAL_SAME_DAMAGE: "使用者に攻撃力と同じダメージ",
  CUT_COST: "消費なしで奇跡を起こす",
  FILTER_ATTACK_ELEMENT: "攻撃の属性を / こし取る",
  BLOCK_WEAPON: "無属性武器を止める",
  REFLECT_WEAPON: "無属性武器をはね返す",
  BOUNCE_WEAPON: "無属性武器を弾く",
  BLOCK_MIRACLE: "奇跡を止める",
  REFLECT_MIRACLE: "奇跡をはね返す",
  BOUNCE_MIRACLE: "奇跡を弾く",
  REFLECT_ANYTHING: "何でもはね返す",
  REDRAW_HAND: "使用者に神器一新",
  CALL_PHENOMENON: "超常現象が起こる"
};
const ELEMENT_NAMES: Readonly<Record<Element, string>> = {
  PHYSICAL: "無属性",
  FIRE: "火属性",
  WATER: "水属性",
  WOOD: "木属性",
  EARTH: "土属性",
  LIGHT: "光属性",
  DARK: "闇属性"
};

/**
 * The texts of a custom card. The effect is always generated, in the wording
 * of the standard catalog, so that it cannot disagree with what the card does.
 */
export function customCardText(
  card: CustomCard
): { name: string; effect: string } {
  const parts = customCardInstructions(card).map((instruction) => {
    switch (instruction.kind) {
      case "ATTACK":
        return `${instruction.additive ? "+" : ""}攻${instruction.amount}`;
      case "HIT_RATE":
        return `命中${instruction.percent}%`;
      case "ADD_CALAMITY":
        return `ダメージで${CUSTOM_CALAMITY_NAMES[instruction.calamity]}`;
      case "DEFENSE":
        return `守${instruction.amount}`;
      case "BOOST_HP":
        return `+HP${instruction.amount}`;
      case "BOOST_MP":
        return `+MP${instruction.amount}`;
      case "REMOVE_CALAMITIES":
        return instruction.scope === "ALL"
          ? "すべての / 災いを払う"
          : "風邪 熱病 霧 閃光 / の災いを払う";
      case "SET_ELEMENT":
        return `${ELEMENT_NAMES[instruction.element]}に染める`;
      case "SPECIAL": {
        const special = card.specials?.find(
          (candidate) => candidate === instruction.operation
        );
        if (special !== undefined && special !== "SET_ELEMENT") {
          return CUSTOM_CARD_SPECIAL_TEXTS[special];
        }
        throw new Error(`Custom cards have no ${instruction.operation} effect`);
      }
      default:
        throw new Error(`Custom cards have no ${instruction.kind} effect`);
    }
  });
  parts.push(...(card.effects ?? []).map(customEffectText));
  return { name: card.name, effect: parts.join(" / ") };
}

/** A standard card, or one of the custom cards that belong to the match. */
export function findCardDefinition(
  cardDefinitionId: string,
  customCards: readonly CustomCard[] = []
): CardDefinition | undefined {
  const standard = CARD_DEFINITIONS_BY_ID.get(cardDefinitionId);
  if (standard) return standard;
  const custom = customCards.find(
    (card) => card.cardDefinitionId === cardDefinitionId
  );
  return custom && customCardDefinition(custom);
}
