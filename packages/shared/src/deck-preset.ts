import type { CardCategory, CardDefinition } from "./card-types.ts";
import {
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL,
  attackStandsAlone
} from "./cards.ts";
import type { WeightedCandidate } from "./rng.ts";

export const DECK_PRESET_SCHEMA_VERSION = 1;
export const STANDARD_DECK_PRESET_ID = "official-standard";
export const MAX_DECK_NAME_LENGTH = 20;
export const MAX_DECK_DESCRIPTION_LENGTH = 100;
export const MAX_DECK_CARD_WEIGHT = 100;

const MAX_CARD_POOL_VERSION_LENGTH = 64;
const PRESET_ID_PATTERN = /^[a-z0-9-]{1,40}$/u;
/** Control characters, plus lone surrogates that cannot be stored as UTF-8. */
const FORBIDDEN_TEXT_PATTERN = /[\p{Cc}\p{Cs}]/u;
const PRESET_KEYS = [
  "schemaVersion",
  "presetId",
  "name",
  "description",
  "cardPoolVersion",
  "cards"
] as const;
const CARD_ENTRY_KEYS = ["cardDefinitionId", "weight"] as const;

export type DeckCardEntry = {
  cardDefinitionId: string;
  weight: number;
};

export type DeckPreset = {
  schemaVersion: typeof DECK_PRESET_SCHEMA_VERSION;
  presetId: string;
  name: string;
  description: string;
  cardPoolVersion: string;
  cards: DeckCardEntry[];
};

export type DeckPresetValidation =
  | { ok: true; preset: DeckPreset }
  | { ok: false; errors: string[] };

const GRANTABLE_CARDS_BY_ID: ReadonlyMap<string, CardDefinition> = new Map(
  NORMAL_GRANT_POOL.map(({ key, value }) => [key, value])
);

function sortedCards(cards: readonly DeckCardEntry[]): DeckCardEntry[] {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function hasUnknownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[]
): boolean {
  return Reflect.ownKeys(record).some(
    (key) => typeof key !== "string" || !allowed.includes(key)
  );
}

function hasLengthBetween(
  value: string,
  minimum: number,
  maximum: number
): boolean {
  // A code point is at most two UTF-16 units; this skips counting huge input.
  if (value.length > maximum * 2) return false;
  const length = [...value].length;
  return length >= minimum && length <= maximum;
}

function validateCards(value: unknown, errors: string[]): DeckCardEntry[] {
  if (!Array.isArray(value)) {
    errors.push("cards must be an array");
    return [];
  }
  if (value.length < 1 || value.length > GRANTABLE_CARDS_BY_ID.size) {
    errors.push(`cards must have 1 to ${GRANTABLE_CARDS_BY_ID.size} entries`);
    return [];
  }
  const cards: DeckCardEntry[] = [];
  const seenIds = new Set<string>();
  let hasStandaloneWeapon = false;
  for (let index = 0; index < value.length; index += 1) {
    const path = `cards[${index}]`;
    const entry: unknown = value[index];
    if (!isRecord(entry)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    if (hasUnknownKeys(entry, CARD_ENTRY_KEYS)) {
      errors.push(`${path} has unknown fields`);
    }
    const cardDefinitionId = ownValue(entry, "cardDefinitionId");
    const weight = ownValue(entry, "weight");
    const definition =
      typeof cardDefinitionId === "string"
        ? GRANTABLE_CARDS_BY_ID.get(cardDefinitionId)
        : undefined;
    if (!definition) {
      errors.push(`${path}.cardDefinitionId is not a grantable card`);
    } else if (seenIds.has(definition.cardDefinitionId)) {
      errors.push(`${path}.cardDefinitionId is duplicated`);
    } else {
      seenIds.add(definition.cardDefinitionId);
      if (definition.category === "WEAPON" && attackStandsAlone(definition)) {
        hasStandaloneWeapon = true;
      }
    }
    if (
      typeof weight !== "number" ||
      !Number.isInteger(weight) ||
      weight < 1 ||
      weight > MAX_DECK_CARD_WEIGHT
    ) {
      errors.push(
        `${path}.weight must be an integer from 1 to ${MAX_DECK_CARD_WEIGHT}`
      );
    } else if (definition) {
      cards.push({ cardDefinitionId: definition.cardDefinitionId, weight });
    }
  }
  if (!hasStandaloneWeapon) {
    errors.push("cards must include a weapon that can attack alone");
  }
  return cards;
}

/**
 * Validates untrusted input and returns a fresh copy whose cards are sorted by
 * ID, so equal decks have equal contents regardless of the submitted order.
 */
export function validateDeckPreset(value: unknown): DeckPresetValidation {
  if (!isRecord(value)) {
    return { ok: false, errors: ["deck preset must be an object"] };
  }
  const errors: string[] = [];
  if (hasUnknownKeys(value, PRESET_KEYS)) {
    errors.push("deck preset has unknown fields");
  }
  if (ownValue(value, "schemaVersion") !== DECK_PRESET_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${DECK_PRESET_SCHEMA_VERSION}`);
  }
  const presetId = ownValue(value, "presetId");
  if (
    typeof presetId !== "string" ||
    !PRESET_ID_PATTERN.test(presetId) ||
    !(presetId.startsWith("official-") || presetId.startsWith("user-"))
  ) {
    errors.push(
      "presetId must be 1 to 40 characters of a-z, 0-9 or - and start with official- or user-"
    );
  }
  const name = ownValue(value, "name");
  if (
    typeof name !== "string" ||
    !hasLengthBetween(name, 1, MAX_DECK_NAME_LENGTH) ||
    name.trim() !== name ||
    FORBIDDEN_TEXT_PATTERN.test(name)
  ) {
    errors.push(
      `name must be 1 to ${MAX_DECK_NAME_LENGTH} characters without surrounding spaces or control characters`
    );
  }
  const description = ownValue(value, "description");
  if (
    typeof description !== "string" ||
    !hasLengthBetween(description, 0, MAX_DECK_DESCRIPTION_LENGTH) ||
    FORBIDDEN_TEXT_PATTERN.test(description)
  ) {
    errors.push(
      `description must be at most ${MAX_DECK_DESCRIPTION_LENGTH} characters without control characters`
    );
  }
  const cardPoolVersion = ownValue(value, "cardPoolVersion");
  if (
    typeof cardPoolVersion !== "string" ||
    !hasLengthBetween(cardPoolVersion, 1, MAX_CARD_POOL_VERSION_LENGTH) ||
    FORBIDDEN_TEXT_PATTERN.test(cardPoolVersion)
  ) {
    errors.push(
      `cardPoolVersion must be 1 to ${MAX_CARD_POOL_VERSION_LENGTH} characters without control characters`
    );
  }
  const cards = validateCards(ownValue(value, "cards"), errors);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    preset: {
      schemaVersion: DECK_PRESET_SCHEMA_VERSION,
      presetId: presetId as string,
      name: name as string,
      description: description as string,
      cardPoolVersion: cardPoolVersion as string,
      cards: sortedCards(cards)
    }
  };
}

/**
 * How a match creator names a deck. Official decks are chosen by ID only, so
 * submitted contents can never pose as an official deck.
 */
export type DeckSelection = { kind: "OFFICIAL"; presetId: string };

const OFFICIAL_SELECTION_KEYS = ["kind", "presetId"] as const;

/** Validates an untrusted selection and returns the deck it names. */
export function resolveDeckSelection(value: unknown): DeckPresetValidation {
  if (!isRecord(value)) {
    return { ok: false, errors: ["deck must be an object"] };
  }
  if (ownValue(value, "kind") !== "OFFICIAL") {
    return { ok: false, errors: ["deck kind is not supported"] };
  }
  if (hasUnknownKeys(value, OFFICIAL_SELECTION_KEYS)) {
    return { ok: false, errors: ["deck has unknown fields"] };
  }
  const presetId = ownValue(value, "presetId");
  const preset =
    typeof presetId === "string" ? officialDeckPreset(presetId) : null;
  return preset
    ? { ok: true, preset }
    : { ok: false, errors: ["deck presetId is not an official deck"] };
}

/** The candidates for every normal grant in a match that uses this deck. */
export function deckGrantPool(
  deck: DeckPreset
): WeightedCandidate<CardDefinition>[] {
  return deck.cards.map(({ cardDefinitionId, weight }) => {
    const definition = GRANTABLE_CARDS_BY_ID.get(cardDefinitionId);
    if (!definition) {
      throw new Error(`Deck contains ungrantable card ${cardDefinitionId}`);
    }
    return { key: cardDefinitionId, weight, value: definition };
  });
}
