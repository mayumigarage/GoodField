import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  createLocalMatchTransport,
  renderDeckPicker
} from "../packages/client/src/browser-app.ts";
import {
  applyCategoryAction,
  copiedDeckName,
  DECK_EDITOR_GROUPS,
  deckFileName,
  deckFromDraft,
  draftProblems,
  draftTotals,
  editDeckDraft,
  hasDraftProblems,
  isDraftChanged,
  matchesCardSearch,
  newDeckDraft,
  parseDeckWeight,
  renderDeckEditor,
  renderDeckList,
  setDraftWeight
} from "../packages/client/src/deck-editor.ts";
import {
  createUserDeckId,
  deleteUserDeck,
  exportDeckText,
  importDeckText,
  loadUserDecks,
  MAX_DECK_IMPORT_SIZE,
  MAX_USER_DECKS,
  saveUserDeck,
  USER_DECKS_STORAGE_KEY
} from "../packages/client/src/deck-store.ts";
import type { DeckStorage } from "../packages/client/src/deck-store.ts";
import {
  deckShareText,
  selectableDeck
} from "../packages/client/src/deck-view.ts";
import {
  createOnlineRoomTransport,
  mountOnlineLobby,
  renderLobbyDeck
} from "../packages/client/src/online-lobby.ts";
import type {
  OnlineRoomTransport
} from "../packages/client/src/online-lobby.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import {
  OnlineRoomError,
  OnlineRoomService,
  parseCreateOnlineRoomRequest
} from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import {
  parseCreateRuntimeMatchRequest,
  RuntimeMatchService
} from "../packages/server/src/runtime-match.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import { MAX_COMMAND_BODY_BYTES } from "../packages/server/src/security.ts";
import {
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL
} from "../packages/shared/src/cards.ts";
import {
  deckSelectionFor,
  resolveDeckSelection,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  DeckPreset,
  StandardCardsDeckPreset
} from "../packages/shared/src/deck-preset.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const HOSTILE_NAME = `"><img src=x>'`;

function userDeck(
  overrides: Partial<StandardCardsDeckPreset> = {}
): StandardCardsDeckPreset {
  return {
    schemaVersion: 1,
    presetId: "user-3f2a9c",
    name: "こん棒デッキ",
    description: "こん棒と両替だけ",
    cardPoolVersion: CARD_POOL_VERSION,
    cards: [
      { cardDefinitionId: "bronze-club", weight: 4 },
      { cardDefinitionId: "exchange", weight: 1 }
    ],
    ...overrides
  };
}

function memoryStorage(initial?: string): DeckStorage & { text: string | null } {
  return {
    text: initial ?? null,
    getItem(key) {
      return key === USER_DECKS_STORAGE_KEY ? this.text : null;
    },
    setItem(key, value) {
      assert.equal(key, USER_DECKS_STORAGE_KEY);
      this.text = value;
    }
  };
}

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
  return { api, matches, rooms };
}

function roomError(code: string, status: number): (error: unknown) => boolean {
  return (error) =>
    error instanceof OnlineRoomError &&
    error.code === code &&
    error.status === status;
}

test("T-070 submitted decks are accepted only under a user- ID", () => {
  const deck = userDeck();
  const selection = deckSelectionFor(deck);
  assert.deepEqual(selection, { kind: "CUSTOM", preset: deck });
  assert.deepEqual(resolveDeckSelection(selection), { ok: true, preset: deck });
  assert.deepEqual(deckSelectionFor(STANDARD_DECK_PRESET), {
    kind: "OFFICIAL",
    presetId: "official-standard"
  });

  const { matches, rooms } = services();
  for (const invalid of [
    { kind: "CUSTOM" },
    { kind: "CUSTOM", preset: null },
    { kind: "CUSTOM", preset: STANDARD_DECK_PRESET },
    { kind: "CUSTOM", preset: userDeck({ presetId: "official-mine" }) },
    { kind: "CUSTOM", preset: userDeck({ cards: [] }) },
    { kind: "CUSTOM", preset: { ...deck, extra: 1 } },
    { kind: "CUSTOM", preset: deck, presetId: "official-standard" },
    { kind: "OFFICIAL", presetId: deck.presetId },
    { kind: "custom", preset: deck }
  ]) {
    assert.equal(resolveDeckSelection(invalid).ok, false);
    assert.throws(
      () => matches.create({ displayName: "A", deck: invalid } as never),
      /Invalid deck/u
    );
    assert.throws(
      () => rooms.create({ displayName: "A", deck: invalid } as never),
      roomError("INVALID_REQUEST", 400)
    );
  }
});

test("T-070 request parsing keeps submitted contents through every pass", () => {
  const body = { displayName: "Alice", deck: deckSelectionFor(userDeck()) };
  const match = parseCreateRuntimeMatchRequest(body);
  assert.deepEqual(match.deck, body.deck);
  assert.deepEqual(parseCreateRuntimeMatchRequest(match), match);
  const room = parseCreateOnlineRoomRequest(body);
  assert.deepEqual(room.deck, body.deck);
  assert.deepEqual(parseCreateOnlineRoomRequest(room), room);
});

test("T-070 matches and rooms are played with the submitted cards", () => {
  const { api, matches, rooms } = services();
  const deck = userDeck();
  const selection = deckSelectionFor(deck);
  const match = api.matchState(
    matches.create({ displayName: "Alice", cpuCount: 2, deck: selection })
      .matchId
  );
  assert.deepEqual(match?.deck, deck);
  const dealt = new Set(
    Object.values(match?.players ?? {}).flatMap(({ hand }) =>
      hand.map(({ cardDefinitionId }) => cardDefinitionId)
    )
  );
  assert.ok(dealt.size > 0);
  for (const cardDefinitionId of dealt) {
    assert.ok(["bronze-club", "exchange"].includes(cardDefinitionId));
  }

  const host = rooms.create({
    displayName: "Host",
    seatCount: 2,
    cpuCount: 1,
    deck: selection,
    requestId: "request-0001"
  });
  assert.equal(host.room.deck.name, deck.name);
  // The same request returns the same room; another deck is a conflict.
  const again = {
    displayName: "Host",
    seatCount: 2,
    cpuCount: 1,
    requestId: "request-0001"
  };
  assert.equal(
    rooms.create({ ...again, deck: selection }).room.roomId,
    host.room.roomId
  );
  assert.throws(
    () => rooms.create({
      ...again,
      deck: deckSelectionFor(userDeck({ name: "別のデッキ" }))
    }),
    roomError("IDEMPOTENCY_CONFLICT", 409)
  );
  rooms.setReady(host.session.session, true);
  const started = rooms.start(host.session.session);
  assert.deepEqual(api.matchState(started.matchId)?.deck, deck);
});

/** JSON with every character outside a-z written as a \\u escape. */
function escapedJson(text: string): string {
  return `"${Array.from({ length: text.length }, (_, index) =>
    `\\u${text.charCodeAt(index).toString(16).padStart(4, "0")}`
  ).join("")}"`;
}

test("T-070 the largest valid deck fits every request", async (context) => {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages")
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  const cards = NORMAL_GRANT_POOL.map(({ key }) => ({
    cardDefinitionId: key,
    weight: 100
  }));
  assert.equal(cards.length, 237);
  const emoji = "\u{1F5E1}";
  const deck = `{"kind":"CUSTOM","preset":{"schemaVersion":1,"presetId":"${
    `user-${"a".repeat(35)}`
  }","name":${escapedJson(emoji.repeat(20))},"description":${
    escapedJson(emoji.repeat(100))
  },"cardPoolVersion":${escapedJson(emoji.repeat(64))},"cards":${
    JSON.stringify(cards)
  }}}`;
  const displayName = escapedJson(emoji.repeat(20));
  const sizes: number[] = [];
  const post = async (
    route: string,
    body: string,
    headers: Record<string, string> = {}
  ): Promise<Response> => {
    const size = Buffer.byteLength(body);
    sizes.push(size);
    assert.ok(size <= MAX_COMMAND_BODY_BYTES, `${route}: ${size}`);
    return fetch(`${url}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, ...headers },
      body
    });
  };

  const match = await post(
    "/api/matches",
    `{"displayName":${displayName},"cpuCount":8,"mode":"TRAINING",` +
      `"endTimeThreshold":150,"deck":${deck}}`
  );
  assert.equal(match.status, 201);
  const created = await post(
    "/api/rooms",
    `{"displayName":${displayName},"passphrase":${
      escapedJson(emoji.repeat(40))
    },"seatCount":9,"cpuCount":8,"allowSpectators":false,` +
      `"endTimeThreshold":150,"deck":${deck},"requestId":"${"r".repeat(128)}"}`
  );
  assert.equal(created.status, 201);
  const admission = await created.json() as {
    room: { roomId: string; deck: { name: string } };
    csrfToken: string;
  };
  assert.equal(admission.room.deck.name, emoji.repeat(20));
  const changed = await post(
    `/api/rooms/${admission.room.roomId}/deck`,
    `{"deck":${deck}}`,
    {
      cookie: created.headers.get("set-cookie")?.split(";")[0] ?? "",
      "x-goodfield-csrf": admission.csrfToken
    }
  );
  assert.equal(changed.status, 200);
  context.diagnostic(`body bytes (match, room, deck): ${sizes.join(", ")}`);
});

test("T-070 names and descriptions cannot hide or reorder text", () => {
  const accepts = (overrides: Partial<StandardCardsDeckPreset>): boolean =>
    validateDeckPreset(userDeck(overrides)).ok;
  for (const character of [
    "\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d",
    "\u202e", "\u2066", "\u2067", "\u2068", "\u2069", "\u2028", "\u2029"
  ]) {
    assert.equal(accepts({ name: `a${character}b` }), false);
    assert.equal(accepts({ description: `a${character}b` }), false);
  }
  for (const name of [
    "\u200b", "\u200d\ufe0f", "\u2060\u00ad", "\u3164", "\u2800", "\u115f"
  ]) {
    assert.equal(accepts({ name }), false, JSON.stringify(name));
  }
  for (const name of [
    "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}",
    "\u2764\ufe0f",
    "\u{1F1EF}\u{1F1F5}",
    "が\u200b",
    "!"
  ]) {
    assert.equal(accepts({ name }), true, JSON.stringify(name));
  }
  assert.equal(accepts({ description: "" }), true);
});

test("T-070 nobody becomes ready for a deck they have not seen", async () => {
  const { rooms } = services();
  const host = rooms.create({ displayName: "Host", seatCount: 2 });
  const guest = rooms.join(host.room.roomId, {
    displayName: "Guest",
    inviteCode: host.inviteCode
  }).session.session;
  const seen = rooms.view(guest).deck.contentKey;
  const changed = rooms.setDeck(
    host.session.session,
    deckSelectionFor(userDeck())
  );
  const guestReady = (): boolean | undefined =>
    rooms.view(guest).seats[1]?.ready;
  assert.throws(
    () => rooms.setReady(guest, true, seen),
    roomError("DECK_CHANGED", 409)
  );
  assert.equal(guestReady(), false);
  assert.throws(
    () => rooms.setReady(guest, true, 1 as never),
    roomError("INVALID_REQUEST", 400)
  );
  rooms.setReady(guest, true, changed.deck.contentKey);
  assert.equal(guestReady(), true);
  // Taking readiness back is always allowed, and so is the old request form.
  rooms.setReady(guest, false, seen);
  assert.equal(guestReady(), false);
  rooms.setReady(guest, true);
  assert.equal(guestReady(), true);

  const bodies: unknown[] = [];
  const transport = createOnlineRoomTransport(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(
      { ok: false, code: "DECK_CHANGED", message: "The room deck has changed" },
      { status: 409 }
    );
  });
  await assert.rejects(
    transport.ready("room_1", "csrf", true, seen),
    /デッキが変更されました/u
  );
  assert.deepEqual(bodies, [{ ready: true, deckContentKey: seen }]);
});

test("T-070 the store saves, replaces, and deletes decks", () => {
  const storage = memoryStorage();
  assert.deepEqual(loadUserDecks(storage), {
    decks: [],
    unreadableCount: 0,
    available: true
  });
  const first = userDeck();
  const second = userDeck({ presetId: "user-2", name: "二つ目" });
  assert.deepEqual(saveUserDeck(storage, first), { ok: true });
  assert.deepEqual(saveUserDeck(storage, second), { ok: true });
  assert.deepEqual(loadUserDecks(storage).decks, [first, second]);
  const renamed = { ...first, name: "改名" };
  saveUserDeck(storage, renamed);
  assert.deepEqual(loadUserDecks(storage).decks, [renamed, second]);
  assert.deepEqual(deleteUserDeck(storage, first.presetId), { ok: true });
  assert.deepEqual(loadUserDecks(storage).decks, [second]);
  for (const invalid of [
    STANDARD_DECK_PRESET,
    userDeck({ name: "" })
  ]) {
    const result = saveUserDeck(storage, invalid);
    assert.equal(!result.ok && result.reason, "INVALID");
  }
  assert.equal(
    createUserDeckId((size) => new Uint8Array(size).fill(10)),
    "user-0a0a0a0a0a0a0a0a"
  );
  assert.match(createUserDeckId(), /^user-[0-9a-f]{16}$/u);
});

test("T-070 damaged storage never breaks loading", () => {
  for (const text of ["", "{", "null", "1", '"a"', '{"decks":[]}']) {
    assert.deepEqual(loadUserDecks(memoryStorage(text)).decks, []);
  }
  const good = userDeck();
  const newer = { schemaVersion: 4, presetId: "user-newer" };
  const storage = memoryStorage(JSON.stringify([
    null,
    1,
    STANDARD_DECK_PRESET,
    { ...good, cards: "none" },
    good,
    { ...good, name: "同じID" },
    newer
  ]));
  assert.deepEqual(loadUserDecks(storage), {
    decks: [good],
    unreadableCount: 6,
    available: true
  });
  // A deck written by a newer version survives saving with this one.
  saveUserDeck(storage, userDeck({ presetId: "user-2" }));
  assert.deepEqual(
    (JSON.parse(storage.text ?? "") as unknown[]).includes(null),
    true
  );
  assert.ok(storage.text?.includes("user-newer"));
  assert.equal(loadUserDecks(storage).decks.length, 2);
});

test("T-070 the store reports its limit and refused writes", () => {
  const storage = memoryStorage();
  for (let index = 0; index < MAX_USER_DECKS; index += 1) {
    assert.equal(
      saveUserDeck(storage, userDeck({ presetId: `user-${index}` })).ok,
      true
    );
  }
  const before = storage.text;
  const refused = saveUserDeck(storage, userDeck({ presetId: "user-extra" }));
  assert.equal(!refused.ok && refused.reason, "LIMIT");
  assert.match(refused.ok ? "" : refused.message, /30個まで/u);
  assert.equal(storage.text, before);
  assert.equal(
    saveUserDeck(storage, userDeck({ presetId: "user-0", name: "編集" })).ok,
    true
  );

  const throwing = (name: string): DeckStorage => ({
    getItem: () => null,
    setItem() {
      throw Object.assign(new Error("refused"), { name });
    }
  });
  const quota = saveUserDeck(throwing("QuotaExceededError"), userDeck());
  assert.equal(!quota.ok && quota.reason, "QUOTA");
  const denied = saveUserDeck(throwing("SecurityError"), userDeck());
  assert.equal(!denied.ok && denied.reason, "UNAVAILABLE");
  const unreadable: DeckStorage = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      assert.fail("must not overwrite storage that cannot be read");
    }
  };
  assert.equal(loadUserDecks(unreadable).available, false);
  assert.equal(saveUserDeck(unreadable, userDeck()).ok, false);
  assert.equal(deleteUserDeck(unreadable, "user-1").ok, false);
});

test("T-070 an exported deck imports as an equal deck with a new ID", () => {
  for (const deck of [userDeck(), STANDARD_DECK_PRESET]) {
    const text = exportDeckText(deck);
    assert.match(text, /^\{\n {2}"schemaVersion": 1,/u);
    for (const input of [text, `\ufeff${text}`]) {
      assert.deepEqual(importDeckText(input, "user-new"), {
        ok: true,
        deck: { ...deck, presetId: "user-new" }
      });
    }
  }
  assert.ok(
    exportDeckText(STANDARD_DECK_PRESET).length < MAX_DECK_IMPORT_SIZE / 2
  );
});

test("T-070 bad imports are refused with Japanese reasons", () => {
  const errorsOf = (text: string): string[] => {
    const result = importDeckText(text, "user-new");
    assert.equal(result.ok, false, text.slice(0, 80));
    const errors = result.ok ? [] : result.errors;
    assert.ok(errors.length > 0);
    for (const error of errors) {
      assert.match(error, /[ぁ-ん]/u);
      assert.equal(/<|script/u.test(error), false);
    }
    return errors;
  };
  for (const text of ["", " \n", "{", "[]", "null", "1", '"a"', "{}"]) {
    errorsOf(text);
  }
  errorsOf("[".repeat(60_000));
  assert.match(
    errorsOf(" ".repeat(MAX_DECK_IMPORT_SIZE + 1)).join(),
    /大きすぎ/u
  );
  const json = JSON.stringify(userDeck());
  for (const text of [
    json.replace("{", '{"__proto__":{"polluted":1},'),
    json.replace('{"cardDef', '{"__proto__":{"polluted":1},"cardDef'),
    json.replace("bronze-club", "__proto__"),
    json.replace("bronze-club", "<script>alert(1)</script>"),
    json.replace('"weight":4', '"weight":1e9')
  ]) {
    assert.notEqual(text, json);
    errorsOf(text);
  }
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.deepEqual(
    errorsOf(json.replace('"schemaVersion":1', '"schemaVersion":4,"x":1')),
    ["このデッキの形式には対応していません。"]
  );
  const many = errorsOf(JSON.stringify({
    ...userDeck(),
    cards: Array.from({ length: 50 }, () => ({}))
  }));
  assert.equal(many.length, 6);
  assert.match(many[0] ?? "", /カード一覧の1番目/u);
  // A script in the name is only text, which every view escapes.
  assert.equal(
    importDeckText(
      json.replace("こん棒デッキ", "<script>1</script>"),
      "user-new"
    ).ok,
    true
  );
});

test("T-070 the editor groups every grantable card once", () => {
  const ids = DECK_EDITOR_GROUPS.flatMap(({ cards }) =>
    cards.map(({ cardDefinitionId }) => cardDefinitionId)
  );
  assert.deepEqual(
    [...ids].sort(),
    NORMAL_GRANT_POOL.map(({ key }) => key).sort()
  );
  assert.deepEqual(
    DECK_EDITOR_GROUPS.map(({ label, cards }) => [label, cards.length]),
    [["取引", 3], ["武器", 107], ["防具", 78], ["雑貨", 19], ["奇跡", 30]]
  );
  assert.equal(matchesCardSearch("銅のこん棒", " コン棒 "), true);
  assert.equal(matchesCardSearch("セイバーロッド", "せいばー"), true);
  assert.equal(matchesCardSearch("銅のこん棒", "剣"), false);
  assert.equal(matchesCardSearch("銅のこん棒", ""), true);
});

test("T-070 weights change one by one and by category", () => {
  assert.deepEqual(
    ["", " 7 ", "007", "0", "100", "101", "-1", "1.5", "1e1", "a"]
      .map(parseDeckWeight),
    [0, 7, 7, 0, 100, null, null, null, null, null]
  );
  const initial = newDeckDraft(STANDARD_DECK_PRESET, []);
  assert.equal(initial.presetId, null);
  assert.equal(initial.name, "標準のコピー");
  assert.equal(isDraftChanged(initial, initial), false);
  assert.deepEqual(
    validateDeckPreset(deckFromDraft(initial, "user-new")),
    {
      ok: true,
      preset: {
        ...STANDARD_DECK_PRESET,
        presetId: "user-new",
        name: "標準のコピー"
      }
    }
  );

  const heavy = setDraftWeight(initial, "bronze-club", 60);
  assert.equal(initial.weights.get("bronze-club"), 3);
  assert.equal(isDraftChanged(heavy, initial), true);
  const doubled = applyCategoryAction(heavy, "WEAPON", "DOUBLE");
  assert.equal(doubled.weights.get("bronze-club"), 100);
  assert.equal(doubled.weights.get("silver-club"), 2);
  assert.equal(doubled.weights.get("exchange"), 20);
  const cleared = applyCategoryAction(doubled, "WEAPON", "CLEAR");
  assert.equal(draftTotals(cleared).categories.get("WEAPON")?.cardCount, 0);
  assert.equal(draftTotals(cleared).cardCount, 130);
  const restored = applyCategoryAction(cleared, "WEAPON", "RESTORE");
  assert.equal(isDraftChanged(restored, initial), false);
  assert.deepEqual(
    [draftTotals(restored).weight, draftTotals(restored).cardCount],
    [500, 237]
  );

  // Cards that the source deck lacks go back to "not included".
  const small = editDeckDraft(userDeck());
  assert.equal(small.presetId, "user-3f2a9c");
  const added = setDraftWeight(small, "silver-club", 5);
  assert.equal(
    isDraftChanged(applyCategoryAction(added, "WEAPON", "RESTORE"), small),
    false
  );
  assert.deepEqual(deckFromDraft(small, "user-3f2a9c"), userDeck());
  assert.deepEqual(
    [deckShareText(1, 4), deckShareText(1, 9_999), deckShareText(0, 0)],
    ["25.0%", "0.1%未満", "0%"]
  );
});

test("T-070 the editor explains what stops saving", () => {
  const draft = editDeckDraft(userDeck());
  assert.equal(hasDraftProblems(draftProblems(draft)), false);
  assert.equal(
    hasDraftProblems(draftProblems({ ...draft, name: " 前後の空白 " })),
    false
  );
  for (const name of ["", " ", "あ".repeat(21), "a\u202eb", "\u200b"]) {
    assert.match(draftProblems({ ...draft, name }).name ?? "", /デッキ名/u);
  }
  assert.match(
    draftProblems({ ...draft, description: "あ".repeat(101) }).description ??
      "",
    /100文字以内/u
  );
  const unarmed = setDraftWeight(draft, "bronze-club", 0);
  assert.match(draftProblems(unarmed).cards.join(), /単体で攻撃できる武器/u);
  const empty = setDraftWeight(unarmed, "exchange", 0);
  assert.deepEqual(draftProblems(empty).cards, [
    "カードを1種類以上入れてください。"
  ]);
  const invalid = draftProblems(setDraftWeight(draft, "exchange", null));
  assert.deepEqual([...invalid.invalidCardIds], ["exchange"]);
  assert.match(invalid.cards.join(), /0～100の整数.*両替/u);
});

test("T-070 copies get a free name and exports a safe file name", () => {
  assert.equal(copiedDeckName("標準", ["標準のコピー"]), "標準のコピー2");
  const long = copiedDeckName("\u{1F5E1}".repeat(20), []);
  assert.equal([...long].length, 20);
  assert.ok(long.endsWith("のコピー"));
  assert.equal(deckFileName("武器 まつり"), "goodfield-deck-武器_まつり.json");
  assert.equal(deckFileName("../a\\b:c*?"), "goodfield-deck-a_b_c.json");
  assert.equal(deckFileName("..."), "goodfield-deck-deck.json");
});

test("T-070 pickers list own decks after official ones", async () => {
  const deck = userDeck();
  const html = renderDeckPicker(deck.presetId, [deck]);
  assert.match(html, /value="user-3f2a9c" selected/u);
  assert.equal(html.match(/ selected/gu)?.length, 1);
  assert.ok(html.indexOf("公式デッキ") < html.indexOf("マイデッキ"));
  assert.ok(html.includes(deck.description));
  assert.match(html, /data-open-decks/u);
  assert.equal(selectableDeck(deck.presetId, [deck]), deck);
  // The remembered deck was deleted.
  assert.equal(selectableDeck(deck.presetId, []), STANDARD_DECK_PRESET);
  assert.match(
    renderDeckPicker(deck.presetId, []),
    /value="official-standard" selected/u
  );

  let sent: unknown;
  await createLocalMatchTransport(async (_input, init) => {
    sent = (JSON.parse(String(init?.body)) as { deck: unknown }).deck;
    return Response.json({
      ok: true,
      matchId: "match_1",
      creator: { playerId: "player_1", accessToken: "token" },
      snapshot: {}
    }, { status: 201 });
  }).createMatch("Alice", 1, deckSelectionFor(deck));
  assert.deepEqual(sent, { kind: "CUSTOM", preset: deck });
});

test("T-070 the lobby selects a saved deck only while its cards match", () => {
  const deck = userDeck();
  const summary = {
    presetId: deck.presetId,
    name: deck.name,
    description: deck.description,
    contentKey: "key"
  };
  const render = (
    cards: DeckPreset["cards"] | null,
    userDecks: readonly DeckPreset[]
  ): string =>
    renderLobbyDeck(summary, {
      editable: true,
      contentsOpen: false,
      contents: cards === null ? null : { ...summary, cards },
      userDecks
    });
  const same = render(deck.cards, [deck]);
  assert.match(same, /value="user-3f2a9c" selected/u);
  assert.equal(same.match(/ selected/gu)?.length, 1);
  const edited = {
    ...deck,
    cards: [{ cardDefinitionId: "bronze-club", weight: 9 }]
  };
  for (const other of [
    render(null, [deck]),
    render(deck.cards, [edited]),
    render(deck.cards, [{ ...deck, name: "改名" }]),
    render(deck.cards, [])
  ]) {
    assert.match(other, /value="" selected disabled>こん棒デッキ/u);
    assert.equal(other.match(/ selected/gu)?.length, 1);
  }
});

test("T-070 the lobby compares and submits the saved deck", async () => {
  const { rooms } = services();
  let deck = userDeck();
  const created = rooms.create({
    displayName: "Host",
    seatCount: 2,
    deck: deckSelectionFor(deck)
  });
  const host = created.session.session;
  let html = "";
  let loads = 0;
  let failLoads = true;
  const errors: string[] = [];
  const root = {
    get innerHTML() {
      return html;
    },
    set innerHTML(value: string) {
      html = value;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  } as unknown as HTMLElement;
  const settle = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const lobby = mountOnlineLobby(root, rooms.view(host), {
    roomId: created.room.roomId,
    participantId: created.participantId,
    csrfToken: "csrf",
    pollIntervalMs: 60_000,
    clipboard: { writeText: async () => {} },
    userDecks: () => [deck],
    transport: {
      deck: async () => {
        loads += 1;
        if (failLoads) throw new Error("offline");
        return rooms.deck(host);
      }
    } as unknown as OnlineRoomTransport,
    onStarted() {},
    onError: (message) => errors.push(message)
  });
  try {
    // A failed comparison stays quiet and is not repeated for the same deck.
    await settle();
    lobby.update(rooms.setReady(host, true));
    await settle();
    assert.equal(loads, 1);
    assert.deepEqual(errors, []);
    assert.match(html, /value="" selected disabled/u);

    failLoads = false;
    rooms.setDeck(host, { kind: "OFFICIAL", presetId: "official-weapons" });
    lobby.update(rooms.view(host));
    await settle();
    assert.equal(loads, 1);
    assert.match(html, /value="official-weapons" selected/u);

    deck = userDeck({ presetId: "user-2" });
    lobby.update(rooms.setDeck(host, deckSelectionFor(deck)));
    await settle();
    assert.equal(loads, 2);
    assert.match(html, /value="user-2" selected/u);
  } finally {
    lobby.dispose();
  }
});

test("T-070 user text is escaped in every deck view", () => {
  const deck = userDeck({
    name: HOSTILE_NAME,
    description: `<script>"'&`
  });
  assert.equal(validateDeckPreset(deck).ok, true);
  const summary = {
    presetId: deck.presetId,
    name: deck.name,
    description: deck.description,
    contentKey: "key"
  };
  const views = [
    renderDeckPicker(deck.presetId, [deck]),
    renderDeckList({ decks: [deck], unreadableCount: 1, available: true }),
    renderDeckEditor(editDeckDraft(deck)),
    renderLobbyDeck(summary, {
      editable: true,
      contentsOpen: false,
      contents: null,
      userDecks: [deck]
    })
  ];
  for (const html of views) {
    assert.ok(html.includes("&quot;&gt;&lt;img src=x&gt;&#39;"));
    assert.ok(html.includes("&lt;script&gt;&quot;&#39;&amp;"));
    assert.equal(/<img|<script/u.test(html), false);
  }
  const editor = views[2] ?? "";
  assert.equal(editor.match(/<input type="number"/gu)?.length, 237);
  assert.equal(editor.match(/<label for="deck-card-/gu)?.length, 237);
  const full = renderDeckList({
    decks: Array.from({ length: MAX_USER_DECKS }, () => deck),
    unreadableCount: 0,
    available: true
  });
  assert.match(full, /data-deck-create disabled/u);
});
