import {
  deckPresetIssues,
  isUserDeckId,
  validateDeckPreset
} from "../../shared/src/deck-preset.ts";
import type { DeckPreset } from "../../shared/src/deck-preset.ts";
import { DECK_ISSUE_TEXT } from "./deck-view.ts";

export const USER_DECKS_STORAGE_KEY = "goodfield.user-decks.v1";
export const MAX_USER_DECKS = 30;
/**
 * The largest deck exports to about 105 KB, or 112 KB with CRLF line endings.
 */
export const MAX_DECK_IMPORT_SIZE = 128 * 1024;

const MAX_IMPORT_ERRORS = 5;

export type DeckStorage = Pick<Storage, "getItem" | "setItem">;

export type UserDecks = {
  decks: DeckPreset[];
  /** Saved entries that cannot be used, such as damaged ones. */
  unreadableCount: number;
  /** False when the browser does not allow reading its storage. */
  available: boolean;
};

export type DeckStoreFailure = "INVALID" | "LIMIT" | "QUOTA" | "UNAVAILABLE";

export type DeckStoreResult =
  | { ok: true }
  | { ok: false; reason: DeckStoreFailure; message: string };

export type DeckImportResult =
  | { ok: true; deck: DeckPreset }
  | { ok: false; errors: string[] };

const FAILURE_TEXT: Readonly<Record<DeckStoreFailure, string>> = {
  INVALID: "デッキの内容が正しくないため保存できませんでした。",
  LIMIT:
    `マイデッキは${MAX_USER_DECKS}個までです。` +
    "使わないデッキを削除してください。",
  QUOTA: "ブラウザの保存容量が足りないため保存できませんでした。",
  UNAVAILABLE: "このブラウザの設定ではデッキを保存できません。"
};

function failure(reason: DeckStoreFailure): DeckStoreResult {
  return { ok: false, reason, message: FAILURE_TEXT[reason] };
}

/** The raw entries, or null when the storage itself cannot be read. */
function readEntries(storage: DeckStorage): unknown[] | null {
  let text: string | null;
  try {
    text = storage.getItem(USER_DECKS_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!text) return [];
  // Data that is damaged as a whole is kept as one unreadable entry, so that
  // the player is told and the next save does not wipe it.
  try {
    const value = JSON.parse(text) as unknown;
    return Array.isArray(value) ? value : [value];
  } catch {
    return [text];
  }
}

function writeEntries(
  storage: DeckStorage,
  entries: readonly unknown[]
): DeckStoreResult {
  try {
    storage.setItem(USER_DECKS_STORAGE_KEY, JSON.stringify(entries));
    return { ok: true };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return failure(
      name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED"
        ? "QUOTA"
        : "UNAVAILABLE"
    );
  }
}

function hasPresetId(entry: unknown, presetId: string): boolean {
  return typeof entry === "object" &&
    entry !== null &&
    (entry as { presetId?: unknown }).presetId === presetId;
}

function readableDecks(entries: readonly unknown[]): DeckPreset[] {
  const decks = new Map<string, DeckPreset>();
  for (const entry of entries) {
    if (decks.size >= MAX_USER_DECKS) break;
    const validation = validateDeckPreset(entry);
    if (!validation.ok) continue;
    const { presetId } = validation.preset;
    if (isUserDeckId(presetId) && !decks.has(presetId)) {
      decks.set(presetId, validation.preset);
    }
  }
  return [...decks.values()];
}

export function loadUserDecks(storage: DeckStorage): UserDecks {
  const entries = readEntries(storage);
  if (entries === null) {
    return { decks: [], unreadableCount: 0, available: false };
  }
  const decks = readableDecks(entries);
  return {
    decks,
    unreadableCount: entries.length - decks.length,
    available: true
  };
}

/**
 * Adds the deck or replaces the one with the same ID. Entries this version
 * cannot read are kept, because a newer version may have written them.
 */
export function saveUserDeck(
  storage: DeckStorage,
  deck: DeckPreset
): DeckStoreResult {
  const validation = validateDeckPreset(deck);
  if (!validation.ok || !isUserDeckId(validation.preset.presetId)) {
    return failure("INVALID");
  }
  const entries = readEntries(storage);
  if (entries === null) return failure("UNAVAILABLE");
  const index = entries.findIndex((entry) => hasPresetId(entry, deck.presetId));
  if (index < 0) {
    if (readableDecks(entries).length >= MAX_USER_DECKS) {
      return failure("LIMIT");
    }
    return writeEntries(storage, [...entries, validation.preset]);
  }
  return writeEntries(storage, entries.with(index, validation.preset));
}

export function deleteUserDeck(
  storage: DeckStorage,
  presetId: string
): DeckStoreResult {
  const entries = readEntries(storage);
  if (entries === null) return failure("UNAVAILABLE");
  return writeEntries(
    storage,
    entries.filter((entry) => !hasPresetId(entry, presetId))
  );
}

type RandomBytes = (size: number) => Uint8Array;

function cryptoBytes(size: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(size));
}

function randomHex(randomBytes: RandomBytes): string {
  return [...randomBytes(8)].map(
    (byte) => byte.toString(16).padStart(2, "0")
  ).join("");
}

export function createUserDeckId(
  randomBytes: RandomBytes = cryptoBytes
): string {
  return `user-${randomHex(randomBytes)}`;
}

/** An ID that no other custom card of the deck has. */
export function createCustomCardId(
  takenIds: readonly string[],
  randomBytes: RandomBytes = cryptoBytes
): string {
  for (;;) {
    const id = `custom-${randomHex(randomBytes)}`;
    if (!takenIds.includes(id)) return id;
  }
}

export function exportDeckText(deck: DeckPreset): string {
  return `${JSON.stringify(deck, null, 2)}\n`;
}

/** Reads exported text as a new deck, so that it never replaces another. */
export function importDeckText(
  text: string,
  presetId: string
): DeckImportResult {
  if (text.length > MAX_DECK_IMPORT_SIZE) {
    return { ok: false, errors: ["データが大きすぎます。"] };
  }
  if (text.trim().length === 0) {
    return { ok: false, errors: ["JSONが空です。"] };
  }
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\ufeff/u, "")) as unknown;
  } catch {
    return {
      ok: false,
      errors: ["JSONとして読み取れません。全体をコピーできているか確認してください。"]
    };
  }
  const validation = validateDeckPreset(value);
  if (validation.ok) {
    return { ok: true, deck: { ...validation.preset, presetId } };
  }
  const issues = deckPresetIssues(value);
  // Other rules differ between versions, so only the version matters then.
  const version = issues.find(({ code }) => code === "SCHEMA_VERSION");
  const errors = (version ? [version] : issues).map(({ code, index }) =>
    index === undefined
      ? DECK_ISSUE_TEXT[code]
      : `${
          code.startsWith("CUSTOM_") ? "自作カード" : "カード一覧"
        }の${index + 1}番目：${DECK_ISSUE_TEXT[code]}`
  );
  return {
    ok: false,
    errors: errors.length > MAX_IMPORT_ERRORS
      ? [
          ...errors.slice(0, MAX_IMPORT_ERRORS),
          `ほか${errors.length - MAX_IMPORT_ERRORS}件の問題があります。`
        ]
      : errors
  };
}
