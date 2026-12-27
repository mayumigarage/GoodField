import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";

import type {
  OnlineStateCheckpoint,
  OnlineStatePersistence
} from "../packages/server/src/durable-store.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import {
  OnlineRoomError,
  OnlineRoomService
} from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { FileMatchPersistence } from "../packages/server/src/persistence.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { RoomImageStore } from "../packages/server/src/room-images.ts";
import { RuntimeMatchService } from "../packages/server/src/runtime-match.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import type {
  GoodFieldServerOptions
} from "../packages/server/src/runtime-server.ts";
import { versionedCustomCards } from "../packages/shared/src/custom-card.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import {
  customImageId,
  customImageProblem,
  MAX_CUSTOM_IMAGE_BYTES
} from "../packages/shared/src/custom-image.ts";
import {
  deckSelectionFor,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckSelection } from "../packages/shared/src/deck-preset.ts";

const segment = (marker: number, body: readonly number[]): number[] =>
  [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];

/** A valid picture; the seed and the size make different ones. */
function picture(seed: number, scanBytes = 4): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8,
    ...segment(0xdb, [0, ...Array<number>(64).fill(1)]),
    ...segment(0xc0, [
      8, 0, 240, 0, 240, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0
    ]),
    ...segment(0xc4, [0, 1, ...Array<number>(15).fill(0), 7]),
    ...segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
    ...Array<number>(scanBytes).fill(1), seed,
    0xff, 0xd9
  ]);
}

/** The largest picture there can be. */
const largest = (seed: number): Uint8Array =>
  picture(seed, MAX_CUSTOM_IMAGE_BYTES - picture(seed, 0).length);

/** One card for each picture; the cards in `drafts` are never dealt. */
function deckWith(
  pictures: readonly Uint8Array[],
  drafts: readonly number[] = []
): DeckSelection {
  const cards = pictures.map((bytes, index): CustomCard => ({
    cardDefinitionId: `custom-shield${index}`,
    name: `絵の盾${index}`,
    category: "ARMOR",
    element: "FIRE",
    price: 3,
    defense: 4,
    effects: [],
    imageId: customImageId(bytes)
  }));
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t094",
    name: "絵のデッキ",
    cards: [
      ...STANDARD_DECK_PRESET.cards.slice(0, 200),
      ...cards
        .filter((_, index) => !drafts.includes(index))
        .map(({ cardDefinitionId }) => ({ cardDefinitionId, weight: 5 }))
    ],
    ...versionedCustomCards(cards)
  });
  if (!checked.ok) assert.fail(checked.errors.join("; "));
  return deckSelectionFor(checked.preset);
}

type Player = {
  roomId: string;
  cookie: string;
  csrfToken: string;
  inviteCode: string;
};

function client(url: string) {
  const post = (
    route: string,
    body: unknown,
    player?: Player
  ): Promise<Response> =>
    fetch(`${url}/api/rooms${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: url,
        ...(player && {
          cookie: player.cookie,
          "x-goodfield-csrf": player.csrfToken
        })
      },
      body: JSON.stringify(body)
    });
  const admitted = async (
    response: Response,
    inviteCode = ""
  ): Promise<Player> => {
    assert.ok(response.ok, String(response.status));
    const body = await response.json() as {
      room: { roomId: string };
      csrfToken: string;
      inviteUrl?: string;
    };
    return {
      roomId: body.room.roomId,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
      csrfToken: body.csrfToken,
      inviteCode: body.inviteUrl
        ? new URL(body.inviteUrl).searchParams.get("invite")!
        : inviteCode
    };
  };
  return {
    post,
    create: async (deck?: DeckSelection): Promise<Player> =>
      admitted(await post("", {
        displayName: "Host", seatCount: 3, cpuCount: 1,
        allowSpectators: true, deck
      })),
    join: async (host: Player, displayName = "Guest"): Promise<Player> =>
      admitted(await post(`/${host.roomId}/join`, {
        displayName, inviteCode: host.inviteCode
      })),
    spectate: async (host: Player): Promise<Player> =>
      admitted(await post(`/${host.roomId}/spectate`, {
        inviteCode: host.inviteCode
      })),
    start: async (host: Player, guest: Player): Promise<void> => {
      for (const player of [host, guest]) {
        const ready = await post(
          `/${host.roomId}/ready`, { ready: true }, player
        );
        assert.equal(ready.status, 200);
      }
      const started = await post(`/${host.roomId}/start`, {}, host);
      assert.equal(started.status, 200);
    },
    send: (
      player: Player,
      bytes: Uint8Array,
      imageId = customImageId(bytes),
      headers: Record<string, string> = {}
    ): Promise<Response> =>
      fetch(`${url}/api/rooms/${player.roomId}/images/${imageId}`, {
        method: "PUT",
        headers: {
          "content-type": "image/jpeg",
          origin: url,
          cookie: player.cookie,
          "x-goodfield-csrf": player.csrfToken,
          ...headers
        },
        body: new Uint8Array(bytes)
      }),
    load: (
      roomId: string,
      imageId: string,
      cookie?: string
    ): Promise<Response> =>
      fetch(`${url}/api/rooms/${roomId}/images/${imageId}`, {
        headers: cookie === undefined ? {} : { cookie }
      }),
    list: async (player: Player) => {
      const response = await fetch(
        `${url}/api/rooms/${player.roomId}/images`,
        { headers: { cookie: player.cookie } }
      );
      assert.equal(response.status, 200);
      return await response.json() as {
        imageIds: string[];
        missingImageIds: string[];
        mayUpload: boolean;
      };
    }
  };
}

async function startServer(
  context: TestContext,
  options: GoodFieldServerOptions = {}
) {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages"),
    ...options
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  return { server, url, ...client(url) };
}

async function codeOf(response: Response): Promise<string> {
  return `${response.status} ${(await response.json() as { code: string }).code}`;
}

test("T-094 the host sends pictures and only the room can fetch them", async (context) => {
  const api = await startServer(context);
  const bytes = picture(1);
  const id = customImageId(bytes);
  const host = await api.create(deckWith([bytes]));
  const guest = await api.join(host);
  assert.deepEqual(await api.list(host), {
    ok: true, imageIds: [id], missingImageIds: [id], mayUpload: true
  });
  assert.equal((await api.list(guest)).mayUpload, false);
  assert.equal((await api.load(host.roomId, id, guest.cookie)).status, 404);

  // Sending it again changes nothing.
  for (let time = 0; time < 2; time += 1) {
    assert.equal((await api.send(host, bytes)).status, 200);
    assert.equal(api.server.roomService.imageBytes, bytes.length);
  }
  assert.deepEqual((await api.list(guest)).missingImageIds, []);

  const served = await api.load(host.roomId, id, guest.cookie);
  assert.equal(served.status, 200);
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), bytes);
  assert.equal(served.headers.get("content-type"), "image/jpeg");
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  assert.match(served.headers.get("cache-control")!, /^private,/u);
  assert.equal(served.headers.get("vary"), "cookie");
  assert.match(
    served.headers.get("content-security-policy")!,
    /img-src 'self' data:;/u
  );

  // Another room with the same deck does not open this one's picture.
  const outsider = await api.create(deckWith([bytes]));
  assert.deepEqual((await api.list(outsider)).missingImageIds, [id]);
  const answers = await Promise.all([
    api.load(host.roomId, "0".repeat(64), guest.cookie),
    api.load(host.roomId, "nonsense", guest.cookie),
    api.load(host.roomId, id),
    api.load(host.roomId, id, "goodfield_session=a.b"),
    api.load(host.roomId, id, outsider.cookie),
    api.load(outsider.roomId, id, outsider.cookie),
    api.load("room_unknown", id, guest.cookie)
  ]);
  const texts = await Promise.all(answers.map(async (response) =>
    `${response.status} ${response.headers.get("cache-control")} ${
      await response.text()
    }`
  ));
  assert.equal(new Set(texts).size, 1);
  assert.match(texts[0]!, /^404 no-store .*IMAGE_NOT_FOUND/u);

  await api.start(host, guest);
  const spectator = await api.spectate(host);
  assert.equal((await api.load(host.roomId, id, spectator.cookie)).status, 200);
  assert.equal(await codeOf(await api.send(
    { ...spectator, roomId: host.roomId }, bytes
  )), "404 PARTICIPANT_NOT_FOUND");
});

test("T-094 uploads need the host, the origin and the CSRF token", async (context) => {
  const api = await startServer(context);
  const bytes = picture(1);
  const other = picture(2);
  const host = await api.create(deckWith([bytes]));
  const guest = await api.join(host);
  const outsider = await api.create(deckWith([bytes]));
  const id = customImageId(bytes);
  for (const [expected, response] of [
    ["403 HOST_REQUIRED", api.send(guest, bytes)],
    ["403 SESSION_INVALID", api.send(
      { ...outsider, roomId: host.roomId }, bytes
    )],
    ["401 SESSION_REQUIRED", api.send({ ...host, cookie: "" }, bytes)],
    ["403 CSRF_REJECTED", api.send({ ...host, csrfToken: "x" }, bytes)],
    ["403 ORIGIN_REJECTED", api.send(
      host, bytes, id, { origin: "https://evil.example" }
    )],
    // A picture that the deck does not have.
    ["404 IMAGE_NOT_FOUND", api.send(host, other)],
    ["404 IMAGE_NOT_FOUND", api.send(host, bytes, "nonsense")]
  ] as const) {
    assert.equal(await codeOf(await response), expected);
  }
  assert.equal(api.server.roomService.imageBytes, 0);
});

test("T-094 hostile uploads are refused", async (context) => {
  const api = await startServer(context);
  const bytes = picture(1);
  const id = customImageId(bytes);
  const html = Buffer.from("<script>alert(1)</script>");
  const exif = Uint8Array.from([
    ...bytes.subarray(0, 2), ...segment(0xe1, [69, 120, 105, 102]),
    ...bytes.subarray(2)
  ]);
  // Its deck names the hash of bytes that are no picture.
  const host = await api.create(deckWith([bytes, html, exif]));
  for (const [expected, body, imageId, type] of [
    ["400 IMAGE_INVALID", picture(2), id, "image/jpeg"],
    ["400 IMAGE_INVALID", new Uint8Array(), id, "image/jpeg"],
    ["400 IMAGE_INVALID", html, customImageId(html), "image/jpeg"],
    ["400 IMAGE_INVALID", exif, customImageId(exif), "image/jpeg"],
    ["415 IMAGE_INVALID", bytes, id, "text/html"],
    ["415 IMAGE_INVALID", bytes, id, "image/svg+xml"]
  ] as const) {
    assert.equal(
      await codeOf(await api.send(host, body, imageId, {
        "content-type": type
      })),
      expected
    );
  }
  assert.equal(api.server.roomService.imageBytes, 0);

  // Without a length, the limit works while the bytes arrive. The sender stops
  // just past it: writing on to the closed connection can reset it before the
  // answer is read.
  const status = await new Promise<number>((resolve, reject) => {
    let sentBytes = 0;
    let finished = false;
    const upload = httpRequest(
      `${api.url}/api/rooms/${host.roomId}/images/${id}`,
      {
        method: "PUT",
        headers: {
          "content-type": "image/jpeg",
          origin: api.url,
          cookie: host.cookie,
          "x-goodfield-csrf": host.csrfToken
        }
      },
      (response) => {
        finished = true;
        response.resume();
        resolve(response.statusCode ?? 0);
        upload.destroy();
      }
    );
    upload.on("error", (error) => {
      if (!finished) reject(error);
    });
    const send = (): void => {
      if (finished || upload.destroyed) return;
      if (sentBytes > MAX_CUSTOM_IMAGE_BYTES) return;
      upload.write(Buffer.alloc(8 * 1024, 1));
      sentBytes += 8 * 1024;
      setTimeout(send, 5);
    };
    send();
  });
  assert.equal(status, 413);
  assert.equal(api.server.roomService.imageBytes, 0);
  assert.equal((await api.send(host, bytes)).status, 200);
});

test("T-094 a full deck of the largest pictures can be sent at once", async (context) => {
  const api = await startServer(context);
  const pictures = Array.from({ length: 20 }, (_, index) => largest(index));
  assert.equal(pictures[0]!.length, MAX_CUSTOM_IMAGE_BYTES);
  assert.equal(customImageProblem(pictures[0]!), null);
  const host = await api.create(deckWith(pictures));
  for (const bytes of pictures) {
    assert.equal((await api.send(host, bytes)).status, 200);
  }
  assert.equal(api.server.roomService.imageBytes, 800 * 1024);
  assert.deepEqual((await api.list(host)).missingImageIds, []);
  const metrics = await (await fetch(`${api.url}/metrics`)).text();
  assert.match(metrics, /^goodfield_room_image_bytes 819200$/mu);
  // Repeating it endlessly is stopped.
  const statuses: number[] = [];
  for (let time = 0; time < 11; time += 1) {
    statuses.push((await api.send(host, pictures[0]!)).status);
  }
  assert.equal(statuses.at(-1), 429);
});

test("T-094 a full server refuses pictures but not the match", async (context) => {
  const [first, second] = [picture(1), picture(2)];
  const api = await startServer(context, {
    imageStorageBytes: first.length + 1
  });
  const host = await api.create(deckWith([first, second]));
  const guest = await api.join(host);
  assert.equal((await api.send(host, first)).status, 200);
  assert.equal(
    await codeOf(await api.send(host, second)),
    "507 IMAGE_STORAGE_FULL"
  );
  assert.deepEqual(
    (await api.list(host)).missingImageIds,
    [customImageId(second)]
  );
  await api.start(host, guest);
});

test("T-094 equal pictures are stored once and released with the last room", () => {
  const store = new RoomImageStore(100);
  const bytes = new Uint8Array(60);
  assert.ok(store.put("a", "x", bytes));
  assert.equal(store.get("b", "x"), null);
  assert.ok(store.put("b", "x", bytes));
  assert.equal(store.totalBytes, 60);
  assert.equal(store.put("a", "y", new Uint8Array(41)), false);
  store.release("a");
  assert.equal(store.has("a", "x"), false);
  assert.equal(store.get("b", "x"), bytes);
  store.release("b", ["x"]);
  assert.equal(store.totalBytes, 60);
  store.release("b");
  assert.equal(store.totalBytes, 0);
  assert.equal(new RoomImageStore(0).put("a", "x", bytes), false);
  for (const limit of [-1, 1.5, Number.NaN]) {
    assert.throws(() => new RoomImageStore(limit));
  }
});

function service() {
  let now = Date.parse("2026-12-27T00:00:00.000Z");
  const clock = (): string => new Date(now).toISOString();
  const sessions = new OnlineSessionStore({ clock });
  const rooms = new OnlineRoomService({
    matchService: new RuntimeMatchService({
      commandApi: new GameCommandApi(clock),
      realtimeHub: new RealtimeMatchHub({ clock }),
      clock
    }),
    sessions,
    clock
  });
  return { rooms, pass: (ms: number) => { now += ms; } };
}

test("T-094 a new picture is a new deck and releases the old picture", () => {
  const { rooms } = service();
  const [first, kept, changed, draft] = [1, 2, 3, 4].map((seed) =>
    picture(seed)
  ) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const created = rooms.create({
    displayName: "Host", seatCount: 2, deck: deckWith([first, kept, draft], [2])
  });
  const host = created.session.session;
  const guest = rooms.join(created.room.roomId, {
    displayName: "Guest", inviteCode: created.inviteCode
  }).session.session;
  const put = (bytes: Uint8Array): void =>
    rooms.putImage(host, customImageId(bytes), bytes);
  // Nobody is shown the pictures of drafts.
  assert.deepEqual(
    rooms.images(guest).imageIds,
    [first, kept].map(customImageId)
  );
  assert.throws(() => put(draft), { code: "IMAGE_NOT_FOUND" });
  put(first);
  put(kept);
  rooms.setReady(host, true);
  assert.equal(rooms.setReady(guest, true).canStart, true);

  const before = rooms.view(host).deck.contentKey;
  const room = rooms.setDeck(host, deckWith([changed, kept, draft], [2]));
  assert.notEqual(room.deck.contentKey, before);
  assert.equal(room.canStart, false);
  assert.deepEqual(room.seats.map(({ ready }) => ready), [true, false]);
  assert.throws(
    () => rooms.image(guest, customImageId(first)),
    (error) =>
      error instanceof OnlineRoomError && error.code === "IMAGE_NOT_FOUND"
  );
  assert.deepEqual(rooms.image(guest, customImageId(kept)), kept);
  assert.deepEqual(
    rooms.images(host).missingImageIds,
    [customImageId(changed)]
  );
  assert.equal(rooms.imageBytes, kept.length);
  // An upload that was under way when the deck changed.
  assert.throws(() => put(first), { code: "IMAGE_NOT_FOUND" });
  assert.equal(rooms.imageBytes, kept.length);
  // The polled view does not grow, and nothing of this is saved.
  assert.equal("imageIds" in rooms.view(host), false);
  assert.equal(JSON.stringify(rooms.exportState()).includes("bytes"), false);
});

test("T-094 pictures go when the room or the finished match goes", () => {
  const bytes = picture(1);
  const id = customImageId(bytes);
  const open = service();
  const abandoned = open.rooms.create({
    displayName: "Host", deck: deckWith([bytes])
  }).session.session;
  open.rooms.putImage(abandoned, id, bytes);
  open.rooms.leave(abandoned);
  assert.equal(open.rooms.imageBytes, 0);

  const expired = open.rooms.create({
    displayName: "Host", deck: deckWith([bytes])
  }).session.session;
  open.rooms.putImage(expired, id, bytes);
  open.pass(2 * 60 * 60 * 1_000);
  open.rooms.sweep();
  assert.equal(open.rooms.imageBytes, 0);

  const playing = service();
  const host = playing.rooms.create({
    displayName: "Host", seatCount: 2, cpuCount: 1, deck: deckWith([bytes])
  }).session.session;
  playing.rooms.setReady(host, true);
  playing.rooms.start(host);
  // Also during the match.
  playing.rooms.putImage(host, id, bytes);
  playing.pass(23 * 60 * 60 * 1_000);
  playing.rooms.sweep();
  assert.equal(playing.rooms.imageBytes, bytes.length);
  playing.pass(60 * 60 * 1_000);
  assert.equal(playing.rooms.sweep().deleted, 1);
  assert.equal(playing.rooms.imageBytes, 0);
});

test("T-094 after a restart the host sends the pictures again", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "goodfield-t094-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  let saved: { version: number; checkpoint: OnlineStateCheckpoint } | null =
    null;
  const onlinePersistence: OnlineStatePersistence = {
    loadOnlineState: () => structuredClone(saved),
    saveOnlineState(_version, checkpoint) {
      saved = {
        version: (saved?.version ?? 0) + 1,
        checkpoint: structuredClone(checkpoint)
      };
      return saved.version;
    },
    deleteExpired: () => ({ matches: 0, rooms: 0 })
  };
  const secret = "restart-secret".padEnd(32, "x");
  const options = (): GoodFieldServerOptions => ({
    persistence: new FileMatchPersistence({ directory }),
    onlinePersistence,
    sessionSecret: secret,
    roomSecret: secret
  });
  const bytes = picture(1);
  const id = customImageId(bytes);
  const first = await startServer(context, options());
  const host = await first.create(deckWith([bytes]));
  const guest = await first.join(host);
  await first.send(host, bytes);
  await first.start(host, guest);
  await first.server.stop();

  const second = await startServer(context, options());
  assert.equal((await second.load(host.roomId, id, guest.cookie)).status, 404);
  assert.deepEqual((await second.list(host)).missingImageIds, [id]);
  assert.equal((await second.send(host, bytes)).status, 200);
  assert.equal((await second.load(host.roomId, id, guest.cookie)).status, 200);
});
