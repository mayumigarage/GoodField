import { customCardText } from "../../shared/src/custom-card.ts";
import type { CustomCard } from "../../shared/src/custom-card.ts";
import { customEffectText } from "../../shared/src/custom-effect.ts";
import type {
  CustomEffectQuestion,
  DomainEvent
} from "../../shared/src/model.ts";
import type { LastingEffect } from "../../shared/src/lasting-effect.ts";
import type { GameViewState } from "../../shared/src/protocol.ts";
import { CALAMITY_LABELS, cardText, findCustomCard } from "./card-view.ts";
import { isDefensePenalty } from "./sound-effects.ts";

/**
 * What the battle screen says about the effects of custom cards
 * (docs/CARD_SCHEMA.md 9.4 to 9.6). The results of an effect are ordinary
 * events, so they are matched here with the effect that caused them.
 */

/** The card, and which of its effects, that events belong to. */
export type CustomEffectSource = {
  ownerId: string;
  cardDefinitionId: string;
  /** null for the basic recovery of a goods card. */
  effectIndex: number | null;
};

/** The question of an ATTACK_CREATED that asks about a custom effect. */
export function customEffectQuestionOf(
  event: DomainEvent | null | undefined
): CustomEffectQuestion | null {
  return event?.type === "ATTACK_CREATED" &&
    event.deferredTargetedCardEffect?.kind === "CUSTOM_EFFECT"
    ? event.deferredTargetedCardEffect
    : null;
}

/** The effect that the event begins or asks about. */
export function customEffectSourceOf(
  event: DomainEvent
): CustomEffectSource | null {
  if (event.type === "CUSTOM_EFFECT_TRIGGERED") {
    return {
      ownerId: event.playerId,
      cardDefinitionId: event.cardDefinitionId,
      effectIndex: event.effectIndex
    };
  }
  const question = customEffectQuestionOf(event);
  return question && {
    ownerId: question.ownerId,
    cardDefinitionId: question.cardDefinitionId,
    effectIndex: question.effectIndex
  };
}

/** Whatever happens after one of these no longer comes from the effect. */
const EFFECT_BOUNDARY_TYPES: ReadonlySet<DomainEvent["type"]> = new Set([
  "TURN_OPENED",
  "ACTION_DECLARED",
  "ATTACK_CREATED",
  "HIT_ROLLED",
  "DAMAGE_APPLIED",
  "TRADE_OFFERED",
  "TRADE_PAYMENT_COLLECTED",
  "POST_TURN_AUTOMATIC_EFFECTS_STARTED",
  "GUARDIAN_CHECKED",
  "GUARDIAN_ACTION_SELECTED",
  "PHENOMENON_SELECTED",
  "CONFUSION_ACTIONS_STARTED",
  "CONFUSION_ACTION_SELECTED",
  "CONFUSION_ACTION_COMPLETED",
  "MATCH_ENDED"
]);

/** Whether the effects before the event are over; ask for sources first. */
export function endsCustomEffect(event: DomainEvent): boolean {
  return (
    EFFECT_BOUNDARY_TYPES.has(event.type) ||
    // The cards that replace the used ones come after every effect.
    (event.type === "GRANT_REQUESTED" &&
      event.obligation.reason !== "CARD_EFFECT")
  );
}

/** The effect that is still being applied after these events. */
export function latestCustomEffect(
  events: readonly DomainEvent[]
): CustomEffectSource | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    const source = customEffectSourceOf(event);
    if (source) return source;
    if (endsCustomEffect(event)) return null;
  }
  return null;
}

/** A change that an effect made, provided that one is being applied. */
export function isCustomEffectOutcome(
  event: DomainEvent,
  priorEvents: readonly DomainEvent[],
  customCards?: readonly CustomCard[]
): boolean {
  switch (event.type) {
    case "RESOURCE_CHANGED":
    case "ARTIFACT_REMOVED":
      return event.reason === "CARD_EFFECT";
    // A traded card changes hands in public, a stolen one does not.
    case "CARD_TRANSFERRED":
      return event.visibility.scope === "PLAYERS";
    case "CALAMITY_APPLIED":
      return !isDefensePenalty(event, priorEvents, customCards);
    case "CALAMITIES_REMOVED":
    case "LEARNED_MIRACLE_REMOVED":
    case "GUARDIAN_ASSIGNED":
    case "GUARDIAN_DEPARTED":
    case "HAND_LIMIT_DISCARD":
      return true;
    case "LASTING_EFFECTS_CHANGED":
      return event.reason !== "TURN";
    default:
      return false;
  }
}

/** Whom the change happened to. */
export function outcomePlayerId(event: DomainEvent): string | null {
  if (event.type === "CARD_TRANSFERRED") return event.fromPlayerId;
  return "playerId" in event && typeof event.playerId === "string"
    ? event.playerId
    : null;
}

/** What a sentence about an outcome needs to know of a match. */
export type OutcomeNames = {
  players: ReadonlyArray<
    Pick<GameViewState["players"][number], "playerId" | "displayName">
  >;
  customCards?: readonly CustomCard[] | undefined;
};

function outcomeText(event: DomainEvent, view: OutcomeNames): string {
  const cardName = (cardDefinitionId: string): string =>
    `「${cardText(cardDefinitionId, view.customCards).name}」`;
  const playerName = (playerId: string): string =>
    view.players.find((player) => player.playerId === playerId)?.displayName ??
    playerId;
  switch (event.type) {
    case "RESOURCE_CHANGED":
      return `${event.resource === "MONEY" ? "¥" : event.resource}${event.delta > 0 ? "+" : ""}${event.delta}`;
    case "CALAMITY_APPLIED":
      return CALAMITY_LABELS[event.calamity];
    case "CALAMITIES_REMOVED":
      return `${event.calamities.map((calamity) => CALAMITY_LABELS[calamity]).join(" ")}が治った`;
    case "ARTIFACT_REMOVED":
      return `${cardName(event.cardDefinitionId)}を失った`;
    case "LEARNED_MIRACLE_REMOVED":
      return `${cardName(event.cardDefinitionId)}を忘れた`;
    case "CARD_TRANSFERRED":
      return `${cardName(event.card.cardDefinitionId)}が${playerName(event.toPlayerId)}へ`;
    case "GUARDIAN_ASSIGNED":
      return `${event.guardian.guardianName}が宿った`;
    case "GUARDIAN_DEPARTED":
      return "守護神が去った";
    case "HAND_LIMIT_DISCARD":
      return "手札が満杯で1枚破棄";
    case "LASTING_EFFECTS_CHANGED":
      return event.added
        ? `続く効果 ${lastingEffectText(event.added)}`
        : "続く効果が消えた";
    default:
      return "";
  }
}

/** A lasting effect in a few characters, such as HP+5（あと3回）. */
export function lastingEffectText(effect: LastingEffect): string {
  return `${effect.resource === "MONEY" ? "¥" : effect.resource}${effect.direction === "GAIN" ? "+" : "-"}${effect.value}（あと${effect.turns}回）`;
}

/** One line per player with everything that changed at once. */
export function outcomeLines(
  outcomes: readonly DomainEvent[],
  view: OutcomeNames
): { playerId: string; text: string }[] {
  const texts = new Map<string, string[]>();
  for (const event of outcomes) {
    const playerId = outcomePlayerId(event);
    if (playerId === null) continue;
    texts.set(playerId, [
      ...(texts.get(playerId) ?? []),
      outcomeText(event, view)
    ]);
  }
  return [...texts].map(([playerId, parts]) => ({
    playerId,
    text: parts.join("、")
  }));
}

/** What the effect does, or the basic recovery when it has no index. */
export function customEffectDescription(
  { cardDefinitionId, effectIndex }: Pick<
    CustomEffectSource,
    "cardDefinitionId" | "effectIndex"
  >,
  customCards: readonly CustomCard[] | undefined
): string {
  const card = findCustomCard(cardDefinitionId, customCards);
  if (!card) return "";
  if (effectIndex === null) return customCardText({ ...card, effects: [] }).effect;
  const effect = card.effects?.[effectIndex];
  return effect ? customEffectText(effect) : "";
}

/** Nobody has to forgive a recovery. */
export function acceptLabel(
  question: Pick<CustomEffectQuestion, "effectIndex"> | null | undefined
): string {
  return question?.effectIndex === null ? "受け取る" : "許す";
}

export function questionProgress(
  question: Pick<CustomEffectQuestion, "position" | "total">
): string {
  return question.total > 1
    ? `（${question.total}人中${question.position}人目）`
    : "";
}
