import type { Calamity, Element } from "../../shared/src/card-types.ts";
import {
  checkCustomCards,
  CUSTOM_CARD_CALAMITIES,
  CUSTOM_CARD_ELEMENTS,
  CUSTOM_CARD_HIT_RATES,
  customCardText,
  MAX_CUSTOM_CARD_NAME_LENGTH,
  MAX_CUSTOM_CARD_POWER,
  MAX_CUSTOM_EQUIPMENT_PRICE,
  MAX_CUSTOM_GOODS_PRICE,
  MAX_CUSTOM_RECOVERY,
  MIN_CUSTOM_RECOVERY
} from "../../shared/src/custom-card.ts";
import type {
  CustomCard,
  CustomCardCategory,
  CustomCardIssueCode,
  CustomGoods
} from "../../shared/src/custom-card.ts";
import { MAX_DECK_CARD_WEIGHT } from "../../shared/src/deck-preset.ts";
import {
  CALAMITY_LABELS,
  ELEMENT_MARKS,
  renderCustomCardArt
} from "./card-view.ts";
import { DECK_ISSUE_TEXT, escapeHtml } from "./deck-view.ts";

const DEFAULT_WEIGHT = 5;
const CATEGORY_LABELS: Readonly<Record<CustomCardCategory, string>> = {
  WEAPON: "武器",
  ARMOR: "防具",
  GOODS: "雑貨"
};
const CURE_LABELS: Readonly<Record<CustomGoods["cure"], string>> = {
  NONE: "なし",
  MILD: "風邪・熱病・霧・閃光を払う",
  ALL: "すべての災いを払う"
};
/** What an element changes about a weapon beyond its matchups. */
const WEAPON_ELEMENT_NOTES: Partial<Record<Element, string>> = {
  LIGHT: "（守備で防げない）",
  DARK: "（ダメージが通ると昇天）"
};

/** The inputs as typed. Fields of other categories keep their defaults. */
export type CustomCardForm = {
  cardDefinitionId: string;
  category: CustomCardCategory;
  name: string;
  element: string;
  price: string;
  attack: string;
  additive: boolean;
  hitRate: string;
  /** Empty for none. */
  calamity: string;
  defense: string;
  hp: string;
  mp: string;
  cure: string;
  weight: string;
};

export type CustomCardField = Exclude<
  keyof CustomCardForm,
  "cardDefinitionId" | "category"
>;

export type CustomCardFormCheck = {
  /** The first problem of each field; `effects` concerns several of them. */
  problems: ReadonlyMap<CustomCardField | "effects", string>;
  /** Null while there are problems. */
  result: { card: CustomCard; weight: number } | null;
  /** The card as far as its effect is settled, whatever its name is. */
  preview: CustomCard | null;
};

const ISSUE_FIELDS: Partial<
  Record<CustomCardIssueCode, CustomCardField>
> = {
  CUSTOM_NAME: "name",
  CUSTOM_NAME_DUPLICATED: "name",
  CUSTOM_NAME_STANDARD: "name",
  CUSTOM_ELEMENT: "element",
  CUSTOM_PRICE: "price",
  CUSTOM_ATTACK: "attack",
  CUSTOM_ADDITIVE: "additive",
  CUSTOM_HIT_RATE: "hitRate",
  CUSTOM_CALAMITY: "calamity",
  CUSTOM_DEFENSE: "defense",
  CUSTOM_HP: "hp",
  CUSTOM_MP: "mp",
  CUSTOM_CURE: "cure"
};

export function newCustomCardForm(
  category: CustomCardCategory,
  cardDefinitionId: string
): CustomCardForm {
  return {
    cardDefinitionId,
    category,
    name: "",
    element: "PHYSICAL",
    price: "5",
    attack: "5",
    additive: false,
    hitRate: "100",
    calamity: "",
    defense: "5",
    hp: category === "GOODS" ? "10" : "0",
    mp: "0",
    cure: "NONE",
    weight: String(DEFAULT_WEIGHT)
  };
}

export function customCardForm(
  card: CustomCard,
  weight: number
): CustomCardForm {
  const form = {
    ...newCustomCardForm(card.category, card.cardDefinitionId),
    name: card.name,
    element: card.element,
    price: String(card.price),
    weight: String(weight)
  };
  switch (card.category) {
    case "WEAPON":
      return {
        ...form,
        attack: String(card.attack),
        additive: card.additive,
        hitRate: String(card.hitRate),
        calamity: card.calamity ?? ""
      };
    case "ARMOR":
      return { ...form, defense: String(card.defense) };
    case "GOODS":
      return {
        ...form,
        hp: String(card.hp),
        mp: String(card.mp),
        cure: card.cure
      };
  }
}

/** Null for text that is not a whole number, which no rule accepts. */
function wholeNumber(text: string): number | null {
  const value = text.trim();
  return /^\d{1,4}$/u.test(value) ? Number(value) : null;
}

/**
 * Additive weapons always hit and carry no calamity. The form keeps what was
 * chosen before, so that it comes back when the weapon is no longer additive.
 */
export function effectiveWeaponChoices(
  { additive, hitRate, calamity }: CustomCardForm
): { hitRate: string; calamity: string } {
  return additive ? { hitRate: "100", calamity: "" } : { hitRate, calamity };
}

/** Unchecked values in the shape of a custom card. */
function cardInput(form: CustomCardForm): Record<string, unknown> {
  const base = {
    cardDefinitionId: form.cardDefinitionId,
    name: form.name.trim(),
    category: form.category,
    element: form.element,
    price: wholeNumber(form.price)
  };
  switch (form.category) {
    case "WEAPON": {
      const { hitRate, calamity } = effectiveWeaponChoices(form);
      return {
        ...base,
        attack: wholeNumber(form.attack),
        additive: form.additive,
        hitRate: wholeNumber(hitRate),
        calamity: calamity === "" ? null : calamity
      };
    }
    case "ARMOR":
      return { ...base, defense: wholeNumber(form.defense) };
    case "GOODS":
      return {
        ...base,
        hp: wholeNumber(form.hp || "0"),
        mp: wholeNumber(form.mp || "0"),
        cure: form.cure
      };
  }
}

export function checkCustomCardForm(
  form: CustomCardForm,
  otherCards: readonly CustomCard[]
): CustomCardFormCheck {
  const input = cardInput(form);
  const problems = new Map<CustomCardField | "effects", string>();
  const checked = checkCustomCards([...otherCards, input]);
  for (const { code, index } of checked.issues) {
    if (index !== undefined && index !== otherCards.length) continue;
    const field = ISSUE_FIELDS[code] ?? "effects";
    if (!problems.has(field)) problems.set(field, DECK_ISSUE_TEXT[code]);
  }
  const weight = wholeNumber(form.weight || "0");
  if (weight === null || weight > MAX_DECK_CARD_WEIGHT) {
    problems.set(
      "weight",
      `重みは0～${MAX_DECK_CARD_WEIGHT}の整数にしてください。`
    );
  }
  const card = checked.cards.find(
    ({ cardDefinitionId }) => cardDefinitionId === form.cardDefinitionId
  );
  const nameless = checkCustomCards([{ ...input, name: "プレビュー" }]).cards[0];
  return {
    problems,
    result:
      problems.size === 0 && card && weight !== null ? { card, weight } : null,
    preview: nameless ? { ...nameless, name: form.name.trim() } : null
  };
}

export function renderCustomCardPreview(preview: CustomCard | null): string {
  if (!preview) {
    return "<p>入力内容を直すと、カードの効果が表示されます。</p>";
  }
  return `
    <article class="gf-custom-card">
      ${renderCustomCardArt(preview, "gf-custom-card__art")}
      <strong>${escapeHtml(preview.name || "（名前なし）")}</strong>
      <span class="gf-custom-card__effect">${
        escapeHtml(customCardText(preview).effect)
      }</span>
      <span class="gf-custom-card__price">¥${preview.price}</span>
    </article>
  `;
}

function renderField(
  field: CustomCardField,
  label: string,
  control: (attributes: string) => string,
  hint = ""
): string {
  const describedBy = [
    ...(hint === "" ? [] : [`custom-${field}-hint`]),
    `custom-${field}-error`
  ].join(" ");
  return `
    <div class="gf-custom-field">
      <label for="custom-${field}">${label}</label>
      ${control(
        `id="custom-${field}" data-custom-field="${field}"
          aria-describedby="${describedBy}"`
      )}
      ${hint === "" ? "" : `<small id="custom-${field}-hint">${hint}</small>`}
      <p class="gf-deck-error" id="custom-${field}-error" role="status"
        data-custom-error="${field}"></p>
    </div>
  `;
}

export function renderCustomCardForm(
  form: CustomCardForm,
  isNew: boolean
): string {
  const { category } = form;
  const number = (
    field: "price" | "attack" | "defense" | "hp" | "mp" | "weight",
    label: string,
    minimum: number,
    maximum: number,
    hint = `${minimum}～${maximum}`
  ): string =>
    renderField(field, label, (attributes) =>
      `<input type="number" min="${minimum}" max="${maximum}" step="1"
        inputmode="numeric" value="${escapeHtml(form[field])}" ${attributes}>`,
      hint
    );
  const select = (
    field: "element" | "hitRate" | "calamity" | "cure",
    label: string,
    options: ReadonlyArray<readonly [string, string]>,
    hint = ""
  ): string =>
    renderField(field, label, (attributes) =>
      `<select ${attributes}>${options.map(([value, text]) =>
        `<option value="${value}"${
          value === form[field] ? " selected" : ""
        }>${text}</option>`
      ).join("")}</select>`,
      hint
    );
  const recovery = `0、または${MIN_CUSTOM_RECOVERY}～${MAX_CUSTOM_RECOVERY}`;
  const effects = {
    WEAPON: () => [
      number("attack", "攻撃", 1, MAX_CUSTOM_CARD_POWER),
      renderField("additive", "追加攻撃", (attributes) =>
        `<input type="checkbox"${form.additive ? " checked" : ""}
          ${attributes}>`,
        "ほかの武器に加算できます。必ず命中し、災いは付けられません。"
      ),
      select(
        "hitRate",
        "命中率",
        CUSTOM_CARD_HIT_RATES.toReversed().map((rate) =>
          [String(rate), `${rate}%`] as const
        ),
        "100%未満なら、対象を選べず敵全員を攻撃します。"
      ),
      select(
        "calamity",
        "災い",
        [
          ["", "なし"],
          ...CUSTOM_CARD_CALAMITIES.map((calamity: Calamity) =>
            [calamity, CALAMITY_LABELS[calamity]] as const
          )
        ],
        "ダメージを与えた相手に付きます。"
      )
    ],
    ARMOR: () => [number("defense", "防御", 1, MAX_CUSTOM_CARD_POWER)],
    GOODS: () => [
      number("hp", "HP回復", 0, MAX_CUSTOM_RECOVERY, recovery),
      number("mp", "MP回復", 0, MAX_CUSTOM_RECOVERY, recovery),
      select("cure", "災いの解除", Object.entries(CURE_LABELS))
    ]
  }[category]();
  return `
    <form novalidate data-custom-form>
      <h3 id="custom-dialog-title">自作の${CATEGORY_LABELS[category]}を${
        isNew ? "作る" : "編集"
      }</h3>
      <div class="gf-custom-form">
        <div class="gf-custom-fields">
          ${renderField("name", "カード名", (attributes) =>
            `<input type="text" value="${escapeHtml(form.name)}"
              autocomplete="off" ${attributes}>`,
            `${MAX_CUSTOM_CARD_NAME_LENGTH}文字まで`
          )}
          ${
            // Goods have no other element to choose.
            category === "GOODS"
              ? ""
              : select(
                  "element",
                  "属性",
                  CUSTOM_CARD_ELEMENTS[category].map((element) =>
                    [
                      element,
                      ELEMENT_MARKS[element] +
                        (category === "WEAPON"
                          ? WEAPON_ELEMENT_NOTES[element] ?? ""
                          : "")
                    ] as const
                  )
                )
          }
          ${effects.join("")}
          ${number(
            "price",
            "価格",
            1,
            category === "GOODS"
              ? MAX_CUSTOM_GOODS_PRICE
              : MAX_CUSTOM_EQUIPMENT_PRICE
          )}
          ${number(
            "weight",
            "重み",
            0,
            MAX_DECK_CARD_WEIGHT,
            "大きいほど出やすくなります。0なら下書きで、試合に出ません。"
          )}
        </div>
        <div class="gf-custom-preview">
          <h4>プレビュー</h4>
          <div aria-live="polite" data-custom-preview></div>
          <p class="gf-deck-error" role="status"
            data-custom-error="effects"></p>
        </div>
      </div>
      <div class="gf-deck-buttons">
        <button type="button" data-custom-cancel>キャンセル</button>
        <button type="submit" class="gf-deck-save">${
          isNew ? "追加する" : "変更する"
        }</button>
      </div>
    </form>
  `;
}

export type CustomCardDialogOptions = {
  form: CustomCardForm;
  isNew: boolean;
  /** The other custom cards of the deck, whose names are taken. */
  otherCards: readonly CustomCard[];
  onSubmit: (card: CustomCard, weight: number) => void;
};

export function openCustomCardDialog(
  dialog: HTMLDialogElement,
  { form: initial, isNew, otherCards, onSubmit }: CustomCardDialogOptions
): void {
  let form = initial;
  let submitted = false;
  let shownPreview = "";
  const touched = new Set<string>();
  dialog.innerHTML = renderCustomCardForm(form, isNew);
  const controls = [
    ...dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "[data-custom-field]"
    )
  ];
  const control = (
    field: CustomCardField
  ): HTMLInputElement | HTMLSelectElement | undefined =>
    controls.find((element) => element.dataset.customField === field);

  const refresh = (): void => {
    const { problems, preview } = checkCustomCardForm(form, otherCards);
    for (const error of dialog.querySelectorAll<HTMLElement>(
      "[data-custom-error]"
    )) {
      const field = error.dataset.customError ?? "";
      // An untouched new form is not wrong yet.
      const shown = submitted || touched.has(field) || field === "effects";
      const text = shown
        ? problems.get(field as CustomCardField | "effects") ?? ""
        : "";
      if (error.textContent !== text) error.textContent = text;
      const element = control(field as CustomCardField);
      if (text === "") element?.removeAttribute("aria-invalid");
      else element?.setAttribute("aria-invalid", "true");
    }
    const choices = effectiveWeaponChoices(form);
    for (const field of ["hitRate", "calamity"] as const) {
      const element = control(field);
      if (!element) continue;
      element.disabled = form.additive;
      element.value = choices[field];
    }
    const previewHtml = renderCustomCardPreview(preview);
    if (previewHtml !== shownPreview) {
      shownPreview = previewHtml;
      const area = dialog.querySelector("[data-custom-preview]");
      if (area) area.innerHTML = previewHtml;
    }
  };

  for (const element of controls) {
    element.addEventListener("input", () => {
      const field = element.dataset.customField as CustomCardField;
      touched.add(field);
      form = {
        ...form,
        [field]:
          element instanceof HTMLInputElement && element.type === "checkbox"
            ? element.checked
            // A number input reports text it cannot parse as an empty value.
            : element.validity.badInput ? "?" : element.value
      };
      refresh();
    });
  }
  dialog.querySelector("[data-custom-cancel]")?.addEventListener(
    "click",
    () => dialog.close()
  );
  dialog.querySelector("[data-custom-form]")?.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      const { problems, result } = checkCustomCardForm(form, otherCards);
      if (result) {
        dialog.close();
        onSubmit(result.card, result.weight);
        return;
      }
      submitted = true;
      refresh();
      const first = controls.find((element) =>
        problems.has(element.dataset.customField as CustomCardField)
      );
      (first ?? control("hp"))?.focus();
    }
  );
  refresh();
  dialog.showModal();
}
