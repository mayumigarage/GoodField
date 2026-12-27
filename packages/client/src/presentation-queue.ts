import { DISEASE_ORDER } from "../../shared/src/cards.ts";
import type { DomainEvent } from "../../shared/src/model.ts";
import {
  OFFICIAL_WEB_2026_07_26,
  presentationStepsForBatch,
  tradePresentationStage
} from "../../shared/src/presentation-timing.ts";
import type {
  PresentationStep,
  PresentationTimingProfile
} from "../../shared/src/presentation-timing.ts";
import type {
  GameViewState,
  PlayerPublicView,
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

/** The public values of the match at the step on screen. */
type ShownBoard = Pick<
  GameViewState,
  | "gfCount"
  | "activePlayerId"
  | "actingPlayerId"
  | "targetPlayerIds"
  | "players"
> & {
  /** Events up to this revision were already in the values to begin with. */
  baseRevision: number;
  /** The last event that was looked at. */
  eventSeq: number;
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
  /**
   * Null when the latest view is what to show: nothing is playing, or only
   * events from before the first view, as after a reconnect.
   */
  shownBoard: ShownBoard | null;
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
    fastForward: false,
    shownBoard: null
  };
}

/** Index of the last event up to a sequence number, or -1. */
function lastIndexUpTo(
  events: readonly DomainEvent[],
  eventSeq: number
): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (events[middle]!.eventSeq <= eventSeq) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

const SCENE_EVENTS_BEFORE = 512;
const SCENE_EVENTS_AFTER = 128;

/**
 * The same presentation with only the events around the step on screen. Scenes
 * search them many times in every drawing, and a batch can have thousands.
 */
export function presentationForDrawing(
  state: PresentationQueueState
): PresentationQueueState {
  const { recentEvents, activeStep } = state;
  if (recentEvents.length <= SCENE_EVENTS_BEFORE || !activeStep) return state;
  const index = lastIndexUpTo(recentEvents, activeStep.step.eventSeq);
  return {
    ...state,
    recentEvents: recentEvents.slice(
      Math.max(0, index - SCENE_EVENTS_BEFORE),
      index + 1 + SCENE_EVENTS_AFTER
    )
  };
}

function boardOf(view: GameViewState, eventSeq: number): ShownBoard {
  return {
    gfCount: view.gfCount,
    activePlayerId: view.activePlayerId,
    actingPlayerId: view.actingPlayerId,
    targetPlayerIds: view.targetPlayerIds,
    players: view.players,
    baseRevision: view.revision,
    eventSeq
  };
}

function withPlayer(
  board: ShownBoard,
  playerId: string,
  change: (player: PlayerPublicView) => Partial<PlayerPublicView>
): ShownBoard {
  return {
    ...board,
    players: board.players.map((player) =>
      player.playerId === playerId
        ? { ...player, ...change(player) }
        : player
    )
  };
}

/** What an event changes in public, as the server's `applyEvent` does. */
function boardAfter(board: ShownBoard, event: DomainEvent): ShownBoard {
  switch (event.type) {
    case "GF_COUNT_CHANGED":
      return { ...board, gfCount: event.gfCount };
    case "TURN_OPENED":
      return {
        ...board,
        activePlayerId: event.playerId,
        actingPlayerId: event.playerId,
        targetPlayerIds: []
      };
    case "ATTACK_CREATED":
      return {
        ...board,
        actingPlayerId: event.attack.actorId,
        targetPlayerIds: [event.attack.targetPlayerId]
      };
    case "ATTACK_REDIRECTED":
      return {
        ...board,
        actingPlayerId: event.actorId,
        targetPlayerIds: [event.targetPlayerId]
      };
    case "TRADE_OFFERED":
    case "TRADE_RESOLVED":
    case "POST_TURN_AUTOMATIC_EFFECTS_COMPLETED":
    case "TURN_CLOSED":
      return {
        ...board,
        actingPlayerId: board.activePlayerId,
        targetPlayerIds: []
      };
    case "MATCH_ENDED":
      return {
        ...board,
        activePlayerId: null,
        actingPlayerId: null,
        targetPlayerIds: []
      };
    case "MP_SPENT":
      return withPlayer(board, event.playerId, () => ({ mp: event.mpAfter }));
    case "RESOURCE_CHANGED":
      return withPlayer(board, event.playerId, () =>
        event.resource === "HP"
          ? { hp: event.valueAfter }
          : event.resource === "MP"
            ? { mp: event.valueAfter }
            : { money: event.valueAfter }
      );
    case "RESOURCES_EXCHANGED":
      return withPlayer(board, event.playerId, () => ({
        hp: event.hpAfter,
        mp: event.mpAfter,
        money: event.moneyAfter
      }));
    case "TRADE_PAYMENT_COLLECTED":
      return withPlayer(
        withPlayer(board, event.payerPlayerId, () => ({
          hp: event.payerHpAfter,
          mp: event.payerMpAfter,
          money: event.payerMoneyAfter
        })),
        event.recipientPlayerId,
        () => ({ money: event.recipientMoneyAfter })
      );
    case "DAMAGE_APPLIED":
    case "REVIVAL_RESOLVED":
      return withPlayer(board, event.playerId, () => ({ hp: event.hpAfter }));
    case "PLAYER_ASCENDED":
      return withPlayer(board, event.playerId, () => ({
        alive: false,
        lastingEffects: [],
        ...(event.reason === "HP_ZERO" ? { hp: 0 } : {})
      }));
    case "CALAMITY_APPLIED":
      return withPlayer(board, event.playerId, (player) => {
        const calamities = { ...player.calamities };
        if (DISEASE_ORDER.includes(event.calamity)) {
          for (const disease of DISEASE_ORDER) delete calamities[disease];
        }
        calamities[event.calamity] = true;
        return { calamities };
      });
    case "CALAMITY_WORSENED": {
      const { from, to } = event;
      if (to === null) return board;
      return withPlayer(board, event.playerId, (player) => {
        const calamities = { ...player.calamities };
        delete calamities[from];
        calamities[to] = true;
        return { calamities };
      });
    }
    case "CALAMITIES_REMOVED":
      return withPlayer(board, event.playerId, (player) => {
        const calamities = { ...player.calamities };
        for (const calamity of event.calamities) delete calamities[calamity];
        return { calamities };
      });
    case "LASTING_EFFECTS_CHANGED":
      return withPlayer(board, event.playerId, () => ({
        lastingEffects: event.lastingEffects
      }));
    case "GUARDIAN_ASSIGNED":
      return withPlayer(board, event.playerId, () => ({
        guardian: event.guardian
      }));
    case "GUARDIAN_DEPARTED":
      return withPlayer(board, event.playerId, (player) =>
        player.guardian?.guardianId === event.guardianId
          ? { guardian: null }
          : {}
      );
    case "MIRACLE_LEARNED":
      return withPlayer(board, event.playerId, () => ({
        lastMiracleCardDefinitionId: event.miracle.cardDefinitionId
      }));
    case "MIRACLE_CAST":
      return withPlayer(board, event.playerId, () => ({
        lastMiracleCardDefinitionId: event.cardDefinitionId
      }));
    default:
      return board;
  }
}

/** The last event whose result belongs on the board during a step. */
function shownThrough(step: PresentationStep): number {
  const { event } = step;
  const waits =
    // Shown by the exchange itself until it is over.
    event.type === "RESOURCES_EXCHANGED" ||
    // One notice for everybody comes before the money goes.
    (event.type === "RESOURCE_CHANGED" &&
      event.resource === "MONEY" &&
      event.reason === "PHENOMENON") ||
    // Paid when the coin arrives.
    ((event.type === "TRADE_PAYMENT_COLLECTED" ||
      (event.type === "RESOURCE_CHANGED" && step.kind === "TRADE")) &&
      tradePresentationStage(step) !== "SETTLE");
  if (waits) return step.eventSeq - 1;
  return step.outcomes?.at(-1)?.eventSeq ?? step.eventSeq;
}

/** Brings the board to the step on screen, looking at every event once. */
function followStep(state: PresentationQueueState): PresentationQueueState {
  const { shownBoard, activeStep, recentEvents } = state;
  if (!shownBoard) return state;
  if (!activeStep) {
    return state.pendingSteps.length === 0
      ? { ...state, shownBoard: null }
      : state;
  }
  const eventSeq = shownThrough(activeStep.step);
  if (eventSeq <= shownBoard.eventSeq) return state;
  let board = shownBoard;
  const end = lastIndexUpTo(recentEvents, eventSeq);
  for (
    let index = lastIndexUpTo(recentEvents, shownBoard.eventSeq) + 1;
    index <= end;
    index += 1
  ) {
    const event = recentEvents[index]!;
    if (event.revision > board.baseRevision) board = boardAfter(board, event);
  }
  return { ...state, shownBoard: { ...board, eventSeq } };
}

/**
 * The view with the public values of the step on screen instead of the final
 * ones. Hands, connections and what the viewer can do stay the latest.
 */
export function viewAtPresentation(
  view: GameViewState,
  state: PresentationQueueState | null
): GameViewState {
  const board = state?.shownBoard;
  if (!board) return view;
  const shown = new Map(
    board.players.map((player) => [player.playerId, player])
  );
  return {
    ...view,
    gfCount: board.gfCount,
    activePlayerId: board.activePlayerId,
    actingPlayerId: board.actingPlayerId,
    targetPlayerIds: board.targetPlayerIds,
    players: view.players.map((latest) => {
      const player = shown.get(latest.playerId);
      if (!player) return latest;
      const { hp, mp, money, alive, calamities, guardian } = player;
      const { lastingEffects: _latest, ...kept } = latest;
      return {
        ...kept,
        ...(player.lastingEffects?.length
          ? { lastingEffects: player.lastingEffects }
          : {}),
        hp,
        mp,
        money,
        alive,
        calamities,
        guardian,
        lastMiracleCardDefinitionId: player.lastMiracleCardDefinitionId ?? null
      };
    })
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
  const index = lastIndexUpTo(events, eventSeq);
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
  let start = Math.max(0, kept - RECENT_EVENT_LIMIT);
  // Half an exchange would not tell whom it concerns.
  while (start > 0 && !EXCHANGE_BOUNDARIES.has(events[start]!.type)) {
    start -= 1;
  }
  return events.slice(start);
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

function settle(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  return followStep(
    revealConcealedCardsWhenSettled(settleSpeed(state, nowMs))
  );
}

export function advancePresentationClock(
  state: PresentationQueueState,
  nowMs: number
): PresentationQueueState {
  const started = state.activeStep ? state : startNextStep(state, nowMs);
  if (!started.activeStep || nowMs < started.activeStep.endsAtMs) {
    return settle(started, nowMs);
  }
  return settle(startNextStep(completeActiveStep(started), nowMs), nowMs);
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
    shownBoard:
      advanced.shownBoard ??
      (newEvents.length > 0 && advanced.latestSnapshot
        ? boardOf(advanced.latestSnapshot, advanced.lastQueuedEventSeq)
        : null),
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
  return settle(startNextStep(queued, nowMs), nowMs);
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
    return settle(started, nowMs);
  }
  return settle(startNextStep(completeActiveStep(started), nowMs), nowMs);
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
