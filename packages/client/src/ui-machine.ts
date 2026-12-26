import type { Element } from "../../shared/src/card-types.ts";
import { findCardDefinition } from "../../shared/src/custom-card.ts";
import type { GameCommand } from "../../shared/src/model.ts";
import type {
  CardInstanceView,
  GameViewState,
  LearnedMiracleView,
  LegalActionView
} from "../../shared/src/protocol.ts";

export type UiMode =
  | "MATCH_SETUP"
  | "MATCH_INTRO"
  | "WAITING"
  | "COMPOSING_ACTION"
  | "CHOOSING_TARGET"
  | "COMPOSING_REACTION"
  | "CONFIRMING_TRADE"
  | "RESOLVING"
  | "SPECTATING"
  | "MATCH_RESULT";

export type ExchangeAllocation = {
  hp: number;
  mp: number;
  money: number;
};

export type ExchangeDraft = ExchangeAllocation & {
  cardInstanceId: string;
};

export type TradeDraft = {
  type: "SELL_CARD" | "DECLARE_BUY";
  cardInstanceId: string;
  productCardInstanceId: string | null;
};

export type UiInteractionState = {
  mode: UiMode;
  handActionMode: "DISCARD" | "SACRIFICE" | null;
  selectedHandActionCardIds: string[];
  exchangeDraft: ExchangeDraft | null;
  tradeDraft: TradeDraft | null;
  selectedActionCardIds: string[];
  selectedLearnedMiracleIds: string[];
  selectedDefenseCardIds: string[];
  selectedDefenseLearnedMiracleIds: string[];
  selectedTargetIds: string[];
  lastSelectedTargetId: string | null;
  activeReactionId: string | null;
  awaitingCommandId: string | null;
  inputDeadlineAt: string | null;
  inputDeadlineExpired: boolean;
  /** Time added to the deadline while presentation animations were playing. */
  inputDeadlineShiftMs?: number;
  /** How far this device's clock is ahead of the server's. */
  clockOffsetMs?: number;
  interactionLocked: boolean;
  selectionInvalidReason: string | null;
  revision: number;
};

export type ActionPreview = {
  attackPower: number | null;
  element: Element | null;
  requiredMp: number;
  targetPlayerIds: string[];
  canSubmit: boolean;
  invalidReason: string | null;
};

export type ActionSourceStatus = {
  selectable: boolean;
  selected: boolean;
  invalidReason: string | null;
};

export type ReactionPreview = {
  reactionId: string | null;
  totalDefense: number;
  requiredMp: number;
  hasSelection: boolean;
  canSubmit: boolean;
  invalidReason: string | null;
};

export type TradePaymentPreview = {
  tradeId: string;
  price: number;
  money: number;
  mp: number;
  hp: number;
  canAfford: boolean;
};

type DeclareActionView = Extract<
  LegalActionView,
  { type: "DECLARE_ACTION" }
>;

type DeclareReactionView = Extract<
  LegalActionView,
  { type: "DECLARE_REACTION" }
>;

export type PreparedCommand = {
  ui: UiInteractionState;
  command: GameCommand;
};

export function initialUiState(): UiInteractionState {
  return {
    mode: "MATCH_SETUP",
    handActionMode: null,
    selectedHandActionCardIds: [],
    exchangeDraft: null,
    tradeDraft: null,
    selectedActionCardIds: [],
    selectedLearnedMiracleIds: [],
    selectedDefenseCardIds: [],
    selectedDefenseLearnedMiracleIds: [],
    selectedTargetIds: [],
    lastSelectedTargetId: null,
    activeReactionId: null,
    awaitingCommandId: null,
    inputDeadlineAt: null,
    inputDeadlineExpired: false,
    interactionLocked: false,
    selectionInvalidReason: null,
    revision: -1
  };
}

const HUMAN_INPUT_MODES: ReadonlySet<UiMode> = new Set([
  "COMPOSING_ACTION",
  "CHOOSING_TARGET",
  "COMPOSING_REACTION",
  "CONFIRMING_TRADE"
]);

export function isHumanInputMode(mode: UiMode): boolean {
  return HUMAN_INPUT_MODES.has(mode);
}

function deriveMode(view: GameViewState): UiMode {
  if (view.phase === "MATCH_ENDED") return "MATCH_RESULT";
  const self = view.self;
  if (!self) return "SPECTATING";
  const selfPlayer = view.players.find(
    ({ playerId }) => playerId === self?.playerId
  );
  if (selfPlayer && !selfPlayer.alive) return "SPECTATING";
  if (selfPlayer?.controller === "CPU") return "WAITING";
  if (
    view.phase === "TRADE_CONFIRMATION" &&
    self?.legalActions.some(({ type }) => type === "CONFIRM_BUY")
  ) {
    return "CONFIRMING_TRADE";
  }
  if (
    view.phase === "REACTION_SELECTION" &&
    self?.legalActions.some(({ type }) => type === "DECLARE_REACTION")
  ) {
    return "COMPOSING_REACTION";
  }
  if (
    view.phase === "ACTION_SELECTION" &&
    view.activePlayerId === self?.playerId
  ) {
    return "COMPOSING_ACTION";
  }
  if (
    view.phase === "ACTION_DECLARED" ||
    view.phase === "ACTION_RESOLUTION" ||
    view.phase === "POST_ACTION_GRANT" ||
    view.phase === "REACTION_SELECTION" ||
    view.phase === "TRADE_CONFIRMATION"
  ) {
    return "RESOLVING";
  }
  return "WAITING";
}

function legalTargetIds(view: GameViewState): string[] {
  if (!view.self) return [];
  return view.self.legalActions.flatMap((action) => {
    if (
      action.type === "DECLARE_ACTION" ||
      action.type === "SELL_CARD" ||
      action.type === "DECLARE_BUY"
    ) {
      return action.targetPlayerIds;
    }
    return [];
  });
}

function declareActions(view: GameViewState): DeclareActionView[] {
  return (
    view.self?.legalActions.filter(
      (action): action is DeclareActionView =>
        action.type === "DECLARE_ACTION"
    ) ?? []
  );
}

function declareReaction(view: GameViewState): DeclareReactionView | null {
  return (
    view.self?.legalActions.find(
      (action): action is DeclareReactionView =>
        action.type === "DECLARE_REACTION"
    ) ?? null
  );
}

function hasSelection(current: UiInteractionState): boolean {
  return (
    current.selectedActionCardIds.length > 0 ||
    current.selectedLearnedMiracleIds.length > 0
  );
}

function actionMatchesSelection(
  action: DeclareActionView,
  cardIds: readonly string[],
  miracleIds: readonly string[]
): boolean {
  const allowedCardIds = new Set([
    ...action.cardInstanceIds,
    ...action.additiveCardInstanceIds
  ]);
  const allowedMiracleIds = new Set([
    ...action.learnedMiracleIds,
    ...action.additiveLearnedMiracleIds
  ]);
  return (
    action.cardInstanceIds.every((id) => cardIds.includes(id)) &&
    action.learnedMiracleIds.every((id) => miracleIds.includes(id)) &&
    cardIds.every((id) => allowedCardIds.has(id)) &&
    miracleIds.every((id) => allowedMiracleIds.has(id))
  );
}

function selectedDeclareAction(
  current: UiInteractionState,
  view: GameViewState
): DeclareActionView | null {
  if (!hasSelection(current)) return null;
  return (
    declareActions(view).find((action) =>
      actionMatchesSelection(
        action,
        current.selectedActionCardIds,
        current.selectedLearnedMiracleIds
      )
    ) ?? null
  );
}

function isSupportiveAction(
  view: GameViewState,
  action: DeclareActionView
): boolean {
  const cardId = action.cardInstanceIds[0];
  const miracleId = action.learnedMiracleIds[0];
  const source = cardId
    ? view.self?.hand.find(({ instanceId }) => instanceId === cardId)
    : view.self?.learnedMiracles.find(
        ({ learnedMiracleId }) => learnedMiracleId === miracleId
      );
  const definition = source
    ? findCardDefinition(source.cardDefinitionId, view.customCards)
    : undefined;
  return (
    definition !== undefined &&
    definition.instructions.length > 0 &&
    definition.instructions.every(
      (instruction) =>
        ((instruction.kind === "BOOST_HP" || instruction.kind === "BOOST_MP") &&
          instruction.amount > 0) ||
        instruction.kind === "REMOVE_CALAMITIES"
    )
  );
}

function targetForAction(
  current: UiInteractionState,
  action: DeclareActionView,
  view: GameViewState
): string | null {
  // Beneficial actions (healing etc.) default to the actor.
  const selfId = view.self?.playerId;
  if (
    selfId &&
    action.targetPlayerIds.includes(selfId) &&
    isSupportiveAction(view, action)
  ) {
    return selfId;
  }
  if (
    current.lastSelectedTargetId &&
    action.targetPlayerIds.includes(current.lastSelectedTargetId)
  ) {
    return current.lastSelectedTargetId;
  }
  return action.targetPlayerIds[0] ?? null;
}

function withSelectedAction(
  current: UiInteractionState,
  action: DeclareActionView,
  view: GameViewState
): UiInteractionState {
  const targetPlayerId = targetForAction(current, action, view);
  const needsTargetChoice = action.targetPlayerIds.length > 1;
  return {
    ...current,
    mode: needsTargetChoice ? "CHOOSING_TARGET" : "COMPOSING_ACTION",
    selectedActionCardIds: [...action.cardInstanceIds],
    selectedLearnedMiracleIds: [...action.learnedMiracleIds],
    exchangeDraft: null,
    tradeDraft: null,
    selectedTargetIds: targetPlayerId ? [targetPlayerId] : [],
    lastSelectedTargetId: targetPlayerId,
    selectionInvalidReason: null
  };
}

function clearSelectedAction(
  current: UiInteractionState,
  reason: string | null = null
): UiInteractionState {
  return {
    ...current,
    mode: "COMPOSING_ACTION",
    tradeDraft: null,
    selectedActionCardIds: [],
    selectedLearnedMiracleIds: [],
    selectedTargetIds: [],
    selectionInvalidReason: reason
  };
}

export function synchronizeUiState(
  current: UiInteractionState,
  view: GameViewState
): UiInteractionState {
  if (view.revision < current.revision) return current;
  const serverMode = deriveMode(view);
  const legalTargets = legalTargetIds(view);
  const preservedTarget =
    current.lastSelectedTargetId &&
    legalTargets.includes(current.lastSelectedTargetId)
      ? current.lastSelectedTargetId
      : legalTargets[0] ?? null;
  const revisionChanged = current.revision !== view.revision;
  const reactionId = declareReaction(view)?.reactionId ?? null;
  const reactionChanged = current.activeReactionId !== reactionId;
  const awaitingTimeoutSnapshot =
    current.inputDeadlineExpired &&
    current.revision === view.revision &&
    current.inputDeadlineAt !== null &&
    current.inputDeadlineAt === view.inputDeadlineAt &&
    isHumanInputMode(serverMode);
  const mode = awaitingTimeoutSnapshot ? "RESOLVING" : serverMode;
  const modeChanged = current.mode !== mode;
  const synchronized: UiInteractionState = {
    ...current,
    mode,
    handActionMode:
      mode === "COMPOSING_ACTION" && !revisionChanged
        ? current.handActionMode
        : null,
    selectedHandActionCardIds:
      mode === "COMPOSING_ACTION" && !revisionChanged
        ? current.selectedHandActionCardIds
        : [],
    exchangeDraft:
      mode === "COMPOSING_ACTION" && !revisionChanged
        ? current.exchangeDraft
        : null,
    tradeDraft:
      mode === "COMPOSING_ACTION" && !revisionChanged
        ? current.tradeDraft
        : null,
    selectedActionCardIds:
      mode === "COMPOSING_ACTION" ? current.selectedActionCardIds : [],
    selectedLearnedMiracleIds:
      mode === "COMPOSING_ACTION" ? current.selectedLearnedMiracleIds : [],
    selectedDefenseCardIds:
      mode === "COMPOSING_REACTION" && !reactionChanged
        ? current.selectedDefenseCardIds
        : [],
    selectedDefenseLearnedMiracleIds:
      mode === "COMPOSING_REACTION" && !reactionChanged
        ? current.selectedDefenseLearnedMiracleIds
        : [],
    selectedTargetIds: preservedTarget ? [preservedTarget] : [],
    lastSelectedTargetId: preservedTarget,
    activeReactionId: reactionId,
    awaitingCommandId:
      revisionChanged || awaitingTimeoutSnapshot
        ? null
        : current.awaitingCommandId,
    inputDeadlineAt: view.inputDeadlineAt,
    inputDeadlineShiftMs:
      current.inputDeadlineAt === view.inputDeadlineAt
        ? current.inputDeadlineShiftMs ?? 0
        : 0,
    inputDeadlineExpired: awaitingTimeoutSnapshot,
    interactionLocked: awaitingTimeoutSnapshot
      ? true
      : revisionChanged
        ? false
        : current.interactionLocked,
    selectionInvalidReason:
      modeChanged ||
      reactionChanged ||
      (revisionChanged && current.interactionLocked)
        ? null
        : current.selectionInvalidReason,
    revision: view.revision
  };
  if (
    mode === "COMPOSING_ACTION" &&
    hasSelection(synchronized) &&
    !selectedDeclareAction(synchronized, view)
  ) {
    return clearSelectedAction(
      synchronized,
      "サーバーの状態が更新されたため、選択を解除しました"
    );
  }
  return synchronized;
}

/** Visible thinking time per human input; the countdown pauses during attack/defense animations. */
export const INPUT_DEADLINE_TOTAL_MS = 50_000;
/** Max animation time the server tolerates beyond the thinking time (engine `deadlineFor`). */
export const INPUT_DEADLINE_GRACE_MS = 15_000;

export function effectiveInputDeadlineMs(
  current: UiInteractionState
): number | null {
  if (current.inputDeadlineAt === null) return null;
  const deadlineMs = Date.parse(current.inputDeadlineAt);
  if (!Number.isFinite(deadlineMs)) return null;
  return deadlineMs +
    (current.inputDeadlineShiftMs ?? 0) +
    (current.clockOffsetMs ?? 0);
}

/** Network delay makes smaller differences meaningless. */
const MIN_CLOCK_CORRECTION_MS = 1_000;

/**
 * Deadlines are server times. A device whose clock runs ahead would otherwise
 * see every deadline as passed and lock its buttons at once.
 */
export function correctClock(
  current: UiInteractionState,
  serverTime: string | undefined,
  nowMs: number,
  view: GameViewState
): UiInteractionState {
  const offset = nowMs - Date.parse(serverTime ?? "");
  if (
    !Number.isFinite(offset) ||
    Math.abs(offset - (current.clockOffsetMs ?? 0)) < MIN_CLOCK_CORRECTION_MS
  ) {
    return current;
  }
  const corrected = { ...current, clockOffsetMs: offset };
  if (
    !current.inputDeadlineExpired ||
    inputDeadlineRemainingSeconds(corrected, nowMs) === 0
  ) {
    return corrected;
  }
  // The deadline only seemed to have passed.
  return synchronizeUiState(
    { ...corrected, inputDeadlineExpired: false, interactionLocked: false },
    view
  );
}

/** Pause the countdown while animations play, bounded by the server grace. */
export function extendInputDeadline(
  current: UiInteractionState,
  elapsedMs: number
): UiInteractionState {
  if (
    current.inputDeadlineAt === null ||
    current.inputDeadlineExpired ||
    !(elapsedMs > 0)
  ) {
    return current;
  }
  const shift = current.inputDeadlineShiftMs ?? 0;
  const next = Math.min(INPUT_DEADLINE_GRACE_MS, shift + elapsedMs);
  return next === shift ? current : { ...current, inputDeadlineShiftMs: next };
}

export function inputDeadlineRemainingSeconds(
  current: UiInteractionState,
  nowMs: number
): number | null {
  if (current.inputDeadlineAt === null) return null;
  const deadlineMs = effectiveInputDeadlineMs(current);
  if (deadlineMs === null || !Number.isFinite(nowMs)) return null;
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1_000));
}

export function advanceUiClock(
  current: UiInteractionState,
  view: GameViewState,
  nowMs: number
): UiInteractionState {
  const remainingSeconds = inputDeadlineRemainingSeconds(current, nowMs);
  const selfPlayer = view.players.find(
    ({ playerId }) => playerId === view.self?.playerId
  );
  if (
    remainingSeconds === null ||
    remainingSeconds > 0 ||
    current.inputDeadlineExpired ||
    !isHumanInputMode(current.mode) ||
    selfPlayer?.controller !== "HUMAN"
  ) {
    return current;
  }
  return {
    ...current,
    mode: "RESOLVING",
    tradeDraft: null,
    selectedActionCardIds: [],
    selectedLearnedMiracleIds: [],
    selectedDefenseCardIds: [],
    selectedDefenseLearnedMiracleIds: [],
    selectedTargetIds: [],
    lastSelectedTargetId: null,
    activeReactionId: null,
    awaitingCommandId: null,
    inputDeadlineExpired: true,
    interactionLocked: true,
    selectionInvalidReason: null
  };
}

export function selectTarget(
  current: UiInteractionState,
  targetPlayerId: string,
  view: GameViewState
): UiInteractionState {
  if (
    current.interactionLocked ||
    (current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET")
  ) {
    return current;
  }
  const action = selectedDeclareAction(current, view);
  const trade = tradeActionForDraft(current.tradeDraft, view);
  const selectableTargets =
    trade?.targetPlayerIds ?? action?.targetPlayerIds ?? legalTargetIds(view);
  if (!selectableTargets.includes(targetPlayerId)) return current;
  return {
    ...current,
    mode: "COMPOSING_ACTION",
    selectedTargetIds: [targetPlayerId],
    lastSelectedTargetId: targetPlayerId,
    selectionInvalidReason: null
  };
}

export function selectActionCard(
  current: UiInteractionState,
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  if (
    current.interactionLocked ||
    (current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET")
  ) {
    return current;
  }
  const actions = declareActions(view);
  const activeAction = selectedDeclareAction(current, view);
  const isRequiredByActive =
    activeAction?.cardInstanceIds.includes(cardInstanceId) ?? false;
  const isAdditiveForActive =
    activeAction?.additiveCardInstanceIds.includes(cardInstanceId) ?? false;
  if (activeAction && isAdditiveForActive && !isRequiredByActive) {
    const selected = current.selectedActionCardIds.includes(cardInstanceId);
    return {
      ...current,
      selectedActionCardIds: selected
        ? current.selectedActionCardIds.filter((id) => id !== cardInstanceId)
        : [...current.selectedActionCardIds, cardInstanceId],
      selectionInvalidReason: null
    };
  }
  const primaryAction = actions.find(
    (action) => action.cardInstanceIds[0] === cardInstanceId
  );
  if (!primaryAction) {
    return {
      ...current,
      selectionInvalidReason: "この神器は現在の行動には使用できません"
    };
  }
  if (
    isRequiredByActive &&
    activeAction?.cardInstanceIds[0] === cardInstanceId
  ) {
    return clearSelectedAction(current);
  }
  return withSelectedAction(current, primaryAction, view);
}

export function toggleHandActionMode(
  current: UiInteractionState,
  action: "DISCARD" | "SACRIFICE"
): UiInteractionState {
  if (
    current.interactionLocked ||
    current.inputDeadlineExpired ||
    current.mode !== "COMPOSING_ACTION"
  ) {
    return current;
  }
  return {
    ...current,
    handActionMode: current.handActionMode === action ? null : action,
    selectedHandActionCardIds: [],
    exchangeDraft: null,
    tradeDraft: null,
    selectedActionCardIds: [],
    selectedLearnedMiracleIds: [],
    selectedTargetIds: [],
    selectionInvalidReason: null
  };
}

function handActionFor(
  view: GameViewState,
  type: "DISCARD" | "SACRIFICE" | null
): Extract<
  NonNullable<GameViewState["self"]>["legalActions"][number],
  { type: "DISCARD" | "SACRIFICE" }
> | null {
  const action = view.self?.legalActions.find(
    (candidate) => candidate.type === type
  );
  return action?.type === "DISCARD" || action?.type === "SACRIFICE"
    ? action
    : null;
}

export function toggleHandActionCard(
  current: UiInteractionState,
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  const action = handActionFor(view, current.handActionMode);
  if (
    current.interactionLocked ||
    current.inputDeadlineExpired ||
    current.mode !== "COMPOSING_ACTION" ||
    !action?.cardInstanceIds.includes(cardInstanceId)
  ) {
    return current;
  }
  const selected = current.selectedHandActionCardIds.includes(cardInstanceId);
  return {
    ...current,
    selectedHandActionCardIds: selected
      ? current.selectedHandActionCardIds.filter((id) => id !== cardInstanceId)
      : [...current.selectedHandActionCardIds, cardInstanceId]
  };
}

type TradeAction = Extract<
  NonNullable<GameViewState["self"]>["legalActions"][number],
  { type: "SELL_CARD" | "DECLARE_BUY" }
>;

export function tradeActionForDraft(
  draft: TradeDraft | null,
  view: GameViewState
): TradeAction | null {
  if (!draft) return null;
  const action = view.self?.legalActions.find(
    ({ type }) => type === draft.type
  );
  return (action?.type === "SELL_CARD" || action?.type === "DECLARE_BUY") &&
    action.cardInstanceIds.includes(draft.cardInstanceId)
    ? action
    : null;
}

export function toggleTradeDraft(
  current: UiInteractionState,
  type: TradeDraft["type"],
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  if (
    current.interactionLocked ||
    current.inputDeadlineExpired ||
    (current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET")
  ) {
    return current;
  }
  if (current.tradeDraft?.cardInstanceId === cardInstanceId) {
    return clearSelectedAction(current);
  }
  const draft: TradeDraft = {
    type,
    cardInstanceId,
    productCardInstanceId: null
  };
  const action = tradeActionForDraft(draft, view);
  if (!action) return current;
  const targetPlayerId =
    current.lastSelectedTargetId &&
    action.targetPlayerIds.includes(current.lastSelectedTargetId)
      ? current.lastSelectedTargetId
      : action.targetPlayerIds[0] ?? null;
  return {
    ...clearSelectedAction(current),
    handActionMode: null,
    selectedHandActionCardIds: [],
    exchangeDraft: null,
    tradeDraft: draft,
    selectedTargetIds: targetPlayerId ? [targetPlayerId] : [],
    lastSelectedTargetId: targetPlayerId
  };
}

export function toggleTradeProduct(
  current: UiInteractionState,
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  const draft = current.tradeDraft;
  const action = tradeActionForDraft(draft, view);
  if (
    current.interactionLocked ||
    !draft ||
    action?.type !== "SELL_CARD" ||
    cardInstanceId === draft.cardInstanceId ||
    !action.productCardInstanceIds.includes(cardInstanceId)
  ) {
    return current;
  }
  return {
    ...current,
    tradeDraft: {
      ...draft,
      productCardInstanceId:
        draft.productCardInstanceId === cardInstanceId ? null : cardInstanceId
    }
  };
}

export function canSubmitTrade(
  current: UiInteractionState,
  view: GameViewState
): boolean {
  const draft = current.tradeDraft;
  const action = tradeActionForDraft(draft, view);
  const targetPlayerId = current.selectedTargetIds[0];
  if (
    !draft ||
    !action ||
    targetPlayerId === undefined ||
    !action.targetPlayerIds.includes(targetPlayerId)
  ) {
    return false;
  }
  return (
    action.type === "DECLARE_BUY" ||
    (draft.productCardInstanceId !== null &&
      draft.productCardInstanceId !== draft.cardInstanceId &&
      action.productCardInstanceIds.includes(draft.productCardInstanceId))
  );
}

export function prepareTradeSubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string
): PreparedCommand | null {
  const draft = current.tradeDraft;
  const actorId = view.self?.playerId;
  const targetPlayerId = current.selectedTargetIds[0];
  if (
    !draft ||
    !actorId ||
    !targetPlayerId ||
    !canSubmitTrade(current, view) ||
    current.mode !== "COMPOSING_ACTION" ||
    current.interactionLocked ||
    current.inputDeadlineExpired
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  const base = {
    matchId: view.matchId,
    commandId,
    actorId,
    expectedRevision: view.revision,
    cardInstanceId: draft.cardInstanceId,
    targetPlayerId
  };
  if (draft.type === "DECLARE_BUY" || draft.productCardInstanceId === null) {
    return {
      ui: lockForCommand(current, commandId),
      command: { ...base, type: "DECLARE_BUY" }
    };
  }
  return {
    ui: lockForCommand(current, commandId),
    command: {
      ...base,
      type: "SELL_CARD",
      productCardInstanceId: draft.productCardInstanceId
    }
  };
}

export function toggleExchangeDraft(
  current: UiInteractionState,
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  if (
    current.interactionLocked ||
    current.inputDeadlineExpired ||
    (current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET")
  ) {
    return current;
  }
  if (current.exchangeDraft?.cardInstanceId === cardInstanceId) {
    return { ...current, exchangeDraft: null };
  }
  const action = view.self?.legalActions.find(
    ({ type }) => type === "EXCHANGE_RESOURCES"
  );
  const player = view.players.find(
    ({ playerId }) => playerId === view.self?.playerId
  );
  if (
    action?.type !== "EXCHANGE_RESOURCES" ||
    !action.cardInstanceIds.includes(cardInstanceId) ||
    !player
  ) {
    return current;
  }
  return {
    ...clearSelectedAction(current),
    handActionMode: null,
    selectedHandActionCardIds: [],
    exchangeDraft: {
      cardInstanceId,
      hp: player.hp,
      mp: player.mp,
      money: player.money
    }
  };
}

export function updateExchangeDraft(
  current: UiInteractionState,
  allocation: ExchangeAllocation
): UiInteractionState {
  if (!current.exchangeDraft || current.interactionLocked) return current;
  return {
    ...current,
    exchangeDraft: { ...current.exchangeDraft, ...allocation }
  };
}

export function selectLearnedMiracle(
  current: UiInteractionState,
  learnedMiracleId: string,
  view: GameViewState
): UiInteractionState {
  if (
    current.interactionLocked ||
    (current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET")
  ) {
    return current;
  }
  const actions = declareActions(view);
  const activeAction = selectedDeclareAction(current, view);
  const isRequiredByActive =
    activeAction?.learnedMiracleIds.includes(learnedMiracleId) ?? false;
  const isAdditiveForActive =
    activeAction?.additiveLearnedMiracleIds.includes(learnedMiracleId) ??
    false;
  if (activeAction && isAdditiveForActive && !isRequiredByActive) {
    const selected =
      current.selectedLearnedMiracleIds.includes(learnedMiracleId);
    return {
      ...current,
      selectedLearnedMiracleIds: selected
        ? current.selectedLearnedMiracleIds.filter(
            (id) => id !== learnedMiracleId
          )
        : [...current.selectedLearnedMiracleIds, learnedMiracleId],
      selectionInvalidReason: null
    };
  }
  const primaryAction = actions.find(
    (action) => action.learnedMiracleIds[0] === learnedMiracleId
  );
  if (!primaryAction) {
    return {
      ...current,
      selectionInvalidReason: "この奇跡は現在の行動には使用できません"
    };
  }
  if (
    isRequiredByActive &&
    activeAction?.learnedMiracleIds[0] === learnedMiracleId
  ) {
    return clearSelectedAction(current);
  }
  return withSelectedAction(current, primaryAction, view);
}

function visibleDefinition(
  { cardDefinitionId }: CardInstanceView | LearnedMiracleView,
  view: GameViewState
) {
  return findCardDefinition(cardDefinitionId, view.customCards);
}

function selectedDefinitions(
  current: UiInteractionState,
  view: GameViewState
) {
  const cards =
    view.self?.hand.filter(({ instanceId }) =>
      current.selectedActionCardIds.includes(instanceId)
    ) ?? [];
  const miracles =
    view.self?.learnedMiracles.filter(({ learnedMiracleId }) =>
      current.selectedLearnedMiracleIds.includes(learnedMiracleId)
    ) ?? [];
  return [...cards, ...miracles]
    .map((source) => visibleDefinition(source, view))
    .filter((definition) => definition !== undefined);
}

function combineElements(elements: readonly Element[]): Element {
  const unique = [...new Set(elements)];
  if (unique.length === 0) return "PHYSICAL";
  if (unique.length === 1) return unique[0] ?? "PHYSICAL";
  if (unique.includes("PHYSICAL") || unique.includes("DARK")) {
    return "PHYSICAL";
  }
  const nonLight = unique.filter((element) => element !== "LIGHT");
  return nonLight.length === 1 ? nonLight[0] ?? "LIGHT" : "PHYSICAL";
}

export function actionPreview(
  current: UiInteractionState,
  view: GameViewState
): ActionPreview {
  const action = selectedDeclareAction(current, view);
  const definitions = selectedDefinitions(current, view);
  const attackInstructions = definitions.flatMap((definition) =>
    definition.instructions.filter(
      (instruction) => instruction.kind === "ATTACK"
    )
  );
  let attackPower = 0;
  let variableAttack = false;
  const selfPlayer = view.players.find(
    ({ playerId }) => playerId === view.self?.playerId
  );
  for (const instruction of attackInstructions) {
    if (typeof instruction.amount === "number") {
      attackPower += instruction.amount;
    } else if (instruction.amount === "CURRENT_MP_X2") {
      attackPower += (selfPlayer?.mp ?? 0) * 2;
    } else {
      variableAttack = true;
    }
  }
  if (
    definitions.some((definition) =>
      definition.instructions.some(
        (instruction) =>
          instruction.kind === "SPECIAL" &&
          instruction.operation === "DOUBLE_ATTACK"
      )
    )
  ) {
    attackPower *= 2;
  }
  const cutsCost = definitions.some((definition) =>
    definition.instructions.some(
      (instruction) =>
        instruction.kind === "SPECIAL" &&
        instruction.operation === "CUT_COST"
    )
  );
  const consumesAllMp = definitions.some((definition) =>
    definition.instructions.some(
      (instruction) =>
        instruction.kind === "SPECIAL" &&
        instruction.operation === "CONSUME_ALL_MP"
    )
  );
  const requiredMp = cutsCost
    ? 0
    : consumesAllMp
      ? selfPlayer?.mp ?? 0
      : definitions
          .filter(({ category }) => category === "MIRACLE")
          .reduce((sum, definition) => sum + (definition.mpCost ?? 0), 0);
  const paintedElement = definitions
    .flatMap((definition) =>
      definition.instructions.filter(
        (instruction) => instruction.kind === "SET_ELEMENT"
      )
    )
    .at(-1)?.element;
  const targetPlayerId = current.selectedTargetIds[0] ?? null;
  const invalidReason =
    current.selectionInvalidReason ??
    (!hasSelection(current)
      ? "使用する神器または奇跡を選んでください"
      : !action
        ? "選択した組み合わせは現在使用できません"
        : !targetPlayerId ||
            !action.targetPlayerIds.includes(targetPlayerId)
          ? "対象を選んでください"
          : current.interactionLocked
            ? "コマンドを送信中です"
            : null);
  return {
    attackPower:
      attackInstructions.length === 0 || variableAttack
        ? null
        : attackPower,
    element:
      attackInstructions.length === 0
        ? null
        : (paintedElement ??
          combineElements(definitions.map(({ element }) => element))),
    requiredMp,
    targetPlayerIds: action?.targetPlayerIds ?? [],
    canSubmit: invalidReason === null,
    invalidReason
  };
}

export function actionCardStatus(
  current: UiInteractionState,
  view: GameViewState,
  cardInstanceId: string
): ActionSourceStatus {
  const selected = current.selectedActionCardIds.includes(cardInstanceId);
  if (current.interactionLocked) {
    return {
      selectable: false,
      selected,
      invalidReason: "コマンドを送信中です"
    };
  }
  const activeAction = selectedDeclareAction(current, view);
  const selectable = declareActions(view).some(
    (action) => action.cardInstanceIds[0] === cardInstanceId
  ) || (activeAction?.additiveCardInstanceIds.includes(cardInstanceId) ?? false);
  return {
    selectable,
    selected,
    invalidReason: selectable ? null : "現在は使用できません"
  };
}

export function learnedMiracleStatus(
  current: UiInteractionState,
  view: GameViewState,
  learnedMiracleId: string
): ActionSourceStatus {
  const selected =
    current.selectedLearnedMiracleIds.includes(learnedMiracleId);
  if (current.interactionLocked) {
    return {
      selectable: false,
      selected,
      invalidReason: "コマンドを送信中です"
    };
  }
  const activeAction = selectedDeclareAction(current, view);
  const selectable = declareActions(view).some(
    (action) => action.learnedMiracleIds[0] === learnedMiracleId
  ) ||
    (activeAction?.additiveLearnedMiracleIds.includes(
      learnedMiracleId
    ) ??
      false);
  return {
    selectable,
    selected,
    invalidReason: selectable ? null : "現在は使用できません"
  };
}

function selectedReactionSources(
  current: UiInteractionState,
  view: GameViewState
): Array<CardInstanceView | LearnedMiracleView> {
  const cards =
    view.self?.hand.filter(({ instanceId }) =>
      current.selectedDefenseCardIds.includes(instanceId)
    ) ?? [];
  const miracles =
    view.self?.learnedMiracles.filter(({ learnedMiracleId }) =>
      current.selectedDefenseLearnedMiracleIds.includes(learnedMiracleId)
    ) ?? [];
  return [...cards, ...miracles];
}

function isElementFilter(
  cardDefinitionId: string,
  customCards: GameViewState["customCards"]
): boolean {
  return (
    findCardDefinition(cardDefinitionId, customCards)?.instructions.some(
      (instruction) =>
        instruction.kind === "SPECIAL" &&
        instruction.operation === "FILTER_ATTACK_ELEMENT"
    ) ?? false
  );
}

function hasSelectedElementFilter(
  current: UiInteractionState,
  view: GameViewState
): boolean {
  return selectedReactionSources(current, view).some(({ cardDefinitionId }) =>
    isElementFilter(cardDefinitionId, view.customCards)
  );
}

function reactionCardAvailable(
  current: UiInteractionState,
  view: GameViewState,
  reaction: DeclareReactionView | null,
  cardInstanceId: string
): boolean {
  if (!reaction?.defenseCardInstanceIds.includes(cardInstanceId)) return false;
  return (
    !(reaction.filterOnlyCardInstanceIds ?? []).includes(cardInstanceId) ||
    hasSelectedElementFilter(current, view)
  );
}

function reactionMiracleAvailable(
  current: UiInteractionState,
  view: GameViewState,
  reaction: DeclareReactionView | null,
  learnedMiracleId: string
): boolean {
  if (!reaction?.defenseLearnedMiracleIds.includes(learnedMiracleId)) {
    return false;
  }
  return (
    !(reaction.filterOnlyLearnedMiracleIds ?? []).includes(learnedMiracleId) ||
    hasSelectedElementFilter(current, view)
  );
}

/** Drops selections that were only valid because a now-deselected filter. */
function pruneFilterOnlySelections(
  current: UiInteractionState,
  view: GameViewState
): UiInteractionState {
  const reaction = declareReaction(view);
  if (!reaction || hasSelectedElementFilter(current, view)) return current;
  return {
    ...current,
    selectedDefenseCardIds: current.selectedDefenseCardIds.filter(
      (id) => !(reaction.filterOnlyCardInstanceIds ?? []).includes(id)
    ),
    selectedDefenseLearnedMiracleIds:
      current.selectedDefenseLearnedMiracleIds.filter(
        (id) => !(reaction.filterOnlyLearnedMiracleIds ?? []).includes(id)
      )
  };
}

export function defenseCardStatus(
  current: UiInteractionState,
  view: GameViewState,
  cardInstanceId: string
): ActionSourceStatus {
  const selected = current.selectedDefenseCardIds.includes(cardInstanceId);
  const reaction = declareReaction(view);
  if (current.interactionLocked) {
    return {
      selectable: false,
      selected,
      invalidReason: "コマンドを送信中です"
    };
  }
  const selectable =
    current.mode === "COMPOSING_REACTION" &&
    reactionCardAvailable(current, view, reaction, cardInstanceId);
  const filterOnly = (reaction?.filterOnlyCardInstanceIds ?? []).includes(
    cardInstanceId
  );
  return {
    selectable,
    selected,
    invalidReason:
      selectable || filterOnly ? null : "この攻撃の防御には使用できません"
  };
}

export function defenseMiracleStatus(
  current: UiInteractionState,
  view: GameViewState,
  learnedMiracleId: string
): ActionSourceStatus {
  const selected =
    current.selectedDefenseLearnedMiracleIds.includes(learnedMiracleId);
  const reaction = declareReaction(view);
  if (current.interactionLocked) {
    return {
      selectable: false,
      selected,
      invalidReason: "コマンドを送信中です"
    };
  }
  const selectable =
    current.mode === "COMPOSING_REACTION" &&
    reactionMiracleAvailable(current, view, reaction, learnedMiracleId);
  const filterOnly = (reaction?.filterOnlyLearnedMiracleIds ?? []).includes(
    learnedMiracleId
  );
  return {
    selectable,
    selected,
    invalidReason:
      selectable || filterOnly ? null : "この攻撃の防御には使用できません"
  };
}

export function selectDefenseCard(
  current: UiInteractionState,
  cardInstanceId: string,
  view: GameViewState
): UiInteractionState {
  if (current.interactionLocked || current.mode !== "COMPOSING_REACTION") {
    return current;
  }
  const reaction = declareReaction(view);
  if (!reaction || !reactionCardAvailable(current, view, reaction, cardInstanceId)) {
    if ((reaction?.filterOnlyCardInstanceIds ?? []).includes(cardInstanceId)) {
      return current;
    }
    return {
      ...current,
      selectionInvalidReason: "この神器は今回の防御には使用できません"
    };
  }
  if (current.selectedDefenseCardIds.includes(cardInstanceId)) {
    return pruneFilterOnlySelections(
      {
        ...current,
        selectedDefenseCardIds: current.selectedDefenseCardIds.filter(
          (id) => id !== cardInstanceId
        ),
        selectionInvalidReason: null
      },
      view
    );
  }
  if (
    reaction.maxDefenseCards !== null &&
    current.selectedDefenseCardIds.length >= reaction.maxDefenseCards
  ) {
    return {
      ...current,
      selectionInvalidReason: `防具は最大${reaction.maxDefenseCards}枚までです`
    };
  }
  return {
    ...current,
    selectedDefenseCardIds: [
      ...current.selectedDefenseCardIds,
      cardInstanceId
    ],
    selectionInvalidReason: null
  };
}

export function selectDefenseMiracle(
  current: UiInteractionState,
  learnedMiracleId: string,
  view: GameViewState
): UiInteractionState {
  if (current.interactionLocked || current.mode !== "COMPOSING_REACTION") {
    return current;
  }
  const reaction = declareReaction(view);
  if (!reactionMiracleAvailable(current, view, reaction, learnedMiracleId)) {
    if (
      (reaction?.filterOnlyLearnedMiracleIds ?? []).includes(learnedMiracleId)
    ) {
      return current;
    }
    return {
      ...current,
      selectionInvalidReason: "この奇跡は今回の防御には使用できません"
    };
  }
  if (
    current.selectedDefenseLearnedMiracleIds.includes(learnedMiracleId)
  ) {
    return pruneFilterOnlySelections(
      {
        ...current,
        selectedDefenseLearnedMiracleIds:
          current.selectedDefenseLearnedMiracleIds.filter(
            (id) => id !== learnedMiracleId
          ),
        selectionInvalidReason: null
      },
      view
    );
  }
  return {
    ...current,
    selectedDefenseLearnedMiracleIds: [
      ...current.selectedDefenseLearnedMiracleIds,
      learnedMiracleId
    ],
    selectionInvalidReason: null
  };
}

export function reactionPreview(
  current: UiInteractionState,
  view: GameViewState
): ReactionPreview {
  const reaction = declareReaction(view);
  const sources = selectedReactionSources(current, view);
  const definitions = sources
    .map((source) => visibleDefinition(source, view))
    .filter((definition) => definition !== undefined);
  const totalDefense = current.selectedDefenseCardIds.reduce(
    (total, instanceId) =>
      total + (reaction?.defenseValueByCardInstanceId[instanceId] ?? 0),
    0
  );
  const cutsCost = definitions.some((definition) =>
    definition.instructions.some(
      (instruction) =>
        instruction.kind === "SPECIAL" &&
        instruction.operation === "CUT_COST"
    )
  );
  const requiredMp = cutsCost
    ? 0
    : definitions
        .filter(({ category }) => category === "MIRACLE")
        .reduce((total, definition) => total + (definition.mpCost ?? 0), 0);
  const self = view.players.find(
    ({ playerId }) => playerId === view.self?.playerId
  );
  const invalidReason =
    current.selectionInvalidReason ??
    (!reaction || current.mode !== "COMPOSING_REACTION"
      ? "現在は防御を選択できません"
      : requiredMp > (self?.mp ?? 0)
        ? "MPが不足しています"
        : current.interactionLocked
          ? "コマンドを送信中です"
          : null);
  return {
    reactionId: reaction?.reactionId ?? null,
    totalDefense,
    requiredMp,
    hasSelection: sources.length > 0,
    canSubmit: invalidReason === null,
    invalidReason
  };
}

export function tradePaymentPreview(
  view: GameViewState
): TradePaymentPreview | null {
  const trade = view.self?.tradeConfirmation;
  if (!trade) return null;
  const self = view.players.find(
    ({ playerId }) => playerId === view.self?.playerId
  );
  let remaining = trade.price;
  const money = Math.min(self?.money ?? 0, remaining);
  remaining -= money;
  const mp = Math.min(self?.mp ?? 0, remaining);
  remaining -= mp;
  const hp = Math.min(self?.hp ?? 0, remaining);
  return {
    tradeId: trade.tradeId,
    price: trade.price,
    money,
    mp,
    hp,
    canAfford: trade.canAfford
  };
}

export function lockForCommand(
  current: UiInteractionState,
  commandId: string
): UiInteractionState {
  if (current.interactionLocked) return current;
  return {
    ...current,
    awaitingCommandId: commandId,
    interactionLocked: true
  };
}

export function releaseCommandLock(
  current: UiInteractionState,
  view: GameViewState
): UiInteractionState {
  return synchronizeUiState(
    {
      ...current,
      awaitingCommandId: null,
      interactionLocked: false
    },
    view
  );
}

export function prepareDeclareActionSubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string
): PreparedCommand | null {
  const preview = actionPreview(current, view);
  const actorId = view.self?.playerId;
  const targetPlayerId = current.selectedTargetIds[0];
  if (
    !actorId ||
    !targetPlayerId ||
    current.mode !== "COMPOSING_ACTION" &&
      current.mode !== "CHOOSING_TARGET" ||
    current.inputDeadlineExpired ||
    (!preview.canSubmit && current.awaitingCommandId === null)
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: "DECLARE_ACTION",
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision,
      cardInstanceIds: [...current.selectedActionCardIds],
      learnedMiracleIds: [...current.selectedLearnedMiracleIds],
      targetPlayerId
    }
  };
}

export function prepareExchangeSubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string
): PreparedCommand | null {
  const draft = current.exchangeDraft;
  const actorId = view.self?.playerId;
  const action = view.self?.legalActions.find(
    ({ type }) => type === "EXCHANGE_RESOURCES"
  );
  if (
    !draft ||
    !actorId ||
    action?.type !== "EXCHANGE_RESOURCES" ||
    !action.cardInstanceIds.includes(draft.cardInstanceId) ||
    draft.hp + draft.mp + draft.money !== action.resourceTotal ||
    current.mode !== "COMPOSING_ACTION" ||
    current.interactionLocked ||
    current.inputDeadlineExpired
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: "EXCHANGE_RESOURCES",
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision,
      cardInstanceId: draft.cardInstanceId,
      hp: draft.hp,
      mp: draft.mp,
      money: draft.money
    }
  };
}

export function prepareHandActionSubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string
): PreparedCommand | null {
  const actorId = view.self?.playerId;
  const action = handActionFor(view, current.handActionMode);
  const cardInstanceIds = current.selectedHandActionCardIds;
  if (
    !actorId ||
    !action ||
    cardInstanceIds.length === 0 ||
    !cardInstanceIds.every((id) => action.cardInstanceIds.includes(id)) ||
    current.mode !== "COMPOSING_ACTION" ||
    current.interactionLocked ||
    current.inputDeadlineExpired
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: action.type,
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision,
      cardInstanceIds: [...cardInstanceIds]
    }
  };
}

export function preparePraySubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string
): PreparedCommand | null {
  const actorId = view.self?.playerId;
  const canPray =
    view.self?.legalActions.some(({ type }) => type === "PRAY") ?? false;
  if (
    !actorId ||
    (!canPray && current.awaitingCommandId === null) ||
    current.mode !== "COMPOSING_ACTION" ||
    current.inputDeadlineExpired
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: "PRAY",
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision
    }
  };
}

export function prepareReactionSubmission(
  current: UiInteractionState,
  view: GameViewState,
  createCommandId: () => string,
  forgive = false
): PreparedCommand | null {
  const actorId = view.self?.playerId;
  const reaction = declareReaction(view);
  const preview = reactionPreview(current, view);
  if (
    !actorId ||
    !reaction ||
    current.mode !== "COMPOSING_REACTION" ||
    current.inputDeadlineExpired ||
    (!forgive && !preview.hasSelection) ||
    (!preview.canSubmit && current.awaitingCommandId === null)
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: "DECLARE_REACTION",
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision,
      reactionId: reaction.reactionId,
      defenseCardInstanceIds: forgive
        ? []
        : [...current.selectedDefenseCardIds],
      defenseLearnedMiracleIds: forgive
        ? []
        : [...current.selectedDefenseLearnedMiracleIds]
    }
  };
}

export function prepareBuyConfirmation(
  current: UiInteractionState,
  view: GameViewState,
  accept: boolean,
  createCommandId: () => string
): PreparedCommand | null {
  const actorId = view.self?.playerId;
  const trade = view.self?.tradeConfirmation;
  const legalTrade = view.self?.legalActions.find(
    (action) =>
      action.type === "CONFIRM_BUY" && action.tradeId === trade?.tradeId
  );
  if (
    !actorId ||
    !trade ||
    legalTrade?.type !== "CONFIRM_BUY" ||
    current.mode !== "CONFIRMING_TRADE" ||
    current.inputDeadlineExpired ||
    (accept && !legalTrade.canAfford && current.awaitingCommandId === null)
  ) {
    return null;
  }
  const commandId = current.awaitingCommandId ?? createCommandId();
  return {
    ui: lockForCommand(current, commandId),
    command: {
      type: "CONFIRM_BUY",
      matchId: view.matchId,
      commandId,
      actorId,
      expectedRevision: view.revision,
      tradeId: trade.tradeId,
      accept
    }
  };
}
