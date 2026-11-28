// The shared board of the sound matching page (/sound-matcher/): which sounds
// friends registered or excluded per slot. It holds names only, never audio.
//
// The board lives in memory. Every browser keeps its own copy and sends all of
// it back when it sees a new epoch, so a restart does not lose the work.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

// SHA-256 of a random 100-bit passphrase, so publishing the hash is harmless.
export const DEFAULT_SOUND_BOARD_KEY_SHA256 =
  "f008e4216855bc8bdbfb148d9d714045ec429e0e565277a49500c536dc58d7f7";

export const SOUND_BOARD_ROUTE = "/api/sound-board/sync";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 150_000;
const SLOT_COUNT = 60;
const PRESENCE_MS = 15_000;
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1_000;

/** [field, slot, path, on, stamp]: r=registered, x=excluded, g=excluded everywhere. */
export type SoundBoardChange = [
  field: "r" | "x" | "g",
  slot: number,
  path: string,
  on: 0 | 1,
  stamp: number
];

export type SoundBoardRequest = {
  client: string;
  epoch: string | null;
  since: number;
  slot: number;
  changes: SoundBoardChange[];
};

export type SoundBoardResponse = {
  ok: true;
  epoch: string;
  revision: number;
  changes: SoundBoardChange[];
  /** The slot each other open browser is looking at. */
  peers: number[];
};

export class SoundBoardFullError extends Error {}

export class SoundBoard {
  readonly epoch: string = randomUUID();
  readonly #entries = new Map<
    string,
    { change: SoundBoardChange; revision: number }
  >();
  readonly #peers = new Map<string, { slot: number; seenAt: number }>();
  readonly #clock: () => number;
  #revision = 0;

  constructor(clock: () => number = Date.now) {
    this.#clock = clock;
  }

  /** Merges the changes (newest stamp wins) and returns what the caller lacks. */
  sync(request: SoundBoardRequest): SoundBoardResponse {
    for (const change of request.changes) {
      const [field, slot, path, on, stamp] = change;
      const key = `${field}\u0000${slot}\u0000${path}`;
      const known = this.#entries.get(key);
      if (!known && this.#entries.size >= MAX_ENTRIES) {
        throw new SoundBoardFullError("The sound board is full");
      }
      if (
        !known ||
        stamp > known.change[4] ||
        (stamp === known.change[4] && on > known.change[3])
      ) {
        this.#revision += 1;
        this.#entries.set(key, { change, revision: this.#revision });
      }
    }
    const since = request.epoch === this.epoch ? request.since : 0;
    const changes: SoundBoardChange[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.revision > since) changes.push(entry.change);
    }
    const now = this.#clock();
    this.#peers.set(request.client, { slot: request.slot, seenAt: now });
    const peers: number[] = [];
    for (const [client, peer] of this.#peers) {
      if (now - peer.seenAt > PRESENCE_MS) this.#peers.delete(client);
      else if (client !== request.client) peers.push(peer.slot);
    }
    return {
      ok: true,
      epoch: this.epoch,
      revision: this.#revision,
      changes,
      peers
    };
  }
}

function isSlot(value: unknown, minimum: number): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= minimum &&
    (value as number) <= SLOT_COUNT
  );
}

function isChange(value: unknown, latestStamp: number): value is SoundBoardChange {
  if (!Array.isArray(value) || value.length !== 5) return false;
  const [field, slot, path, on, stamp] = value as unknown[];
  return (
    (field === "g" ? slot === 0 : (field === "r" || field === "x") && isSlot(slot, 1)) &&
    typeof path === "string" &&
    path.startsWith("asetts/") &&
    path.length <= 200 &&
    !/[\u0000-\u001f\u007f]/u.test(path) &&
    (on === 0 || on === 1) &&
    Number.isSafeInteger(stamp) &&
    (stamp as number) >= 0 &&
    (stamp as number) <= latestStamp
  );
}

export function parseSoundBoardRequest(
  value: unknown,
  now: number = Date.now()
): SoundBoardRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const { client, epoch, since, slot, changes } = value as Record<string, unknown>;
  if (
    typeof client !== "string" || client.length < 1 || client.length > 64 ||
    !(epoch === null || (typeof epoch === "string" && epoch.length <= 64)) ||
    !Number.isSafeInteger(since) || (since as number) < 0 ||
    !isSlot(slot, 1) ||
    !Array.isArray(changes) || changes.length > MAX_ENTRIES ||
    !changes.every((change) => isChange(change, now + MAX_CLOCK_SKEW_MS))
  ) {
    return null;
  }
  return { client, epoch, since: since as number, slot, changes };
}

export function soundBoardKeyHash(passphrase: string): string {
  return createHash("sha256").update(passphrase, "utf8").digest("hex");
}

function authorized(request: IncomingMessage, keyHash: string): boolean {
  const match = /^Bearer (.{1,200})$/u.exec(request.headers.authorization ?? "");
  if (!match) return false;
  const actual = Buffer.from(soundBoardKeyHash(match[1] ?? ""));
  const expected = Buffer.from(keyHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader("cache-control", "no-store");
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.end(JSON.stringify(body));
}

function refuse(
  response: ServerResponse,
  status: number,
  code: string,
  message: string
): void {
  reply(response, status, { ok: false, code, message });
}

export function createSoundBoardHttpHandler(
  board: SoundBoard,
  keyHash: string
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      refuse(response, 405, "INVALID_REQUEST", "Only POST is supported");
      return;
    }
    // Checked before the body is read, so strangers cannot make us buffer it.
    if (!authorized(request, keyHash)) {
      response.setHeader("connection", "close");
      refuse(response, 401, "UNAUTHENTICATED", "The passphrase does not match");
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) {
        response.setHeader("connection", "close");
        refuse(response, 413, "INVALID_REQUEST", "The request is too large");
        return;
      }
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    } catch {
      body = null;
    }
    const parsed = parseSoundBoardRequest(body);
    if (!parsed) {
      refuse(response, 400, "INVALID_REQUEST", "The request is not valid");
      return;
    }
    try {
      reply(response, 200, board.sync(parsed));
    } catch (error) {
      if (!(error instanceof SoundBoardFullError)) throw error;
      refuse(response, 507, "BOARD_FULL", error.message);
    }
  };
}
