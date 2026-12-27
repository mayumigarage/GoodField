import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  exportDeckText,
  importDeckText,
  loadUserDecks,
  MAX_DECK_IMPORT_SIZE,
  saveUserDeck
} from "../packages/client/src/deck-store.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import {
  MAX_COMMAND_BODY_BYTES,
  MAX_DECK_BODY_BYTES
} from "../packages/server/src/security.ts";
import { NORMAL_GRANT_POOL } from "../packages/shared/src/cards.ts";
import { validateDeckPreset } from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";

const EMOJI = "\u{1F5E1}";

/** Every text, list and enumerated value at its longest. */
function largestDeck(): DeckPreset {
  const condition = (value: number) => ({
    kind: "RESOURCE",
    who: "OPPONENT",
    resource: "MONEY",
    compare: "AT_LEAST",
    value
  });
  const action = {
    kind: "CHANGE_RESOURCE",
    resource: "MONEY",
    direction: "GAIN",
    amount: { base: "TARGET_CALAMITIES", percent: 500 }
  };
  const effect = {
    when: "DAMAGE_DEALT",
    target: "RANDOM_PLAYER",
    conditions: [condition(98), condition(99)],
    actions: [action, action, action]
  };
  const customCards = Array.from({ length: 20 }, (_, index) => ({
    cardDefinitionId: `custom-${String(index).padStart(24, "z")}`,
    name: `${EMOJI.repeat(11)}${String.fromCodePoint(0x1f600 + index)}`,
    // With the longest specials of each, a weapon is the longest card.
    category: "WEAPON",
    element: "PHYSICAL",
    price: 30,
    attack: 30,
    additive: false,
    hitRate: 100,
    calamity: "HEAVEN_SICKNESS",
    specials: ["ATTACK_EVERY_ENEMY", "DEAL_SAME_DAMAGE", "REFLECT_MIRACLE"],
    imageId: String(index).padStart(64, "f"),
    effects: [effect, effect, effect]
  }));
  const validation = validateDeckPreset({
    schemaVersion: 3,
    presetId: `user-${"a".repeat(35)}`,
    name: EMOJI.repeat(20),
    description: EMOJI.repeat(100),
    cardPoolVersion: EMOJI.repeat(64),
    cards: [
      ...NORMAL_GRANT_POOL.map(({ key }) => key),
      ...customCards.map(({ cardDefinitionId }) => cardDefinitionId)
    ].map((cardDefinitionId) => ({ cardDefinitionId, weight: 100 })),
    customCards
  });
  if (!validation.ok) assert.fail(validation.errors.join("\n"));
  return validation.preset;
}

/** The same JSON with every non-ASCII character as \u escapes. */
function escaped(json: string): string {
  return json.replace(/[^\x00-\x7f]/gu, (text) =>
    [...Array(text.length).keys()]
      .map((index) =>
        `\\u${text.charCodeAt(index).toString(16).padStart(4, "0")}`
      )
      .join("")
  );
}

/** Trailing spaces keep the JSON and bring it to exactly this many bytes. */
function padded(body: string, size: number): string {
  const missing = size - Buffer.byteLength(body);
  assert.ok(missing >= 0, `${Buffer.byteLength(body)} > ${size}`);
  return body + " ".repeat(missing);
}

test("T-084 the largest deck passes every route that takes a deck", async (context) => {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages")
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  const post = (
    route: string,
    body: string,
    headers: Record<string, string> = {}
  ): Promise<Response> =>
    fetch(`${url}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, ...headers },
      body
    });

  const deck = { kind: "CUSTOM", preset: largestDeck() };
  const matchBody = JSON.stringify({
    displayName: EMOJI.repeat(20),
    cpuCount: 8,
    mode: "TRAINING",
    endTimeThreshold: 150,
    deck
  });
  const roomBody = JSON.stringify({
    displayName: EMOJI.repeat(20),
    passphrase: EMOJI.repeat(40),
    seatCount: 9,
    cpuCount: 8,
    allowSpectators: false,
    endTimeThreshold: 150,
    deck,
    requestId: "r".repeat(128)
  });
  const sizes = [matchBody, roomBody, escaped(roomBody)].map((body) =>
    Buffer.byteLength(body)
  );
  context.diagnostic(`body bytes (match, room, escaped room): ${sizes.join(", ")}`);
  // Some room is left, but not several times what is needed.
  assert.ok(Math.max(...sizes) < MAX_DECK_BODY_BYTES * 0.95);
  assert.ok(Math.max(...sizes) > MAX_DECK_BODY_BYTES / 2);

  const match = await post(
    "/api/matches",
    padded(matchBody, MAX_DECK_BODY_BYTES)
  );
  assert.equal(match.status, 201);

  const room = await post(
    "/api/rooms",
    padded(escaped(roomBody), MAX_DECK_BODY_BYTES)
  );
  assert.equal(room.status, 201);
  const admission = await room.json() as {
    room: { roomId: string };
    csrfToken: string;
  };
  const credentials = {
    cookie: room.headers.get("set-cookie")?.split(";")[0] ?? "",
    "x-goodfield-csrf": admission.csrfToken
  };
  const roomRoute = `/api/rooms/${admission.room.roomId}`;
  const changed = await post(
    `${roomRoute}/deck`,
    padded(JSON.stringify({ deck }), MAX_DECK_BODY_BYTES),
    credentials
  );
  assert.equal(changed.status, 200);

  for (const [route, limit, headers] of [
    ["/api/matches", MAX_DECK_BODY_BYTES, {}],
    ["/api/rooms", MAX_DECK_BODY_BYTES, {}],
    [`${roomRoute}/deck`, MAX_DECK_BODY_BYTES, credentials],
    ["/api/rooms/join", MAX_COMMAND_BODY_BYTES, {}],
    [`${roomRoute}/ready`, MAX_COMMAND_BODY_BYTES, credentials]
  ] as [string, number, Record<string, string>][]) {
    const response = await post(route, padded("{}", limit + 1), headers);
    assert.equal(response.status, 413, route);
  }
  assert.equal(MAX_COMMAND_BODY_BYTES, 16 * 1024);
});

test("T-084 the largest deck is saved, exported and imported", () => {
  const deck = largestDeck();
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string): string | null => values.get(key) ?? null,
    setItem: (key: string, value: string): void => void values.set(key, value)
  };
  assert.deepEqual(saveUserDeck(storage, deck), { ok: true });
  assert.deepEqual(loadUserDecks(storage).decks, [deck]);

  const text = exportDeckText(deck);
  const windowsText = `\ufeff${text.replaceAll("\n", "\r\n")}`;
  const bytes = Buffer.byteLength(windowsText);
  // The file picker compares bytes and the text field compares characters.
  assert.ok(bytes <= MAX_DECK_IMPORT_SIZE, `${bytes}`);
  for (const input of [text, windowsText, escaped(text)]) {
    assert.ok(Buffer.byteLength(input) <= MAX_DECK_IMPORT_SIZE);
    assert.deepEqual(
      importDeckText(input.padEnd(MAX_DECK_IMPORT_SIZE), "user-new"),
      { ok: true, deck: { ...deck, presetId: "user-new" } }
    );
  }
  assert.equal(
    importDeckText(text.padEnd(MAX_DECK_IMPORT_SIZE + 1), "user-new").ok,
    false
  );
});
