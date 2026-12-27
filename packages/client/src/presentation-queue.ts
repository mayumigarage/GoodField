import type { DomainEvent } from "../../shared/src/model.ts";
import type {
  GameViewState,
  RealtimeMatchMessage
} from "../../shared/src/protocol.ts";
import {
  customEffectQuestionOf,
  customEffectSourceOf,
  endsCustomEffect,
  isCustomEffectOutcome,
  latestCustomEffect
} from "./custom-effect-view.ts";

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

export type ActivePresentationStep = {
  step: PresentationStep;
  startedAtMs: number;
  endsAtMs: number;
};

export type PresentationQueueState = {
  profile: PresentationTimingProfile;
  latestSnapshot: GameViewState | null;
  recentEvents: DomainEvent[];
  activeStep: ActivePresentationStep | null;
  pendingSteps: PresentationStep[];
  concealedCardInstanceIds: string[];
  lastQueuedEventSeq: number;
  lastCompletedEventSeq: number;
  /** Chosen by the viewer for the CPU exchanges that are waiting to play. */
  fastForward: boolean;
};

/** How many times faster a fast-forwarded presentation plays. */
export const FAST_FORWARD_RATE = 4;

type StepDefinition = {
  kind: PresentationStageKind;
  durationMs: number;
};

export function createPresentationQueue(
  profile: PresentationTimingProfile = OFFICIAL_WEB_2026_07_26
): PresentationQueueState {
  return {
    profile,
    latestSnapshot: null,
    recentEvents: [],
    activeStep: null,
    pendingSteps: [],
    concealedCardInstanceIds: [],
    lastQueuedEventSeq: 0,
    lastCompletedEventSeq: 0,
    fastForward: false
  };
}

// The events between two of these are one exchange.
const EXCHANGE_BOUNDARIES: ReadonlySet<DomainEvent["type"]> = new Set([
  "TURN_OPENED",
  "ACTION_REQUESTED",
  "ACTION_DECLARED",
  "GF_COUNT_CHANGED",
  "POST_TURN_AUTOMATIC_EFFECTS_STARTED",
  "GUARDIAN_CHECKED",
  "CONFUSION_ACTIONS_STARTED",
  "CONFUSION_ACTION_SELECTED",
  "PHENOMENON_SELECTED",
  "DEMON_APPEARED"
]);

/**
 * "CPU": only CPU seats other than the viewer take part. "NEUTRAL": nobody is
 * named. "CONCERNED": the viewer, a human or the match result is in it.
 */
export type ExchangeAudience = "CPU" | "NEUTRAL" | "CONCERNED";

function namesIn(value: unknown, names: Set<string>): void {
  if (typeof value === "string") {
    names.add(value);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      names.add(key);
      namesIn(entry, names);
    }
  }
}

/** Events that name a player without showing anything about that player. */
function isSilentAboutPlayers(event: DomainEvent): boolean {
  return (
    event.type === "PLAYER_CONNECTION_CHANGED" ||
    (event.type === "GUARDIAN_CHECKED" && !event.acted)
  );
}

/**
 * Who the exchange around an event concerns. It reads only what the viewer was
 * sent, so it cannot give away anything hidden.
 */
export function exchangeAudience(
  state: PresentationQueueState,
  eventSeq: number
): ExchangeAudience {
  const snapshot = state.latestSnapshot;
  const events = state.recentEvents;
  const index = events.findLastIndex((event) => event.eventSeq <= eventSeq);
  if (!snapshot || index < 0) return "CONCERNED";
  let start = index;
  while (start > 0 && !EXCHANGE_BOUNDARIES.has(events[start]!.type)) {
    start -= 1;
  }
  const names = new Set<string>();
  for (let at = start; at < events.length; at += 1) {
    const event = events[at]!;
    if (at > start && EXCHANGE_BOUNDARIES.has(event.type)) break;
    if (event.type === "MATCH_ENDED") return "CONCERNED";
    if (!isSilentAboutPlayers(event)) namesIn(event, names);
  }
  let audience: ExchangeAudience = "NEUTRAL";
  for (const { playerId, controller } of snapshot.players) {
    if (!names.has(playerId)) continue;
    if (playerId === snapshot.self?.playerId || controller !== "CPU") {
      return "CONCERNED";
    }
    audience = "CPU";
  }
  return audience;
}

function playbackRate(state: PresentationQueueState): number {
  return state.fastForward ? FAST_FORWARD_RATE : 1;
}

/** How far the step on screen has come, measured at normal speed. */
export function presentationElapsedMs(
  state: PresentationQueueState,
  nowMs: number
): number {
  if (!state.activeStep) return 0;
  return (
    Math.max(0, nowMs - state.activeStep.startedAtMs) * playbackRate(state)
  );
}

// The step on screen keeps the part it has played and changes only its speed.
function withSpeed(
  state: PresentationQueueState,
  fastForward: boolean,
  nowMs: number
): PresentationQueueState {
  if (state.fastForward === fastForward) return state;
  const next = { ...state, fastForward };
  const active = state.activeStep;
  if (!active) return next;
  const rate = playbackRate(next);
  const elapsedMs = presentationElapsedMs(state, nowMs);
  const remainingMs =
    Math.max(0, active.endsAtMs - nowMs) * playbackRate(state);
  return {
    ...next,
    activeStep: {
      step: active.step,
      startedAtMs: nowMs - elapsedMs / rate,
      endsAtMs: nowMs + Math.ceil(remainingMs / rate)
    }
  };
}

// Normal speed comes back with the queue empty, and before anything that
// concerns the viewer, also when later events show that the step on screen does.
function settleSpeed(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  if (!state.fastForward) return state;
  const active = state.activeStep;
  const keeps = active
    ? exchangeAudience(state, active.step.eventSeq) !== "CONCERNED"
    : state.pendingSteps.length > 0;
  return keeps ? state : withSpeed(state, false, nowMs);
}

/** Whether the fast-forward button belongs to the step on screen. */
export function offersFastForward(state: PresentationQueueState): boolean {
  const step = state.activeStep?.step;
  if (!step || step.durationMs === 0) return false;
  const audience = exchangeAudience(state, step.eventSeq);
  return audience === "CPU" || (state.fastForward && audience === "NEUTRAL");
}

export function toggleFastForward(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  if (state.fastForward) return withSpeed(state, false, nowMs);
  return offersFastForward(state) ? withSpeed(state, true, nowMs) : state;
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
  "CARD_TRANSFERRED"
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
 * The steps of new events. One custom effect can change dozens of things, so
 * several changes in a row become one list, and a batch with very many effects
 * plays faster: the buttons stay locked until everything has been shown.
 */
function presentationStepsForBatch(
  newEvents: readonly DomainEvent[],
  recentEvents: readonly DomainEvent[],
  profile: PresentationTimingProfile,
  customCards: GameViewState["customCards"]
): PresentationStep[] {
  const steps: PresentationStep[] = [];
  const effectSteps = new Set<PresentationStep>();
  const priorEvents = recentEvents.slice(
    0,
    recentEvents.length - newEvents.length
  );
  let applying = latestCustomEffect(priorEvents) !== null;
  let quick = isQuickQuestion(
    priorEvents.findLast((event) => customEffectSourceOf(event) !== null) ??
      null
  );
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
    if (customEffectSourceOf(event)) {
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
      isCustomEffectOutcome(event, recentEvents, customCards)
    ) {
      outcomes.push(event);
      outcomeSteps.push(...eventSteps);
    } else {
      if (eventSteps.some(({ durationMs }) => durationMs > 0)) flush();
      push(eventSteps);
    }
  }
  flush();
  const effectMs = [...effectSteps].reduce(
    (total, { durationMs }) => total + durationMs,
    0
  );
  if (effectMs <= CUSTOM_EFFECT_BATCH_MS) return steps;
  return steps.map((step) =>
    effectSteps.has(step) && step.durationMs > SHORTEST_STEP_MS
      ? {
          ...step,
          durationMs: Math.max(
            SHORTEST_STEP_MS,
            Math.floor(
              (step.durationMs * CUSTOM_EFFECT_BATCH_MS) /
                effectMs /
                SHORTEST_STEP_MS
            ) * SHORTEST_STEP_MS
          )
        }
      : step
  );
}

const RECENT_EVENT_LIMIT = 128;

/** Scenes look back from the step on screen, so nothing unplayed is dropped. */
function trimRecentEvents(
  events: readonly DomainEvent[],
  firstUnplayedSeq: number
): DomainEvent[] {
  const firstUnplayed = events.findIndex(
    ({ eventSeq }) => eventSeq >= firstUnplayedSeq
  );
  const kept = firstUnplayed < 0 ? events.length : firstUnplayed;
  return events.slice(
    Math.max(0, Math.min(kept, events.length) - RECENT_EVENT_LIMIT)
  );
}

function completeActiveStep(
  state: PresentationQueueState
): PresentationQueueState {
  const activeStep = state.activeStep;
  if (!activeStep) return state;
  const completedEventSeq =
    activeStep.step.stageIndex === activeStep.step.stageCount - 1
      ? activeStep.step.eventSeq
      : state.lastCompletedEventSeq;
  return {
    ...state,
    activeStep: null,
    lastCompletedEventSeq: Math.max(
      state.lastCompletedEventSeq,
      completedEventSeq
    )
  };
}

function startNextStep(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  let nextState = state;
  while (!nextState.activeStep && nextState.pendingSteps.length > 0) {
    const step = nextState.pendingSteps[0];
    if (!step) break;
    if (
      nextState.fastForward &&
      step.durationMs > 0 &&
      exchangeAudience(nextState, step.eventSeq) === "CONCERNED"
    ) {
      nextState = { ...nextState, fastForward: false };
    }
    nextState = {
      ...nextState,
      activeStep: {
        step,
        startedAtMs: nowMs,
        endsAtMs: nowMs + Math.ceil(step.durationMs / playbackRate(nextState))
      },
      pendingSteps: nextState.pendingSteps.slice(1)
    };
    if (step.durationMs === 0) {
      nextState = completeActiveStep(nextState);
    }
  }
  return nextState;
}

function revealConcealedCardsWhenSettled(
  state: PresentationQueueState
): PresentationQueueState {
  if (
    state.activeStep ||
    state.pendingSteps.length > 0 ||
    state.concealedCardInstanceIds.length === 0
  ) {
    return state;
  }
  return {
    ...state,
    concealedCardInstanceIds: []
  };
}

export function advancePresentationClock(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  const started = state.activeStep ? state : startNextStep(state, nowMs);
  if (!started.activeStep || nowMs < started.activeStep.endsAtMs) {
    return revealConcealedCardsWhenSettled(settleSpeed(started, nowMs));
  }
  return revealConcealedCardsWhenSettled(
    settleSpeed(startNextStep(completeActiveStep(started), nowMs), nowMs)
  );
}

export function enqueuePresentationEvents(
  state: PresentationQueueState,
  events: readonly DomainEvent[],
  snapshot: GameViewState,
  nowMs: number
): PresentationQueueState {
  const advanced = advancePresentationClock(state, nowMs);
  const newEvents = [...events]
    .sort((left, right) => left.eventSeq - right.eventSeq)
    .filter(({ eventSeq }) => eventSeq > advanced.lastQueuedEventSeq);
  const recentEvents = trimRecentEvents(
    [...advanced.recentEvents, ...newEvents],
    advanced.activeStep?.step.eventSeq ??
      advanced.pendingSteps[0]?.eventSeq ??
      newEvents[0]?.eventSeq ??
      Infinity
  );
  const grantReasons = new Map(
    recentEvents
      .filter(
        (event): event is Extract<DomainEvent, { type: "GRANT_REQUESTED" }> =>
          event.type === "GRANT_REQUESTED"
      )
      .map(({ obligation }) => [obligation.obligationId, obligation.reason])
  );
  const newSteps = presentationStepsForBatch(
    newEvents,
    recentEvents,
    advanced.profile,
    snapshot.customCards
  );
  const pendingSteps = [
    ...advanced.pendingSteps,
    ...newSteps
  ];
  const presentationWillPlay =
    advanced.activeStep !== null || pendingSteps.length > 0;
  const newlyConcealedCardInstanceIds = presentationWillPlay
    ? newEvents
        .filter(
          (
            event
          ): event is Extract<
            DomainEvent,
            { type: "CARD_GRANTED" | "CARD_TRANSFERRED" }
          > =>
            (event.type === "CARD_GRANTED" &&
              event.playerId === snapshot.self?.playerId &&
              grantReasons.get(event.obligationId) !== "INITIAL") ||
            (event.type === "CARD_TRANSFERRED" &&
              event.toPlayerId === snapshot.self?.playerId)
        )
        .map(({ card }) => card.instanceId)
    : [];
  const queued: PresentationQueueState = {
    ...advanced,
    latestSnapshot: snapshot,
    recentEvents,
    pendingSteps,
    concealedCardInstanceIds: [
      ...new Set([
        ...advanced.concealedCardInstanceIds,
        ...newlyConcealedCardInstanceIds
      ])
    ],
    lastQueuedEventSeq:
      newEvents.at(-1)?.eventSeq ?? advanced.lastQueuedEventSeq
  };
  return revealConcealedCardsWhenSettled(
    settleSpeed(startNextStep(queued, nowMs), nowMs)
  );
}

export function replacePresentationFromSnapshot(
  state: PresentationQueueState,
  recentEvents: readonly DomainEvent[],
  snapshot: GameViewState,
  nowMs: number
): PresentationQueueState {
  // A match that already ended (e.g. CPUs settled it while everyone was away)
  // is shown as its result at once, without replaying its events.
  if (snapshot.phase === "MATCH_ENDED") {
    const lastEventSeq = recentEvents.reduce(
      (max, { eventSeq }) => Math.max(max, eventSeq),
      0
    );
    return {
      ...createPresentationQueue(state.profile),
      latestSnapshot: snapshot,
      lastQueuedEventSeq: lastEventSeq,
      lastCompletedEventSeq: lastEventSeq
    };
  }
  return enqueuePresentationEvents(
    createPresentationQueue(state.profile),
    recentEvents,
    snapshot,
    nowMs
  );
}

export function applyRealtimePresentationMessage(
  state: PresentationQueueState,
  message: RealtimeMatchMessage,
  nowMs: number
): PresentationQueueState {
  switch (message.type) {
    case "EVENT_BATCH":
      return enqueuePresentationEvents(
        state,
        message.events,
        message.snapshot,
        nowMs
      );
    case "FULL_SNAPSHOT":
      return replacePresentationFromSnapshot(
        state,
        message.recentEvents,
        message.snapshot,
        nowMs
      );
    case "SYNC_ERROR":
      return state;
  }
}

export function skipCurrentPresentation(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  const started = state.activeStep ? state : startNextStep(state, nowMs);
  if (!started.activeStep) {
    return revealConcealedCardsWhenSettled(settleSpeed(started, nowMs));
  }
  return revealConcealedCardsWhenSettled(
    settleSpeed(startNextStep(completeActiveStep(started), nowMs), nowMs)
  );
}

export function presentationRemainingMs(
  state: PresentationQueueState,
  nowMs: number
): number {
  if (!state.activeStep) return 0;
  return Math.max(0, state.activeStep.endsAtMs - nowMs);
}

export function isPresentationSettled(
  state: PresentationQueueState
): boolean {
  return state.activeStep === null && state.pendingSteps.length === 0;
}
