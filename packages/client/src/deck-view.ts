import type { CardCategory } from "../../shared/src/card-types.ts";
import {
  MAX_CUSTOM_CARD_NAME_LENGTH,
  MAX_CUSTOM_CARD_POWER,
  MAX_CUSTOM_CARDS,
  MAX_CUSTOM_EQUIPMENT_PRICE,
  MAX_CUSTOM_GOODS_PRICE,
  MAX_CUSTOM_RECOVERY,
  MIN_CUSTOM_RECOVERY
} from "../../shared/src/custom-card.ts";
import type { CustomCard } from "../../shared/src/custom-card.ts";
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

/** The visible mark of a custom card wherever its name is listed. */
export const CUSTOM_CARD_MARK = '<span class="gf-custom-mark">自作</span>';

/** Whether both lists define the same cards, in any order. */
export function sameCustomCards(
  left: readonly CustomCard[],
  right: readonly CustomCard[]
): boolean {
  const others = new Map(
    right.map((card) => [card.cardDefinitionId, new Map(Object.entries(card))])
  );
  return left.length === right.length &&
    left.every((card) => {
      const other = others.get(card.cardDefinitionId);
      const fields = Object.entries(card);
      return other?.size === fields.length &&
        fields.every(([key, value]) => other.get(key) === value);
    });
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
    `重みは1～${MAX_DECK_CARD_WEIGHT}の整数にしてください。`,
  CUSTOM_CARDS_NOT_ARRAY: "自作カードの一覧がありません。",
  CUSTOM_CARD_COUNT: `自作カードは1～${MAX_CUSTOM_CARDS}枚にしてください。`,
  CUSTOM_NOT_OBJECT: "データが正しくありません。",
  CUSTOM_UNKNOWN_FIELDS: "使えない項目が含まれています。",
  CUSTOM_ID: "カードのIDが正しくありません。",
  CUSTOM_ID_DUPLICATED: "同じIDのカードが2枚以上あります。",
  CUSTOM_NAME:
    `カード名は1～${MAX_CUSTOM_CARD_NAME_LENGTH}文字で入力してください。` +
    "見えない文字だけの名前や特殊な制御文字は使えません。",
  CUSTOM_NAME_DUPLICATED: "同じ名前の自作カードがあります。",
  CUSTOM_NAME_STANDARD: "標準のカードと同じ名前は使えません。",
  CUSTOM_CATEGORY: "種類は武器、防具、雑貨から選んでください。",
  CUSTOM_ELEMENT: "この種類のカードには使えない属性です。",
  CUSTOM_PRICE:
    `価格は1～${MAX_CUSTOM_EQUIPMENT_PRICE}` +
    `（雑貨は1～${MAX_CUSTOM_GOODS_PRICE}）の整数にしてください。`,
  CUSTOM_ATTACK: `攻撃は1～${MAX_CUSTOM_CARD_POWER}の整数にしてください。`,
  CUSTOM_ADDITIVE: "追加攻撃の指定が正しくありません。",
  CUSTOM_HIT_RATE: "命中率は25、50、75、100から選んでください。",
  CUSTOM_CALAMITY: "災いの指定が正しくありません。",
  CUSTOM_ADDITIVE_EFFECTS:
    "追加攻撃の武器には命中率と災いを付けられません。",
  CUSTOM_DEFENSE: `防御は1～${MAX_CUSTOM_CARD_POWER}の整数にしてください。`,
  CUSTOM_HP:
    `HP回復は0か${MIN_CUSTOM_RECOVERY}～${MAX_CUSTOM_RECOVERY}の整数にしてください。`,
  CUSTOM_MP:
    `MP回復は0か${MIN_CUSTOM_RECOVERY}～${MAX_CUSTOM_RECOVERY}の整数にしてください。`,
  CUSTOM_CURE: "災いの解除の指定が正しくありません。",
  CUSTOM_NO_EFFECT: "雑貨には効果を1つ以上付けてください。",
  CUSTOM_IMAGE_ID: "画像はまだ付けられません。",
  CUSTOM_EFFECTS_NOT_ARRAY: "効果の一覧がありません。",
  CUSTOM_EFFECT_COUNT: "効果は3個までにしてください。",
  CUSTOM_EFFECT_NOT_OBJECT: "効果のデータが正しくありません。",
  CUSTOM_EFFECT_UNKNOWN_FIELDS: "効果に使えない項目が含まれています。",
  CUSTOM_EFFECT_WHEN: "効果の「いつ」を選んでください。",
  CUSTOM_EFFECT_WHEN_CATEGORY: "この種類のカードでは使えない「いつ」です。",
  CUSTOM_EFFECT_TARGET: "効果の対象を選んでください。",
  CUSTOM_EFFECT_NO_OPPONENT_TARGET: "攻撃が終わったときは「相手」を対象にできません。",
  CUSTOM_EFFECT_STEAL_FROM_SELF: "自分からは奪えません。",
  CUSTOM_CONDITIONS_NOT_ARRAY: "条件の一覧がありません。",
  CUSTOM_CONDITION_COUNT: "条件は2個までにしてください。",
  CUSTOM_CONDITION_NOT_OBJECT: "条件のデータが正しくありません。",
  CUSTOM_CONDITION_KIND: "条件の種類を選んでください。",
  CUSTOM_CONDITION_UNKNOWN_FIELDS: "条件に使えない項目が含まれています。",
  CUSTOM_CONDITION_WHO: "自分か相手かを選んでください。",
  CUSTOM_CONDITION_NO_OPPONENT: "攻撃が終わったときは「相手」の条件を使えません。",
  CUSTOM_CONDITION_RESOURCE: "HP、MP、¥のどれかを選んでください。",
  CUSTOM_CONDITION_COMPARE: "以上か以下かを選んでください。",
  CUSTOM_CONDITION_VALUE: "条件の数値が範囲外です。",
  CUSTOM_CONDITION_CALAMITY: "災いを選んでください。",
  CUSTOM_CONDITION_HAS: "受けているかどうかを選んでください。",
  CUSTOM_CONDITION_ACTIVE: "終末の時かどうかを選んでください。",
  CUSTOM_CONDITION_PERCENT: "確率は10～90%の10刻みで選んでください。",
  CUSTOM_CONDITION_DUPLICATED: "同じ条件が2つあります。",
  CUSTOM_CONDITION_CHANCE_TWICE: "確率は1つの効果に1個までです。",
  CUSTOM_CONDITION_IMPOSSIBLE: "2つの条件は同時に満たせません。",
  CUSTOM_ACTIONS_NOT_ARRAY: "内容の一覧がありません。",
  CUSTOM_ACTION_COUNT: "内容は1～3個にしてください。",
  CUSTOM_ACTION_NOT_OBJECT: "内容のデータが正しくありません。",
  CUSTOM_ACTION_KIND: "内容の種類を選んでください。",
  CUSTOM_ACTION_UNKNOWN_FIELDS: "内容に使えない項目が含まれています。",
  CUSTOM_ACTION_RESOURCE: "HP、MP、¥のどれかを選んでください。",
  CUSTOM_ACTION_DIRECTION: "増やすか減らすかを選んでください。",
  CUSTOM_ACTION_CALAMITY: "災いを選んでください。",
  CUSTOM_ACTION_SCOPE: "払う災いの範囲を選んでください。",
  CUSTOM_ACTION_CARD_COUNT: "枚数が範囲外です。",
  CUSTOM_AMOUNT_NOT_OBJECT: "量のデータが正しくありません。",
  CUSTOM_AMOUNT_UNKNOWN_FIELDS: "量に使えない項目が含まれています。",
  CUSTOM_AMOUNT_BASE: "量の基準を選んでください。",
  CUSTOM_AMOUNT_NO_DAMAGE: "この「いつ」では、ダメージを量の基準にできません。",
  CUSTOM_AMOUNT_VALUE: "量は1～30の整数にしてください。",
  CUSTOM_AMOUNT_PERCENT: "割合は50、100、200、500%から選んでください。"
};
