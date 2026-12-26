import {
  CARD_DEFINITIONS_BY_ID,
  JA_CARD_TEXT
} from "../../shared/src/cards.ts";
import type {
  CardCategory,
  CardTextCatalog
} from "../../shared/src/card-types.ts";
import {
  MAX_DECK_CARD_WEIGHT,
  MAX_DECK_DESCRIPTION_LENGTH,
  MAX_DECK_NAME_LENGTH,
  OFFICIAL_DECK_PRESETS,
  officialDeckPreset,
  STANDARD_DECK_PRESET
} from "../../shared/src/deck-preset.ts";
import type {
  DeckPreset,
  DeckPresetIssueCode
} from "../../shared/src/deck-preset.ts";

/** Deck texts and markup shared by the pickers, the lobby and the editor. */

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/gu,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[character] ?? character
  );
}

/** The categories a deck can contain, in display order. */
export const DECK_CATEGORIES: ReadonlyArray<{
  category: CardCategory;
  label: string;
}> = [
  { category: "TRADE", label: "取引" },
  { category: "WEAPON", label: "武器" },
  { category: "ARMOR", label: "防具" },
  { category: "GOODS", label: "雑貨" },
  { category: "MIRACLE", label: "奇跡" }
];

export function deckCardText(
  cardDefinitionId: string
): { name: string; effect: string } {
  const texts: CardTextCatalog = JA_CARD_TEXT;
  const key = CARD_DEFINITIONS_BY_ID.get(cardDefinitionId)
    ?.nameTextKey.replace(/\.name$/u, "");
  return (key === undefined ? undefined : texts[key]) ??
    { name: cardDefinitionId, effect: "" };
}

/** How often a weight is drawn out of the total weight of the deck. */
export function deckShareText(weight: number, totalWeight: number): string {
  if (weight <= 0 || totalWeight <= 0) return "0%";
  const percent = (weight / totalWeight) * 100;
  return percent < 0.05 ? "0.1%未満" : `${percent.toFixed(1)}%`;
}

/** The deck with this ID, or the standard deck when it no longer exists. */
export function selectableDeck(
  presetId: string,
  userDecks: readonly DeckPreset[] = []
): DeckPreset {
  return officialDeckPreset(presetId) ??
    userDecks.find((deck) => deck.presetId === presetId) ??
    STANDARD_DECK_PRESET;
}

/** Select options: the official decks, then the user's own decks. */
export function renderDeckOptions(
  selectedPresetId: string | null,
  userDecks: readonly DeckPreset[]
): string {
  const group = (label: string, decks: readonly DeckPreset[]): string =>
    decks.length === 0
      ? ""
      : `<optgroup label="${label}">${decks.map(({ presetId, name }) =>
          `<option value="${escapeHtml(presetId)}"${
            presetId === selectedPresetId ? " selected" : ""
          }>${escapeHtml(name)}</option>`
        ).join("")}</optgroup>`;
  return group("公式デッキ", OFFICIAL_DECK_PRESETS) +
    group("マイデッキ", userDecks);
}

export const DECK_ISSUE_TEXT: Readonly<Record<DeckPresetIssueCode, string>> = {
  NOT_OBJECT: "デッキのデータではありません。",
  UNKNOWN_FIELDS: "デッキに使えない項目が含まれています。",
  SCHEMA_VERSION: "このデッキの形式には対応していません。",
  PRESET_ID: "デッキのIDが正しくありません。",
  NAME:
    `デッキ名は1～${MAX_DECK_NAME_LENGTH}文字で入力してください。` +
    "見えない文字だけの名前や特殊な制御文字は使えません。",
  DESCRIPTION:
    `説明は${MAX_DECK_DESCRIPTION_LENGTH}文字以内で入力してください。` +
    "改行や特殊な制御文字は使えません。",
  CARD_POOL_VERSION: "カード一覧の版の指定が正しくありません。",
  CARDS_NOT_ARRAY: "カードの一覧がありません。",
  CARD_COUNT: "カードを1種類以上、全種類の数以内で入れてください。",
  NO_STANDALONE_WEAPON: "単体で攻撃できる武器を1枚以上入れてください。",
  ENTRY_NOT_OBJECT: "データが正しくありません。",
  ENTRY_UNKNOWN_FIELDS: "使えない項目が含まれています。",
  ENTRY_CARD: "デッキに入れられないカードです。",
  ENTRY_DUPLICATED: "同じカードが2回以上あります。",
  ENTRY_WEIGHT:
    `重みは1～${MAX_DECK_CARD_WEIGHT}の整数にしてください。`
};
