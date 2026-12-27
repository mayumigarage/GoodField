import {
  customImageId,
  customImageProblem,
  MAX_CUSTOM_IMAGE_BYTES,
  MAX_CUSTOM_IMAGES,
  MAX_CUSTOM_IMAGES_TOTAL_BYTES
} from "../../shared/src/custom-image.ts";
import {
  customCardsOf,
  deckPresetIssues,
  isUserDeckId,
  validateDeckPreset
} from "../../shared/src/deck-preset.ts";
import type { DeckPreset } from "../../shared/src/deck-preset.ts";
import { customImageDataUrl } from "./custom-image-registry.ts";
import { DECK_ISSUE_TEXT } from "./deck-view.ts";

export const USER_DECKS_STORAGE_KEY = "goodfield.user-decks.v1";
export const MAX_USER_DECKS = 30;
const DECK_FILE_FORMAT = "goodfield-deck";
const DECK_FILE_VERSION = 1;

/** The length in base64, which writes three bytes as four characters. */
function base64Length(byteCount: number): number {
  return Math.ceil(byteCount / 3) * 4;
}

/**
 * Without pictures. The largest deck exports to about 105 KB, or 112 KB with CRLF line endings.
 */
export const MAX_DECK_IMPORT_SIZE = 128 * 1024;
/** With pictures: about 1.2 MB. Each one also has its ID and punctuation. */
export const MAX_DECK_FILE_SIZE = MAX_DECK_IMPORT_SIZE +
  base64Length(MAX_CUSTOM_IMAGES_TOTAL_BYTES) + MAX_CUSTOM_IMAGES * 256;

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
  | {
      ok: true;
      deck: DeckPreset;
      /** The valid pictures of its cards, if the text can have any. */
      images?: ReadonlyMap<string, Uint8Array>;
    }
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

/** The pictures of all custom cards, each ID once. */
export function deckImageIds(deck: DeckPreset): string[] {
  return [...new Set(
    customCardsOf(deck).flatMap(({ imageId }) => imageId ? [imageId] : [])
  )];
}

/** The deck alone, or together with its pictures if there are any. */
export function exportDeckText(
  deck: DeckPreset,
  images: ReadonlyMap<string, Uint8Array> = new Map()
): string {
  const value = images.size === 0
    ? deck
    : {
        format: DECK_FILE_FORMAT,
        version: DECK_FILE_VERSION,
        deck,
        images: Object.fromEntries([...images].map(([id, bytes]) =>
          [id, customImageDataUrl(bytes).replace(/^.*,/u, "")]
        ))
      };
  return `${JSON.stringify(value, null, 2)}\n`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The picture in this text, or null unless it is exactly the named one. */
function decodedImage(id: string, text: unknown): Uint8Array | null {
  if (
    typeof text !== "string" ||
    text.length > base64Length(MAX_CUSTOM_IMAGE_BYTES) ||
    text.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)
  ) return null;
  const bytes = Uint8Array.from(
    atob(text),
    (character) => character.charCodeAt(0)
  );
  return customImageProblem(bytes) === null && customImageId(bytes) === id
    ? bytes
    : null;
}

/** Only pictures that the deck uses; the others are left out silently. */
function importedImages(
  deck: DeckPreset,
  images: unknown
): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  if (!isRecord(images)) return result;
  for (const id of deckImageIds(deck)) {
    const bytes = Object.hasOwn(images, id)
      ? decodedImage(id, images[id])
      : null;
    if (bytes) result.set(id, bytes);
  }
  return result;
}

/** Reads exported text as a new deck, so that it never replaces another. */
export function importDeckText(
  text: string,
  presetId: string
): DeckImportResult {
  let value: unknown;
  if (text.length <= MAX_DECK_FILE_SIZE) {
    try {
      value = JSON.parse(text.replace(/^\ufeff/u, "")) as unknown;
    } catch {
      // It stays undefined, which JSON cannot express.
    }
  }
  const file = isRecord(value) && Object.hasOwn(value, "format") ? value : null;
  if (!file && text.length > MAX_DECK_IMPORT_SIZE) {
    return { ok: false, errors: ["データが大きすぎます。"] };
  }
  if (text.trim().length === 0) {
    return { ok: false, errors: ["JSONが空です。"] };
  }
  if (value === undefined) {
    return {
      ok: false,
      errors: ["JSONとして読み取れません。全体をコピーできているか確認してください。"]
    };
  }
  if (file) {
    if (
      file.format !== DECK_FILE_FORMAT ||
      file.version !== DECK_FILE_VERSION
    ) {
      return { ok: false, errors: [DECK_ISSUE_TEXT.SCHEMA_VERSION] };
    }
    value = file.deck;
  }
  const validation = validateDeckPreset(value);
  if (validation.ok) {
    const deck = { ...validation.preset, presetId };
    return file
      ? { ok: true, deck, images: importedImages(deck, file.images) }
      : { ok: true, deck };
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
