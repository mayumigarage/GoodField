import assert from "node:assert/strict";
import test from "node:test";

import {
  applyCategoryAction,
  newDeckDraft,
  putCustomCard
} from "../packages/client/src/deck-editor.ts";
import {
  loadUserDecks,
  saveUserDeck,
  USER_DECKS_STORAGE_KEY
} from "../packages/client/src/deck-store.ts";
import { mountOnlineLobby } from "../packages/client/src/online-lobby.ts";
import type {
  OnlineRoom,
  OnlineRoomTransport
} from "../packages/client/src/online-lobby.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { STANDARD_DECK_PRESET } from "../packages/shared/src/deck-preset.ts";
import { createMatch } from "../packages/server/src/engine.ts";

const NOW = "2026-12-27T00:00:00.000Z";

test("T-077 deck data damaged as a whole is reported and kept", () => {
  const values = new Map([[USER_DECKS_STORAGE_KEY, '[{"presetId":"user-a"']]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value)
  };
  assert.equal(loadUserDecks(storage).unreadableCount, 1);
  const deck = { ...STANDARD_DECK_PRESET, presetId: "user-b", name: "新規" };
  assert.deepEqual(saveUserDeck(storage, deck), { ok: true });
  assert.deepEqual(loadUserDecks(storage).decks, [deck]);
  const saved = JSON.parse(values.get(USER_DECKS_STORAGE_KEY)!) as unknown[];
  assert.equal(saved[0], '[{"presetId":"user-a"');
});

test("T-077 restoring the weights keeps a new custom card in the deck", () => {
  const draft = putCustomCard(newDeckDraft(STANDARD_DECK_PRESET, []), {
    cardDefinitionId: "custom-1",
    name: "霧の剣",
    category: "WEAPON",
    element: "FIRE",
    price: 5,
    attack: 5,
    additive: false,
    hitRate: 100,
    calamity: null
  }, 5);
  const restored = applyCategoryAction(draft, "WEAPON", "RESTORE");
  assert.equal(restored.weights.get("custom-1"), 5);
  assert.equal(
    applyCategoryAction(draft, "WEAPON", "CLEAR").weights.get("custom-1"),
    0
  );
});

test("T-077 a poll older than an operation does not undo it", async () => {
  const wait = (): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, 5));
  const room = (presetId: string): OnlineRoom => ({
    roomId: "room",
    hostParticipantId: "host",
    accessMode: "INVITATION",
    status: "OPEN",
    seatCount: 2,
    allowSpectators: false,
    endTimeThreshold: null,
    deck: { presetId, name: presetId, description: "", contentKey: presetId },
    seats: [],
    matchId: null,
    canStart: false
  }) as unknown as OnlineRoom;
  let html = "";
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
  const polls: ((polled: OnlineRoom) => void)[] = [];
  const lobby = mountOnlineLobby(root, room("official-standard"), {
    roomId: "room",
    participantId: "host",
    csrfToken: "csrf",
    pollIntervalMs: 1,
    clipboard: { writeText: async () => {} },
    transport: {
      view: () => new Promise<OnlineRoom>((resolve) => polls.push(resolve))
    } as unknown as OnlineRoomTransport,
    onStarted() {}
  });
  try {
    while (polls.length === 0) await wait();
    lobby.update(room("official-weapons"));
    polls[0]!(room("official-standard"));
    await wait();
    assert.match(html, /value="official-weapons" selected/u);
    while (polls.length === 1) await wait();
    polls[1]!(room("official-miracles"));
    await wait();
    assert.match(html, /value="official-miracles" selected/u);
  } finally {
    lobby.dispose();
  }
});

test("T-077 realtime messages carry the server's time", () => {
  const { state, events } = createMatch({
    matchId: "t077",
    seed: "t077",
    now: NOW,
    players: ["a", "b"].map((playerId) => ({ playerId, displayName: playerId }))
  });
  const hub = new RealtimeMatchHub({ clock: () => NOW });
  hub.registerMatch(state, events);
  for (const lastEventSeq of [null, state.eventSequence]) {
    const message = hub.synchronize(
      { type: "SYNC_MATCH", matchId: "t077", lastEventSeq },
      { kind: "PLAYER", playerId: "a" }
    );
    assert.ok(message.type !== "SYNC_ERROR");
    assert.equal(message.serverTime, NOW);
  }
});
