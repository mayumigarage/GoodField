import { findCardDefinition } from "../../shared/src/custom-card.ts";
import type { CustomCard } from "../../shared/src/custom-card.ts";
import {
  deckSelectionFor,
  grantableCustomCards,
  officialDeckPreset
} from "../../shared/src/deck-preset.ts";
import type {
  DeckCardEntry,
  DeckPreset,
  DeckSelection
} from "../../shared/src/deck-preset.ts";
import type { GameCommand } from "../../shared/src/model.ts";
import type {
  GameCommandApiResponse,
  GameViewState,
  OnlineRoomDeckDetails,
  OnlineRoomDeckSummary
} from "../../shared/src/protocol.ts";
import {
  cardText,
  customCardSummary,
  findCustomCard,
  renderCustomCardArt
} from "./card-view.ts";
import { renderHideSharedImagesControl } from "./custom-image-sharing.ts";
import {
  CUSTOM_CARD_MARK,
  DECK_CATEGORIES,
  deckShareText,
  escapeHtml,
  renderDeckOptions,
  sameCustomCards
} from "./deck-view.ts";
import { renderSoundControl } from "./sound-control.ts";

export type OnlineRoomSeat = {
  seatIndex: number;
  controller: "HUMAN" | "CPU" | null;
  participantId: string | null;
  displayName: string | null;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
  teamId: "TEAM_1" | "TEAM_2" | "TEAM_3" | "TEAM_4" | null;
};

export type OnlineRoom = {
  roomId: string;
  hostParticipantId: string;
  accessMode: "PASSPHRASE" | "INVITATION";
  status: "OPEN" | "STARTING" | "STARTED" | "EXPIRED";
  seatCount: number;
  allowSpectators: boolean;
  endTimeThreshold: 1 | 50 | 75 | 100 | 150 | null;
  deck: OnlineRoomDeckSummary;
  createdAt: string;
  expiresAt: string;
  matchId: string | null;
  seats: OnlineRoomSeat[];
  canStart: boolean;
};

export type OnlineAdmission = {
  room: OnlineRoom;
  participantId: string | null;
  rejoinToken?: string | null;
  csrfToken: string;
  inviteUrl?: string;
  snapshot?: GameViewState | null;
};

type ApiErrorBody = {
  ok?: false;
  code?: string;
  message?: string;
};

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export type OnlineRoomTransport = {
  create(input: {
    displayName: string;
    passphrase?: string;
    seatCount: number;
    cpuCount: number;
    allowSpectators: boolean;
    deck?: DeckSelection;
    requestId: string;
  }): Promise<OnlineAdmission>;
  join(input: {
    displayName: string;
    passphrase: string;
    requestId: string;
  }): Promise<OnlineAdmission>;
  joinInvitation(
    roomId: string,
    input: {
      displayName: string;
      inviteCode: string;
      requestId: string;
    }
  ): Promise<OnlineAdmission>;
  rejoin(
    roomId: string,
    input: {
      participantId: string;
      rejoinToken: string;
      requestId: string;
    }
  ): Promise<OnlineAdmission>;
  view(roomId: string): Promise<OnlineRoom>;
  ready(
    roomId: string,
    csrfToken: string,
    ready: boolean,
    /** The deck on screen. The server refuses if the room has another one. */
    deckContentKey?: string
  ): Promise<OnlineRoom>;
  returnToLobby(
    roomId: string,
    csrfToken: string
  ): Promise<OnlineRoom>;
  setSeat(
    roomId: string,
    csrfToken: string,
    seatIndex: number,
    controller: "CPU" | null
  ): Promise<OnlineRoom>;
  setTeam(
    roomId: string,
    csrfToken: string,
    teamId: OnlineRoomSeat["teamId"]
  ): Promise<OnlineRoom>;
  setEntry(
    roomId: string,
    csrfToken: string,
    entered: boolean
  ): Promise<OnlineRoom>;
  shuffleTeams(
    roomId: string,
    csrfToken: string
  ): Promise<OnlineRoom>;
  setEndTime(
    roomId: string,
    csrfToken: string,
    endTimeThreshold: 1 | 50 | 75 | 100 | 150
  ): Promise<OnlineRoom>;
  deck(roomId: string): Promise<OnlineRoomDeckDetails>;
  setDeck(
    roomId: string,
    csrfToken: string,
    deck: DeckSelection
  ): Promise<OnlineRoom>;
  leave(
    roomId: string,
    csrfToken: string
  ): Promise<OnlineRoom | null>;
  start(
    roomId: string,
    csrfToken: string,
    requestId: string
  ): Promise<{
    room: OnlineRoom;
    matchId: string;
    snapshot: GameViewState;
  }>;
  match(roomId: string): Promise<GameViewState>;
  sendCommand(
    matchId: string,
    csrfToken: string,
    command: GameCommand
  ): Promise<GameCommandApiResponse>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function json(response: Response): Promise<unknown> {
  try {
    return await response.json() as unknown;
  } catch {
    return null;
  }
}

async function requireSuccess<T>(
  response: Response,
  fallback: string
): Promise<T> {
  const body = await json(response);
  if (!response.ok || !isRecord(body) || body.ok !== true) {
    const failure = isRecord(body) ? body as ApiErrorBody : null;
    const localized = failure?.code
      ? ({
          SESSION_EXPIRED:
            "セッションの期限が切れました。合言葉を唱えて再参加してください。",
          ROOM_NOT_FOUND:
            "その合言葉の部屋は見つかりませんでした。",
          PASSPHRASE_IN_USE:
            "その合言葉の部屋はすでにあります。「唱える」から参加してください。",
          ROOM_FULL:
            "このルームは満席です。空席ができるまで参加できません。",
          ROOM_STARTED:
            "このルームは開始済みです。観戦許可がある場合は観戦してください。",
          DUPLICATE_PARTICIPANT:
            "同じ参加者が別タブで接続済みです。元のタブへ戻るか再参加してください。",
          DECK_CHANGED:
            "デッキが変更されました。内容を確認してから、もう一度「準備完了」を押してください。",
          ROOM_EXPIRED:
            "このルームは期限切れです。新しい合言葉で部屋を作ってください。"
        } as Readonly<Record<string, string>>)[failure.code]
      : undefined;
    const error = new Error(
      localized ??
      (typeof failure?.message === "string"
        ? failure.message
        : fallback)
    );
    error.name =
      typeof failure?.code === "string" ? failure.code : "OnlineRoomError";
    throw error;
  }
  return body as T;
}

function csrfHeaders(csrfToken: string): HeadersInit {
  return {
    "content-type": "application/json",
    "x-goodfield-csrf": csrfToken
  };
}

export function createOnlineRoomTransport(
  fetcher: FetchLike = fetch
): OnlineRoomTransport {
  const post = (
    path: string,
    body: unknown,
    csrfToken?: string
  ): Promise<Response> =>
    fetcher(path, {
      method: "POST",
      credentials: "same-origin",
      headers:
        csrfToken === undefined
          ? { "content-type": "application/json" }
          : csrfHeaders(csrfToken),
      body: JSON.stringify(body)
    });
  return {
    async create(input) {
      return requireSuccess<OnlineAdmission>(
        await post("/api/rooms", input),
        "オンラインルームを作成できませんでした。"
      );
    },
    async join(input) {
      return requireSuccess<OnlineAdmission>(
        await post("/api/rooms/join", input),
        "ルームへ参加できませんでした。"
      );
    },
    async joinInvitation(roomId, input) {
      return requireSuccess<OnlineAdmission>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/join`,
          input
        ),
        "招待ルームへ参加できませんでした。"
      );
    },
    async rejoin(roomId, input) {
      return requireSuccess<OnlineAdmission>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/rejoin`,
          input
        ),
        "ルームへ再参加できませんでした。"
      );
    },
    async view(roomId) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await fetcher(`/api/rooms/${encodeURIComponent(roomId)}`, {
          credentials: "same-origin"
        }),
        "ルームの状態を取得できませんでした。"
      );
      return body.room;
    },
    async ready(roomId, csrfToken, ready, deckContentKey) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/ready`,
          { ready, deckContentKey },
          csrfToken
        ),
        "準備状態を更新できませんでした。"
      );
      return body.room;
    },
    async returnToLobby(roomId, csrfToken) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/lobby`,
          {},
          csrfToken
        ),
        "ロビーへ戻れませんでした。"
      );
      return body.room;
    },
    async setSeat(roomId, csrfToken, seatIndex, controller) {
      const response = await fetcher(
        `/api/rooms/${encodeURIComponent(roomId)}/seats/${seatIndex}`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: csrfHeaders(csrfToken),
          body: JSON.stringify({ controller })
        }
      );
      const body = await requireSuccess<{ room: OnlineRoom }>(
        response,
        "席を更新できませんでした。"
      );
      return body.room;
    },
    async setTeam(roomId, csrfToken, teamId) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/team`,
          { teamId },
          csrfToken
        ),
        "チームを変更できませんでした。"
      );
      return body.room;
    },
    async setEntry(roomId, csrfToken, entered) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/entry`,
          { entered },
          csrfToken
        ),
        entered
          ? "参加者リストへエントリーできませんでした。"
          : "参加者リストから退出できませんでした。"
      );
      return body.room;
    },
    async shuffleTeams(roomId, csrfToken) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/shuffle-teams`,
          {},
          csrfToken
        ),
        "チームをシャッフルできませんでした。"
      );
      return body.room;
    },
    async setEndTime(
      roomId,
      csrfToken,
      endTimeThreshold
    ) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/end-time`,
          { endTimeThreshold },
          csrfToken
        ),
        "終末の時を変更できませんでした。"
      );
      return body.room;
    },
    async deck(roomId) {
      const body = await requireSuccess<{ deck: OnlineRoomDeckDetails }>(
        await fetcher(`/api/rooms/${encodeURIComponent(roomId)}/deck`, {
          credentials: "same-origin"
        }),
        "デッキの内容を取得できませんでした。"
      );
      return body.deck;
    },
    async setDeck(roomId, csrfToken, deck) {
      const body = await requireSuccess<{ room: OnlineRoom }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/deck`,
          { deck },
          csrfToken
        ),
        "デッキを変更できませんでした。"
      );
      return body.room;
    },
    async leave(roomId, csrfToken) {
      const body = await requireSuccess<{ room: OnlineRoom | null }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/leave`,
          {},
          csrfToken
        ),
        "ルームから退出できませんでした。"
      );
      return body.room;
    },
    async start(roomId, csrfToken, requestId) {
      return requireSuccess<{
        room: OnlineRoom;
        matchId: string;
        snapshot: GameViewState;
      }>(
        await post(
          `/api/rooms/${encodeURIComponent(roomId)}/start`,
          { requestId },
          csrfToken
        ),
        "試合を開始できませんでした。"
      );
    },
    async match(roomId) {
      const body = await requireSuccess<{ snapshot: GameViewState }>(
        await fetcher(
          `/api/rooms/${encodeURIComponent(roomId)}/match`,
          { credentials: "same-origin" }
        ),
        "試合へ接続できませんでした。"
      );
      return body.snapshot;
    },
    async sendCommand(matchId, csrfToken, command) {
      const response = await post(
        `/api/matches/${encodeURIComponent(matchId)}/commands`,
        command,
        csrfToken
      );
      const body = await json(response);
      if (!isRecord(body) || typeof body.ok !== "boolean") {
        throw new Error("サーバーから不正な応答を受け取りました。");
      }
      return body as GameCommandApiResponse;
    }
  };
}

export function renderDeckContents(
  cards: readonly DeckCardEntry[],
  customCards: readonly CustomCard[] = []
): string {
  const renderEntry = ({ cardDefinitionId, weight }: DeckCardEntry): string => {
    const custom = findCustomCard(cardDefinitionId, customCards);
    const name = escapeHtml(cardText(cardDefinitionId, customCards).name);
    const share = deckShareText(weight, totalWeight);
    // Nobody but its author can know a custom card, so its effect is listed.
    return custom
      ? `<li class="lobby-deck__custom">${
          renderCustomCardArt(custom, "lobby-deck__art")
        }<span>${name}${CUSTOM_CARD_MARK}
          <small>${escapeHtml(customCardSummary(custom))}</small></span>
          <span>${share}</span></li>`
      : `<li><span>${name}</span>
          <span>${share}</span></li>`;
  };
  const weightOf = (entries: readonly DeckCardEntry[]): number =>
    entries.reduce((sum, { weight }) => sum + weight, 0);
  const totalWeight = weightOf(cards);
  return DECK_CATEGORIES.map(({ label, category }) => {
    const entries = cards
      .filter(
        ({ cardDefinitionId }) =>
          findCardDefinition(cardDefinitionId, customCards)?.category ===
            category
      )
      .sort((left, right) => right.weight - left.weight);
    if (entries.length === 0) return "";
    return `
      <h3>${label}
        <small>${entries.length}種 ${
          deckShareText(weightOf(entries), totalWeight)
        }</small>
      </h3>
      <ul>${entries.map(renderEntry).join("")}</ul>
    `;
  }).join("");
}

export type LobbyDeckState = {
  /** Whether this viewer may change the deck now. */
  editable: boolean;
  contentsOpen: boolean;
  /** Null until the contents of the current deck have been loaded. */
  contents: OnlineRoomDeckDetails | null;
  /** The decks saved in this browser. */
  userDecks?: readonly DeckPreset[];
};

/** The saved deck that the room deck was probably taken from. */
function savedDeckLike(
  deck: OnlineRoomDeckSummary,
  userDecks: readonly DeckPreset[]
): DeckPreset | undefined {
  return userDecks.find(({ presetId, name, description }) =>
    presetId === deck.presetId &&
    name === deck.name &&
    description === deck.description
  );
}

/**
 * Whether the room still has the cards of the saved deck, both sorted by ID.
 * Rooms do not show custom cards that are never granted, so those are ignored.
 */
function sameCards(saved: DeckPreset, room: OnlineRoomDeckDetails): boolean {
  return saved.cards.length === room.cards.length &&
    saved.cards.every(({ cardDefinitionId, weight }, index) =>
      cardDefinitionId === room.cards[index]?.cardDefinitionId &&
      weight === room.cards[index]?.weight
    ) &&
    sameCustomCards(
      grantableCustomCards(saved).customCards ?? [],
      room.customCards ?? []
    );
}

export function renderLobbyDeck(
  deck: OnlineRoomDeckSummary,
  state: LobbyDeckState
): string {
  const userDecks = state.userDecks ?? [];
  const saved = savedDeckLike(deck, userDecks);
  // A saved deck edited since is another deck: the room keeps its own copy.
  const selectable =
    officialDeckPreset(deck.presetId) !== null ||
    (
      saved !== undefined &&
      state.contents !== null &&
      sameCards(saved, state.contents)
    );
  return `
    <section class="lobby-deck" aria-label="デッキ">
      ${
        state.editable
          ? `<label class="lobby-deck__name">
              <span>デッキ</span>
              <select data-lobby-deck-select>
                ${
                  selectable
                    ? ""
                    : `<option value="" selected disabled>${
                        escapeHtml(deck.name)
                      }（この部屋の内容）</option>`
                }
                ${renderDeckOptions(
                  selectable ? deck.presetId : null,
                  userDecks
                )}
              </select>
            </label>`
          : `<p class="lobby-deck__name">
              <span>デッキ</span>
              <strong>${escapeHtml(deck.name)}</strong>
            </p>`
      }
      <p class="lobby-deck__description">${escapeHtml(deck.description)}</p>
      <details data-lobby-deck-details${state.contentsOpen ? " open" : ""}>
        <summary data-lobby-deck-summary>カードの内訳</summary>
        <div class="lobby-deck__contents" data-lobby-deck-contents
          tabindex="0" role="region" aria-label="カードの内訳">${
            state.contents === null
              ? "<p>読み込んでいます…</p>"
              : renderDeckContents(
                  state.contents.cards,
                  state.contents.customCards
                ) + (
                  state.contents.customCards?.some(({ imageId }) => imageId)
                    ? renderHideSharedImagesControl()
                    : ""
                )
          }</div>
      </details>
    </section>
  `;
}

/** Scrollable areas that keep their position when the lobby is rebuilt. */
const SCROLL_SELECTORS = [
  ".online-lobby",
  "[data-lobby-deck-contents]"
] as const;

/** Controls that keep keyboard focus when the lobby is rebuilt. */
const REFOCUS_SELECTORS = [
  "[data-lobby-deck-select]",
  "[data-lobby-deck-summary]",
  "[data-lobby-deck-contents]",
  "[data-hide-shared-images]",
  "[data-end-time]"
] as const;

function requestId(): string {
  return `browser-${globalThis.crypto.randomUUID()}`;
}

export type OnlineLobbyMount = {
  update: (room: OnlineRoom) => void;
  dispose: () => void;
};

export type OnlineLobbyMountOptions = {
  roomId: string;
  participantId: string | null;
  csrfToken: string;
  inviteUrl?: string;
  passphrase?: string;
  transport?: OnlineRoomTransport;
  pollIntervalMs?: number;
  clipboard?: Pick<Clipboard, "writeText">;
  /** The decks saved in this browser, read again for every rendering. */
  userDecks?: () => readonly DeckPreset[];
  /** Called with every room that is shown, also when it did not change. */
  onShow?: (room: OnlineRoom) => void;
  onStarted: (snapshot: GameViewState, matchId: string) => void;
  onLeave?: () => void;
  /** The match started without this viewer and cannot be watched. */
  onShutOut?: (message: string) => void;
  onOpenDebugPlayer?: () => void;
  onError?: (message: string) => void;
};

export function mountOnlineLobby(
  root: HTMLElement,
  initialRoom: OnlineRoom,
  options: OnlineLobbyMountOptions
): OnlineLobbyMount {
  const transport = options.transport ?? createOnlineRoomTransport();
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const clipboard = options.clipboard ?? navigator.clipboard;
  let room = initialRoom;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let busy = false;
  let renderedRoom = "";
  let deckContentsOpen = false;
  let deckContents: OnlineRoomDeckDetails | null = null;
  let loadingDeckKey: string | null = null;
  let failedDeckKey: string | null = null;
  /** Contents are also needed to tell whether a saved deck is in use. */
  let compareSavedDeck = false;

  const report = (error: unknown): void => {
    options.onError?.(
      error instanceof Error
        ? error.message
        : "ルーム操作に失敗しました。"
    );
  };

  const loadDeckContents = (): void => {
    const { contentKey } = room.deck;
    if (
      !(
        deckContentsOpen ||
        (compareSavedDeck && failedDeckKey !== contentKey)
      ) ||
      deckContents?.contentKey === contentKey ||
      loadingDeckKey === contentKey
    ) {
      return;
    }
    loadingDeckKey = contentKey;
    void transport.deck(room.roomId)
      .then((deck) => {
        deckContents = deck;
        if (!disposed) render();
      })
      .catch((error: unknown) => {
        failedDeckKey = contentKey;
        if (!deckContentsOpen) return;
        // Closing the panel lets the player retry by opening it again.
        deckContentsOpen = false;
        report(error);
        if (!disposed) render();
      })
      .finally(() => {
        if (loadingDeckKey === contentKey) loadingDeckKey = null;
      });
  };

  const render = (): void => {
    const focusedSelector = REFOCUS_SELECTORS.find((selector) => {
      const element = root.querySelector(selector);
      return element !== null &&
        element === element.ownerDocument.activeElement;
    });
    const scrollTops = SCROLL_SELECTORS.map(
      (selector) => root.querySelector(selector)?.scrollTop ?? 0
    );
    renderedRoom = JSON.stringify(room);
    options.onShow?.(room);
    const ownSeat = room.seats.find(
      (seat) => seat.participantId === options.participantId
    );
    const isHost =
      room.hostParticipantId === options.participantId ||
      (ownSeat?.isHost ?? false);
    const hiddenBrawl = room.accessMode === "PASSPHRASE";
    const deckEditable = isHost && room.status === "OPEN";
    const userDecks = deckEditable ? options.userDecks?.() ?? [] : [];
    compareSavedDeck = savedDeckLike(room.deck, userDecks) !== undefined;
    const deckMarkup = renderLobbyDeck(room.deck, {
      editable: deckEditable,
      userDecks,
      contentsOpen: deckContentsOpen,
      contents:
        deckContents?.contentKey === room.deck.contentKey
          ? deckContents
          : null
    });
    const seats = room.seats.map((seat) => `
      <li class="lobby-seat${
        seat.participantId === options.participantId
          ? " lobby-seat--self"
          : ""
      }${seat.participantId === null ? " lobby-seat--empty" : ""}">
        <span class="lobby-seat__number">席 ${seat.seatIndex + 1}</span>
        <strong>${escapeHtml(
          seat.displayName ??
            (seat.controller === "CPU" ? "CPU" : "空席")
        )}</strong>
        <span class="lobby-seat__state">${
          hiddenBrawl
            ? seat.participantId === null
              ? "参加待ち"
              : seat.teamId === null
                ? "個人戦"
                : `チーム ${seat.teamId.slice(-1)}`
            : seat.controller === "CPU"
              ? "CPU"
              : seat.ready
                ? "準備完了"
                : seat.participantId
                  ? "準備中"
                  : "参加待ち"
        }</span>
        ${seat.isHost ? '<span class="lobby-seat__host">ホスト</span>' : ""}
        ${
          !hiddenBrawl &&
          isHost &&
          seat.participantId === null
            ? `<button type="button" data-seat="${seat.seatIndex}"
                 data-controller="${seat.controller === "CPU" ? "EMPTY" : "CPU"}">
                 ${seat.controller === "CPU" ? "空席に戻す" : "CPUにする"}
               </button>`
            : ""
        }
      </li>
    `).join("");
    root.innerHTML = `
      <section class="gf-site-frame gf-site-frame--lobby"
        aria-labelledby="online-lobby-title">
        <header class="gf-chrome-bar gf-chrome-bar--top">
          <button type="button"
            class="gf-chrome-bar__slot gf-chrome-bar__slot--back"
            data-leave-lobby aria-label="前の画面へ戻る">←</button>
          <strong class="gf-chrome-bar__title">${
            hiddenBrawl ? "隠れ乱闘" : "対戦ルーム"
          }</strong>
          <a class="gf-chrome-bar__slot" href="/rulebook"
            aria-label="教典を開く">
            <span class="gf-book-icon" aria-hidden="true"></span>
            教典
          </a>
        </header>
        <div class="gf-stage gf-stage--lobby">
          <section class="online-lobby${
            hiddenBrawl ? " online-lobby--hidden" : ""
          }">
            <header class="online-lobby__status">
              <p class="eyebrow">${
                hiddenBrawl
                  ? "合言葉で集まるオンライン対戦"
                  : "招待制オンライン対戦"
              }</p>
              <h1 id="online-lobby-title">${
                hiddenBrawl ? "隠れ乱闘" : "対戦ルーム"
              }</h1>
              <p aria-live="polite">${
                room.status === "OPEN"
                  ? hiddenBrawl
                    ? "参加者を待っています"
                    : "参加者の準備を待っています"
                  : room.status === "STARTING"
                    ? "試合を準備しています…"
                    : room.status === "STARTED"
                      ? "試合が始まりました"
                      : "このルームは期限切れです"
              }</p>
            </header>
            ${
          options.inviteUrl && isHost
            ? `<div class="invite-row">
                <label>招待URL
                  <input readonly value="${escapeHtml(options.inviteUrl)}"
                    aria-label="招待URL">
                </label>
                <button type="button" data-copy-invite>コピー</button>
              </div>`
            : ""
        }
        ${
          hiddenBrawl && options.participantId
            ? `<div class="hidden-brawl-arena">
                <section class="hidden-brawl-choice hidden-brawl-choice--solo"
                  aria-labelledby="entry-toggle-title">
                  <h2 id="entry-toggle-title">エントリー</h2>
                  <button type="button" data-entry-toggle
                    aria-pressed="${String(ownSeat !== undefined)}"
                    aria-label="${
                      ownSeat
                        ? "参加者リストから退出する"
                        : "参加者リストへエントリーする"
                    }">
                    <span aria-hidden="true">●</span>
                  </button>
                </section>
                ${deckMarkup}
                <ol class="lobby-seats" aria-label="参加者一覧">
                  ${seats}
                </ol>
                <section class="hidden-brawl-choice hidden-brawl-choice--teams"
                  aria-labelledby="team-battle-title">
                  <h2 id="team-battle-title">チーム戦</h2>
                  <div class="hidden-brawl-teams">
                    ${[
                      ["TEAM_1", "▲"],
                      ["TEAM_2", "▼"],
                      ["TEAM_3", "◆"],
                      ["TEAM_4", "■"]
                    ].map(([teamId, symbol]) =>
                      `<button type="button"
                        data-team-choice="${teamId}"
                        data-team="${teamId}"
                        ${ownSeat ? "" : "disabled"}
                        aria-pressed="${String(ownSeat?.teamId === teamId)}"
                        aria-label="チーム ${teamId?.slice(-1)}を選ぶ">
                        ${symbol}
                      </button>`
                    ).join("")}
                  </div>
                </section>
                <label class="hidden-brawl-end-time">
                  <span>終末の時</span>
                  <select data-end-time ${isHost ? "" : "disabled"}>
                    ${[50, 75, 100, 150].map((value) =>
                      `<option value="${value}"${
                        room.endTimeThreshold === value ? " selected" : ""
                      }>G.F.${value}</option>`
                    ).join("")}
                  </select>
                </label>
                <div class="hidden-brawl-main-actions">
                  ${isHost
                    ? `<button type="button" data-shuffle-teams>
                         チームをシャッフル
                       </button>
                       <button type="button" data-start
                         ${room.canStart ? "" : "disabled"}>
                         戦いを始める
                       </button>`
                    : '<p class="hidden-brawl-waiting">主催者の開始を待っています</p>'}
                </div>
                ${options.onOpenDebugPlayer
                  ? `<button type="button" class="hidden-brawl-debug"
                       data-open-debug-player>
                       デバッグ：2人目を開く
                     </button>`
                  : ""}
              </div>`
            : `${deckMarkup}
              <ol class="lobby-seats" aria-label="参加者一覧">${seats}</ol>`
        }
        <div class="lobby-actions${hiddenBrawl ? " sr-only" : ""}">
          ${
            room.accessMode === "INVITATION" && ownSeat
              ? `<button type="button" data-ready>
                   ${ownSeat.ready ? "準備を取り消す" : "準備完了"}
                 </button>`
              : ""
          }
          ${
            isHost && !hiddenBrawl
              ? `<button type="button" data-start
                   ${room.canStart ? "" : "disabled"}>
                   試合を開始
                 </button>`
              : ""
          }
        </div>
          </section>
        </div>
        <footer class="gf-chrome-bar gf-chrome-bar--bottom">
          <span class="gf-chrome-bar__left">${escapeHtml(
            ownSeat?.displayName ?? "観戦者"
          )}</span>
          <span class="gf-lobby-broadcast">▤ 全体にお告げ</span>
          ${renderSoundControl()}
        </footer>
      </section>
    `;

    root.querySelector("[data-leave-lobby]")?.addEventListener(
      "click",
      () => {
        if (busy) return;
        busy = true;
        void transport.leave(room.roomId, options.csrfToken)
          .then(() => options.onLeave?.())
          .catch(report)
          .finally(() => {
            busy = false;
          });
      }
    );
    root.querySelector("[data-open-debug-player]")?.addEventListener(
      "click",
      () => options.onOpenDebugPlayer?.()
    );
    root.querySelector("[data-copy-invite]")?.addEventListener(
      "click",
      () => {
        if (!options.inviteUrl) return;
        void clipboard.writeText(options.inviteUrl).catch(report);
      }
    );
    root.querySelector("[data-copy-passphrase]")?.addEventListener(
      "click",
      () => {
        if (!options.passphrase) return;
        void clipboard.writeText(options.passphrase).catch(report);
      }
    );
    root.querySelector("[data-entry-toggle]")?.addEventListener(
      "click",
      () => {
        if (busy) return;
        busy = true;
        void transport.setEntry(
          room.roomId,
          options.csrfToken,
          ownSeat === undefined
        ).then(update).catch(report).finally(() => {
          busy = false;
        });
      }
    );
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      "[data-team-choice]"
    )) {
      button.addEventListener("click", () => {
        if (busy) return;
        const teamId =
          button.dataset.teamChoice === ""
            ? null
            : button.dataset.teamChoice as OnlineRoomSeat["teamId"];
        busy = true;
        void transport.setTeam(
          room.roomId,
          options.csrfToken,
          teamId
        ).then(update).catch(report).finally(() => {
          busy = false;
        });
      });
    }
    root.querySelector("[data-shuffle-teams]")?.addEventListener(
      "click",
      () => {
        if (busy) return;
        busy = true;
        void transport.shuffleTeams(
          room.roomId,
          options.csrfToken
        ).then(update).catch(report).finally(() => {
          busy = false;
        });
      }
    );
    root.querySelector<HTMLSelectElement>("[data-end-time]")
      ?.addEventListener("change", (event) => {
        if (!(event.currentTarget instanceof HTMLSelectElement)) return;
        if (busy) {
          render();
          return;
        }
        const endTimeThreshold = Number(event.currentTarget.value) as
          50 | 75 | 100 | 150;
        busy = true;
        void transport.setEndTime(
          room.roomId,
          options.csrfToken,
          endTimeThreshold
        ).then(update).catch(rejectChoice).finally(() => {
          busy = false;
        });
      });
    root.querySelector<HTMLSelectElement>("[data-lobby-deck-select]")
      ?.addEventListener("change", (event) => {
        if (!(event.currentTarget instanceof HTMLSelectElement)) return;
        if (busy) {
          render();
          return;
        }
        const presetId = event.currentTarget.value;
        const deck =
          officialDeckPreset(presetId) ??
          userDecks.find((saved) => saved.presetId === presetId);
        if (!deck) return;
        busy = true;
        void transport.setDeck(
          room.roomId,
          options.csrfToken,
          deckSelectionFor(deck)
        ).then(update).catch(rejectChoice).finally(() => {
          busy = false;
        });
      });
    const deckDetails = root.querySelector<HTMLDetailsElement>(
      "[data-lobby-deck-details]"
    );
    deckDetails?.addEventListener("toggle", () => {
      deckContentsOpen = deckDetails.open;
      loadDeckContents();
    });
    root.querySelector("[data-ready]")?.addEventListener("click", () => {
      if (!ownSeat || busy) return;
      busy = true;
      void transport.ready(
        room.roomId,
        options.csrfToken,
        !ownSeat.ready,
        room.deck.contentKey
      ).then(update).catch(report).finally(() => {
        busy = false;
      });
    });
    for (const button of root.querySelectorAll<HTMLButtonElement>(
      "[data-seat]"
    )) {
      button.addEventListener("click", () => {
        if (busy) return;
        const seatIndex = Number(button.dataset.seat);
        const controller =
          button.dataset.controller === "CPU" ? "CPU" : null;
        busy = true;
        void transport.setSeat(
          room.roomId,
          options.csrfToken,
          seatIndex,
          controller
        ).then(update).catch(report).finally(() => {
          busy = false;
        });
      });
    }
    root.querySelector("[data-start]")?.addEventListener("click", () => {
      if (!room.canStart || busy) return;
      busy = true;
      void transport.start(
        room.roomId,
        options.csrfToken,
        requestId()
      ).then((started) => {
        options.onStarted(started.snapshot, started.matchId);
      }).catch(report).finally(() => {
        busy = false;
      });
    });
    SCROLL_SELECTORS.forEach((selector, index) => {
      const area = root.querySelector(selector);
      if (area) area.scrollTop = scrollTops[index] ?? 0;
    });
    if (focusedSelector !== undefined) {
      root.querySelector<HTMLElement>(focusedSelector)
        ?.focus({ preventScroll: true });
    }
    loadDeckContents();
  };

  /** Puts a select back to the room's value after a refused change. */
  const rejectChoice = (error: unknown): void => {
    report(error);
    if (!disposed) render();
  };

  let updateCount = 0;
  const update = (nextRoom: OnlineRoom): void => {
    updateCount += 1;
    room = nextRoom;
    if (room.status === "STARTED" && room.matchId) {
      const mayWatch =
        room.allowSpectators ||
        room.hostParticipantId === options.participantId ||
        room.seats.some(
          (seat) => seat.participantId === options.participantId
        );
      if (!mayWatch) {
        // Asking for the match would be refused on every poll.
        disposed = true;
        options.onShutOut?.(
          "エントリーしていないまま試合が始まりました。この部屋は観戦できません。"
        );
        return;
      }
      void transport.match(room.roomId)
        .then((snapshot) => options.onStarted(snapshot, room.matchId ?? ""))
        .catch(report);
      return;
    }
    // Rebuilding the lobby closes an open select, so skip unchanged polls.
    if (JSON.stringify(room) !== renderedRoom) render();
  };

  const poll = (): void => {
    if (disposed) return;
    const countAtStart = updateCount;
    void transport.view(room.roomId)
      .then((polled) => {
        // An operation finished meanwhile and its answer is the newer one.
        if (!disposed && updateCount === countAtStart) update(polled);
      })
      .catch(report)
      .finally(() => {
        if (!disposed) timer = setTimeout(poll, pollIntervalMs);
      });
  };

  render();
  timer = setTimeout(poll, pollIntervalMs);
  return {
    update,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      root.innerHTML = "";
    }
  };
}
