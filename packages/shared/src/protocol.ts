import type { CustomCard } from "./custom-card.ts";
import type { DeckPreset } from "./deck-preset.ts";
import type {
  AttackState,
  CardInstance,
  CommandErrorCode,
  CustomEffectQuestion,
  DomainEvent,
  GamePhase,
  LearnedMiracle,
  MatchResult,
  MatchState,
  PlayerState
} from "./model.ts";

export type LegalActionView =
  | { type: "PRAY" }
  | { type: "SURRENDER" }
  | {
      type: "DECLARE_ACTION";
      cardInstanceIds: string[];
      learnedMiracleIds: string[];
      additiveCardInstanceIds: string[];
      additiveLearnedMiracleIds: string[];
      targetPlayerIds: string[];
    }
  | { type: "DISCARD"; cardInstanceIds: string[] }
  | { type: "SACRIFICE"; cardInstanceIds: string[] }
  | {
      type: "EXCHANGE_RESOURCES";
      cardInstanceIds: string[];
      resourceTotal: number;
    }
  | {
      type: "SELL_CARD";
      cardInstanceIds: string[];
      productCardInstanceIds: string[];
      targetPlayerIds: string[];
    }
  | {
      type: "DECLARE_BUY";
      cardInstanceIds: string[];
      targetPlayerIds: string[];
    }
  | {
      type: "CONFIRM_BUY";
      tradeId: string;
      offeredCardInstanceId: string;
      price: number;
      canAfford: boolean;
    }
  | {
      type: "DECLARE_REACTION";
      reactionId: string;
      defenseCardInstanceIds: string[];
      defenseValueByCardInstanceId: Record<string, number>;
      defenseLearnedMiracleIds: string[];
      /** Selectable only while an element-filter card is also selected. */
      filterOnlyCardInstanceIds?: string[];
      filterOnlyLearnedMiracleIds?: string[];
      maxDefenseCards: number | null;
      canForgive: true;
    };

export type CardInstanceView = CardInstance;
export type LearnedMiracleView = LearnedMiracle;

export type PlayerPublicView = Pick<
  PlayerState,
  | "playerId"
  | "displayName"
  | "teamId"
  | "hp"
  | "mp"
  | "money"
  | "alive"
  | "calamities"
  | "guardian"
  | "lastingEffects"
> & {
  seatIndex: number;
  /** 0-based position in the match turn order (absent in legacy views). */
  turnOrderIndex?: number;
  controller: PlayerState["controller"];
  connectionState: "CONNECTED" | "DISCONNECTED";
  handCount: number;
  learnedMiracleCount: number;
  lastMiracleCardDefinitionId?: string | null;
};

export type SelfPrivateView = {
  playerId: string;
  hand: CardInstanceView[];
  learnedMiracles: LearnedMiracleView[];
  legalActions: LegalActionView[];
  tradeConfirmation: {
    tradeId: string;
    targetPlayerId: string;
    offeredCard: CardInstanceView;
    price: number;
    canAfford: boolean;
  } | null;
};

export type MatchResultView = MatchResult;

export type SaleProductView = {
  cardInstanceId: string;
  cardDefinitionId: string;
};

export type PendingAttackView = Pick<
  AttackState,
  | "attackId"
  | "reactionId"
  | "seriesId"
  | "attackNumber"
  | "totalAttacks"
  | "targetIndex"
  | "totalTargets"
  | "attackKind"
  | "actorId"
  | "targetPlayerId"
  | "sourceCardDefinitionIds"
  | "element"
  | "power"
  | "hit"
> & {
  /** How many times this attack has been redirected so far. */
  reactionDepth?: number;
  saleProduct: SaleProductView | null;
  /** Present while a custom effect waits for the target's answer. */
  customEffect?: CustomEffectQuestion;
};

/** A buy offer awaiting the buyer's decision; public to every viewer. */
export type PendingTradeView = {
  tradeId: string;
  actorId: string;
  targetPlayerId: string;
  offeredCardDefinitionId: string;
  price: number;
};

export type GameViewState = {
  matchId: string;
  matchMode: MatchState["mode"];
  /**
   * The custom cards that can be granted in this match, equal for all viewers.
   * Absent when there are none.
   */
  customCards?: CustomCard[];
  /**
   * Set instead of `customCards` when the match has some, but the receiver said
   * that it keeps the ones it was sent before. They never change in a match.
   */
  customCardsOmitted?: true;
  revision: number;
  phase: GamePhase;
  gfCount: number;
  endTimeAt: number | null;
  activePlayerId: string | null;
  actingPlayerId: string | null;
  targetPlayerIds: string[];
  pendingAttack: PendingAttackView | null;
  pendingTrade: PendingTradeView | null;
  players: PlayerPublicView[];
  self: SelfPrivateView | null;
  result: MatchResultView | null;
  inputDeadlineAt: string | null;
};

export type CommandApiTransportErrorCode =
  | "INVALID_REQUEST"
  | "UNAUTHENTICATED"
  | "MATCH_NOT_FOUND"
  | "RATE_LIMITED";

export type CommandApiErrorCode =
  | CommandErrorCode
  | CommandApiTransportErrorCode;

export type GameCommandApiSuccess = {
  ok: true;
  commandId: string;
  duplicate: boolean;
  eventSeq: number;
  snapshot: GameViewState;
};

export type GameCommandApiFailure = {
  ok: false;
  commandId: string | null;
  code: CommandApiErrorCode;
  message: string;
  eventSeq: number | null;
  snapshot: GameViewState | null;
};

/**
 * A command request with this header set to `known` gets a view without the
 * custom cards, because the client keeps those of this match.
 */
export const CUSTOM_CARDS_HEADER = "x-goodfield-custom-cards";

export type GameCommandApiResponse =
  | GameCommandApiSuccess
  | GameCommandApiFailure;

/**
 * The deck in every online room view. The lobby polls that view, so the cards
 * are fetched separately, only when `contentKey` differs from the known one.
 */
export type OnlineRoomDeckSummary = Pick<
  DeckPreset,
  "presetId" | "name" | "description"
> & {
  contentKey: string;
};

export type OnlineRoomDeckDetails =
  & OnlineRoomDeckSummary
  & Pick<DeckPreset, "cards">
  /** The custom cards listed in `cards`; absent when there are none. */
  & { customCards?: CustomCard[] };

/** The answer to GET /api/rooms/{roomId}/images. */
export type OnlineRoomImages = {
  /** The pictures of the custom cards in the room deck. */
  imageIds: string[];
  /** Those the server does not have, because the host has yet to send them. */
  missingImageIds: string[];
  /** Whether the asking player is the host, who sends them. */
  mayUpload: boolean;
};

export type MatchSyncRequest = {
  type: "SYNC_MATCH";
  matchId: string;
  lastEventSeq: number | null;
  /**
   * The client keeps the custom cards of the match. The first answer and every
   * full snapshot still have them, later event batches do not.
   */
  keepsCustomCards?: boolean;
};

export type RealtimeViewer =
  | { kind: "PLAYER"; playerId: string }
  | { kind: "SPECTATOR" };

export type RealtimeEventBatch = {
  type: "EVENT_BATCH";
  matchId: string;
  afterEventSeq: number;
  eventSeq: number;
  events: DomainEvent[];
  snapshot: GameViewState;
  /** When the server sent this, to correct a client clock that is off. */
  serverTime?: string;
};

export type FullSnapshotReason =
  | "INITIAL_SYNC"
  | "EVENT_HISTORY_UNAVAILABLE"
  | "CLIENT_AHEAD";

export type RealtimeFullSnapshot = {
  type: "FULL_SNAPSHOT";
  matchId: string;
  eventSeq: number;
  reason: FullSnapshotReason;
  recentEvents: DomainEvent[];
  snapshot: GameViewState;
  /** When the server sent this, to correct a client clock that is off. */
  serverTime?: string;
};

export type RealtimeSyncErrorCode =
  | "INVALID_REQUEST"
  | "UNAUTHENTICATED"
  | "MATCH_NOT_FOUND"
  | "VIEWER_NOT_ALLOWED";

export type RealtimeSyncError = {
  type: "SYNC_ERROR";
  matchId: string | null;
  code: RealtimeSyncErrorCode;
  message: string;
};

export type RealtimeMatchMessage =
  | RealtimeEventBatch
  | RealtimeFullSnapshot
  | RealtimeSyncError;

export type PublicMatchState = Omit<
  MatchState,
  | "deck"
  | "players"
  | "rng"
  | "randomLog"
  | "processedCommands"
  | "postTurnAutomatic"
  | "phenomenonAutomatic"
  | "pendingAction"
  | "customEffectRun"
>;
