import {
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL
} from "../../shared/src/cards.ts";
import type { CardCategory } from "../../shared/src/card-types.ts";
import type { CustomCard } from "../../shared/src/custom-card.ts";
import {
  CUSTOM_DECK_PRESET_SCHEMA_VERSION,
  DECK_PRESET_SCHEMA_VERSION,
  deckPresetIssues,
  MAX_DECK_CARD_WEIGHT,
  MAX_DECK_NAME_LENGTH
} from "../../shared/src/deck-preset.ts";
import type { DeckPreset } from "../../shared/src/deck-preset.ts";
import {
  createUserDeckId,
  deleteUserDeck,
  exportDeckText,
  importDeckText,
  loadUserDecks,
  MAX_DECK_IMPORT_SIZE,
  MAX_USER_DECKS,
  saveUserDeck
} from "./deck-store.ts";
import type { DeckStorage, UserDecks } from "./deck-store.ts";
import {
  DECK_CATEGORIES,
  DECK_ISSUE_TEXT,
  deckCardText,
  deckShareText,
  escapeHtml,
  renderDeckOptions,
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

/** Every card a deck can contain, in catalog order within its category. */
export const DECK_EDITOR_GROUPS: readonly DeckEditorGroup[] =
  DECK_CATEGORIES.map(({ category, label }) => ({
    category,
    label,
    cards: NORMAL_GRANT_POOL
      .filter(({ value }) => value.category === category)
      .map(({ key }) => ({ cardDefinitionId: key, ...deckCardText(key) }))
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
  /** Kept as they are, because this editor cannot change them yet. */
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

function deckCustomCards(deck: DeckPreset): readonly CustomCard[] {
  return deck.schemaVersion === CUSTOM_DECK_PRESET_SCHEMA_VERSION
    ? deck.customCards
    : [];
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
    customCards: deckCustomCards(source)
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
    customCards: deckCustomCards(deck)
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

export function applyCategoryAction(
  draft: DeckDraft,
  category: CardCategory,
  action: DeckCategoryAction
): DeckDraft {
  const weights = new Map(draft.weights);
  const group = DECK_EDITOR_GROUPS.find((entry) => entry.category === category);
  for (const { cardDefinitionId } of group?.cards ?? []) {
    const current = weights.get(cardDefinitionId) ?? 0;
    weights.set(
      cardDefinitionId,
      action === "CLEAR"
        ? 0
        : action === "RESTORE"
          ? draft.sourceWeights.get(cardDefinitionId) ?? 0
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
        schemaVersion: CUSTOM_DECK_PRESET_SCHEMA_VERSION,
        ...contents,
        customCards: [...draft.customCards]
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
        deckCardText(firstInvalidId).name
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
    DECK_EDITOR_GROUPS.map(({ category, cards }) => {
      let weight = 0;
      let cardCount = 0;
      for (const { cardDefinitionId } of cards) {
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
    DECK_EDITOR_GROUPS.some(({ cards }) =>
      cards.some(({ cardDefinitionId }) => {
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
                  <small>${deck.cards.length}種類</small>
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
    </section>
  `;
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
        const fileName = deckFileName(deck.name);
        downloadText(documentObject, fileName, exportDeckText(deck));
        report(`「${fileName}」を書き出しました。`);
      } else if (action === "COPY") {
        // The clipboard is missing on pages without a secure origin.
        const clipboard = windowObject?.navigator.clipboard as
          Clipboard | undefined;
        void (clipboard?.writeText(exportDeckText(deck)) ?? Promise.reject())
          .then(
            () => `「${deck.name}」のJSONをコピーしました。`,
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
    const importText = (text: string): void => {
      const imported = importDeckText(text, createUserDeckId());
      if (!imported.ok) {
        showImportErrors(imported.errors);
        return;
      }
      const result = saveUserDeck(storage, imported.deck);
      if (result.ok) {
        showList(`「${imported.deck.name}」を読み込みました。`);
      } else {
        showImportErrors([result.message]);
      }
    };
    onClick("[data-deck-import-submit]", () => {
      importText(
        find<HTMLTextAreaElement>("[data-deck-import-text]").value
      );
    });
    const fileInput = find<HTMLInputElement>("[data-deck-import-file]");
    fileInput.addEventListener("change", () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_DECK_IMPORT_SIZE) {
        showImportErrors(["ファイルが大きすぎます。"]);
        fileInput.value = "";
        return;
      }
      void file.text().then(
        (text) => {
          // The player may have opened another screen meanwhile.
          if (disposed || !fileInput.isConnected) return;
          fileInput.value = "";
          importText(text);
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
    const groups = DECK_EDITOR_GROUPS.map((group) => {
      const section = find(`[data-deck-group="${group.category}"]`);
      return {
        ...group,
        section,
        total: element(section, "[data-deck-group-total]"),
        rows: group.cards.map((card) => {
          const row = element(
            section,
            `[data-deck-card="${card.cardDefinitionId}"]`
          );
          return {
            ...card,
            row,
            input: element<HTMLInputElement>(row, "input"),
            share: element(row, "[data-deck-share]")
          };
        })
      };
    });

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
      for (const { category, cards, total, rows } of groups) {
        const sum = totals.categories.get(category);
        setText(
          total,
          `${sum?.cardCount ?? 0} / ${cards.length}種・${
            deckShareText(sum?.weight ?? 0, totals.weight)
          }`
        );
        for (const { cardDefinitionId, row, input, share } of rows) {
          const weight = draft.weights.get(cardDefinitionId) ?? 0;
          setText(share, deckShareText(weight, totals.weight));
          setInvalid(input, problems.invalidCardIds.has(cardDefinitionId));
          row.classList.toggle("gf-deck-card--out", weight === 0);
        }
      }
    };

    nameInput.addEventListener("input", () => {
      draft = { ...draft, name: nameInput.value };
      refresh();
    });
    descriptionInput.addEventListener("input", () => {
      draft = { ...draft, description: descriptionInput.value };
      refresh();
    });
    searchInput.addEventListener("input", () => {
      let matchCount = 0;
      for (const { section, rows } of groups) {
        let groupMatches = 0;
        for (const { name, row } of rows) {
          row.hidden = !matchesCardSearch(name, searchInput.value);
          if (!row.hidden) groupMatches += 1;
        }
        section.hidden = groupMatches === 0;
        matchCount += groupMatches;
      }
      setText(
        find("[data-deck-search-empty]"),
        matchCount === 0 ? "見つかりませんでした。" : ""
      );
    });
    for (const { category, section, rows } of groups) {
      for (const { cardDefinitionId, input } of rows) {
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
      }
      for (const button of section.querySelectorAll<HTMLButtonElement>(
        "[data-deck-group-action]"
      )) {
        button.addEventListener("click", () => {
          draft = applyCategoryAction(
            draft,
            category,
            button.dataset.deckGroupAction as DeckCategoryAction
          );
          for (const { cardDefinitionId, input } of rows) {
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
          const invalid = groups.flatMap(({ rows }) => rows).find(
            ({ cardDefinitionId }) =>
              problems.invalidCardIds.has(cardDefinitionId)
          );
          if (invalid?.row.hidden || invalid?.row.closest("[hidden]")) {
            searchInput.value = "";
            searchInput.dispatchEvent(new Event("input"));
          }
          invalid?.input.focus();
        }
        return;
      }
      const deck = deckFromDraft(draft, draft.presetId ?? createUserDeckId());
      const result = saveUserDeck(storage, deck);
      if (result.ok) showList(`「${deck.name}」を保存しました。`);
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
    refresh();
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
