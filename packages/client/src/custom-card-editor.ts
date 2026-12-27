import type {
  Calamity,
  Element as CardElement
} from "../../shared/src/card-types.ts";
import {
  checkCustomCards,
  CUSTOM_CARD_CALAMITIES,
  CUSTOM_CARD_HIT_RATES,
  CUSTOM_CARD_SPECIAL_TEXTS,
  CUSTOM_CARD_SPECIALS,
  CUSTOM_CARD_SPECIALS_BY_KIND,
  CUSTOM_MIRACLE_MP_COST,
  customCardElements,
  customCardKind,
  customCardText,
  MAX_CUSTOM_CARD_NAME_LENGTH,
  MAX_CUSTOM_CARD_POWER,
  MAX_CUSTOM_CARD_SPECIALS,
  MAX_CUSTOM_EQUIPMENT_PRICE,
  MAX_CUSTOM_GOODS_PRICE,
  MAX_CUSTOM_RECOVERY,
  MIN_CUSTOM_RECOVERY,
  versionedCustomCards
} from "../../shared/src/custom-card.ts";
import type {
  CustomCard,
  CustomCardCategory,
  CustomCardIssueCode,
  CustomCardKind,
  CustomCardSpecial,
  CustomGoods
} from "../../shared/src/custom-card.ts";
import {
  CUSTOM_EFFECT_WHENS_BY_CATEGORY,
  customEffectText
} from "../../shared/src/custom-effect.ts";
import { MAX_DECK_CARD_WEIGHT } from "../../shared/src/deck-preset.ts";
import {
  CALAMITY_LABELS,
  customCardCost,
  ELEMENT_MARKS,
  renderCustomCardArt
} from "./card-view.ts";
import { CUSTOM_CARD_EXAMPLES } from "./custom-card-examples.ts";
import { customCardStrength } from "./custom-card-strength.ts";
import {
  loadTrialEngine,
  runCardTrial,
  trialScenes
} from "./custom-card-trial.ts";
import {
  applyEffectCommand,
  effectControlId,
  effectForms,
  effectInput,
  effectProblems,
  renderEffectForms,
  setEffectControl,
  wholeNumber
} from "./custom-effect-form.ts";
import type {
  EffectCommand,
  EffectForm,
  EffectPath,
  EffectProblem
} from "./custom-effect-form.ts";
import {
  mountCustomImageEditor,
  renderCustomImageEditor
} from "./custom-image-editor.ts";
import { DECK_ISSUE_TEXT, escapeHtml } from "./deck-view.ts";

const DEFAULT_WEIGHT = 5;
export const CUSTOM_KIND_LABELS: Readonly<Record<CustomCardKind, string>> = {
  WEAPON: "武器",
  ARMOR: "防具",
  GOODS: "雑貨",
  ATTACK_MIRACLE: "奇跡（攻撃型）",
  EFFECT_MIRACLE: "奇跡（効果型）",
  DEFENSE_MIRACLE: "奇跡（防御型）",
  SUPPORT_MIRACLE: "奇跡（補助型）"
};
const CUSTOM_KINDS = Object.keys(CUSTOM_KIND_LABELS) as CustomCardKind[];
const CURE_LABELS: Readonly<Record<CustomGoods["cure"], string>> = {
  NONE: "なし",
  MILD: "風邪・熱病・霧・閃光を払う",
  ALL: "すべての災いを払う"
};
/** What an element changes about an attack beyond its matchups. */
const ATTACK_ELEMENT_NOTES: Partial<Record<CardElement, string>> = {
  LIGHT: "（守備で防げない）",
  DARK: "（ダメージが通ると昇天）"
};

/** The inputs as typed. Fields that the kind does not have are kept. */
export type CustomCardForm = {
  cardDefinitionId: string;
  kind: CustomCardKind;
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
  mpCost: string;
  weight: string;
  effects: readonly EffectForm[];
  specials: readonly CustomCardSpecial[];
  imageId: string | null;
};

export type CustomCardField = Exclude<
  keyof CustomCardForm,
  "cardDefinitionId" | "effects" | "specials" | "imageId"
>;

/** Where a problem that belongs to no single input is shown. */
type CustomCardProblemPlace = CustomCardField | "effects" | "specials";

export type CustomCardFormCheck = {
  /** The first problem of each field; `effects` is about the whole card. */
  problems: ReadonlyMap<CustomCardProblemPlace, string>;
  /** The problems of the assembled effects, by entry. */
  effectProblems: ReadonlyMap<EffectPath, EffectProblem[]>;
  /** Null while there are problems. */
  result: { card: CustomCard; weight: number } | null;
  /** The card as far as its effect is settled, whatever its name is. */
  preview: CustomCard | null;
};

const ISSUE_FIELDS: Partial<
  Record<CustomCardIssueCode, CustomCardProblemPlace>
> = {
  CUSTOM_SPECIALS_NOT_ARRAY: "specials",
  CUSTOM_SPECIAL_COUNT: "specials",
  CUSTOM_SPECIAL_UNKNOWN: "specials",
  CUSTOM_SPECIAL_DUPLICATED: "specials",
  CUSTOM_SPECIAL_CATEGORY: "specials",
  CUSTOM_SPECIAL_REQUIRED: "specials",
  CUSTOM_SPECIAL_CONFLICT: "specials",
  CUSTOM_SPECIAL_COST_REDRAW: "specials",
  CUSTOM_SPECIAL_HIT_RATE: "specials",
  CUSTOM_SPECIAL_ELEMENT: "specials",
  CUSTOM_SPECIAL_REFLECT_ANYTHING: "specials",
  CUSTOM_SPECIAL_NO_DEFENSE_EFFECTS: "specials",
  CUSTOM_SPECIAL_ALONE: "specials",
  CUSTOM_CATEGORY: "kind",
  CUSTOM_FORM: "kind",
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
  CUSTOM_CURE: "cure",
  CUSTOM_MP_COST: "mpCost"
};

export function newCustomCardForm(
  kind: CustomCardKind,
  cardDefinitionId: string
): CustomCardForm {
  return {
    cardDefinitionId,
    kind,
    name: "",
    element: "PHYSICAL",
    price: "5",
    attack: "5",
    additive: false,
    hitRate: "100",
    calamity: "",
    defense: "5",
    hp: "10",
    mp: "0",
    cure: "NONE",
    mpCost: "5",
    weight: String(DEFAULT_WEIGHT),
    effects: [],
    specials: [],
    imageId: null
  };
}

export function customCardForm(
  card: CustomCard,
  weight: number
): CustomCardForm {
  const form: CustomCardForm = {
    ...newCustomCardForm(customCardKind(card), card.cardDefinitionId),
    name: card.name,
    element: card.element,
    weight: String(weight),
    effects: effectForms(card.effects),
    specials: card.specials ?? [],
    imageId: card.imageId ?? null
  };
  switch (card.category) {
    case "WEAPON":
      return {
        ...form,
        price: String(card.price),
        attack: String(card.attack),
        additive: card.additive,
        hitRate: String(card.hitRate),
        calamity: card.calamity ?? ""
      };
    case "ARMOR":
      return {
        ...form,
        price: String(card.price),
        defense: String(card.defense)
      };
    case "GOODS":
      return {
        ...form,
        price: String(card.price),
        hp: String(card.hp),
        mp: String(card.mp),
        cure: card.cure
      };
    case "MIRACLE":
      return {
        ...form,
        mpCost: String(card.mpCost),
        ...(card.form === "ATTACK"
          ? {
              attack: String(card.attack),
              hitRate: String(card.hitRate),
              calamity: card.calamity ?? ""
            }
          : {})
      };
  }
}

/**
 * Additive weapons always hit and carry no calamity. The form keeps what was
 * chosen before, so that it comes back when the weapon is no longer additive.
 */
export function effectiveWeaponChoices(
  { kind, additive, hitRate, calamity }: CustomCardForm
): { hitRate: string; calamity: string } {
  return additive && kind === "WEAPON"
    ? { hitRate: "100", calamity: "" }
    : { hitRate, calamity };
}

/** Unchecked values in the shape of a custom card of schemaVersion 3. */
function cardInput(form: CustomCardForm): Record<string, unknown> {
  const { kind } = form;
  const elements = customCardElements(kind);
  const base = {
    cardDefinitionId: form.cardDefinitionId,
    name: form.name.trim(),
    // A kind with a single element has nothing to choose.
    element: elements.length === 1 ? elements[0] : form.element,
    effects: form.effects.map(effectInput),
    ...(form.specials.length > 0 ? { specials: [...form.specials] } : {}),
    imageId: form.imageId
  };
  const attack = (): Record<string, unknown> => {
    const { hitRate, calamity } = effectiveWeaponChoices(form);
    return {
      attack: wholeNumber(form.attack),
      hitRate: wholeNumber(hitRate),
      calamity: calamity === "" ? null : calamity
    };
  };
  const price = wholeNumber(form.price);
  const mpCost = wholeNumber(form.mpCost);
  switch (kind) {
    case "WEAPON":
      return {
        ...base,
        category: kind,
        price,
        ...attack(),
        additive: form.additive
      };
    case "ARMOR":
      return {
        ...base,
        category: kind,
        price,
        defense: wholeNumber(form.defense)
      };
    case "GOODS":
      return {
        ...base,
        category: kind,
        price,
        hp: wholeNumber(form.hp || "0"),
        mp: wholeNumber(form.mp || "0"),
        cure: form.cure
      };
    case "ATTACK_MIRACLE":
      return {
        ...base,
        category: "MIRACLE",
        form: "ATTACK",
        mpCost,
        ...attack()
      };
    case "EFFECT_MIRACLE":
      return { ...base, category: "MIRACLE", form: "EFFECT", mpCost };
    case "DEFENSE_MIRACLE":
      return { ...base, category: "MIRACLE", form: "DEFENSE", mpCost };
    case "SUPPORT_MIRACLE":
      return { ...base, category: "MIRACLE", form: "SUPPORT", mpCost };
  }
}

export function checkCustomCardForm(
  form: CustomCardForm,
  otherCards: readonly CustomCard[]
): CustomCardFormCheck {
  const input = cardInput(form);
  const problems = new Map<CustomCardProblemPlace, string>();
  const checked = checkCustomCards(
    [...versionedCustomCards(otherCards, 3).customCards, input],
    3
  );
  const issues = checked.issues.filter(({ index }) =>
    index === undefined || index === otherCards.length
  );
  for (const { code, effectIndex } of issues) {
    if (effectIndex !== undefined) continue;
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
  const nameless = checkCustomCards(
    [{ ...input, name: "プレビュー" }],
    3
  ).cards[0];
  // A card without anything new stays as it was before effects existed.
  const simplest = (complete: CustomCard): CustomCard =>
    versionedCustomCards([complete]).customCards[0]!;
  return {
    problems,
    effectProblems: effectProblems(
      issues as Parameters<typeof effectProblems>[0]
    ),
    result: issues.length === 0 && problems.size === 0 && card && weight !== null
      ? { card: simplest(card), weight }
      : null,
    preview: nameless
      ? { ...simplest(nameless), name: form.name.trim() }
      : null
  };
}

/**
 * The finished text and picture. While something has to be corrected, the
 * last finished card stays in sight and is marked as outdated.
 */
export function renderCustomCardPreview(
  preview: CustomCard | null,
  last: CustomCard | null = null
): string {
  if (!preview) {
    const note = "赤い文字の所を直すと、カードの見本と説明文が";
    return last
      ? `<p>${note}新しくなります。下は直す前の見本です。</p>
        <div class="gf-custom-stale">${renderCustomCardPreview(last)}</div>`
      : `<p>${note}表示されます。</p>`;
  }
  const basic = customCardText({ ...preview, effects: [] }).effect;
  const strength = customCardStrength(preview);
  return `
    <article class="gf-custom-card">
      ${renderCustomCardArt(preview, "gf-custom-card__art")}
      <strong>${escapeHtml(preview.name || "（名前なし）")}</strong>
      <div class="gf-custom-card__effect">${
        [basic, ...(preview.effects ?? []).map(customEffectText)]
          .filter((line) => line !== "")
          .map((line) => `<p>${escapeHtml(line)}</p>`)
          .join("")
      }</div>
      <span class="gf-custom-card__price">${customCardCost(preview)}</span>
    </article>
    <p class="gf-custom-strength" data-custom-strength>
      強さの目安 <strong>${strength.label}</strong>（${strength.score}点）
    </p>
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

function numberField(
  form: CustomCardForm,
  field:
    | "price" | "attack" | "defense" | "hp" | "mp" | "mpCost" | "weight",
  label: string,
  minimum: number,
  maximum: number,
  hint = `${minimum}～${maximum}`
): string {
  return renderField(field, label, (attributes) =>
    `<input type="number" min="${minimum}" max="${maximum}" step="1"
      inputmode="numeric" value="${escapeHtml(form[field])}" ${attributes}>`,
    hint
  );
}

function selectField(
  form: CustomCardForm,
  field: "kind" | "element" | "hitRate" | "calamity" | "cure",
  label: string,
  options: ReadonlyArray<readonly [string, string]>,
  hint = ""
): string {
  return renderField(field, label, (attributes) =>
    `<select ${attributes}>${options.map(([value, text]) =>
      `<option value="${value}"${
        value === form[field] ? " selected" : ""
      }>${text}</option>`
    ).join("")}</select>`,
    hint
  );
}

function isMiracleKind(
  kind: CustomCardKind
): kind is Exclude<CustomCardKind, CustomCardCategory> {
  return kind !== "WEAPON" && kind !== "ARMOR" && kind !== "GOODS";
}

/** The inputs that depend on the kind of card. */
export function renderKindFields(form: CustomCardForm): string {
  const { kind } = form;
  const attacks = kind === "WEAPON" || kind === "ATTACK_MIRACLE";
  const elements = customCardElements(kind);
  const elementOption = (element: CardElement): readonly [string, string] => [
    element,
    ELEMENT_MARKS[element] +
      (attacks ? ATTACK_ELEMENT_NOTES[element] ?? "" : "")
  ];
  const chosenElement = form.element as CardElement;
  const elementOptions = [
    // Chosen for another kind: said to be unusable instead of dropped.
    ...(elements.includes(chosenElement) || !(chosenElement in ELEMENT_MARKS)
      ? []
      : [[
          chosenElement,
          `${ELEMENT_MARKS[chosenElement]}（${CUSTOM_KIND_LABELS[kind]}では使えない）`
        ] as const]),
    ...elements.map(elementOption)
  ];
  const recovery = `0、または${MIN_CUSTOM_RECOVERY}～${MAX_CUSTOM_RECOVERY}`;
  const additive = renderField("additive", "追加攻撃", (attributes) =>
    `<input type="checkbox"${form.additive ? " checked" : ""}
      ${attributes}>`,
    "ほかの武器に加算できます。必ず命中し、災いは付けられません。"
  );
  const attackFields = (): string[] => [
    numberField(form, "attack", "攻撃", 1, MAX_CUSTOM_CARD_POWER),
    ...(kind === "WEAPON" ? [additive] : []),
    selectField(
      form,
      "hitRate",
      "命中率",
      CUSTOM_CARD_HIT_RATES.toReversed().map((rate) =>
        [String(rate), `${rate}%`] as const
      ),
      "100%未満なら、対象を選べず敵全員を攻撃します。"
    ),
    selectField(
      form,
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
  ];
  const performance = {
    WEAPON: attackFields,
    ATTACK_MIRACLE: attackFields,
    ARMOR: () => [
      numberField(
        form,
        "defense",
        "防御",
        0,
        MAX_CUSTOM_CARD_POWER,
        `1～${MAX_CUSTOM_CARD_POWER}。止める・はね返すなどの部品があれば0も可`
      )
    ],
    GOODS: () => [
      numberField(form, "hp", "HP回復", 0, MAX_CUSTOM_RECOVERY, recovery),
      numberField(form, "mp", "MP回復", 0, MAX_CUSTOM_RECOVERY, recovery),
      selectField(form, "cure", "災いの解除", Object.entries(CURE_LABELS))
    ],
    EFFECT_MIRACLE: () => [
      "<p>効果型の奇跡は、「効果」で組み立てた内容だけが働きます。</p>"
    ],
    DEFENSE_MIRACLE: () => [
      "<p>防御型の奇跡は、「効果」で選んだ部品だけが働きます。</p>"
    ],
    SUPPORT_MIRACLE: () => [
      "<p>補助型の奇跡は、武器と一緒に使います。" +
        "「効果」で部品を1つ以上選んでください。</p>"
    ]
  }[kind]();
  const { min, max } = CUSTOM_MIRACLE_MP_COST;
  return `
    ${elements.length === 1
      ? ""
      : selectField(form, "element", "属性", elementOptions)}
    ${performance.join("")}
    ${isMiracleKind(kind)
      ? numberField(
          form,
          "mpCost",
          "消費MP",
          min,
          max,
          `${min}～${max}。一度使うと覚え、MPを払って何度でも使えます。`
        )
      : numberField(
          form,
          "price",
          "価格",
          1,
          kind === "GOODS" ? MAX_CUSTOM_GOODS_PRICE : MAX_CUSTOM_EQUIPMENT_PRICE
        )}
  `;
}

/** The picture as chosen, also while other inputs have to be corrected. */
function renderFormArt({ kind, element, imageId }: CustomCardForm): string {
  const elements = customCardElements(kind);
  return renderCustomCardArt(
    {
      category: isMiracleKind(kind) ? "MIRACLE" : kind,
      element: elements.find((usable) => usable === element) ?? elements[0]!,
      imageId
    },
    "gf-custom-art__image"
  );
}

function takesEffects(kind: CustomCardKind): boolean {
  return CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind].length > 0;
}

function specialLabel(special: CustomCardSpecial): string {
  return special === "SET_ELEMENT"
    ? "攻撃全体をこの武器の属性に染める"
    : CUSTOM_CARD_SPECIAL_TEXTS[special].replaceAll(" / ", "");
}

/**
 * The effects of standard cards that can be picked for this kind. Picks that
 * do not fit, made for another kind, stay visible so that they can be removed.
 */
function renderSpecials({ kind, specials }: CustomCardForm): string {
  const offered = CUSTOM_CARD_SPECIALS_BY_KIND[kind];
  const shown = CUSTOM_CARD_SPECIALS.filter((special) =>
    offered.includes(special) || specials.includes(special)
  );
  const full = specials.length >= MAX_CUSTOM_CARD_SPECIALS;
  return `
    ${shown.length === 0 ? "" : `
      <fieldset class="gf-custom-specials">
        <legend>標準カードの特別な効果（${specials.length} / ${
          MAX_CUSTOM_CARD_SPECIALS
        }）</legend>
        ${shown.map((special) => {
          const chosen = specials.includes(special);
          return `<label><input type="checkbox"
              id="custom-special-${special}"
              data-custom-special="${special}"${chosen ? " checked" : ""}${
                full && !chosen ? " disabled" : ""
              }>${specialLabel(special)}${
                offered.includes(special) ? "" : "（この種類では使えない）"
              }</label>`;
        }).join("")}
      </fieldset>`}
    <p class="gf-deck-error" role="status"
      data-custom-error="specials"></p>
  `;
}

function renderFormEffects(form: CustomCardForm): string {
  const { effects, kind } = form;
  return renderSpecials(form) +
    (effects.length === 0 && !takesEffects(kind)
      ? "<p>この種類のカードには組み立てる効果を付けられません。</p>"
      : renderEffectForms(effects, kind));
}

type SectionId = "basic" | "effects" | "art";
const SECTIONS: ReadonlyArray<readonly [SectionId, string]> = [
  ["basic", "基本"],
  ["effects", "効果"],
  ["art", "絵"]
];

function sceneOptions(kind: CustomCardKind, card: CustomCard | null): string {
  return trialScenes(kind, card).map(({ id, label }) =>
    `<option value="${id}">${label}</option>`
  ).join("");
}

export function renderCustomCardForm(
  form: CustomCardForm,
  isNew: boolean
): string {
  const panel = (section: SectionId, content: string): string => `
    <div role="tabpanel" id="custom-panel-${section}"
      aria-labelledby="custom-tab-${section}"
      data-custom-panel="${section}"${section === "basic" ? "" : " hidden"}>
      ${content}
    </div>`;
  return `
    <form novalidate data-custom-form>
      <h3 id="custom-dialog-title">自作カードを${
        isNew ? "作る" : "編集"
      }</h3>
      <div class="gf-custom-tabs" role="tablist" aria-label="編集する所">
        ${SECTIONS.map(([section, label], index) =>
          `<button type="button" role="tab" id="custom-tab-${section}"
            aria-controls="custom-panel-${section}"
            aria-selected="${String(index === 0)}"
            tabindex="${index === 0 ? 0 : -1}"
            data-custom-tab="${section}">${label}<span
              data-custom-tab-mark></span></button>`
        ).join("")}
      </div>
      <div class="gf-custom-form">
        <div class="gf-custom-panels" data-custom-panels>
          ${panel("basic", `
            <div class="gf-custom-fields">
              ${renderField("name", "カード名", (attributes) =>
                `<input type="text" value="${escapeHtml(form.name)}"
                  autocomplete="off" ${attributes}>`,
                `${MAX_CUSTOM_CARD_NAME_LENGTH}文字まで`
              )}
              ${selectField(
                form,
                "kind",
                "種類",
                CUSTOM_KINDS.map((kind) =>
                  [kind, CUSTOM_KIND_LABELS[kind]] as const
                )
              )}
              <p class="gf-custom-note" role="status" data-custom-kind-note></p>
              <div class="gf-custom-fields" data-custom-kind-fields>${
                renderKindFields(form)
              }</div>
              ${numberField(
                form,
                "weight",
                "重み",
                0,
                MAX_DECK_CARD_WEIGHT,
                "大きいほど出やすくなります。0なら下書きで、試合に出ません。"
              )}
            </div>`)}
          ${panel(
            "effects",
            `<div data-custom-effects>${renderFormEffects(form)}</div>`
          )}
          ${panel("art", `
            <div data-custom-art-panel>${renderCustomImageEditor()}</div>`)}
        </div>
        <div class="gf-custom-preview">
          <h4>カードの見本</h4>
          <div aria-live="polite" data-custom-preview></div>
          <p class="gf-deck-error" role="status"
            data-custom-error="effects"></p>
          <details data-custom-trial>
            <summary>試す</summary>
            <p>敵2人との固定の場面で1回使います。敵は応答しません。</p>
            <div class="gf-custom-trial">
              <select aria-label="試す場面" data-custom-trial-scene>${
                sceneOptions(form.kind, null)
              }</select>
              <button type="button" data-custom-trial-run>1回使ってみる</button>
            </div>
            <div role="status" data-custom-trial-result></div>
          </details>
        </div>
      </div>
      <p class="gf-custom-note" role="alert" data-custom-close-note></p>
      <div class="gf-deck-buttons">
        <button type="button" data-custom-cancel>キャンセル</button>
        <button type="submit" class="gf-deck-save">${
          isNew ? "追加する" : "変更する"
        }</button>
      </div>
    </form>
  `;
}

/** What has to be corrected because the kind was changed. */
export function kindChangeNote(
  form: CustomCardForm,
  check: Pick<CustomCardFormCheck, "problems" | "effectProblems">
): string {
  const effects = [...new Set(
    [...check.effectProblems.keys()].map((path) =>
      Number(path.split(".")[0]) + 1
    )
  )].map((number) => `「効果」の効果${number}`);
  const places = [
    ...(check.problems.has("element") ? ["「基本」の属性"] : []),
    ...(check.problems.has("price") ? ["「基本」の価格"] : []),
    ...(check.problems.has("specials") ? ["「効果」の特別な効果"] : []),
    ...effects
  ];
  return places.length === 0
    ? ""
    : `${CUSTOM_KIND_LABELS[form.kind]}に変えたため、直す所があります：` +
        `${places.join("、")}。入力した内容は消えていません。`;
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
  let kindChanged = false;
  let closeWarned = false;
  let shownPreview = "";
  let shownArt = "";
  let shownScenes = "";
  let lastPreview: CustomCard | null = null;
  let trialNumber = 0;
  /** What the shown trial result belongs to. */
  let triedCard = "";
  const touched = new Set<string>();
  dialog.innerHTML = renderCustomCardForm(form, isNew);
  const find = <T extends HTMLElement>(selector: string): T => {
    const element = dialog.querySelector<T>(selector);
    if (!element) throw new Error(`Card editor is missing ${selector}`);
    return element;
  };
  // Every listener is on this element, which the next dialog replaces.
  const root = find<HTMLFormElement>("[data-custom-form]");
  const control = (
    field: string
  ): HTMLInputElement | HTMLSelectElement | null =>
    dialog.querySelector(`[data-custom-field="${field}"]`);
  const setText = (element: Element, text: string): void => {
    if (element.textContent !== text) element.textContent = text;
  };
  const setInvalid = (element: Element | null, invalid: boolean): void => {
    if (invalid) element?.setAttribute("aria-invalid", "true");
    else element?.removeAttribute("aria-invalid");
  };

  const showSection = (section: SectionId): void => {
    for (const [id] of SECTIONS) {
      const tab = find(`[data-custom-tab="${id}"]`);
      tab.setAttribute("aria-selected", String(id === section));
      tab.tabIndex = id === section ? 0 : -1;
      find(`[data-custom-panel="${id}"]`).hidden = id !== section;
    }
    find("[data-custom-panels]").scrollTop = 0;
  };

  /**
   * Changes only texts and marks, never the inputs, so that typing keeps its
   * focus and text that is still being converted is not lost.
   */
  const refresh = (): void => {
    const check = checkCustomCardForm(form, otherCards);
    const { problems, preview } = check;
    const isShown = (field: string): boolean =>
      submitted || kindChanged || touched.has(field) || field === "effects" ||
      // A pick that does not work with the rest is said at once.
      (field === "specials" && form.specials.length > 0);
    for (const error of dialog.querySelectorAll<HTMLElement>(
      "[data-custom-error]"
    )) {
      const field = error.dataset.customError ?? "";
      // An untouched new form is not wrong yet.
      const text = isShown(field)
        ? problems.get(field as CustomCardProblemPlace) ?? ""
        : "";
      setText(error, text);
      setInvalid(control(field), text !== "");
    }
    for (const error of dialog.querySelectorAll<HTMLElement>(
      "[data-effect-error]"
    )) {
      const path = error.dataset.effectError ?? "";
      const found = check.effectProblems.get(path) ?? [];
      setText(error, [...new Set(found.map(({ text }) => text))].join(" "));
      for (const element of dialog.querySelectorAll<HTMLElement>(
        `[data-effect-path="${path}"][data-effect-control]`
      )) {
        setInvalid(element, found.some(({ control: name }) =>
          name === element.dataset.effectControl
        ));
      }
    }
    const marks: Readonly<Record<SectionId, boolean>> = {
      basic: [...problems.keys()].some((field) =>
        field !== "effects" && field !== "specials" && isShown(field)
      ),
      effects: check.effectProblems.size > 0 ||
        (problems.has("specials") && isShown("specials")),
      art: false
    };
    for (const [id] of SECTIONS) {
      setText(
        find(`[data-custom-tab="${id}"] [data-custom-tab-mark]`),
        marks[id] ? "（直す所あり）" : ""
      );
    }
    setText(
      find("[data-custom-kind-note]"),
      kindChanged ? kindChangeNote(form, check) : ""
    );
    const choices = effectiveWeaponChoices(form);
    for (const field of ["hitRate", "calamity"] as const) {
      const element = control(field);
      if (!element) continue;
      element.disabled = form.additive && form.kind === "WEAPON";
      element.value = choices[field];
    }
    const previewHtml = renderCustomCardPreview(preview, lastPreview);
    lastPreview = preview ?? lastPreview;
    if (previewHtml !== shownPreview) {
      shownPreview = previewHtml;
      find("[data-custom-preview]").innerHTML = previewHtml;
    }
    const artHtml = renderFormArt(form);
    if (artHtml !== shownArt) {
      shownArt = artHtml;
      find("[data-custom-image-art]").innerHTML = artHtml;
    }
    const scenes = sceneOptions(form.kind, preview);
    if (scenes !== shownScenes) {
      shownScenes = scenes;
      const select = find<HTMLSelectElement>("[data-custom-trial-scene]");
      const chosen = select.value;
      select.innerHTML = scenes;
      if (trialScenes(form.kind, preview).some(({ id }) => id === chosen)) {
        select.value = chosen;
      }
    }
    find<HTMLButtonElement>("[data-custom-trial-run]").disabled =
      preview === null;
    if (triedCard !== "" && triedCard !== JSON.stringify(preview)) {
      triedCard = "";
      find("[data-custom-trial-result]").replaceChildren();
    }
    closeWarned = false;
    setText(find("[data-custom-close-note]"), "");
  };

  /** Rebuilds the effects, whose inputs depend on what is chosen. */
  const renderEffects = (focusSelector?: string): void => {
    find("[data-custom-effects]").innerHTML = renderFormEffects(form);
    refresh();
    if (focusSelector !== undefined) {
      dialog.querySelector<HTMLElement>(focusSelector)?.focus();
    }
  };

  const inputValue = (
    element: HTMLInputElement | HTMLSelectElement
  ): string =>
    // A number input reports text it cannot parse as an empty value.
    element.validity.badInput ? "?" : element.value;

  const changeKind = (kind: CustomCardKind): void => {
    form = { ...form, kind };
    kindChanged = true;
    find("[data-custom-kind-fields]").innerHTML = renderKindFields(form);
    renderEffects();
  };

  root.addEventListener("input", (event) => {
    const element = event.target;
    if (
      !(element instanceof HTMLInputElement) &&
      !(element instanceof HTMLSelectElement)
    ) return;
    const { customField, effectPath, effectControl } = element.dataset;
    if (effectPath !== undefined && effectControl !== undefined) {
      form = {
        ...form,
        effects: setEffectControl(
          form.effects,
          effectPath,
          effectControl,
          inputValue(element)
        )
      };
      if (element instanceof HTMLSelectElement) renderEffects(`#${element.id}`);
      else refresh();
      return;
    }
    const { customSpecial } = element.dataset;
    if (customSpecial !== undefined && element instanceof HTMLInputElement) {
      form = {
        ...form,
        specials: CUSTOM_CARD_SPECIALS.filter((special) =>
          special === customSpecial
            ? element.checked
            : form.specials.includes(special)
        )
      };
      renderEffects(`#${element.id}`);
      return;
    }
    if (customField === undefined) return;
    touched.add(customField);
    if (customField === "kind") {
      changeKind(element.value as CustomCardKind);
      return;
    }
    form = {
      ...form,
      [customField]:
        element instanceof HTMLInputElement && element.type === "checkbox"
          ? element.checked
          : inputValue(element)
    };
    refresh();
  });

  const runEffectCommand = (button: HTMLButtonElement): void => {
    const command = button.dataset.effectCommand as EffectCommand;
    if (command === "ADD_EFFECT" && !takesEffects(form.kind)) return;
    const changed = applyEffectCommand(
      form.effects,
      command,
      button.dataset.effectPath ?? "",
      form.kind
    );
    form = { ...form, effects: changed.effects };
    const { path } = changed;
    const moved = command === "UP" || command === "DOWN";
    renderEffects(
      path === null
        ? '[data-effect-command="ADD_EFFECT"]'
        : moved
          // The button itself is disabled at the end of the list.
          ? `[data-effect-path="${path}"][data-effect-command="${command}"]` +
            `:enabled, [data-effect-path="${path}"]` +
            `:is([data-effect-command="UP"], [data-effect-command="DOWN"]):enabled`
          : command === "REMOVE"
            ? `[data-effect="${path}"] legend`
            : `#${effectControlId(path, command === "ADD_EFFECT" ? "when" : "kind")}`
    );
  };

  const runTrial = async (): Promise<void> => {
    const { preview } = checkCustomCardForm(form, otherCards);
    if (!preview) return;
    const key = JSON.stringify(preview);
    const sceneId = find<HTMLSelectElement>("[data-custom-trial-scene]").value;
    triedCard = key;
    trialNumber += 1;
    const attempt = trialNumber;
    const area = find("[data-custom-trial-result]");
    const show = (heading: string, lines: readonly string[]): void => {
      // A newer trial, a changed card or another dialog replaced this one.
      if (attempt !== trialNumber || triedCard !== key || !area.isConnected) {
        return;
      }
      const title = dialog.ownerDocument.createElement("p");
      title.textContent = heading;
      const list = dialog.ownerDocument.createElement("ol");
      list.replaceChildren(...lines.map((line) => {
        const item = dialog.ownerDocument.createElement("li");
        item.textContent = line;
        return item;
      }));
      area.replaceChildren(title, ...(lines.length === 0 ? [] : [list]));
    };
    show("試しています…", []);
    try {
      const engine = await loadTrialEngine();
      const result = runCardTrial(engine, preview, sceneId, attempt);
      if (result.ok) show(`${attempt}回目の結果`, result.lines);
      else show(result.message, []);
    } catch {
      show("今は試せません。カードはこのまま保存できます。", []);
    }
  };

  const imageEditor = mountCustomImageEditor(
    find("[data-custom-art-panel]"),
    form.imageId,
    (imageId) => {
      form = { ...form, imageId };
      refresh();
    }
  );

  /** Closes at once when nothing was changed, and otherwise asks first. */
  const mayClose = (): boolean => {
    if (closeWarned || (form === initial && !imageEditor.isBusy())) {
      return true;
    }
    closeWarned = true;
    setText(
      find("[data-custom-close-note]"),
      "変更した内容が残っています。捨ててよければ、もう一度閉じてください。"
    );
    return false;
  };
  dialog.oncancel = (event) => {
    if (event.target === dialog && !mayClose()) event.preventDefault();
  };

  root.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    const { customTab, effectCommand } = button.dataset;
    if (customTab !== undefined) showSection(customTab as SectionId);
    else if (effectCommand !== undefined) runEffectCommand(button);
    else if ("customTrialRun" in button.dataset) void runTrial();
    else if ("customCancel" in button.dataset && mayClose()) dialog.close();
  });
  root.addEventListener("keydown", (event) => {
    const tab = (event.target as HTMLElement).dataset.customTab;
    if (tab === undefined) return;
    const index = SECTIONS.findIndex(([id]) => id === tab);
    const last = SECTIONS.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last
    }[event.key];
    const section = next === undefined ? undefined : SECTIONS[next]?.[0];
    if (section === undefined) return;
    event.preventDefault();
    showSection(section);
    find(`[data-custom-tab="${section}"]`).focus();
  });
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    if (imageEditor.isBusy()) {
      showSection("art");
      imageEditor.askToFinish();
      return;
    }
    const check = checkCustomCardForm(form, otherCards);
    if (check.result) {
      dialog.close();
      onSubmit(check.result.card, check.result.weight);
      return;
    }
    submitted = true;
    refresh();
    const [field] = [...check.problems.keys()].filter((key) =>
      key !== "effects" && key !== "specials"
    );
    if (field !== undefined) {
      showSection("basic");
      control(field)?.focus();
      return;
    }
    showSection("effects");
    dialog.querySelector<HTMLElement>(
      (check.problems.has("specials") ? "[data-custom-special], " : "") +
      '[data-custom-effects] [aria-invalid="true"], ' +
        '[data-effect-command="ADD_EFFECT"]'
    )?.focus();
  });
  refresh();
  dialog.showModal();
}

export function renderCustomCardExamples(): string {
  return `
    <div data-custom-examples>
      <h3 id="custom-dialog-title">例から作る</h3>
      <p>選ぶと編集画面が開き、そこから自由に変えられます。</p>
      <ul class="gf-custom-examples">
        ${CUSTOM_CARD_EXAMPLES.map(({ note, card }, index) => `
          <li>
            <button type="button" data-custom-example="${index}">
              ${renderCustomCardArt(card, "gf-custom-examples__art")}
              <span>
                <strong>${escapeHtml(card.name)}</strong>
                ${CUSTOM_KIND_LABELS[customCardKind(card)]}・${escapeHtml(note)}
                <small>${escapeHtml(customCardText(card).effect)}</small>
              </span>
            </button>
          </li>`).join("")}
      </ul>
      <div class="gf-deck-buttons">
        <button type="button" data-custom-cancel>キャンセル</button>
      </div>
    </div>
  `;
}

/** Lets the player pick an example, which is then edited as a new card. */
export function openCustomCardExamples(
  dialog: HTMLDialogElement,
  onChoose: (card: CustomCard) => void
): void {
  dialog.innerHTML = renderCustomCardExamples();
  dialog.oncancel = null;
  dialog.querySelector("[data-custom-examples]")?.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element).closest("button");
      if (!button) return;
      dialog.close();
      const example =
        CUSTOM_CARD_EXAMPLES[Number(button.dataset.customExample ?? "-1")];
      if (example) onChoose(example.card);
    }
  );
  dialog.showModal();
  dialog.scrollTop = 0;
}
