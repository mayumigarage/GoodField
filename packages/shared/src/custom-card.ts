import type {
  Calamity,
  CardDefinition,
  CardTextCatalog,
  EffectInstruction,
  Element
} from "./card-types.ts";
import {
  CARD_DEFINITIONS_BY_ID,
  JA_CARD_TEXT,
  STANDARD_CARD_DEFINITIONS
} from "./cards.ts";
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
export const CUSTOM_CARD_CALAMITIES = [
  "COLD",
  "FEVER",
  "HELL_SICKNESS",
  "HEAVEN_SICKNESS",
  "FOG",
  "FLASH",
  "DREAM",
  "DARK_CLOUD"
] as const satisfies readonly Calamity[];
/**
 * The elements each category can have. As in the standard catalog, no dark
 * card has a defense value and every goods card is physical.
 */
export const CUSTOM_CARD_ELEMENTS = {
  WEAPON: ["PHYSICAL", "FIRE", "WATER", "WOOD", "EARTH", "LIGHT", "DARK"],
  ARMOR: ["PHYSICAL", "FIRE", "WATER", "WOOD", "EARTH", "LIGHT"],
  GOODS: ["PHYSICAL"]
} as const satisfies Record<string, readonly Element[]>;

const CUSTOM_CARD_ID_PATTERN = /^custom-[a-z0-9]{1,24}$/u;

export type CustomCardCategory = keyof typeof CUSTOM_CARD_ELEMENTS;

type CustomCardOf<C extends CustomCardCategory, Fields> = {
  /** Unique only within its deck: another deck may use it differently. */
  cardDefinitionId: string;
  name: string;
  category: C;
  element: (typeof CUSTOM_CARD_ELEMENTS)[C][number];
  price: number;
} & Fields;

export type CustomWeapon = CustomCardOf<"WEAPON", {
  attack: number;
  /** 「+攻」. Additive weapons always hit and carry no calamity. */
  additive: boolean;
  hitRate: (typeof CUSTOM_CARD_HIT_RATES)[number];
  /** Applied to a player whom the attack damages. */
  calamity: Calamity | null;
}>;

export type CustomArmor = CustomCardOf<"ARMOR", { defense: number }>;

export type CustomGoods = CustomCardOf<"GOODS", {
  hp: number;
  mp: number;
  cure: (typeof CUSTOM_CARD_CURES)[number];
}>;

/** A card made by a player from fixed fields, never from raw instructions. */
export type CustomCard = CustomWeapon | CustomArmor | CustomGoods;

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
  | "CUSTOM_NO_EFFECT";

/** `index` is the position in `customCards`. */
export type CustomCardIssue = {
  code: CustomCardIssueCode;
  message: string;
  index?: number;
};

export type CustomCardsCheck = {
  issues: CustomCardIssue[];
  /** The cards without issues. */
  cards: CustomCard[];
  /** The category of every usable ID, also of cards that have other issues. */
  categories: ReadonlyMap<string, CustomCardCategory | null>;
};

const BASE_KEYS = [
  "cardDefinitionId",
  "name",
  "category",
  "element",
  "price"
] as const;
const FIELD_KEYS: Readonly<Record<CustomCardCategory, readonly string[]>> = {
  WEAPON: [...BASE_KEYS, "attack", "additive", "hitRate", "calamity"],
  ARMOR: [...BASE_KEYS, "defense"],
  GOODS: [...BASE_KEYS, "hp", "mp", "cure"]
};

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

function checkWeapon(
  value: Record<string, unknown>,
  report: Report
): Pick<CustomWeapon, "attack" | "additive" | "hitRate" | "calamity"> | null {
  const attack = ownValue(value, "attack");
  const additive = ownValue(value, "additive");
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
  if (typeof additive !== "boolean") {
    report("CUSTOM_ADDITIVE", ".additive must be a boolean");
  }
  if (hitRate === undefined) {
    report("CUSTOM_HIT_RATE", ".hitRate must be 25, 50, 75 or 100");
  }
  if (calamity === undefined) {
    report("CUSTOM_CALAMITY", ".calamity must be null or a calamity");
  }
  if (
    !attackIsValid ||
    typeof additive !== "boolean" ||
    hitRate === undefined ||
    calamity === undefined
  ) {
    return null;
  }
  if (additive && (hitRate !== 100 || calamity !== null)) {
    report(
      "CUSTOM_ADDITIVE_EFFECTS",
      " is additive, so its hitRate must be 100 and its calamity null"
    );
    return null;
  }
  return { attack, additive, hitRate, calamity };
}

function checkArmor(
  value: Record<string, unknown>,
  report: Report
): Pick<CustomArmor, "defense"> | null {
  const defense = ownValue(value, "defense");
  if (isIntegerBetween(defense, 1, MAX_CUSTOM_CARD_POWER)) return { defense };
  report(
    "CUSTOM_DEFENSE",
    `.defense must be an integer from 1 to ${MAX_CUSTOM_CARD_POWER}`
  );
  return null;
}

function checkGoods(
  value: Record<string, unknown>,
  report: Report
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
  if (hp === 0 && mp === 0 && cure === "NONE") {
    report("CUSTOM_NO_EFFECT", " must have at least one effect");
    return null;
  }
  return { hp, mp, cure };
}

/** Validates the untrusted `customCards` of a deck and copies its cards. */
export function checkCustomCards(value: unknown): CustomCardsCheck {
  const issues: CustomCardIssue[] = [];
  const cards: CustomCard[] = [];
  const categories = new Map<string, CustomCardCategory | null>();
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
      issues.push({ code, message: `customCards[${index}]${problem}`, index });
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
      categoryValue === "GOODS"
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
      report("CUSTOM_CATEGORY", ".category must be WEAPON, ARMOR or GOODS");
      continue;
    }
    if (hasUnknownKeys(entry, FIELD_KEYS[category])) {
      report("CUSTOM_UNKNOWN_FIELDS", " has unknown fields");
    }
    const elements: readonly Element[] = CUSTOM_CARD_ELEMENTS[category];
    const element = oneOf(elements, ownValue(entry, "element"));
    if (element === undefined) {
      report("CUSTOM_ELEMENT", `.element must be ${elements.join(", ")}`);
    }
    const price = ownValue(entry, "price");
    const maximumPrice =
      category === "GOODS"
        ? MAX_CUSTOM_GOODS_PRICE
        : MAX_CUSTOM_EQUIPMENT_PRICE;
    if (!isIntegerBetween(price, 1, maximumPrice)) {
      report(
        "CUSTOM_PRICE",
        `.price must be an integer from 1 to ${maximumPrice}`
      );
    }
    const fields =
      category === "WEAPON"
        ? checkWeapon(entry, report)
        : category === "ARMOR"
          ? checkArmor(entry, report)
          : checkGoods(entry, report);
    if (fields !== null && issues.length === issueCountBefore) {
      cards.push({
        cardDefinitionId,
        name,
        category,
        element,
        price,
        ...fields
      } as CustomCard);
    }
  }
  return { issues, cards, categories };
}

function customCardInstructions(card: CustomCard): EffectInstruction[] {
  switch (card.category) {
    case "WEAPON":
      return [
        { kind: "ATTACK", amount: card.attack, additive: card.additive },
        ...(card.hitRate === 100
          ? []
          : [{ kind: "HIT_RATE" as const, percent: card.hitRate }]),
        ...(card.calamity === null
          ? []
          : [{
              kind: "ADD_CALAMITY" as const,
              calamity: card.calamity,
              timing: "ON_DAMAGE" as const
            }])
      ];
    case "ARMOR":
      return [{ kind: "DEFENSE", amount: card.defense }];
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

/** The definition the rules engine plays, like that of a standard card. */
export function customCardDefinition(card: CustomCard): CardDefinition {
  return {
    cardDefinitionId: card.cardDefinitionId,
    category: card.category,
    element: card.element,
    nameTextKey: `card.${card.cardDefinitionId}.name`,
    effectTextKey: `card.${card.cardDefinitionId}.effect`,
    price: card.price,
    instructions: customCardInstructions(card)
  };
}

const CALAMITY_NAMES: Readonly<Record<Calamity, string>> = {
  COLD: "風邪",
  FEVER: "熱病",
  HELL_SICKNESS: "地獄病",
  HEAVEN_SICKNESS: "天国病",
  FOG: "霧",
  FLASH: "閃光",
  DREAM: "夢",
  DARK_CLOUD: "暗雲"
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
        return `ダメージで${CALAMITY_NAMES[instruction.calamity]}`;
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
      default:
        throw new Error(`Custom cards have no ${instruction.kind} effect`);
    }
  });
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
