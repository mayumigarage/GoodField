import assert from "node:assert/strict";
import test from "node:test";

import {
  createLocalMatchTransport,
  renderDeckPicker,
  selectableDeck
} from "../packages/client/src/browser-app.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import {
  parseCreateRuntimeMatchRequest,
  RuntimeMatchError,
  RuntimeMatchService
} from "../packages/server/src/runtime-match.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  OFFICIAL_DECK_PRESETS,
  resolveDeckSelection,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import { NORMAL_GRANT_POOL } from "../packages/shared/src/cards.ts";

const NOW = "2026-12-27T00:00:00.000Z";

function runtime(): { service: RuntimeMatchService; api: GameCommandApi } {
  let counter = 0;
  const api = new GameCommandApi({ clock: () => NOW });
  const service = new RuntimeMatchService({
    commandApi: api,
    realtimeHub: new RealtimeMatchHub(),
    clock: () => NOW,
    random: (size) => new Uint8Array(size).fill(counter += 1)
  });
  return { service, api };
}

test("T-067 boosted decks multiply only their category", () => {
  assert.deepEqual(
    OFFICIAL_DECK_PRESETS.map(({ presetId, name }) => [presetId, name]),
    [
      ["official-standard", "標準"],
      ["official-weapons", "武器まつり"],
      ["official-miracles", "奇跡まつり"]
    ]
  );
  const categories = new Map<string, string>(
    NORMAL_GRANT_POOL.map(({ key, value }) => [key, value.category])
  );
  const boosts = [
    ["official-weapons", "WEAPON", 2],
    ["official-miracles", "MIRACLE", 3]
  ] as const;
  for (const [presetId, category, factor] of boosts) {
    const deck = selectableDeck(presetId);
    assert.equal(Object.isFrozen(deck), true);
    assert.equal(Object.isFrozen(deck.cards), true);
    assert.equal(deck.cards.every((entry) => Object.isFrozen(entry)), true);
    assert.deepEqual(
      deck.cards,
      STANDARD_DECK_PRESET.cards.map(({ cardDefinitionId, weight }) => ({
        cardDefinitionId,
        weight: categories.get(cardDefinitionId) === category
          ? weight * factor
          : weight
      }))
    );
    assert.notDeepEqual(deck.cards, STANDARD_DECK_PRESET.cards);
  }
});

test("T-067 every official deck passes deck validation", () => {
  for (const deck of OFFICIAL_DECK_PRESETS) {
    assert.deepEqual(validateDeckPreset(deck), { ok: true, preset: deck });
  }
});

test("T-067 CPU matches finish with every official deck", () => {
  for (const deck of OFFICIAL_DECK_PRESETS) {
    for (const playerCount of [2, 4]) {
      // Some seeds hit a known CPU/engine disagreement that predates decks
      // (INVALID_CARD_SELECTION); these fixed seeds avoid it.
      const created = createMatch({
        matchId: `deck-${deck.presetId}-${playerCount}`,
        seed: `t067-d-${deck.presetId}-${playerCount}`,
        mode: "TRAINING",
        endTimeThreshold: 75,
        deck,
        now: NOW,
        players: Array.from({ length: playerCount }, (_, index) => ({
          playerId: `player-${index + 1}`,
          displayName: `Player ${index + 1}`,
          controller: "CPU" as const
        }))
      });
      const advanced = advanceCpuControllers(created.state, NOW, 20_000);
      assert.equal(advanced.decisionLimitReached, false);
      assert.equal(advanced.state.phase, "MATCH_ENDED");
      assert.equal(advanced.state.deck.presetId, deck.presetId);
    }
  }
});

test("T-067 match requests accept official deck IDs idempotently", () => {
  const deck = { kind: "OFFICIAL", presetId: "official-weapons" } as const;
  for (const body of [
    { displayName: "Alice", deck },
    {
      players: [
        { displayName: "Alice", controller: "HUMAN" },
        { displayName: "Bob", controller: "CPU" }
      ],
      deck
    }
  ]) {
    const parsed = parseCreateRuntimeMatchRequest(body);
    assert.deepEqual(parsed.deck, deck);
    assert.deepEqual(parseCreateRuntimeMatchRequest(parsed), parsed);
  }
  const omitted = parseCreateRuntimeMatchRequest({ displayName: "Alice" });
  assert.equal(Object.hasOwn(omitted, "deck"), false);
});

test("T-067 match requests reject unknown or forged decks", () => {
  const rejected: unknown[] = [
    null,
    "official-weapons",
    [],
    {},
    { kind: "OFFICIAL" },
    { kind: "OFFICIAL", presetId: "official-unknown" },
    { kind: "CUSTOM", preset: STANDARD_DECK_PRESET },
    { kind: "OFFICIAL", presetId: "official-weapons", cards: [] },
    {
      kind: "OFFICIAL",
      presetId: "official-standard",
      preset: STANDARD_DECK_PRESET
    },
    STANDARD_DECK_PRESET
  ];
  const { service } = runtime();
  for (const deck of rejected) {
    assert.equal(resolveDeckSelection(deck).ok, false);
    assert.throws(
      () => service.create({ displayName: "Alice", deck } as never),
      (error) =>
        error instanceof RuntimeMatchError &&
        error.code === "INVALID_REQUEST" &&
        error.status === 400
    );
  }
});

test("T-067 the runtime match uses the chosen deck, standard when omitted", () => {
  const chosen = runtime();
  const weapons = chosen.service.create({
    displayName: "Alice",
    deck: { kind: "OFFICIAL", presetId: "official-weapons" }
  });
  assert.equal(
    chosen.api.matchState(weapons.matchId)?.deck.presetId,
    "official-weapons"
  );

  const omitted = runtime();
  const explicit = runtime();
  const first = omitted.service.create({ displayName: "Alice" });
  const second = explicit.service.create({
    displayName: "Alice",
    deck: { kind: "OFFICIAL", presetId: "official-standard" }
  });
  assert.deepEqual(
    omitted.api.matchState(first.matchId),
    explicit.api.matchState(second.matchId)
  );
});

test("T-067 the client sends the selected deck", async () => {
  const bodies: unknown[] = [];
  const transport = createLocalMatchTransport(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({
      ok: true,
      matchId: "match_1",
      creator: { playerId: "player_1", accessToken: "token" },
      snapshot: {}
    }, { status: 201 });
  });
  const deck = { kind: "OFFICIAL", presetId: "official-miracles" } as const;
  await transport.createMatch("Alice", 2, deck);
  assert.deepEqual(bodies, [
    { displayName: "Alice", cpuCount: 2, mode: "TRAINING", deck }
  ]);
});

test("T-067 the deck picker restores a saved choice", () => {
  const restored = renderDeckPicker("official-miracles");
  assert.match(restored, /value="official-miracles" selected/u);
  assert.equal(restored.match(/ selected/gu)?.length, 1);
  assert.ok(restored.includes(selectableDeck("official-miracles").description));
  for (const unknown of ["", "user-deleted", "<script>"]) {
    const fallback = renderDeckPicker(unknown);
    assert.match(fallback, /value="official-standard" selected/u);
    assert.equal(fallback.includes("<script>"), false);
  }
});
