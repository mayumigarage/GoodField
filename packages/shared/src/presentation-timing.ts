import type {
  CustomEffectQuestion,
  DomainEvent,
  PresentationClock,
  PresentationClockBatch
} from "./model.ts";

/*
 * How long the battle screen shows each event. The client plays with it, and
 * the server estimates with it when the screens are ready for an input, so it
 * must stay free of anything that only one of them has.
 */

export type PresentationTimingProfile = {
  profileId: string;
  introHoldMs: number;
  stageGapMs: number;
  attackStageMs: number;
  attackResultMs: number;
  deflectHoldMs: number;
  redirectMoveMs: number;
  hitResultMs: number;
  resolutionHoldMs: number;
  healingHoldMs: number;
  exchangeHoldMs: number;
  saleRevealMs: number;
  saleRouteMs: number;
  tradeOfferHoldMs: number;
  tradeSwapMs: number;
  tradeSettleMs: number;
  exitHoldMs: number;
  localSelectionDelayMs: number;
};

export const DANGEROUS_PESTLE_HOLD_MS = 2_000;
// Measured on the original recording (2026-11-04): the orange 夢 card stays
// ~1.7 s; 夢見る帽子 flashes ~1 s before 「神器一新」 holds ~1.9 s.
export const DREAM_NOTICE_HOLD_MS = 1_700;
export const HAND_REDRAW_LEAD_MS = 1_000;
export const HAND_REDRAW_HOLD_MS = 1_900;
// The original 御乱心 badge stays up for ~1.5 s before the first confused act.
export const CONFUSION_NOTICE_HOLD_MS = 1_500;

/** How long the text of a custom effect that begins stays up. */
export const CUSTOM_EFFECT_NOTICE_MS = 1_250;
/** From this many players on, asking one after another plays faster. */
const QUICK_QUESTION_TOTAL = 4;
/** The clock ticks four times a second, so nothing can be shorter. */
const SHORTEST_STEP_MS = 250;
/** What the custom effects of one batch may take before they speed up. */
export const CUSTOM_EFFECT_BATCH_MS = 10_000;

export const OFFICIAL_WEB_2026_07_25: PresentationTimingProfile = {
  profileId: "OFFICIAL_WEB_2026_07_25",
  introHoldMs: 6_000,
  stageGapMs: 500,
  attackStageMs: 500,
  attackResultMs: 1_000,
  deflectHoldMs: 1_000,
  redirectMoveMs: 1_000,
  hitResultMs: 1_000,
  resolutionHoldMs: 1_000,
  healingHoldMs: 1_000,
  exchangeHoldMs: 1_000,
  saleRevealMs: 400,
  saleRouteMs: 600,
  tradeOfferHoldMs: 1_500,
  tradeSwapMs: 1_600,
  tradeSettleMs: 150,
  exitHoldMs: 1_500,
  localSelectionDelayMs: 0
};

export const OFFICIAL_WEB_2026_07_26: PresentationTimingProfile = {
  profileId: "OFFICIAL_WEB_2026_07_26",
  introHoldMs: 6_000,
  stageGapMs: 500,
  attackStageMs: 500,
  attackResultMs: 1_000,
  deflectHoldMs: 1_000,
  redirectMoveMs: 1_000,
  hitResultMs: 750,
  resolutionHoldMs: 500,
  healingHoldMs: 1_000,
  exchangeHoldMs: 1_500,
  saleRevealMs: 400,
  saleRouteMs: 600,
  tradeOfferHoldMs: 1_500,
  tradeSwapMs: 1_600,
  tradeSettleMs: 150,
  exitHoldMs: 500,
  localSelectionDelayMs: 0
};

export type PresentationStageKind =
  | "INTRO"
  | "GF_UPDATE"
  | "ACTION"
  | "TARGET"
  | "HIT_RESULT"
  | "REACTION_REQUEST"
  | "REACTION"
  | "DAMAGE_RESULT"
  | "HP_UPDATE"
  | "EXCHANGE"
  | "REVIVAL"
  | "ASCENSION"
  | "GRANT"
  | "DEMON"
  | "DEMON_EFFECT"
  | "GUARDIAN"
  | "CALAMITY"
  | "AUTOMATIC_EFFECT"
  | "CUSTOM_EFFECT"
  | "TRADE"
  | "RESULT"
  | "SYSTEM";

export type TradePresentationStage =
  | "OFFER"
  | "CLEAR"
  | "STAMP"
  | "PRICE"
  | "SWAP"
  | "SETTLE";

const BUY_TRADE_STAGES: readonly TradePresentationStage[] = [
  "OFFER",
  "CLEAR",
  "STAMP",
  "SWAP",
  "SETTLE"
];
// Every other ¥ transfer (sale, bounced sale, guardian theft) shows the coin
// at the payer first, then moves it to the recipient.
const COIN_TRADE_STAGES: readonly TradePresentationStage[] = [
  "PRICE",
  "SWAP",
  "SETTLE"
];

export function tradePresentationStage(
  step: Pick<PresentationStep, "stageIndex" | "stageCount">
): TradePresentationStage {
  const stages =
    step.stageCount === BUY_TRADE_STAGES.length
      ? BUY_TRADE_STAGES
      : COIN_TRADE_STAGES;
  return stages[step.stageIndex] ?? "SETTLE";
}

function tradeStageDuration(
  stage: TradePresentationStage,
  profile: PresentationTimingProfile
): number {
  return stage === "OFFER"
    ? profile.tradeOfferHoldMs
    : stage === "SWAP"
      ? profile.tradeSwapMs
      : stage === "SETTLE"
        ? profile.tradeSettleMs
        : profile.stageGapMs;
}

function isPhenomenonMoneyChange(event: DomainEvent | undefined): boolean {
  return (
    event?.type === "RESOURCE_CHANGED" &&
    event.resource === "MONEY" &&
    event.reason === "PHENOMENON"
  );
}

export type PresentationStep = {
  stepId: string;
  eventSeq: number;
  event: DomainEvent;
  kind: PresentationStageKind;
  stageIndex: number;
  stageCount: number;
  durationMs: number;
  /** Changes of one custom effect that are shown together as a list. */
  outcomes?: readonly DomainEvent[];
};

type StepDefinition = {
  kind: PresentationStageKind;
  durationMs: number;
};

/** The question of an ATTACK_CREATED that asks about a custom effect. */
function customEffectQuestionOf(
  event: DomainEvent | null
): CustomEffectQuestion | null {
  return event?.type === "ATTACK_CREATED" &&
    event.deferredTargetedCardEffect?.kind === "CUSTOM_EFFECT"
    ? event.deferredTargetedCardEffect
    : null;
}

/** An effect of a custom card begins, or somebody is asked to answer one. */
export function startsCustomEffect(event: DomainEvent): boolean {
  return (
    event.type === "CUSTOM_EFFECT_TRIGGERED" ||
    customEffectQuestionOf(event) !== null
  );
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

/** Whether the effects before the event are over; ask for starts first. */
export function endsCustomEffect(event: DomainEvent): boolean {
  return (
    EFFECT_BOUNDARY_TYPES.has(event.type) ||
    // The cards that replace the used ones come after every effect.
    (event.type === "GRANT_REQUESTED" &&
      event.obligation.reason !== "CARD_EFFECT")
  );
}

/** Tells a defense card that harms its own user from a result of an effect. */
export type DefensePenaltyTest = (
  event: DomainEvent,
  priorEvents: readonly DomainEvent[]
) => boolean;

/** A change that an effect made, provided that one is being applied. */
export function isCustomEffectOutcome(
  event: DomainEvent,
  priorEvents: readonly DomainEvent[],
  isDefensePenalty: DefensePenaltyTest
): boolean {
  switch (event.type) {
    case "RESOURCE_CHANGED":
    case "ARTIFACT_REMOVED":
      return event.reason === "CARD_EFFECT";
    // A traded card changes hands in public, a stolen one does not.
    case "CARD_TRANSFERRED":
      return event.visibility.scope === "PLAYERS";
    case "CALAMITY_APPLIED":
      return !isDefensePenalty(event, priorEvents);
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

function isBuyTrade(
  event: Extract<DomainEvent, { type: "TRADE_PAYMENT_COLLECTED" }>,
  priorEvents: readonly DomainEvent[]
): boolean {
  const declared = [...priorEvents]
    .reverse()
    .find(
      (candidate) =>
        candidate.eventSeq < event.eventSeq &&
        candidate.type === "ACTION_DECLARED"
    );
  return (
    declared?.type === "ACTION_DECLARED" &&
    declared.actionType === "DECLARE_BUY"
  );
}

// Multi-card stacks reveal one card per stage, so each card joins the stack
// on its own beat instead of the whole stack appearing at once.
function stagedCardReveal(
  cardCount: number,
  durationMs: number,
  kind: "ACTION" | "REACTION" = "ACTION"
): StepDefinition[] {
  return Array.from({ length: Math.max(1, cardCount) }, () => ({
    kind,
    durationMs
  }));
}

function isQuickQuestion(event: DomainEvent | null): boolean {
  return (customEffectQuestionOf(event)?.total ?? 0) >= QUICK_QUESTION_TOTAL;
}

function questionAnsweredBy(
  { reactionId }: Extract<DomainEvent, { type: "REACTION_DECLARED" }>,
  priorEvents: readonly DomainEvent[]
): DomainEvent | null {
  return (
    priorEvents.findLast(
      (event) =>
        event.type === "ATTACK_CREATED" &&
        reactionId.startsWith(`${event.attack.attackId}:`)
    ) ?? null
  );
}

function definitionsForEvent(
  event: DomainEvent,
  profile: PresentationTimingProfile,
  priorEvents: readonly DomainEvent[]
): StepDefinition[] {
  switch (event.type) {
    case "MATCH_STARTED":
      return [{ kind: "INTRO", durationMs: profile.introHoldMs }];
    case "GF_COUNT_CHANGED":
      return [{ kind: "GF_UPDATE", durationMs: profile.stageGapMs }];
    case "ACTION_DECLARED":
      if (event.actionType === "SELL_CARD") {
        return [
          { kind: "ACTION", durationMs: profile.saleRevealMs },
          { kind: "ACTION", durationMs: profile.saleRouteMs }
        ];
      }
      if (event.actionType === "DISCARD" || event.actionType === "SACRIFICE") {
        // The discard card appears first, then each removed card joins the
        // stack one stage at a time.
        return stagedCardReveal(
          (event.actionCardDefinitionIds?.length ?? 0) + 1,
          profile.stageGapMs
        );
      }
      if (event.actionType === "DECLARE_ACTION") {
        const stages = stagedCardReveal(
          event.actionCardDefinitionIds?.length ?? 0,
          profile.attackStageMs
        );
        if (event.actionCardDefinitionIds?.includes("dangerous-pestle")) {
          // A heavy blow: keep the pestle on screen before the attack moves on.
          const last = stages[stages.length - 1];
          if (last) {
            last.durationMs = Math.max(
              last.durationMs,
              DANGEROUS_PESTLE_HOLD_MS
            );
          }
        }
        return stages;
      }
      return [{ kind: "ACTION", durationMs: profile.stageGapMs }];
    case "CUSTOM_EFFECT_TRIGGERED":
      return [{ kind: "CUSTOM_EFFECT", durationMs: CUSTOM_EFFECT_NOTICE_MS }];
    case "ATTACK_CREATED":
      return [
        {
          kind: "TARGET",
          durationMs: isQuickQuestion(event)
            ? SHORTEST_STEP_MS
            : profile.attackStageMs
        }
      ];
    case "ATTACK_REDIRECTED":
      // The defender's card stays up under the "deflected" notice, then the
      // attack card slides to the new actor's side.
      return [
        { kind: "REACTION", durationMs: profile.deflectHoldMs },
        { kind: "TARGET", durationMs: profile.redirectMoveMs }
      ];
    case "HIT_ROLLED":
      return event.hitRate < 100
        ? [{ kind: "HIT_RESULT", durationMs: profile.hitResultMs }]
        : [];
    case "REACTION_REQUESTED":
      return [];
    case "REACTION_DECLARED":
      return stagedCardReveal(
        (event.defenseCardDefinitionIds?.length ?? 0) +
          (event.defenseLearnedMiracleDefinitionIds?.length ?? 0),
        isQuickQuestion(questionAnsweredBy(event, priorEvents))
          ? SHORTEST_STEP_MS
          : profile.attackStageMs,
        "REACTION"
      );
    case "ATTACK_STOPPED":
      // A wall-style block: show the "stopped" notice like a damage result.
      return [
        {
          kind: "DAMAGE_RESULT",
          durationMs: profile.attackResultMs
        }
      ];
    case "DAMAGE_APPLIED":
      return [
        {
          kind: "DAMAGE_RESULT",
          durationMs: profile.attackResultMs
        }
      ];
    case "RESOURCE_CHANGED":
      if (
        event.resource === "MONEY" &&
        event.reason === "GUARDIAN" &&
        event.delta < 0
      ) {
        return COIN_TRADE_STAGES.map((stage) => ({
          kind: "TRADE",
          durationMs: tradeStageDuration(stage, profile)
        }));
      }
      if (isPhenomenonMoneyChange(event)) {
        // Everybody's money is collected at once: one notice for the whole
        // collection, then every balance changes together.
        const previous = priorEvents.find(
          ({ eventSeq }) => eventSeq === event.eventSeq - 1
        );
        return [
          {
            kind: "AUTOMATIC_EFFECT",
            durationMs: isPhenomenonMoneyChange(previous)
              ? 0
              : profile.resolutionHoldMs
          }
        ];
      }
      if (
        (event.resource === "HP" || event.resource === "MP") &&
        event.delta !== 0 &&
        !(
          event.delta < 0 &&
          (event.reason === "DEMON" || event.reason === "GUARDIAN")
        )
      ) {
        return [
          {
            kind: "HP_UPDATE",
            durationMs: profile.healingHoldMs
          }
        ];
      }
      if (event.reason === "DEMON") {
        return [
          {
            kind: "DEMON_EFFECT",
            durationMs: profile.resolutionHoldMs
          }
        ];
      }
      if (event.reason === "GUARDIAN") {
        return [{ kind: "GUARDIAN", durationMs: profile.stageGapMs }];
      }
      if (event.reason === "CALAMITY") {
        return [{ kind: "CALAMITY", durationMs: profile.stageGapMs }];
      }
      return [
        {
          kind: "HP_UPDATE",
          durationMs: profile.stageGapMs
        }
      ];
    case "RESOURCES_EXCHANGED":
      return [
        { kind: "EXCHANGE", durationMs: profile.stageGapMs },
        { kind: "EXCHANGE", durationMs: profile.stageGapMs },
        { kind: "EXCHANGE", durationMs: profile.exchangeHoldMs }
      ];
    case "TRADE_PAYMENT_COLLECTED": {
      const stages = isBuyTrade(event, priorEvents)
        ? BUY_TRADE_STAGES
        : COIN_TRADE_STAGES;
      return stages.map((stage) => ({
        kind: "TRADE",
        durationMs: tradeStageDuration(stage, profile)
      }));
    }
    case "REVIVAL_RESOLVED":
      return [
        {
          kind: "REVIVAL",
          durationMs: profile.resolutionHoldMs
        }
      ];
    case "ASCENSION_BOW_TRIGGERED":
      // The dying player's 昇天弓 appears, then its 75% roll is shown.
      return [
        { kind: "ASCENSION", durationMs: profile.attackStageMs },
        { kind: "ASCENSION", durationMs: profile.hitResultMs }
      ];
    case "PLAYER_ASCENDED":
      return [
        {
          kind: "ASCENSION",
          durationMs:
            event.reason === "SURRENDER"
              ? profile.exitHoldMs
              : profile.resolutionHoldMs
        }
      ];
    case "GRANT_REQUESTED":
    case "CARD_GRANTED":
    case "CARD_TRANSFERRED":
      return [];
    case "GRANT_CANCELLED":
    case "HAND_LIMIT_DISCARD":
      return [{ kind: "GRANT", durationMs: profile.stageGapMs }];
    case "DEMON_APPEARED":
      return [{ kind: "DEMON", durationMs: profile.resolutionHoldMs }];
    case "DEMON_OBJECT_REMOVED":
    case "DEMON_THEFT_RESOLVED":
      return [{ kind: "DEMON_EFFECT", durationMs: profile.stageGapMs }];
    case "GUARDIAN_ASSIGNED":
      return [
        {
          kind: "GUARDIAN",
          durationMs: profile.resolutionHoldMs + profile.stageGapMs
        }
      ];
    case "GUARDIAN_CHECKED":
      return event.acted
        ? [{ kind: "GUARDIAN", durationMs: profile.stageGapMs }]
        : [];
    case "GUARDIAN_DEPARTED":
    case "POST_TURN_AUTOMATIC_EFFECTS_STARTED":
    case "GUARDIAN_ACTION_SELECTED":
      return [{ kind: "GUARDIAN", durationMs: profile.stageGapMs }];
    case "CALAMITY_APPLIED":
      return [
        {
          kind: "CALAMITY",
          durationMs:
            event.calamity === "DREAM"
              ? DREAM_NOTICE_HOLD_MS
              : profile.attackStageMs
        }
      ];
    case "CALAMITY_WORSENED":
      return [{ kind: "CALAMITY", durationMs: profile.attackStageMs }];
    case "HAND_REDRAWN":
      // Stage 0 flashes the defense card, stage 1 shows 「神器一新」.
      return [
        { kind: "CALAMITY", durationMs: HAND_REDRAW_LEAD_MS },
        { kind: "CALAMITY", durationMs: HAND_REDRAW_HOLD_MS }
      ];
    case "CALAMITIES_REMOVED":
    case "CALAMITY_WORSEN_CHECKED":
      return [{ kind: "CALAMITY", durationMs: profile.stageGapMs }];
    case "CONFUSION_ACTIONS_STARTED":
      return [
        { kind: "AUTOMATIC_EFFECT", durationMs: CONFUSION_NOTICE_HOLD_MS }
      ];
    case "POST_TURN_AUTOMATIC_EFFECTS_COMPLETED":
    case "PHENOMENON_SELECTED":
    case "CONFUSION_ACTION_SELECTED":
    case "CONFUSION_ACTION_COMPLETED":
    case "CONFUSION_ACTIONS_COMPLETED":
      return [
        { kind: "AUTOMATIC_EFFECT", durationMs: profile.stageGapMs }
      ];
    case "TRADE_OFFERED":
      return [{ kind: "TRADE", durationMs: profile.stageGapMs }];
    case "TRADE_RESOLVED":
      // 「買わない」「貧乏」 stay up long enough for every viewer to read.
      return [
        {
          kind: "TRADE",
          durationMs:
            event.resolution === "ACCEPTED"
              ? profile.stageGapMs
              : profile.tradeOfferHoldMs
        }
      ];
    case "MATCH_ENDED":
      return [
        {
          kind: "RESULT",
          durationMs: profile.resolutionHoldMs
        }
      ];
    default:
      return [{ kind: "SYSTEM", durationMs: 0 }];
  }
}

export function presentationStepsForEvent(
  event: DomainEvent,
  profile: PresentationTimingProfile = OFFICIAL_WEB_2026_07_26,
  priorEvents: readonly DomainEvent[] = []
): PresentationStep[] {
  const definitions = definitionsForEvent(event, profile, priorEvents);
  return definitions.map(({ kind, durationMs }, stageIndex) => ({
    stepId: `${event.eventSeq}:${stageIndex}:${kind}`,
    eventSeq: event.eventSeq,
    event,
    kind,
    stageIndex,
    stageCount: definitions.length,
    durationMs
  }));
}

/** Changes without a picture of their own always need the list. */
const UNPICTURED_OUTCOMES: ReadonlySet<DomainEvent["type"]> = new Set([
  "ARTIFACT_REMOVED",
  "LEARNED_MIRACLE_REMOVED",
  "CARD_TRANSFERRED",
  "LASTING_EFFECTS_CHANGED"
]);

function outcomeListStep(
  outcomes: readonly [DomainEvent, ...DomainEvent[]],
  quick: boolean
): PresentationStep {
  const [event] = outcomes;
  return {
    stepId: `${event.eventSeq}:0:CUSTOM_EFFECT`,
    eventSeq: event.eventSeq,
    event,
    kind: "CUSTOM_EFFECT",
    stageIndex: 0,
    stageCount: 1,
    durationMs: Math.min(quick ? 750 : 2_000, 750 + outcomes.length * 250),
    outcomes
  };
}

/**
 * The steps of new events at normal speed, and which of them belong to custom
 * effects. Several changes in a row of one effect become one list.
 */
function groupedSteps(
  newEvents: readonly DomainEvent[],
  recentEvents: readonly DomainEvent[],
  profile: PresentationTimingProfile,
  isDefensePenalty: DefensePenaltyTest
): { steps: PresentationStep[]; effectSteps: Set<PresentationStep> } {
  const steps: PresentationStep[] = [];
  const effectSteps = new Set<PresentationStep>();
  const priorEvents = recentEvents.slice(
    0,
    recentEvents.length - newEvents.length
  );
  const lastSwitch = priorEvents.findLast(
    (event) => startsCustomEffect(event) || endsCustomEffect(event)
  );
  let applying = lastSwitch !== undefined && startsCustomEffect(lastSwitch);
  let quick = isQuickQuestion(priorEvents.findLast(startsCustomEffect) ?? null);
  let outcomes: DomainEvent[] = [];
  let outcomeSteps: PresentationStep[] = [];
  const push = (added: readonly PresentationStep[]): void => {
    for (const step of added) {
      steps.push(step);
      if (applying) effectSteps.add(step);
    }
  };
  const flush = (): void => {
    const [first, ...others] = outcomes;
    if (
      first &&
      (others.length > 0 || UNPICTURED_OUTCOMES.has(first.type))
    ) {
      push([outcomeListStep([first, ...others], quick)]);
      // The other changes count as played together with the first one.
      push(others.map((event) => ({
        stepId: `${event.eventSeq}:0:SYSTEM`,
        eventSeq: event.eventSeq,
        event,
        kind: "SYSTEM",
        stageIndex: 0,
        stageCount: 1,
        durationMs: 0
      })));
    } else {
      push(outcomeSteps);
    }
    outcomes = [];
    outcomeSteps = [];
  };
  for (const event of newEvents) {
    const eventSteps = presentationStepsForEvent(event, profile, recentEvents);
    if (startsCustomEffect(event)) {
      flush();
      applying = true;
      quick = isQuickQuestion(event);
      push(eventSteps);
    } else if (endsCustomEffect(event)) {
      flush();
      applying = false;
      push(eventSteps);
    } else if (
      applying &&
      isCustomEffectOutcome(event, recentEvents, isDefensePenalty)
    ) {
      outcomes.push(event);
      outcomeSteps.push(...eventSteps);
    } else {
      if (eventSteps.some(({ durationMs }) => durationMs > 0)) flush();
      push(eventSteps);
    }
  }
  flush();
  return { steps, effectSteps };
}

/** How long a step lasts among custom effects that take this long in total. */
function hurriedMs(durationMs: number, effectMs: number): number {
  if (effectMs <= CUSTOM_EFFECT_BATCH_MS || durationMs <= SHORTEST_STEP_MS) {
    return durationMs;
  }
  return Math.max(
    SHORTEST_STEP_MS,
    Math.floor(
      (durationMs * CUSTOM_EFFECT_BATCH_MS) / effectMs / SHORTEST_STEP_MS
    ) * SHORTEST_STEP_MS
  );
}

/**
 * The steps of new events. One custom effect can change dozens of things, so a
 * batch with very many effects plays faster: the buttons stay locked until
 * everything has been shown.
 */
export function presentationStepsForBatch(
  newEvents: readonly DomainEvent[],
  recentEvents: readonly DomainEvent[],
  profile: PresentationTimingProfile,
  isDefensePenalty: DefensePenaltyTest
): PresentationStep[] {
  const { steps, effectSteps } = groupedSteps(
    newEvents,
    recentEvents,
    profile,
    isDefensePenalty
  );
  const effectMs = [...effectSteps].reduce(
    (total, { durationMs }) => total + durationMs,
    0
  );
  return steps.map((step) => {
    if (!effectSteps.has(step)) return step;
    const durationMs = hurriedMs(step.durationMs, effectMs);
    return durationMs === step.durationMs ? step : { ...step, durationMs };
  });
}

/**
 * What one beat of the screen's clock really takes: its timer of 250 ms, and a
 * little for drawing. A step ends with the first beat after its duration.
 */
const SCREEN_BEAT_MS = 260;

function shownMs(durationMs: number): number {
  return Math.ceil(durationMs / SHORTEST_STEP_MS) * SCREEN_BEAT_MS;
}

function batchMs({ plainMs, effectSteps }: PresentationClockBatch): number {
  const counts = Object.entries(effectSteps).map(
    ([durationMs, count]) => [Number(durationMs), count] as const
  );
  const effectMs = counts.reduce(
    (total, [durationMs, count]) => total + durationMs * count,
    0
  );
  return counts.reduce(
    (total, [durationMs, count]) =>
      total + shownMs(hurriedMs(durationMs, effectMs)) * count,
    plainMs
  );
}

// The server need not know the cards: a penalty shown apart takes longer.
const mayBeDefensePenalty: DefensePenaltyTest = (event, priorEvents) =>
  event.type === "CALAMITY_APPLIED" &&
  priorEvents.some(
    (prior) =>
      prior.type === "REACTION_DECLARED" &&
      prior.playerId === event.playerId &&
      (prior.defenseCardDefinitionIds?.length ?? 0) > 0
  );

/**
 * When every screen has shown the events of one more command. The screens play
 * one batch after another. A human command is a batch of its own, and all CPU
 * commands of one moment arrive as one, which matters for custom effects.
 */
export function advancePresentationEstimate(
  clock: PresentationClock | undefined,
  input: {
    events: readonly DomainEvent[];
    /** Earlier events that the length of the new ones depends on. */
    leadEvents: readonly DomainEvent[];
    occurredAt: string;
    byCpu: boolean;
  }
): PresentationClock {
  const { events, leadEvents, occurredAt, byCpu } = input;
  if (clock && byCpu && clock.openedAt === occurredAt) return clock;
  const occurredAtMs = Date.parse(occurredAt);
  const earlierEndMs = Date.parse(clock?.endsAt ?? "");
  const batch: PresentationClockBatch =
    byCpu && clock?.batch?.occurredAt === occurredAt
      ? { ...clock.batch, effectSteps: { ...clock.batch.effectSteps } }
      : {
          occurredAt,
          startsAt: new Date(
            Number.isFinite(earlierEndMs)
              ? Math.max(earlierEndMs, occurredAtMs)
              : occurredAtMs
          ).toISOString(),
          plainMs: 0,
          effectSteps: {}
        };
  const { steps, effectSteps } = groupedSteps(
    events,
    [...leadEvents, ...events],
    OFFICIAL_WEB_2026_07_26,
    mayBeDefensePenalty
  );
  for (const step of steps) {
    const { durationMs } = step;
    if (durationMs === 0) continue;
    if (effectSteps.has(step)) {
      batch.effectSteps[durationMs] = (batch.effectSteps[durationMs] ?? 0) + 1;
    } else {
      batch.plainMs += shownMs(durationMs);
    }
  }
  return {
    endsAt: new Date(Date.parse(batch.startsAt) + batchMs(batch)).toISOString(),
    ...(byCpu ? { batch } : {})
  };
}
