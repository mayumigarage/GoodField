import type { DomainEvent } from "../../shared/src/model.ts";
import {
  OFFICIAL_WEB_2026_07_26,
  presentationStepsForBatch
} from "../../shared/src/presentation-timing.ts";
import type {
  PresentationStep,
  PresentationTimingProfile
} from "../../shared/src/presentation-timing.ts";
import type {
  GameViewState,
  RealtimeMatchMessage
} from "../../shared/src/protocol.ts";
import { isDefensePenalty } from "./sound-effects.ts";

export {
  CONFUSION_NOTICE_HOLD_MS,
  CUSTOM_EFFECT_BATCH_MS,
  CUSTOM_EFFECT_NOTICE_MS,
  DANGEROUS_PESTLE_HOLD_MS,
  DREAM_NOTICE_HOLD_MS,
  HAND_REDRAW_HOLD_MS,
  HAND_REDRAW_LEAD_MS,
  OFFICIAL_WEB_2026_07_25,
  OFFICIAL_WEB_2026_07_26,
  presentationStepsForEvent,
  tradePresentationStage
} from "../../shared/src/presentation-timing.ts";
export type {
  PresentationStageKind,
  PresentationStep,
  PresentationTimingProfile,
  TradePresentationStage
} from "../../shared/src/presentation-timing.ts";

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
    event.type === "POST_TURN_AUTOMATIC_EFFECTS_STARTED" ||
    event.type === "POST_TURN_AUTOMATIC_EFFECTS_COMPLETED" ||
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
  // Between two exchanges the button stays only if the next one has it too.
  for (const { eventSeq } of [step, ...state.pendingSteps]) {
    const audience = exchangeAudience(state, eventSeq);
    if (audience !== "NEUTRAL") return audience === "CPU";
  }
  return state.fastForward;
}

export function toggleFastForward(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  if (state.fastForward) return withSpeed(state, false, nowMs);
  return offersFastForward(state) ? withSpeed(state, true, nowMs) : state;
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
    (event, priorEvents) =>
      isDefensePenalty(event, priorEvents, snapshot.customCards)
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
