import type { OnlineRoomImages } from "../../shared/src/protocol.ts";
import {
  addCustomImageSource,
  areSharedImagesHidden,
  findCustomImage,
  findCustomImageAgain,
  forgetSharedImages,
  knownCustomImage
} from "./custom-image-registry.ts";

/**
 * Card pictures between the players of a room. The host's browser sends the
 * ones the server lacks, the others fetch them. All of this may fail: cards
 * then keep the common art and nothing waits for it.
 */

export const HIDE_SHARED_IMAGES_STORAGE_KEY = "goodfield.hide-shared-images.v1";
/** For one picture, until the deck changes or the connection is new. */
export const MAX_IMAGE_ATTEMPTS = 5;
/** While pictures are missing. The last one goes on for the whole match. */
const CHECK_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000] as const;
const STEADY_DELAY_MS = 30_000;
/** Answers missing in a row, after which only a refresh asks again. */
const MAX_FAILED_CHECKS = 10;

const FAILURE_TEXT =
  "一部の自作画像を他の人に送れませんでした。共通の絵で表示されます。";

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export type RoomImageTransport = {
  /** What the room deck needs. */
  list(roomId: string): Promise<OnlineRoomImages>;
  load(roomId: string, imageId: string): Promise<Uint8Array | null>;
  send(
    roomId: string,
    csrfToken: string,
    imageId: string,
    bytes: Uint8Array
  ): Promise<void>;
};

export function createRoomImageTransport(
  fetcher: FetchLike = fetch
): RoomImageTransport {
  const path = (roomId: string, imageId?: string): string =>
    `/api/rooms/${encodeURIComponent(roomId)}/images${
      imageId === undefined ? "" : `/${imageId}`
    }`;
  const requireOk = (response: Response): Response => {
    if (!response.ok) throw new Error(`Image request: ${response.status}`);
    return response;
  };
  return {
    async list(roomId) {
      const response = requireOk(
        await fetcher(path(roomId), { credentials: "same-origin" })
      );
      return await response.json() as OnlineRoomImages;
    },
    async load(roomId, imageId) {
      const response = await fetcher(path(roomId, imageId), {
        credentials: "same-origin"
      });
      if (response.status === 404) return null;
      return new Uint8Array(await requireOk(response).arrayBuffer());
    },
    async send(roomId, csrfToken, imageId, bytes) {
      requireOk(await fetcher(path(roomId, imageId), {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "content-type": "image/jpeg",
          "x-goodfield-csrf": csrfToken
        },
        body: new Uint8Array(bytes)
      }));
    }
  };
}

export type RoomImageSharing = {
  readonly roomId: string;
  readonly csrfToken: string;
  /** Checks at once, for example after the connection was lost. */
  refresh: () => void;
  /** Checks at once if the deck or the host is another one than before. */
  follow: (deckContentKey: string, hostParticipantId: string) => void;
  dispose: () => void;
};

export type RoomImageSharingOptions = {
  roomId: string;
  csrfToken: string;
  transport?: RoomImageTransport;
  onNotice?: (message: string) => void;
  setTimer?: (
    callback: () => void,
    delayMs: number
  ) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
};

/** Shares the pictures of one room until it is disposed. */
export function startRoomImageSharing(
  options: RoomImageSharingOptions
): RoomImageSharing {
  const { roomId, csrfToken } = options;
  const transport = options.transport ?? createRoomImageTransport();
  const setTimer = options.setTimer ??
    ((callback, delayMs) => setTimeout(callback, delayMs));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let followed: string | null = null;
  /** Counts the refreshes, so that an older check stops. */
  let round = 0;
  let checks = 0;
  let failedChecks = 0;
  let noticed = false;
  const attempts = new Map<string, number>();
  /** The pictures the server is known to have. */
  let available: ReadonlySet<string> = new Set();

  const mayTry = (imageId: string): boolean => {
    const count = attempts.get(imageId) ?? 0;
    if (count >= MAX_IMAGE_ATTEMPTS) return false;
    attempts.set(imageId, count + 1);
    return true;
  };

  const removeSource = addCustomImageSource(async (imageId) => {
    if (!available.has(imageId) || areSharedImagesHidden()) return null;
    const bytes = await transport.load(roomId, imageId);
    // The player may have left or hidden the pictures meanwhile.
    return disposed || areSharedImagesHidden() ? null : bytes;
  });

  const sendMissing = async (
    imageIds: readonly string[],
    isCurrent: () => boolean
  ): Promise<void> => {
    for (const imageId of imageIds) {
      const bytes = await findCustomImage(imageId);
      if (!isCurrent()) return;
      let failed = bytes === null;
      if (bytes && mayTry(imageId)) {
        try {
          await transport.send(roomId, csrfToken, imageId, bytes);
        } catch {
          failed = (attempts.get(imageId) ?? 0) >= MAX_IMAGE_ATTEMPTS;
        }
        if (!isCurrent()) return;
      }
      if (failed && !noticed) {
        noticed = true;
        options.onNotice?.(FAILURE_TEXT);
      }
    }
  };

  const check = async (): Promise<void> => {
    const own = round;
    const isCurrent = (): boolean => !disposed && own === round;
    let isComplete = false;
    try {
      const { imageIds, missingImageIds, mayUpload } =
        await transport.list(roomId);
      if (!isCurrent()) return;
      failedChecks = 0;
      // A deck without pictures needs nothing until it changes.
      if (imageIds.length === 0) {
        forgetSharedImages();
        return;
      }
      forgetSharedImages(imageIds);
      available = new Set(
        imageIds.filter((imageId) => !missingImageIds.includes(imageId))
      );
      isComplete = missingImageIds.length === 0;
      if (mayUpload) await sendMissing(missingImageIds, isCurrent);
      if (!areSharedImagesHidden()) {
        // Fetched before they are needed, so that cards have them at once.
        await Promise.all([...available].map(async (imageId) => {
          if (knownCustomImage(imageId) || !mayTry(imageId)) return;
          if (!await findCustomImageAgain(imageId)) isComplete = false;
        }));
      }
    } catch {
      failedChecks += 1;
      if (failedChecks >= MAX_FAILED_CHECKS) return;
    }
    if (!isCurrent()) return;
    const delay = isComplete
      ? STEADY_DELAY_MS
      : CHECK_DELAYS_MS[checks] ?? STEADY_DELAY_MS;
    checks += 1;
    timer = setTimer(() => {
      timer = null;
      void check();
    }, delay);
  };

  const refresh = (): void => {
    if (disposed) return;
    round += 1;
    checks = 0;
    failedChecks = 0;
    attempts.clear();
    if (timer !== null) clearTimer(timer);
    timer = null;
    void check();
  };

  return {
    roomId,
    csrfToken,
    refresh,
    follow(deckContentKey, hostParticipantId) {
      const next = `${deckContentKey} ${hostParticipantId}`;
      if (next === followed) return;
      followed = next;
      noticed = false;
      refresh();
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      removeSource();
      forgetSharedImages();
    }
  };
}

/** The same setting on several screens; the app handles its changes. */
export function renderHideSharedImagesControl(): string {
  return `<label class="gf-hide-images">
    <input type="checkbox" data-hide-shared-images${
      areSharedImagesHidden() ? " checked" : ""
    }>
    <span>他の人の自作画像を隠す</span>
  </label>`;
}
