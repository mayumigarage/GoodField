import {
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL
} from "../../shared/src/cards.ts";
import type { CardCategory } from "../../shared/src/card-types.ts";
import {
  checkCustomCards,
  MAX_CUSTOM_CARD_NAME_LENGTH,
  MAX_CUSTOM_CARDS,
  versionedCustomCards
} from "../../shared/src/custom-card.ts";
import type {
  CustomCard,
  CustomCardKind
} from "../../shared/src/custom-card.ts";
import {
  customCardsOf,
  DECK_PRESET_SCHEMA_VERSION,
  deckPresetIssues,
  MAX_DECK_CARD_WEIGHT,
  MAX_DECK_NAME_LENGTH
} from "../../shared/src/deck-preset.ts";
import type { DeckPreset } from "../../shared/src/deck-preset.ts";
import {
  cardText,
  customCardSummary,
  renderCustomCardArt
} from "./card-view.ts";
import {
  customCardForm,
  newCustomCardForm,
  openCustomCardDialog,
  openCustomCardExamples
} from "./custom-card-editor.ts";
import type { CustomCardForm } from "./custom-card-editor.ts";
import {
  findCustomImage,
  knownCustomImage,
  putCustomImage
} from "./custom-image-registry.ts";
import {
  cleanUpCustomImages,
  storeCustomImage
} from "./custom-image-store.ts";
import {
  createCustomCardId,
  createUserDeckId,
  deckImageIds,
  deleteUserDeck,
  exportDeckText,
  importDeckText,
  loadUserDecks,
  MAX_DECK_FILE_SIZE,
  MAX_USER_DECKS,
  saveUserDeck,
  USER_DECKS_STORAGE_KEY
} from "./deck-store.ts";
import type { DeckStorage, UserDecks } from "./deck-store.ts";
import {
  CUSTOM_CARD_MARK,
  DECK_CATEGORIES,
  DECK_ISSUE_TEXT,
  deckShareText,
  escapeHtml,
  renderDeckOptions,
  sameCustomCards,
  selectableDeck
} from "./deck-view.ts";

const COPY_SUFFIX = "のコピー";

export type DeckEditorCard = {
  cardDefinitionId: string;
  name: string;
  effect: string;
};

export type DeckEditorGroup = {
  category: CardCategory;
  label: string;
  cards: readonly DeckEditorCard[];
};

/** Every standard card a deck can contain, in catalog order within its category. */
export const DECK_EDITOR_GROUPS: readonly DeckEditorGroup[] =
  DECK_CATEGORIES.map(({ category, label }) => ({
    category,
    label,
    cards: NORMAL_GRANT_POOL
      .filter(({ value }) => value.category === category)
      .map(({ key }) => ({ cardDefinitionId: key, ...cardText(key) }))
  }));

/** A weight is null while its input holds something that is not a weight. */
export type DeckWeights = ReadonlyMap<string, number | null>;

export type DeckDraft = {
  /** Null until a new deck has been saved. */
  presetId: string | null;
  name: string;
  description: string;
  weights: DeckWeights;
  /** The copied deck, or the saved contents when editing an own deck. */
  sourceWeights: ReadonlyMap<string, number>;
  /** Also those with weight 0, which are kept as drafts. */
  customCards: readonly CustomCard[];
};

export type DeckCategoryAction = "CLEAR" | "RESTORE" | "DOUBLE";

export type DeckDraftProblems = {
  name: string | null;
  description: string | null;
  cards: string[];
  invalidCardIds: ReadonlySet<string>;
};

export type DeckDraftTotals = {
  weight: number;
  cardCount: number;
  categories: ReadonlyMap<CardCategory, { weight: number; cardCount: number }>;
};

function deckWeights(deck: DeckPreset): Map<string, number> {
  return new Map(
    deck.cards.map(({ cardDefinitionId, weight }) => [cardDefinitionId, weight])
  );
}

/** By category and name, because the saved order is that of random IDs. */
export function sortedCustomCards(draft: DeckDraft): CustomCard[] {
  const order = DECK_CATEGORIES.map(({ category }) => category);
  return [...draft.customCards].sort((left, right) =>
    order.indexOf(left.category) - order.indexOf(right.category) ||
    left.name.localeCompare(right.name, "ja")
  );
}

/** The standard and custom cards of a category. */
function categoryCardIds(draft: DeckDraft, category: CardCategory): string[] {
  const group = DECK_EDITOR_GROUPS.find((entry) => entry.category === category);
  return [
    ...(group?.cards ?? []),
    ...draft.customCards.filter((card) => card.category === category)
  ].map(({ cardDefinitionId }) => cardDefinitionId);
}

/** A name for a copy that fits the limit and is not taken yet. */
export function copiedDeckName(
  name: string,
  takenNames: readonly string[]
): string {
  for (let number = 1; ; number += 1) {
    const suffix = number === 1 ? COPY_SUFFIX : `${COPY_SUFFIX}${number}`;
    const base = [...name]
      .slice(0, MAX_DECK_NAME_LENGTH - [...suffix].length)
      .join("");
    const candidate = `${base}${suffix}`;
    if (!takenNames.includes(candidate)) return candidate;
  }
}

export function newDeckDraft(
  source: DeckPreset,
  takenNames: readonly string[]
): DeckDraft {
  const weights = deckWeights(source);
  return {
    presetId: null,
    name: copiedDeckName(source.name, takenNames),
    description: source.description,
    weights,
    sourceWeights: weights,
    customCards: customCardsOf(source)
  };
}

export function editDeckDraft(deck: DeckPreset): DeckDraft {
  const weights = deckWeights(deck);
  return {
    presetId: deck.presetId,
    name: deck.name,
    description: deck.description,
    weights,
    sourceWeights: weights,
    customCards: customCardsOf(deck)
  };
}

/** The weight typed by the user. An empty input means "not included". */
export function parseDeckWeight(text: string): number | null {
  const value = text.trim();
  if (value === "") return 0;
  if (!/^\d{1,4}$/u.test(value)) return null;
  const weight = Number(value);
  return weight <= MAX_DECK_CARD_WEIGHT ? weight : null;
}

export function setDraftWeight(
  draft: DeckDraft,
  cardDefinitionId: string,
  weight: number | null
): DeckDraft {
  return {
    ...draft,
    weights: new Map(draft.weights).set(cardDefinitionId, weight)
  };
}

/** Adds a custom card or replaces the one with the same ID. */
export function putCustomCard(
  draft: DeckDraft,
  card: CustomCard,
  weight: number
): DeckDraft {
  const index = draft.customCards.findIndex(
    ({ cardDefinitionId }) => cardDefinitionId === card.cardDefinitionId
  );
  if (index < 0 && draft.customCards.length >= MAX_CUSTOM_CARDS) return draft;
  return setDraftWeight(
    {
      ...draft,
      customCards: index < 0
        ? [...draft.customCards, card]
        : draft.customCards.with(index, card)
    },
    card.cardDefinitionId,
    weight
  );
}

export function deleteCustomCard(
  draft: DeckDraft,
  cardDefinitionId: string
): DeckDraft {
  const weights = new Map(draft.weights);
  weights.delete(cardDefinitionId);
  return {
    ...draft,
    weights,
    customCards: draft.customCards.filter(
      (card) => card.cardDefinitionId !== cardDefinitionId
    )
  };
}

/** The name with the first number, from `first` on, that no card has yet. */
function numberedCardName(
  name: string,
  card: CustomCard,
  others: readonly CustomCard[],
  first: number
): string {
  for (let number = first; ; number += 1) {
    const suffix = number === 1 ? "" : String(number);
    const base = [...name]
      .slice(0, MAX_CUSTOM_CARD_NAME_LENGTH - suffix.length)
      .join("");
    const candidate = `${base}${suffix}`;
    const nameIsTaken = checkCustomCards(
      versionedCustomCards([...others, { ...card, name: candidate }], 3)
        .customCards,
      3
    ).issues.some(({ code }) =>
      code === "CUSTOM_NAME_DUPLICATED" || code === "CUSTOM_NAME_STANDARD"
    );
    if (!nameIsTaken) return candidate;
  }
}

/** The form of a new card that starts as a copy of an example. */
export function exampleCardForm(
  draft: DeckDraft,
  example: CustomCard,
  cardDefinitionId: string
): CustomCardForm {
  const { customCards } = draft;
  const card = { ...example, cardDefinitionId };
  const form = customCardForm(card, 0);
  return {
    ...form,
    name: customCards.length >= MAX_CUSTOM_CARDS
      ? example.name
      : numberedCardName(example.name, card, customCards, 1),
    weight: newCustomCardForm(form.kind, cardDefinitionId).weight
  };
}

/** Copies a custom card and its weight under the first free numbered name. */
export function duplicateCustomCard(
  draft: DeckDraft,
  cardDefinitionId: string,
  newCardDefinitionId: string
): DeckDraft {
  const original = draft.customCards.find(
    (card) => card.cardDefinitionId === cardDefinitionId
  );
  if (!original || draft.customCards.length >= MAX_CUSTOM_CARDS) return draft;
  const copy = {
    ...structuredClone(original),
    cardDefinitionId: newCardDefinitionId
  };
  return putCustomCard(
    draft,
    {
      ...copy,
      name: numberedCardName(original.name, copy, draft.customCards, 2)
    },
    draft.weights.get(cardDefinitionId) ?? 0
  );
}

export function applyCategoryAction(
  draft: DeckDraft,
  category: CardCategory,
  action: DeckCategoryAction
): DeckDraft {
  const weights = new Map(draft.weights);
  for (const cardDefinitionId of categoryCardIds(draft, category)) {
    const current = weights.get(cardDefinitionId) ?? 0;
    weights.set(
      cardDefinitionId,
      action === "CLEAR"
        ? 0
        : action === "RESTORE"
          ? draft.sourceWeights.get(cardDefinitionId) ??
            // A card made in this editor has no earlier weight to return to.
            (draft.customCards.some(
              (card) => card.cardDefinitionId === cardDefinitionId
            )
              ? current
              : 0)
          : Math.min(current * 2, MAX_DECK_CARD_WEIGHT)
    );
  }
  return { ...draft, weights };
}

export function deckFromDraft(draft: DeckDraft, presetId: string): DeckPreset {
  const contents = {
    presetId,
    name: draft.name.trim(),
    description: draft.description.trim(),
    cardPoolVersion: CARD_POOL_VERSION,
    cards: [...draft.weights].flatMap(([cardDefinitionId, weight]) =>
      weight ? [{ cardDefinitionId, weight }] : []
    )
  };
  return draft.customCards.length > 0
    ? {
        ...contents,
        ...versionedCustomCards(draft.customCards)
      }
    : { schemaVersion: DECK_PRESET_SCHEMA_VERSION, ...contents };
}

export function draftProblems(draft: DeckDraft): DeckDraftProblems {
  const codes = new Set(
    deckPresetIssues(deckFromDraft(draft, "user-draft")).map(({ code }) => code)
  );
  const text = (code: "NAME" | "DESCRIPTION"): string | null =>
    codes.has(code) ? DECK_ISSUE_TEXT[code] : null;
  const invalidCardIds = [...draft.weights].flatMap(
    ([cardDefinitionId, weight]) => weight === null ? [cardDefinitionId] : []
  );
  const cards: string[] = [];
  const firstInvalidId = invalidCardIds[0];
  if (firstInvalidId !== undefined) {
    const others = invalidCardIds.length - 1;
    cards.push(
      `重みは0～${MAX_DECK_CARD_WEIGHT}の整数にしてください（${
        cardText(firstInvalidId, draft.customCards).name
      }${others === 0 ? "" : ` ほか${others}件`}）。`
    );
  }
  if (codes.has("CARD_COUNT")) {
    cards.push("カードを1種類以上入れてください。");
  } else if (codes.has("NO_STANDALONE_WEAPON")) {
    cards.push(DECK_ISSUE_TEXT.NO_STANDALONE_WEAPON);
  }
  return {
    name: text("NAME"),
    description: text("DESCRIPTION"),
    cards,
    invalidCardIds: new Set(invalidCardIds)
  };
}

export function hasDraftProblems(problems: DeckDraftProblems): boolean {
  return problems.name !== null ||
    problems.description !== null ||
    problems.cards.length > 0;
}

export function draftTotals(draft: DeckDraft): DeckDraftTotals {
  const categories = new Map(
    DECK_CATEGORIES.map(({ category }) => {
      let weight = 0;
      let cardCount = 0;
      for (const cardDefinitionId of categoryCardIds(draft, category)) {
        const cardWeight = draft.weights.get(cardDefinitionId) ?? 0;
        weight += cardWeight;
        if (cardWeight > 0) cardCount += 1;
      }
      return [category, { weight, cardCount }] as const;
    })
  );
  const sums = [...categories.values()];
  return {
    weight: sums.reduce((sum, { weight }) => sum + weight, 0),
    cardCount: sums.reduce((sum, { cardCount }) => sum + cardCount, 0),
    categories
  };
}

export function isDraftChanged(draft: DeckDraft, initial: DeckDraft): boolean {
  return draft.name !== initial.name ||
    draft.description !== initial.description ||
    !sameCustomCards(draft.customCards, initial.customCards) ||
    DECK_CATEGORIES.some(({ category }) =>
      categoryCardIds(draft, category).some((cardDefinitionId) => {
        const [weight = 0, before = 0] = [draft, initial].map(
          ({ weights }) => weights.get(cardDefinitionId)
        );
        return weight !== before;
      })
    );
}

/** Ignores case, character width, and hiragana versus katakana. */
function searchKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(
    /[\u30a1-\u30f6]/gu,
    (character) => String.fromCharCode(character.charCodeAt(0) - 0x60)
  );
}

export function matchesCardSearch(name: string, query: string): boolean {
  return searchKey(name).includes(searchKey(query.trim()));
}

export function deckFileName(name: string): string {
  const safe = name
    .replace(/[\\/:*?"<>|.%~\p{C}\s]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return `goodfield-deck-${safe || "deck"}.json`;
}

const LIMIT_TEXT =
  `マイデッキは${MAX_USER_DECKS}個までです。追加するには、使わないデッキを削除してください。`;

function renderDialog(): string {
  return `
    <dialog class="gf-deck-dialog" data-deck-dialog
      aria-labelledby="deck-dialog-text">
      <p id="deck-dialog-text" data-deck-dialog-text></p>
      <div class="gf-deck-buttons">
        <button type="button" data-deck-dialog-cancel autofocus>キャンセル</button>
        <button type="button" class="gf-deck-danger"
          data-deck-dialog-confirm></button>
      </div>
    </dialog>
  `;
}

export function renderDeckList(saved: UserDecks): string {
  const { decks, unreadableCount, available } = saved;
  const full = decks.length >= MAX_USER_DECKS;
  const disabled = full || !available ? " disabled" : "";
  const warnings = [
    ...(available ? [] : ["このブラウザの設定ではデッキを保存できません。"]),
    ...(full ? [LIMIT_TEXT] : []),
    ...(unreadableCount === 0
      ? []
      : [`読み込めない保存データが${unreadableCount}件あります。`])
  ];
  const action = (
    kind: string,
    label: string,
    deck: DeckPreset,
    className = ""
  ): string =>
    `<button type="button"${className} data-deck-action="${kind}"
      data-deck-id="${escapeHtml(deck.presetId)}"
      aria-label="${escapeHtml(`${deck.name}：${label}`)}">${label}</button>`;
  return `
    <section class="gf-deck-panel" aria-labelledby="deck-list-title">
      <h2 id="deck-list-title" tabindex="-1" data-deck-heading>
        マイデッキ <small>${decks.length} / ${MAX_USER_DECKS}</small>
      </h2>
      <p class="gf-deck-status" role="status" data-deck-status></p>
      ${warnings.map((text) => `<p class="gf-deck-error">${text}</p>`).join("")}
      <div class="gf-deck-create">
        <label>
          <span>元にするデッキ</span>
          <select data-deck-source${disabled}>${
            renderDeckOptions(null, decks)
          }</select>
        </label>
        <button type="button" data-deck-create${disabled}>
          コピーして作る
        </button>
      </div>
      ${
        decks.length === 0
          ? `<p>まだデッキがありません。公式デッキをコピーして、
              カードと出やすさを変えられます。</p>`
          : `<ul class="gf-deck-list">${decks.map((deck) => `
              <li>
                <div>
                  <strong>${escapeHtml(deck.name)}</strong>
                  <small>${deck.cards.length}種類${
                    customCardsOf(deck).length === 0
                      ? ""
                      : `・自作カード${customCardsOf(deck).length}枚`
                  }</small>
                  <p>${escapeHtml(deck.description)}</p>
                </div>
                <div class="gf-deck-buttons">
                  ${action("EDIT", "編集", deck)}
                  ${action("EXPORT", "書き出し", deck)}
                  ${action("COPY", "JSONをコピー", deck)}
                  ${action("DELETE", "削除", deck, ' class="gf-deck-danger"')}
                </div>
              </li>
            `).join("")}</ul>`
      }
      <details class="gf-deck-import" data-deck-import>
        <summary>JSONを読み込む</summary>
        <label>
          <span>ファイルから</span>
          <input type="file" accept=".json,application/json"
            data-deck-import-file${disabled}>
        </label>
        <label>
          <span>貼り付け</span>
          <textarea rows="5" spellcheck="false"
            data-deck-import-text${disabled}></textarea>
        </label>
        <button type="button" data-deck-import-submit${disabled}>
          貼り付けた内容を読み込む
        </button>
        <ul class="gf-deck-error" role="alert" data-deck-import-errors></ul>
      </details>
      ${renderDialog()}
    </section>
  `;
}

/** The kinds to start with; the kind can still be changed in the editor. */
const CUSTOM_CARD_STARTS: ReadonlyArray<{
  kind: CustomCardKind;
  label: string;
}> = [
  { kind: "WEAPON", label: "武器" },
  { kind: "ARMOR", label: "防具" },
  { kind: "GOODS", label: "雑貨" },
  { kind: "ATTACK_MIRACLE", label: "奇跡" }
];

export function renderCustomCardRows(draft: DeckDraft): string {
  if (draft.customCards.length === 0) {
    return `<li class="gf-custom-empty">まだありません。このデッキだけで使えるカードを作れます。</li>`;
  }
  const full = draft.customCards.length >= MAX_CUSTOM_CARDS;
  return sortedCustomCards(draft).map((card) => {
    const id = escapeHtml(card.cardDefinitionId);
    const name = escapeHtml(card.name);
    const weight = draft.weights.get(card.cardDefinitionId);
    const action = (kind: string, label: string, attributes = ""): string =>
      `<button type="button" data-custom-action="${kind}"${attributes}
        aria-label="${name}：${label}">${label}</button>`;
    return `
      <li class="gf-custom-row" data-deck-card="${id}">
        ${renderCustomCardArt(card, "gf-custom-row__art")}
        <label for="deck-card-${id}">${name}${CUSTOM_CARD_MARK}</label>
        <small id="deck-effect-${id}">${
          escapeHtml(customCardSummary(card))
        }</small>
        <div class="gf-deck-buttons">
          ${action("EDIT", "編集")}
          ${action("DUPLICATE", "複製", full ? " disabled" : "")}
          ${action("DELETE", "削除", ' class="gf-deck-danger"')}
        </div>
        <span data-deck-share></span>
        <input type="number" min="0" max="${MAX_DECK_CARD_WEIGHT}"
          step="1" inputmode="numeric" id="deck-card-${id}"
          value="${weight === null ? "" : weight ?? 0}"
          aria-describedby="deck-effect-${id}">
      </li>`;
  }).join("");
}

export function renderDeckEditor(draft: DeckDraft): string {
  const actions: ReadonlyArray<readonly [DeckCategoryAction, string]> = [
    ["CLEAR", "全部外す"],
    ["RESTORE", "元の重みに戻す"],
    ["DOUBLE", `2倍（上限${MAX_DECK_CARD_WEIGHT}）`]
  ];
  return `
    <section class="gf-deck-panel gf-deck-panel--editor"
      aria-labelledby="deck-editor-title">
      <header class="gf-deck-editor-head">
        <h2 id="deck-editor-title" tabindex="-1" data-deck-heading>${
          draft.presetId === null ? "デッキを作る" : "デッキを編集"
        }</h2>
        <div class="gf-deck-buttons">
          <button type="button" data-deck-cancel>やめる</button>
          <button type="button" class="gf-deck-save" data-deck-save>
            保存する
          </button>
        </div>
        <label class="gf-deck-field">
          <span>デッキ名</span>
          <input type="text" value="${escapeHtml(draft.name)}"
            autocomplete="off" data-deck-name
            aria-describedby="deck-name-error">
        </label>
        <label class="gf-deck-field">
          <span>説明</span>
          <input type="text" value="${escapeHtml(draft.description)}"
            autocomplete="off" data-deck-description-input
            aria-describedby="deck-description-error">
        </label>
        <p class="gf-deck-error" id="deck-name-error"
          role="status" data-deck-name-error></p>
        <p class="gf-deck-error" id="deck-description-error"
          role="status" data-deck-description-error></p>
        <label class="gf-deck-field">
          <span>カード検索</span>
          <input type="search" autocomplete="off" placeholder="カード名"
            data-deck-search>
        </label>
        <p class="gf-deck-totals" data-deck-totals></p>
        <p class="gf-deck-error" role="status" data-deck-cards-error></p>
        <p class="gf-deck-error" role="alert" data-deck-save-error></p>
      </header>
      <div class="gf-deck-cards" data-deck-cards>
        <p class="gf-deck-hint">
          重みが大きいほど出やすくなります。0にすると出ません。
        </p>
        <p role="status" data-deck-search-empty></p>
        <section class="gf-custom-cards" data-custom-cards
          aria-labelledby="custom-cards-title">
          <header>
            <h3 id="custom-cards-title" tabindex="-1" data-custom-heading>
              自作カード <small data-custom-count></small>
            </h3>
            <div class="gf-deck-buttons" role="group"
              aria-label="自作カードを作る">
              ${CUSTOM_CARD_STARTS.map(({ kind, label }) =>
                `<button type="button" data-custom-add="${kind}">${
                  label
                }を作る</button>`
              ).join("")}
              <button type="button" data-custom-add="EXAMPLE">
                例から作る
              </button>
            </div>
          </header>
          <p role="status" data-custom-status></p>
          <ul data-custom-list>${renderCustomCardRows(draft)}</ul>
        </section>
        ${DECK_EDITOR_GROUPS.map(({ category, label, cards }) => `
          <section data-deck-group="${category}"
            aria-labelledby="deck-group-${category}">
            <header>
              <h3 id="deck-group-${category}">${label}
                <small data-deck-group-total></small>
              </h3>
              <div class="gf-deck-buttons" role="group"
                aria-label="${label}全体の操作">
                <span aria-hidden="true">${label}全体を</span>
                ${actions.map(([action, text]) =>
                  `<button type="button" data-deck-group-action="${action}">${
                    text
                  }</button>`
                ).join("")}
              </div>
            </header>
            <ul>${cards.map(({ cardDefinitionId, name, effect }) => `
              <li data-deck-card="${escapeHtml(cardDefinitionId)}">
                <label for="deck-card-${escapeHtml(cardDefinitionId)}">${
                  escapeHtml(name)
                }</label>
                <small id="deck-effect-${escapeHtml(cardDefinitionId)}">${
                  escapeHtml(effect)
                }</small>
                <span data-deck-share></span>
                <input type="number" min="0" max="${MAX_DECK_CARD_WEIGHT}"
                  step="1" inputmode="numeric"
                  id="deck-card-${escapeHtml(cardDefinitionId)}"
                  value="${draft.weights.get(cardDefinitionId) ?? 0}"
                  aria-describedby="deck-effect-${
                    escapeHtml(cardDefinitionId)
                  }">
              </li>`
            ).join("")}</ul>
          </section>
        `).join("")}
      </div>
      ${renderDialog()}
      <dialog class="gf-deck-dialog gf-custom-dialog" data-custom-dialog
        aria-labelledby="custom-dialog-title"></dialog>
    </section>
  `;
}

/** Called without an open draft, whose images might not be saved yet. */
function cleanUpImages(storage: DeckStorage): void {
  let savedDecks: string;
  try {
    savedDecks = storage.getItem(USER_DECKS_STORAGE_KEY) ?? "";
  } catch {
    return;
  }
  void cleanUpCustomImages(savedDecks);
}

/**
 * Stores the images of a saved deck again. Another tab may have deleted the
 * deck, and with it the images, while this draft was open.
 */
function keepImages(deck: DeckPreset): void {
  for (const { imageId } of customCardsOf(deck)) {
    const bytes = imageId ? knownCustomImage(imageId) : null;
    // They were stored when they were chosen, so a failure loses nothing.
    if (bytes) storeCustomImage(bytes).catch(() => undefined);
  }
}

/** The pictures of the deck that this device has. */
async function ownImages(deck: DeckPreset): Promise<Map<string, Uint8Array>> {
  const images = new Map<string, Uint8Array>();
  for (const imageId of deckImageIds(deck)) {
    const bytes = await findCustomImage(imageId);
    if (bytes) images.set(imageId, bytes);
  }
  return images;
}

/** Keeps imported pictures. Returns false if the browser cannot store them. */
async function storeImages(
  images: ReadonlyMap<string, Uint8Array>
): Promise<boolean> {
  let stored = true;
  for (const [imageId, bytes] of images) {
    putCustomImage(imageId, bytes);
    await storeCustomImage(bytes).catch(() => {
      stored = false;
    });
  }
  return stored;
}

function downloadText(
  documentObject: Document,
  fileName: string,
  text: string
): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "application/json" })
  );
  const link = documentObject.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type DeckManagerOptions = {
  storage: DeckStorage;
  /** Leaves the deck screen. */
  onExit: () => void;
};

export type DeckManager = {
  /** One step back: from the editor to the list, from the list to the exit. */
  back: () => void;
  dispose: () => void;
};

export function mountDeckManager(
  container: HTMLElement,
  options: DeckManagerOptions
): DeckManager {
  const { storage } = options;
  const documentObject = container.ownerDocument;
  const windowObject = documentObject.defaultView;
  let disposed = false;
  let back = options.onExit;
  let hasUnsavedChanges = (): boolean => false;

  const find = <T extends HTMLElement>(selector: string): T => {
    const element = container.querySelector<T>(selector);
    if (!element) throw new Error(`Deck screen is missing ${selector}`);
    return element;
  };
  const setText = (element: Element, text: string): void => {
    if (element.textContent !== text) element.textContent = text;
  };
  const onClick = (selector: string, listener: () => void): void => {
    find(selector).addEventListener("click", listener);
  };

  const confirmAction = (
    text: string,
    confirmLabel: string,
    onConfirm: () => void
  ): void => {
    const dialog = find<HTMLDialogElement>("[data-deck-dialog]");
    const confirmButton = find<HTMLButtonElement>("[data-deck-dialog-confirm]");
    find("[data-deck-dialog-text]").textContent = text;
    confirmButton.textContent = confirmLabel;
    confirmButton.onclick = () => {
      dialog.close();
      onConfirm();
    };
    find("[data-deck-dialog-cancel]").onclick = () => dialog.close();
    dialog.showModal();
  };

  const showList = (status = ""): void => {
    const saved = loadUserDecks(storage);
    const { decks } = saved;
    container.innerHTML = renderDeckList(saved);
    hasUnsavedChanges = () => false;
    back = options.onExit;
    cleanUpImages(storage);
    const report = (text: string): void => {
      find("[data-deck-status]").textContent = text;
    };
    report(status);
    find("[data-deck-heading]").focus({ preventScroll: true });

    onClick("[data-deck-create]", () => {
      const source = selectableDeck(
        find<HTMLSelectElement>("[data-deck-source]").value,
        decks
      );
      showEditor(newDeckDraft(source, decks.map(({ name }) => name)));
    });

    const runDeckAction = (action: string, deck: DeckPreset): void => {
      if (action === "EDIT") {
        showEditor(editDeckDraft(deck));
      } else if (action === "EXPORT") {
        void ownImages(deck).then((images) => {
          if (disposed) return;
          const fileName = deckFileName(deck.name);
          downloadText(documentObject, fileName, exportDeckText(deck, images));
          const missing = deckImageIds(deck).length - images.size;
          if (!container.querySelector("[data-deck-status]")) return;
          report(`「${fileName}」を書き出しました。${
            missing === 0
              ? ""
              : `このブラウザにない画像${missing}枚は入っていません。`
          }`);
        });
      } else if (action === "COPY") {
        // The clipboard is missing on pages without a secure origin.
        const clipboard = windowObject?.navigator.clipboard as
          Clipboard | undefined;
        void (clipboard?.writeText(exportDeckText(deck)) ?? Promise.reject())
          .then(
            () => `「${deck.name}」のJSONをコピーしました。${
              deckImageIds(deck).length === 0
                ? ""
                : "カードの画像は入りません。画像も渡すには「書き出し」を使ってください。"
            }`,
            () => "コピーできませんでした。「書き出し」を使ってください。"
          )
          .then((text) => {
            if (container.querySelector("[data-deck-status]")) report(text);
          });
      } else if (action === "DELETE") {
        confirmAction(
          `「${deck.name}」を削除しますか？ 元に戻せません。`,
          "削除する",
          () => {
            const result = deleteUserDeck(storage, deck.presetId);
            showList(
              result.ok
                ? `「${deck.name}」を削除しました。`
                : result.message
            );
          }
        );
      }
    };
    for (const button of container.querySelectorAll<HTMLButtonElement>(
      "[data-deck-action]"
    )) {
      button.addEventListener("click", () => {
        const deck = decks.find(
          ({ presetId }) => presetId === button.dataset.deckId
        );
        if (deck) runDeckAction(button.dataset.deckAction ?? "", deck);
      });
    }

    const showImportErrors = (errors: readonly string[]): void => {
      find("[data-deck-import-errors]").replaceChildren(
        ...errors.map((text) => {
          const item = documentObject.createElement("li");
          item.textContent = text;
          return item;
        })
      );
    };
    const importText = async (text: string): Promise<void> => {
      const imported = importDeckText(text, createUserDeckId());
      if (!imported.ok) {
        showImportErrors(imported.errors);
        return;
      }
      const { deck, images = new Map<string, Uint8Array>() } = imported;
      const result = saveUserDeck(storage, deck);
      if (!result.ok) {
        showImportErrors([result.message]);
        return;
      }
      const notes = [`「${deck.name}」を読み込みました。`];
      showList(notes[0]);
      const status = container.querySelector("[data-deck-status]");
      if (!await storeImages(images)) {
        notes.push("画像はブラウザに保存できなかったため、次に開くと共通の絵になります。");
      }
      const missing = deckImageIds(deck).length - (await ownImages(deck)).size;
      if (missing > 0) {
        notes.push(`画像${missing}枚がないため、共通の絵で表示します。`);
      }
      if (status?.isConnected) status.textContent = notes.join("");
    };
    onClick("[data-deck-import-submit]", () => {
      void importText(
        find<HTMLTextAreaElement>("[data-deck-import-text]").value
      );
    });
    const fileInput = find<HTMLInputElement>("[data-deck-import-file]");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_DECK_FILE_SIZE) {
        showImportErrors(["ファイルが大きすぎます。"]);
        fileInput.value = "";
        return;
      }
      void file.text().then(
        (text) => {
          // The player may have opened another screen meanwhile.
          if (disposed || !fileInput.isConnected) return;
          fileInput.value = "";
          void importText(text);
        },
        () => {
          if (disposed || !fileInput.isConnected) return;
          showImportErrors(["ファイルを読み取れませんでした。"]);
        }
      );
    });
  };

  const showEditor = (initial: DeckDraft): void => {
    let draft = initial;
    container.innerHTML = renderDeckEditor(draft);
    const nameInput = find<HTMLInputElement>("[data-deck-name]");
    const descriptionInput = find<HTMLInputElement>(
      "[data-deck-description-input]"
    );
    const searchInput = find<HTMLInputElement>("[data-deck-search]");
    const element = <T extends HTMLElement>(
      parent: HTMLElement,
      selector: string
    ): T => {
      const child = parent.querySelector<T>(selector);
      if (!child) throw new Error(`Deck editor is missing ${selector}`);
      return child;
    };
    type CardRow = Pick<DeckEditorCard, "cardDefinitionId" | "name"> & {
      row: HTMLElement;
      input: HTMLInputElement;
      share: HTMLElement;
    };
    /** The rows of these cards, whose weights are edited in place. */
    const bindRows = (
      section: HTMLElement,
      cards: ReadonlyArray<Pick<DeckEditorCard, "cardDefinitionId" | "name">>
    ): CardRow[] =>
      cards.map(({ cardDefinitionId, name }) => {
        const row = element(section, `[data-deck-card="${cardDefinitionId}"]`);
        const input = element<HTMLInputElement>(row, "input");
        input.addEventListener("input", () => {
          draft = setDraftWeight(
            draft,
            cardDefinitionId,
            // A number input reports text it cannot parse as an empty value.
            input.validity.badInput ? null : parseDeckWeight(input.value)
          );
          refresh();
        });
        input.addEventListener("change", () => {
          const weight = draft.weights.get(cardDefinitionId);
          if (weight !== null) input.value = String(weight ?? 0);
        });
        return {
          cardDefinitionId,
          name,
          row,
          input,
          share: element(row, "[data-deck-share]")
        };
      });
    const groups = DECK_EDITOR_GROUPS.map((group) => {
      const section = find(`[data-deck-group="${group.category}"]`);
      return {
        category: group.category,
        section,
        total: element(section, "[data-deck-group-total]"),
        rows: bindRows(section, group.cards)
      };
    });
    const customSection = find("[data-custom-cards]");
    const customDialog = find<HTMLDialogElement>("[data-custom-dialog]");
    let customRows: CardRow[] = [];

    const setInvalid = (input: HTMLElement, invalid: boolean): void => {
      if (invalid) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    };

    /** Updates the existing elements, so typing keeps focus and stays fast. */
    const refresh = (): void => {
      const totals = draftTotals(draft);
      const problems = draftProblems(draft);
      setText(
        find("[data-deck-totals]"),
        `${totals.cardCount}種類・総重み${totals.weight}`
      );
      setText(find("[data-deck-name-error]"), problems.name ?? "");
      setText(
        find("[data-deck-description-error]"),
        problems.description ?? ""
      );
      setText(find("[data-deck-cards-error]"), problems.cards.join(" "));
      setText(find("[data-deck-save-error]"), "");
      setInvalid(nameInput, problems.name !== null);
      setInvalid(descriptionInput, problems.description !== null);
      const refreshRow = (
        { cardDefinitionId, row, input, share }: CardRow,
        unusedText: string
      ): void => {
        const weight = draft.weights.get(cardDefinitionId) ?? 0;
        setText(
          share,
          weight === 0 ? unusedText : deckShareText(weight, totals.weight)
        );
        setInvalid(input, problems.invalidCardIds.has(cardDefinitionId));
        row.classList.toggle("gf-deck-card--out", weight === 0);
      };
      for (const { category, total, rows } of groups) {
        const sum = totals.categories.get(category);
        setText(
          total,
          `${sum?.cardCount ?? 0} / ${
            categoryCardIds(draft, category).length
          }種・${deckShareText(sum?.weight ?? 0, totals.weight)}`
        );
        for (const row of rows) refreshRow(row, "0%");
      }
      for (const row of customRows) refreshRow(row, "下書き");
      setText(
        find("[data-custom-count]"),
        `${draft.customCards.length} / ${MAX_CUSTOM_CARDS}枚`
      );
      for (const button of customSection.querySelectorAll<HTMLButtonElement>(
        "[data-custom-add]"
      )) {
        button.disabled = draft.customCards.length >= MAX_CUSTOM_CARDS;
      }
    };

    const applySearch = (): void => {
      let matchCount = 0;
      const searchedSections = [
        { section: customSection, rows: customRows },
        ...groups
      ];
      for (const { section, rows } of searchedSections) {
        let groupMatches = 0;
        for (const { name, row } of rows) {
          row.hidden = !matchesCardSearch(name, searchInput.value);
          if (!row.hidden) groupMatches += 1;
        }
        section.hidden = groupMatches === 0 &&
          // Without a search, new cards can be made even if there are none.
          (section !== customSection || searchInput.value.trim() !== "");
        matchCount += groupMatches;
      }
      setText(
        find("[data-deck-search-empty]"),
        matchCount === 0 ? "見つかりませんでした。" : ""
      );
    };
    const clearSearch = (): void => {
      if (searchInput.value === "") return;
      searchInput.value = "";
      applySearch();
    };

    const customRowOf = (cardDefinitionId: string): CardRow | undefined =>
      customRows.find((row) => row.cardDefinitionId === cardDefinitionId);
    /** Rebuilds only the custom rows, after one was added or changed. */
    const renderCustomCards = (): void => {
      find("[data-custom-list]").innerHTML = renderCustomCardRows(draft);
      customRows = bindRows(customSection, draft.customCards);
      for (const { cardDefinitionId, row } of customRows) {
        for (const button of row.querySelectorAll<HTMLButtonElement>(
          "[data-custom-action]"
        )) {
          button.addEventListener("click", () =>
            runCustomAction(button.dataset.customAction, cardDefinitionId)
          );
        }
      }
      applySearch();
      refresh();
    };
    const showCustomCard = (cardDefinitionId: string, status: string): void => {
      clearSearch();
      renderCustomCards();
      setText(find("[data-custom-status]"), status);
      customRowOf(cardDefinitionId)?.row
        .querySelector<HTMLElement>('[data-custom-action="EDIT"]')
        ?.focus();
    };
    const newCardId = (): string =>
      createCustomCardId(
        draft.customCards.map(({ cardDefinitionId }) => cardDefinitionId)
      );
    /** Opens the editor for an existing card, or for a new one when null. */
    const editCustomCard = (
      card: CustomCard | null,
      form: CustomCardForm
    ): void => {
      openCustomCardDialog(customDialog, {
        isNew: card === null,
        form,
        otherCards: draft.customCards.filter((other) => other !== card),
        onSubmit(edited, weight) {
          draft = putCustomCard(draft, edited, weight);
          showCustomCard(
            edited.cardDefinitionId,
            `「${edited.name}」を${card === null ? "追加" : "変更"}しました。`
          );
        }
      });
    };
    const runCustomAction = (
      action: string | undefined,
      cardDefinitionId: string
    ): void => {
      const card = draft.customCards.find(
        (candidate) => candidate.cardDefinitionId === cardDefinitionId
      );
      if (!card) return;
      if (action === "EDIT") {
        editCustomCard(
          card,
          customCardForm(card, draft.weights.get(cardDefinitionId) ?? 0)
        );
      } else if (action === "DUPLICATE") {
        const newId = newCardId();
        draft = duplicateCustomCard(draft, cardDefinitionId, newId);
        showCustomCard(newId, `「${card.name}」を複製しました。`);
      } else if (action === "DELETE") {
        confirmAction(
          `「${card.name}」をこのデッキから削除しますか？`,
          "削除する",
          () => {
            draft = deleteCustomCard(draft, cardDefinitionId);
            renderCustomCards();
            setText(
              find("[data-custom-status]"),
              `「${card.name}」を削除しました。`
            );
            find("[data-custom-heading]").focus();
          }
        );
      }
    };
    for (const button of customSection.querySelectorAll<HTMLButtonElement>(
      "[data-custom-add]"
    )) {
      button.addEventListener("click", () => {
        const start = button.dataset.customAdd;
        if (start === "EXAMPLE") {
          openCustomCardExamples(customDialog, (example) =>
            editCustomCard(null, exampleCardForm(draft, example, newCardId()))
          );
          return;
        }
        editCustomCard(
          null,
          newCustomCardForm(start as CustomCardKind, newCardId())
        );
      });
    }

    nameInput.addEventListener("input", () => {
      draft = { ...draft, name: nameInput.value };
      refresh();
    });
    descriptionInput.addEventListener("input", () => {
      draft = { ...draft, description: descriptionInput.value };
      refresh();
    });
    searchInput.addEventListener("input", applySearch);
    for (const { category, section, rows } of groups) {
      for (const button of section.querySelectorAll<HTMLButtonElement>(
        "[data-deck-group-action]"
      )) {
        button.addEventListener("click", () => {
          draft = applyCategoryAction(
            draft,
            category,
            button.dataset.deckGroupAction as DeckCategoryAction
          );
          const changedIds = new Set(categoryCardIds(draft, category));
          for (const { cardDefinitionId, input } of [...rows, ...customRows]) {
            if (!changedIds.has(cardDefinitionId)) continue;
            input.value = String(draft.weights.get(cardDefinitionId) ?? 0);
          }
          refresh();
        });
      }
    }

    onClick("[data-deck-save]", () => {
      const problems = draftProblems(draft);
      if (hasDraftProblems(problems)) {
        setText(
          find("[data-deck-save-error]"),
          "入力内容を直してから保存してください。"
        );
        if (problems.name !== null) nameInput.focus();
        else if (problems.description !== null) descriptionInput.focus();
        else {
          const invalid = [
            ...customRows,
            ...groups.flatMap(({ rows }) => rows)
          ].find(
            ({ cardDefinitionId }) =>
              problems.invalidCardIds.has(cardDefinitionId)
          );
          if (invalid?.row.closest("[hidden]")) clearSearch();
          invalid?.input.focus();
        }
        return;
      }
      const deck = deckFromDraft(draft, draft.presetId ?? createUserDeckId());
      const result = saveUserDeck(storage, deck);
      if (result.ok) {
        keepImages(deck);
        showList(`「${deck.name}」を保存しました。`);
      }
      else setText(find("[data-deck-save-error]"), result.message);
    });

    hasUnsavedChanges = () => isDraftChanged(draft, initial);
    back = () => {
      if (!hasUnsavedChanges()) {
        showList();
        return;
      }
      confirmAction(
        "保存していない変更があります。変更を捨てますか？",
        "変更を捨てる",
        () => showList()
      );
    };
    onClick("[data-deck-cancel]", () => back());
    renderCustomCards();
    find("[data-deck-heading]").focus({ preventScroll: true });
  };

  const warnBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (hasUnsavedChanges()) event.preventDefault();
  };
  windowObject?.addEventListener("beforeunload", warnBeforeUnload);
  showList();
  return {
    back: () => back(),
    dispose() {
      disposed = true;
      windowObject?.removeEventListener("beforeunload", warnBeforeUnload);
    }
  };
}
