import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  createOnlineRoomTransport,
  mountOnlineLobby,
  renderDeckContents,
  renderLobbyDeck
} from "../packages/client/src/online-lobby.ts";
import type {
  OnlineRoom,
  OnlineRoomTransport
} from "../packages/client/src/online-lobby.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import {
  OnlineRoomError,
  OnlineRoomService,
  parseCreateOnlineRoomRequest
} from "../packages/server/src/online-room.ts";
import type {
  OnlineRoomServiceSnapshot
} from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { RuntimeMatchService } from "../packages/server/src/runtime-match.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import {
  officialDeckPreset,
  STANDARD_DECK_PRESET
} from "../packages/shared/src/deck-preset.ts";
import type {
  DeckPreset,
  DeckSelection
} from "../packages/shared/src/deck-preset.ts";
import type {
  OnlineRoomDeckDetails
} from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const WEAPONS = { kind: "OFFICIAL", presetId: "official-weapons" } as const;
const MIRACLES = { kind: "OFFICIAL", presetId: "official-miracles" } as const;
const FORGED_DECKS: unknown[] = [
  null,
  "official-weapons",
  {},
  { kind: "OFFICIAL", presetId: "official-unknown" },
  { kind: "CUSTOM", preset: STANDARD_DECK_PRESET },
  { ...WEAPONS, cards: [{ cardDefinitionId: "exchange", weight: 1 }] },
  STANDARD_DECK_PRESET
];

function services() {
  let counter = 0;
  const clock = (): string => NOW;
  const random = (size: number): Uint8Array => {
    counter += 1;
    return Uint8Array.from(
      { length: size },
      (_, index) => (counter * 31 + index) % 256
    );
  };
  const api = new GameCommandApi(clock);
  const matches = new RuntimeMatchService({
    commandApi: api,
    realtimeHub: new RealtimeMatchHub({ clock }),
    clock,
    random
  });
  const sessions = new OnlineSessionStore({
    clock,
    random,
    secret: "session-secret-".padEnd(32, "s")
  });
  const rooms = new OnlineRoomService({
    matchService: matches,
    sessions,
    clock,
    random,
    secret: "room-secret-".padEnd(32, "r")
  });
  return { api, matches, sessions, rooms };
}

function roomError(code: string): (error: unknown) => boolean {
  return (error) => error instanceof OnlineRoomError && error.code === code;
}

function invitationRoom(deck?: DeckSelection) {
  const context = services();
  const host = context.rooms.create({
    displayName: "Host",
    seatCount: 3,
    cpuCount: 1,
    ...(deck === undefined ? {} : { deck })
  });
  const guest = context.rooms.join(host.room.roomId, {
    displayName: "Guest",
    inviteCode: host.inviteCode
  });
  return {
    ...context,
    host: host.session.session,
    guest: guest.session.session,
    created: host.room
  };
}

test("T-069 a room starts its match with the deck chosen at creation", () => {
  const { rooms, api, host, guest, created } = invitationRoom(WEAPONS);
  assert.equal(created.deck.presetId, "official-weapons");
  assert.equal(created.deck.name, "武器まつり");
  rooms.setReady(host, true);
  rooms.setReady(guest, true);
  const started = rooms.start(host);
  assert.deepEqual(
    api.matchState(started.matchId)?.deck,
    officialDeckPreset("official-weapons")
  );
  assert.throws(() => rooms.setDeck(host, MIRACLES), roomError("ROOM_STARTED"));
  assert.equal(rooms.view(host).deck.presetId, "official-weapons");
});

test("T-069 the deck defaults to standard", () => {
  const { rooms, api, host, guest, created } = invitationRoom();
  assert.equal(created.deck.presetId, "official-standard");
  rooms.setReady(host, true);
  rooms.setReady(guest, true);
  assert.deepEqual(
    api.matchState(rooms.start(host).matchId)?.deck,
    STANDARD_DECK_PRESET
  );
});

test("T-069 forged decks create no room and change nothing", () => {
  const { rooms, host } = invitationRoom(WEAPONS);
  for (const deck of FORGED_DECKS) {
    assert.throws(
      () => rooms.create({ displayName: "Mallory", deck } as never),
      roomError("INVALID_REQUEST")
    );
    assert.throws(
      () => rooms.setDeck(host, deck as never),
      roomError("INVALID_REQUEST")
    );
  }
  assert.throws(
    () => rooms.setDeck(host, undefined as never),
    roomError("INVALID_REQUEST")
  );
  assert.equal(rooms.exportState().rooms.length, 1);
  assert.equal(rooms.view(host).deck.presetId, "official-weapons");
  const parsed = parseCreateOnlineRoomRequest({
    displayName: "Host",
    deck: WEAPONS
  });
  assert.deepEqual(parseCreateOnlineRoomRequest(parsed), parsed);
});

test("T-069 only the host changes the deck and guests must agree again", () => {
  const { rooms, host, guest } = invitationRoom();
  rooms.setReady(host, true);
  assert.equal(rooms.setReady(guest, true).canStart, true);
  assert.throws(() => rooms.setDeck(guest, WEAPONS), roomError("HOST_REQUIRED"));

  const same = rooms.setDeck(host, {
    kind: "OFFICIAL",
    presetId: "official-standard"
  });
  assert.equal(same.canStart, true);

  const changed = rooms.setDeck(host, WEAPONS);
  assert.equal(changed.canStart, false);
  assert.deepEqual(
    changed.seats.map(({ displayName, ready }) => [displayName, ready]),
    [["Host", true], ["CPU 1", true], ["Guest", false]]
  );
  assert.throws(() => rooms.start(host), roomError("ROOM_NOT_READY"));
  assert.equal(rooms.setReady(guest, true).canStart, true);
});

test("T-069 passphrase rooms start standard and the host can change it", () => {
  const { rooms, api } = services();
  const host = rooms.joinByPassphrase({
    displayName: "Host",
    passphrase: "秘密の花園"
  });
  const guest = rooms.joinByPassphrase({
    displayName: "Guest",
    passphrase: "秘密の花園"
  });
  assert.equal(guest.room.roomId, host.room.roomId);
  assert.equal(guest.room.deck.presetId, "official-standard");
  assert.throws(
    () => rooms.setDeck(guest.session.session, MIRACLES),
    roomError("HOST_REQUIRED")
  );
  assert.equal(rooms.setDeck(host.session.session, MIRACLES).canStart, true);
  assert.equal(
    rooms.view(guest.session.session).deck.presetId,
    "official-miracles"
  );
  const started = rooms.start(host.session.session);
  assert.equal(
    api.matchState(started.matchId)?.deck.presetId,
    "official-miracles"
  );
});

test("T-069 every participant sees the deck without cards in the polled view", () => {
  const { rooms, host, guest } = invitationRoom(WEAPONS);
  const view = rooms.view(guest);
  assert.deepEqual(view.deck, rooms.view(host).deck);
  assert.deepEqual(Object.keys(view.deck).sort(), [
    "contentKey",
    "description",
    "name",
    "presetId"
  ]);
  const details = rooms.deck(guest);
  assert.deepEqual(details, rooms.deck(host));
  assert.deepEqual(
    details.cards,
    officialDeckPreset("official-weapons")?.cards
  );
  assert.equal(details.contentKey, view.deck.contentKey);
  assert.notEqual(
    rooms.setDeck(host, MIRACLES).deck.contentKey,
    view.deck.contentKey
  );
});

test("T-069 rooms persist the full deck, not only its ID", () => {
  const { rooms, sessions, host } = invitationRoom(WEAPONS);
  const snapshot = JSON.parse(
    JSON.stringify(rooms.exportState())
  ) as OnlineRoomServiceSnapshot;
  const saved = snapshot.rooms[0];
  assert.ok(saved?.deck);
  // An official deck saved by another version keeps its saved contents.
  const older: DeckPreset = {
    ...saved.deck,
    cards: saved.deck.cards.slice(0, 200)
  };
  const restoredWith = (deck: unknown) => {
    const next = services();
    next.sessions.restoreState(sessions.exportState());
    const room: Record<string, unknown> = { ...saved, deck };
    if (deck === undefined) delete room.deck;
    next.rooms.restoreState(
      { schemaVersion: 1, rooms: [room] } as never
    );
    return next.rooms;
  };
  assert.deepEqual(
    restoredWith(saved.deck).view(host).deck,
    rooms.view(host).deck
  );
  assert.equal(restoredWith(older).deck(host).cards.length, 200);
  assert.equal(
    restoredWith(undefined).view(host).deck.presetId,
    "official-standard"
  );
  for (const corrupt of [
    null,
    "official-weapons",
    { ...saved.deck, cards: [] },
    { ...saved.deck, cards: [{ cardDefinitionId: "unknown", weight: 1 }] }
  ]) {
    assert.throws(() => restoredWith(corrupt), /deck is invalid/u);
  }
});

test("T-069 HTTP deck routes check input, CSRF, and host", async (context) => {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages")
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  type Credential = { cookie: string; csrfToken: string };
  const post = (
    route: string,
    body: unknown,
    credential?: Credential
  ): Promise<Response> =>
    fetch(`${url}${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: url,
        ...(credential
          ? {
              cookie: credential.cookie,
              "x-goodfield-csrf": credential.csrfToken
            }
          : {})
      },
      body: JSON.stringify(body)
    });
  const admit = async (response: Response) => {
    const body = await response.json() as {
      room: OnlineRoom;
      csrfToken: string;
    };
    return {
      room: body.room,
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
      csrfToken: body.csrfToken
    };
  };

  const rejected = await post("/api/rooms", {
    displayName: "Mallory",
    deck: { kind: "CUSTOM", preset: STANDARD_DECK_PRESET }
  });
  assert.equal(rejected.status, 400);
  assert.equal(
    (await rejected.json() as { code: string }).code,
    "INVALID_REQUEST"
  );
  // The trusted server-side deck of a match has no HTTP spelling.
  for (const field of ["serverDeck", "deck"]) {
    const response = await post("/api/matches", {
      displayName: "Mallory",
      [field]: STANDARD_DECK_PRESET
    });
    assert.equal(response.status, 400);
  }

  const created = await post("/api/rooms", {
    displayName: "Owner",
    deck: WEAPONS
  });
  assert.equal(created.status, 201);
  assert.equal((await admit(created)).room.deck.presetId, "official-weapons");

  const join = { displayName: "Host", passphrase: "デッキの部屋" };
  const host = await admit(await post("/api/rooms/join", join));
  const guest = await admit(
    await post("/api/rooms/join", { ...join, displayName: "Guest" })
  );
  const route = `/api/rooms/${host.room.roomId}/deck`;
  const body = { deck: MIRACLES };
  assert.equal((await post(route, body)).status, 401);
  assert.equal(
    (await post(route, body, { ...host, csrfToken: "wrong" })).status,
    403
  );
  assert.equal((await post(route, body, guest)).status, 403);
  for (const invalid of [
    {},
    { deck: { kind: "CUSTOM", preset: STANDARD_DECK_PRESET } },
    { ...body, extra: true }
  ]) {
    assert.equal((await post(route, invalid, host)).status, 400);
  }
  const changed = await post(route, body, host);
  assert.equal(changed.status, 200);

  assert.equal((await fetch(`${url}${route}`)).status, 401);
  const headers = { cookie: guest.cookie };
  const viewText = await (
    await fetch(`${url}/api/rooms/${host.room.roomId}`, { headers })
  ).text();
  assert.ok(Buffer.byteLength(viewText) < 4_096);
  const view = JSON.parse(viewText) as { room: OnlineRoom };
  const details = await (await fetch(`${url}${route}`, { headers })).json() as {
    deck: OnlineRoomDeckDetails;
  };
  assert.equal(view.room.deck.presetId, "official-miracles");
  assert.equal(details.deck.contentKey, view.room.deck.contentKey);
  assert.equal(details.deck.cards.length, 237);
});

test("T-069 the client sends deck choices to the room routes", async () => {
  const requests: Array<[string, unknown]> = [];
  const transport = createOnlineRoomTransport(async (input, init) => {
    requests.push([
      String(input),
      init?.body === undefined ? null : JSON.parse(String(init.body))
    ]);
    return Response.json({ ok: true, room: {}, deck: {} });
  });
  await transport.setDeck("room_1", "csrf", WEAPONS);
  await transport.deck("room_1");
  assert.deepEqual(requests, [
    ["/api/rooms/room_1/deck", { deck: WEAPONS }],
    ["/api/rooms/room_1/deck", null]
  ]);
});

test("T-069 the lobby shows a select to the host and escaped text to guests", () => {
  const deck = {
    presetId: "user-1",
    name: '<img src=x onerror="a">',
    description: "<script>'&",
    contentKey: "key"
  };
  const closed = { contentsOpen: false, contents: null };
  const guest = renderLobbyDeck(deck, { editable: false, ...closed });
  const host = renderLobbyDeck(deck, { editable: true, ...closed });
  assert.equal(guest.includes("<select"), false);
  assert.match(host, /<select data-lobby-deck-select>/u);
  // A deck that is not in the list is still shown as the current one.
  assert.match(host, /<option value="" selected disabled>&lt;img/u);
  for (const html of [guest, host]) {
    assert.ok(html.includes("&lt;img src=x onerror=&quot;a&quot;&gt;"));
    assert.ok(html.includes("&lt;script&gt;&#39;&amp;"));
    assert.equal(/<img|<script/u.test(html), false);
    assert.equal(html.includes("<details data-lobby-deck-details open"), false);
  }
  const official = renderLobbyDeck(
    { ...deck, presetId: "official-weapons", name: "武器まつり" },
    { editable: true, ...closed }
  );
  assert.match(official, /value="official-weapons" selected/u);
  assert.equal(official.match(/ selected/gu)?.length, 1);
});

test("T-069 deck contents list Japanese names and shares by category", () => {
  const html = renderDeckContents([
    { cardDefinitionId: "bronze-club", weight: 1 },
    { cardDefinitionId: "exchange", weight: 3 }
  ]);
  assert.match(html, /取引\s*<small>1種 75\.0%/u);
  assert.match(html, /武器\s*<small>1種 25\.0%/u);
  assert.match(html, /銅のこん棒<\/span>\s*<span>25\.0%/u);
  assert.equal(html.includes("防具"), false);
  const all = renderDeckContents(STANDARD_DECK_PRESET.cards);
  assert.equal(all.match(/<li>/gu)?.length, 237);
});

test("T-069 polling keeps the lobby until the room changes", async () => {
  const { rooms, host, guest, created } = invitationRoom();
  const participantId = created.hostParticipantId;
  let writes = 0;
  let html = "";
  let deckLoads = 0;
  let toggle = (): void => {};
  const details = {
    open: true,
    addEventListener(_type: string, listener: () => void) {
      toggle = listener;
    }
  };
  const root = {
    get innerHTML() {
      return html;
    },
    set innerHTML(value: string) {
      html = value;
      writes += 1;
    },
    querySelector: (selector: string) =>
      selector === "[data-lobby-deck-details]" ? details : null,
    querySelectorAll: () => []
  } as unknown as HTMLElement;
  const lobby = mountOnlineLobby(root, rooms.view(host), {
    roomId: created.roomId,
    participantId,
    csrfToken: "csrf",
    pollIntervalMs: 60_000,
    clipboard: { writeText: async () => {} },
    transport: {
      deck: async () => {
        deckLoads += 1;
        return rooms.deck(host);
      }
    } as unknown as OnlineRoomTransport,
    onStarted() {}
  });
  const settle = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(writes, 1);
    toggle();
    await settle();
    assert.equal(deckLoads, 1);
    assert.match(html, /data-lobby-deck-details open/u);
    assert.match(html, /銅のこん棒/u);

    const writesBeforePoll = writes;
    lobby.update(rooms.view(host));
    assert.equal(writes, writesBeforePoll);

    rooms.setReady(guest, true);
    lobby.update(rooms.view(host));
    assert.equal(writes, writesBeforePoll + 1);
    assert.match(html, /data-lobby-deck-details open/u);
    assert.match(html, /銅のこん棒/u);
    assert.equal(deckLoads, 1);

    lobby.update(rooms.setDeck(host, WEAPONS));
    await settle();
    assert.equal(deckLoads, 2);
    assert.match(html, /銅のこん棒/u);
  } finally {
    lobby.dispose();
  }
});
