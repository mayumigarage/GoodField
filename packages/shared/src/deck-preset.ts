import type { CardCategory, CardDefinition } from "./card-types.ts";
import {
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL,
  attackStandsAlone
} from "./cards.ts";
import {
  checkCustomCards,
  customCardDefinition,
  findCardDefinition
} from "./custom-card.ts";
import type {
  CustomCard,
  CustomCardIssueCode,
  CustomCardsCheck
} from "./custom-card.ts";
import {
  hasUnknownKeys,
  isDisplayName,
  isIntegerBetween,
  isPlainText,
  isRecord,
  ownValue
} from "./input-checks.ts";
import type { WeightedCandidate } from "./rng.ts";

/** A deck of standard cards only. */
export const DECK_PRESET_SCHEMA_VERSION = 1;
/** A deck that also defines custom cards. */
export const CUSTOM_DECK_PRESET_SCHEMA_VERSION = 2;
/** A deck whose custom cards can have assembled effects. */
export const EFFECT_DECK_PRESET_SCHEMA_VERSION = 3;
export const STANDARD_DECK_PRESET_ID = "official-standard";
export const MAX_DECK_NAME_LENGTH = 20;
export const MAX_DECK_DESCRIPTION_LENGTH = 100;
export const MAX_DECK_CARD_WEIGHT = 100;

const MAX_CARD_POOL_VERSION_LENGTH = 64;
const PRESET_ID_PATTERN = /^[a-z0-9-]{1,40}$/u;
const PRESET_KEYS = [
  "schemaVersion",
  "presetId",
  "name",
  "description",
  "cardPoolVersion",
  "cards"
] as const;
const CUSTOM_PRESET_KEYS = [...PRESET_KEYS, "customCards"] as const;
const CARD_ENTRY_KEYS = ["cardDefinitionId", "weight"] as const;

export type DeckCardEntry = {
  cardDefinitionId: string;
  weight: number;
};

type DeckPresetBase = {
  presetId: string;
  name: string;
  description: string;
  cardPoolVersion: string;
  cards: DeckCardEntry[];
};

export type StandardCardsDeckPreset = DeckPresetBase & {
  schemaVersion: typeof DECK_PRESET_SCHEMA_VERSION;
};

export type CustomCardsDeckPreset = DeckPresetBase & {
  schemaVersion:
    | typeof CUSTOM_DECK_PRESET_SCHEMA_VERSION
    | typeof EFFECT_DECK_PRESET_SCHEMA_VERSION;
  /** Cards missing from `cards` are drafts that are never granted. */
  customCards: CustomCard[];
};

export type DeckPreset = StandardCardsDeckPreset | CustomCardsDeckPreset;

export type DeckPresetValidation =
  | { ok: true; preset: DeckPreset }
  | { ok: false; errors: string[] };

export type DeckPresetIssueCode =
  | "NOT_OBJECT"
  | "UNKNOWN_FIELDS"
  | "SCHEMA_VERSION"
  | "PRESET_ID"
  | "NAME"
  | "DESCRIPTION"
  | "CARD_POOL_VERSION"
  | "CARDS_NOT_ARRAY"
  | "CARD_COUNT"
  | "NO_STANDALONE_WEAPON"
  | "ENTRY_NOT_OBJECT"
  | "ENTRY_UNKNOWN_FIELDS"
  | "ENTRY_CARD"
  | "ENTRY_DUPLICATED"
  | "ENTRY_WEIGHT"
  | CustomCardIssueCode;

/**
 * One broken rule. `index` is the position in `cards` for ENTRY_ codes and in
 * `customCards` for CUSTOM_ codes.
 */
export type DeckPresetIssue = {
  code: DeckPresetIssueCode;
  message: string;
  index?: number;
};

const GRANTABLE_CARDS_BY_ID: ReadonlyMap<string, CardDefinition> = new Map(
  NORMAL_GRANT_POOL.map(({ key, value }) => [key, value])
);

function sortedCards<T extends { cardDefinitionId: string }>(
  cards: readonly T[]
): T[] {
  return [...cards].sort((left, right) =>
    left.cardDefinitionId < right.cardDefinitionId
      ? -1
      : left.cardDefinitionId > right.cardDefinitionId
        ? 1
        : 0
  );
}

/** Official presets are shared by every match, so they must never be mutated. */
function freezePreset(preset: DeckPreset): DeckPreset {
  for (const entry of preset.cards) Object.freeze(entry);
  Object.freeze(preset.cards);
  return Object.freeze(preset);
}

export const STANDARD_DECK_PRESET: DeckPreset = freezePreset({
  schemaVersion: DECK_PRESET_SCHEMA_VERSION,
  presetId: STANDARD_DECK_PRESET_ID,
  name: "標準",
  description: "標準のカードと出やすさ",
  cardPoolVersion: CARD_POOL_VERSION,
  cards: sortedCards(
    NORMAL_GRANT_POOL.map(({ key, weight }) => ({
      cardDefinitionId: key,
      weight
    }))
  )
});

/** The standard deck with every card of one category made more likely. */
function boostedPreset(
  presetId: string,
  name: string,
  description: string,
  category: CardCategory,
  factor: number
): DeckPreset {
  return freezePreset({
    schemaVersion: DECK_PRESET_SCHEMA_VERSION,
    presetId,
    name,
    description,
    cardPoolVersion: CARD_POOL_VERSION,
    cards: STANDARD_DECK_PRESET.cards.map(({ cardDefinitionId, weight }) => ({
      cardDefinitionId,
      weight:
        GRANTABLE_CARDS_BY_ID.get(cardDefinitionId)?.category === category
          ? weight * factor
          : weight
    }))
  });
}

export const OFFICIAL_DECK_PRESETS: readonly DeckPreset[] = Object.freeze([
  STANDARD_DECK_PRESET,
  boostedPreset(
    "official-weapons",
    "武器まつり",
    "武器が出やすい（標準の2倍）",
    "WEAPON",
    2
  ),
  boostedPreset(
    "official-miracles",
    "奇跡まつり",
    "奇跡が出やすい（標準の3倍）",
    "MIRACLE",
    3
  )
]);

export function officialDeckPreset(presetId: string): DeckPreset | null {
  return (
    OFFICIAL_DECK_PRESETS.find((preset) => preset.presetId === presetId) ?? null
  );
}

function validateCards(
  value: unknown,
  customCategories: CustomCardsCheck["categories"],
  issues: DeckPresetIssue[]
): DeckCardEntry[] {
  if (!Array.isArray(value)) {
    issues.push({
      code: "CARDS_NOT_ARRAY",
      message: "cards must be an array"
    });
    return [];
  }
  const maximumCount = GRANTABLE_CARDS_BY_ID.size + customCategories.size;
  if (value.length < 1 || value.length > maximumCount) {
    issues.push({
      code: "CARD_COUNT",
      message: `cards must have 1 to ${maximumCount} entries`
    });
    return [];
  }
  const cards: DeckCardEntry[] = [];
  const seenIds = new Set<string>();
  let hasStandaloneWeapon = false;
  for (let index = 0; index < value.length; index += 1) {
    const report = (code: DeckPresetIssueCode, problem: string): void => {
      issues.push({ code, message: `cards[${index}]${problem}`, index });
    };
    const entry: unknown = value[index];
    if (!isRecord(entry)) {
      report("ENTRY_NOT_OBJECT", " must be an object");
      continue;
    }
    if (hasUnknownKeys(entry, CARD_ENTRY_KEYS)) {
      report("ENTRY_UNKNOWN_FIELDS", " has unknown fields");
    }
    const cardDefinitionId = ownValue(entry, "cardDefinitionId");
    const weight = ownValue(entry, "weight");
    const definition =
      typeof cardDefinitionId === "string"
        ? GRANTABLE_CARDS_BY_ID.get(cardDefinitionId)
        : undefined;
    const isCustom =
      typeof cardDefinitionId === "string" &&
      customCategories.has(cardDefinitionId);
    if (typeof cardDefinitionId !== "string" || (!definition && !isCustom)) {
      report("ENTRY_CARD", ".cardDefinitionId is not a grantable card");
    } else if (seenIds.has(cardDefinitionId)) {
      report("ENTRY_DUPLICATED", ".cardDefinitionId is duplicated");
    } else {
      seenIds.add(cardDefinitionId);
      if (
        definition
          ? definition.category === "WEAPON" && attackStandsAlone(definition)
          // Every custom weapon has an attack, which stands alone.
          : customCategories.get(cardDefinitionId) === "WEAPON"
      ) {
        hasStandaloneWeapon = true;
      }
    }
    if (!isIntegerBetween(weight, 1, MAX_DECK_CARD_WEIGHT)) {
      report(
        "ENTRY_WEIGHT",
        `.weight must be an integer from 1 to ${MAX_DECK_CARD_WEIGHT}`
      );
    } else if (typeof cardDefinitionId === "string") {
      cards.push({ cardDefinitionId, weight });
    }
  }
  if (!hasStandaloneWeapon) {
    issues.push({
      code: "NO_STANDALONE_WEAPON",
      message: "cards must include a weapon that can attack alone"
    });
  }
  return cards;
}

function checkDeckPreset(
  value: unknown
):
  | { ok: true; preset: DeckPreset }
  | { ok: false; issues: DeckPresetIssue[] } {
  const issues: DeckPresetIssue[] = [];
  const report = (code: DeckPresetIssueCode, message: string): void => {
    issues.push({ code, message });
  };
  if (!isRecord(value)) {
    report("NOT_OBJECT", "deck preset must be an object");
    return { ok: false, issues };
  }
  const schemaVersion = ownValue(value, "schemaVersion");
  const customVersion =
    schemaVersion === CUSTOM_DECK_PRESET_SCHEMA_VERSION ||
    schemaVersion === EFFECT_DECK_PRESET_SCHEMA_VERSION
      ? schemaVersion
      : null;
  const hasCustomCards = customVersion !== null;
  if (hasUnknownKeys(value, hasCustomCards ? CUSTOM_PRESET_KEYS : PRESET_KEYS)) {
    report("UNKNOWN_FIELDS", "deck preset has unknown fields");
  }
  if (schemaVersion !== DECK_PRESET_SCHEMA_VERSION && !hasCustomCards) {
    report(
      "SCHEMA_VERSION",
      `schemaVersion must be ${DECK_PRESET_SCHEMA_VERSION}, ${CUSTOM_DECK_PRESET_SCHEMA_VERSION} or ${EFFECT_DECK_PRESET_SCHEMA_VERSION}`
    );
  }
  const presetId = ownValue(value, "presetId");
  if (
    typeof presetId !== "string" ||
    !PRESET_ID_PATTERN.test(presetId) ||
    !(presetId.startsWith("official-") || presetId.startsWith("user-"))
  ) {
    report(
      "PRESET_ID",
      "presetId must be 1 to 40 characters of a-z, 0-9 or - and start with official- or user-"
    );
  }
  const name = ownValue(value, "name");
  if (!isDisplayName(name, MAX_DECK_NAME_LENGTH)) {
    report(
      "NAME",
      `name must be 1 to ${MAX_DECK_NAME_LENGTH} characters with something visible and without surrounding spaces, control or bidirectional characters`
    );
  }
  const description = ownValue(value, "description");
  if (!isPlainText(description, 0, MAX_DECK_DESCRIPTION_LENGTH)) {
    report(
      "DESCRIPTION",
      `description must be at most ${MAX_DECK_DESCRIPTION_LENGTH} characters without control or bidirectional characters`
    );
  }
  const cardPoolVersion = ownValue(value, "cardPoolVersion");
  if (!isPlainText(cardPoolVersion, 1, MAX_CARD_POOL_VERSION_LENGTH)) {
    report(
      "CARD_POOL_VERSION",
      `cardPoolVersion must be 1 to ${MAX_CARD_POOL_VERSION_LENGTH} characters without control or bidirectional characters`
    );
  }
  const custom = hasCustomCards
    ? checkCustomCards(ownValue(value, "customCards"), customVersion)
    : null;
  if (custom) issues.push(...custom.issues);
  const cards = validateCards(
    ownValue(value, "cards"),
    custom?.categories ?? new Map(),
    issues
  );
  if (issues.length > 0) return { ok: false, issues };
  const contents = {
    presetId: presetId as string,
    name: name as string,
    description: description as string,
    cardPoolVersion: cardPoolVersion as string,
    cards: sortedCards(cards)
  };
  return {
    ok: true,
    preset: custom && customVersion !== null
      ? {
          schemaVersion: customVersion,
          ...contents,
          customCards: sortedCards(custom.cards)
        }
      : { schemaVersion: DECK_PRESET_SCHEMA_VERSION, ...contents }
  };
}

/**
 * Validates untrusted input and returns a fresh copy whose cards are sorted by
 * ID, so equal decks have equal contents regardless of the submitted order.
 */
export function validateDeckPreset(value: unknown): DeckPresetValidation {
  const checked = checkDeckPreset(value);
  return checked.ok
    ? checked
    : { ok: false, errors: checked.issues.map(({ message }) => message) };
}

/** The broken rules as codes, for user interfaces with their own wording. */
export function deckPresetIssues(value: unknown): DeckPresetIssue[] {
  const checked = checkDeckPreset(value);
  return checked.ok ? [] : checked.issues;
}

/**
 * How a match creator names a deck. Official decks are chosen by ID only and
 * user decks carry their contents under a `user-` ID, so submitted contents
 * can never pose as an official deck.
 */
export type DeckSelection =
  | { kind: "OFFICIAL"; presetId: string }
  | { kind: "CUSTOM"; preset: DeckPreset };

const OFFICIAL_SELECTION_KEYS = ["kind", "presetId"] as const;
const CUSTOM_SELECTION_KEYS = ["kind", "preset"] as const;

export function isUserDeckId(presetId: string): boolean {
  return presetId.startsWith("user-");
}

/** The selection that names this deck in a request. */
export function deckSelectionFor(preset: DeckPreset): DeckSelection {
  return isUserDeckId(preset.presetId)
    ? { kind: "CUSTOM", preset }
    : { kind: "OFFICIAL", presetId: preset.presetId };
}

/** Validates an untrusted selection and returns the deck it names. */
export function resolveDeckSelection(value: unknown): DeckPresetValidation {
  if (!isRecord(value)) {
    return { ok: false, errors: ["deck must be an object"] };
  }
  const kind = ownValue(value, "kind");
  if (kind !== "OFFICIAL" && kind !== "CUSTOM") {
    return { ok: false, errors: ["deck kind is not supported"] };
  }
  if (
    hasUnknownKeys(
      value,
      kind === "OFFICIAL" ? OFFICIAL_SELECTION_KEYS : CUSTOM_SELECTION_KEYS
    )
  ) {
    return { ok: false, errors: ["deck has unknown fields"] };
  }
  if (kind === "CUSTOM") {
    const validation = validateDeckPreset(ownValue(value, "preset"));
    return validation.ok && !isUserDeckId(validation.preset.presetId)
      ? {
          ok: false,
          errors: ["presetId of a submitted deck must start with user-"]
        }
      : validation;
  }
  const presetId = ownValue(value, "presetId");
  const preset =
    typeof presetId === "string" ? officialDeckPreset(presetId) : null;
  return preset
    ? { ok: true, preset }
    : { ok: false, errors: ["deck presetId is not an official deck"] };
}

/** The custom cards of a deck of any schema version. */
export function customCardsOf(deck: DeckPreset): readonly CustomCard[] {
  return deck.schemaVersion === DECK_PRESET_SCHEMA_VERSION
    ? []
    : deck.customCards;
}

/** The definition of a card in a match that uses this deck. */
export function deckCardDefinition(
  deck: DeckPreset,
  cardDefinitionId: string
): CardDefinition | undefined {
  return findCardDefinition(cardDefinitionId, customCardsOf(deck));
}

/**
 * The custom cards that can be granted, as a field for public payloads that is
 * absent when there are none.
 */
export function grantableCustomCards(
  deck: DeckPreset
): { customCards?: CustomCard[] } {
  const grantableIds = new Set(
    deck.cards.map(({ cardDefinitionId }) => cardDefinitionId)
  );
  const customCards = customCardsOf(deck)
    .filter(({ cardDefinitionId }) => grantableIds.has(cardDefinitionId))
    .map((card) => structuredClone(card));
  return customCards.length > 0 ? { customCards } : {};
}

/** The candidates for every normal grant in a match that uses this deck. */
export function deckGrantPool(
  deck: DeckPreset
): WeightedCandidate<CardDefinition>[] {
  const customDefinitions = new Map(
    customCardsOf(deck).map((card) => [
      card.cardDefinitionId,
      customCardDefinition(card)
    ])
  );
  return deck.cards.map(({ cardDefinitionId, weight }) => {
    const definition =
      GRANTABLE_CARDS_BY_ID.get(cardDefinitionId) ??
      customDefinitions.get(cardDefinitionId);
    if (!definition) {
      throw new Error(`Deck contains ungrantable card ${cardDefinitionId}`);
    }
    return { key: cardDefinitionId, weight, value: definition };
  });
}
