import {
  CARD_DEFINITIONS_BY_ID,
  JA_CARD_TEXT
} from "../../shared/src/cards.ts";
import type {
  Calamity,
  CardTextCatalog,
  Element
} from "../../shared/src/card-types.ts";
import {
  customCardElements,
  customCardKind,
  customCardText
} from "../../shared/src/custom-card.ts";
import type { CustomCard } from "../../shared/src/custom-card.ts";
import { customEffectText } from "../../shared/src/custom-effect.ts";
import { isCustomImageId } from "../../shared/src/custom-image.ts";
import {
  customImageElementId,
  findCustomImage
} from "./custom-image-registry.ts";

/**
 * Card texts and pictures for standard cards and for the custom cards of one
 * deck or match. Custom names come from other players: always escape them.
 */

/** Standard cards win, because custom IDs are unique only within a deck. */
export function findCustomCard(
  cardDefinitionId: string,
  customCards: readonly CustomCard[] = []
): CustomCard | undefined {
  return CARD_DEFINITIONS_BY_ID.has(cardDefinitionId)
    ? undefined
    : customCards.find((card) => card.cardDefinitionId === cardDefinitionId);
}

export function cardText(
  cardDefinitionId: string,
  customCards: readonly CustomCard[] = []
): { name: string; effect: string } {
  const custom = findCustomCard(cardDefinitionId, customCards);
  if (custom) return customCardText(custom);
  const texts: CardTextCatalog = JA_CARD_TEXT;
  const key = CARD_DEFINITIONS_BY_ID.get(cardDefinitionId)
    ?.nameTextKey.replace(/\.name$/u, "");
  return (key === undefined ? undefined : texts[key]) ??
    { name: cardDefinitionId, effect: "" };
}

/**
 * What a custom card with effects does, one entry for the basic part and one
 * for each effect; null for every other card.
 */
export function cardEffectLines(
  cardDefinitionId: string,
  customCards: readonly CustomCard[] = []
): { basic: string; effects: string[] } | null {
  const custom = findCustomCard(cardDefinitionId, customCards);
  if (!custom?.effects?.length) return null;
  return {
    basic: customCardText({ ...custom, effects: [] }).effect,
    effects: custom.effects.map(customEffectText)
  };
}

export const CALAMITY_LABELS: Readonly<Record<Calamity, string>> = {
  COLD: "風邪",
  FEVER: "熱病",
  HELL_SICKNESS: "地獄病",
  HEAVEN_SICKNESS: "天国病",
  FOG: "霧",
  FLASH: "閃光",
  DREAM: "夢",
  DARK_CLOUD: "暗雲"
};

export const ELEMENT_MARKS: Readonly<Record<Element, string>> = {
  PHYSICAL: "無",
  FIRE: "火",
  WATER: "水",
  WOOD: "木",
  EARTH: "土",
  LIGHT: "光",
  DARK: "闇"
};

/** What a custom card costs: a price, or MP every time for a miracle. */
export function customCardCost(card: CustomCard): string {
  return card.category === "MIRACLE" ? `MP${card.mpCost}` : `¥${card.price}`;
}

/** One line with everything a player needs to judge a custom card. */
export function customCardSummary(card: CustomCard): string {
  return [
    // An element that could not be another one is not worth mentioning.
    ...(customCardElements(customCardKind(card)).length === 1
      ? []
      : [`${ELEMENT_MARKS[card.element]}属性`]),
    customCardText(card).effect,
    customCardCost(card)
  ].join("・");
}

const ART_COLORS: Readonly<Record<Element, string>> = {
  PHYSICAL: "#7f8f99",
  FIRE: "#d2584a",
  WATER: "#4480d0",
  WOOD: "#439a5c",
  EARTH: "#a57d38",
  LIGHT: "#cfa51f",
  DARK: "#66458f"
};

const ART_SHAPES: Readonly<Record<CustomCard["category"], string>> = {
  WEAPON: "M54 13 62 25V58H74V66H59V84H49V66H34V58H46V25Z",
  ARMOR: "M52 23 80 31V52C80 68 66 80 52 87 38 80 24 68 24 52V31Z",
  GOODS: "M44 24H60V41L77 74Q81 86 69 86H35Q23 86 27 74L44 41Z",
  MIRACLE:
    "M52 18 60 43 85 52 60 61 52 86 44 61 19 52 44 43Z"
};

/**
 * The picture shared by all custom cards of a category and element. It is
 * drawn inline, so a custom ID never becomes an image request, and it says
 * 自作 so that nobody takes the card for a standard one.
 *
 * The card's own picture lies over the common one, below the marks. While it
 * is unknown the reference points to nothing and the common picture shows.
 */
export function renderCustomCardArt(
  { category, element, imageId }: Pick<
    CustomCard,
    "category" | "element" | "imageId"
  >,
  className: string
): string {
  let ownPicture = "";
  if (isCustomImageId(imageId)) {
    void findCustomImage(imageId);
    ownPicture = `<use href="#${customImageElementId(imageId)}"
    />`;
  }
  return `<svg class="${className}" viewBox="0 0 100 100" aria-hidden="true"
    data-custom-art="${category}-${element}" style="text-shadow: none"
    font-family="Meiryo, 'Yu Gothic', 'Noto Sans JP', sans-serif"
    font-weight="700" text-anchor="middle"
  ><rect width="100" height="100" fill="${ART_COLORS[element]}"
    /><rect x="4" y="4" width="92" height="92" rx="5" fill="none"
      stroke="#eeffee" stroke-width="2" stroke-dasharray="6 4"
    /><path d="${ART_SHAPES[category]}" fill="#eeffee"
      stroke="#2e4858" stroke-width="3" stroke-linejoin="round"
    />${ownPicture}<path d="M0 0H46V23H0Z" fill="#ffffaa"
    /><text x="23" y="18" font-size="19" fill="#4f4f4f">自作</text>${
      element === "PHYSICAL"
        ? ""
        : `<circle cx="83" cy="83" r="14" fill="#ffffff"
    /><text x="83" y="90" font-size="19" fill="${ART_COLORS[element]}">${
      ELEMENT_MARKS[element]
    }</text>`
    }</svg>`;
}
