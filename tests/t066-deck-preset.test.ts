import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { GameCommandApi } from "../packages/server/src/command-api.ts";
import {
  PostgresGoodFieldStore,
  type SqlQueryResult,
  type TransactionalSqlClient
} from "../packages/server/src/durable-store.ts";
import {
  createMatch,
  handleCommand
} from "../packages/server/src/engine.ts";
import { FileMatchPersistence } from "../packages/server/src/persistence.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import {
  CARD_DEFINITIONS_BY_ID,
  CARD_POOL_VERSION,
  NORMAL_GRANT_POOL
} from "../packages/shared/src/cards.ts";
import {
  DECK_PRESET_SCHEMA_VERSION,
  OFFICIAL_DECK_PRESETS,
  STANDARD_DECK_PRESET,
  STANDARD_DECK_PRESET_ID,
  deckGrantPool,
  officialDeckPreset,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  DeckPreset,
  StandardCardsDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  CreateMatchInput,
  MatchState
} from "../packages/shared/src/model.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const SMALL_DECK_IDS = [
  "bronze-club",
  "exchange",
  "sell",
  "buy"
];

function preset(
  overrides: Partial<StandardCardsDeckPreset> = {}
): StandardCardsDeckPreset {
  return {
    schemaVersion: 1,
    presetId: "user-3f2a9c",
    name: "武器まつり",
    description: "武器が多めのデッキ",
    cardPoolVersion: CARD_POOL_VERSION,
    cards: [
      { cardDefinitionId: "bronze-club", weight: 4 },
      { cardDefinitionId: "exchange", weight: 20 }
    ],
    ...overrides
  };
}

function matchInput(
  seed: string,
  deck?: DeckPreset,
  controller: "HUMAN" | "CPU" = "HUMAN"
): CreateMatchInput {
  return {
    matchId: "deck-match",
    seed,
    now: NOW,
    ...(deck === undefined ? {} : { deck }),
    players: ["alice", "bob"].map((playerId) => ({
      playerId,
      displayName: playerId,
      controller
    }))
  };
}

function accepted(value: unknown): DeckPreset {
  const result = validateDeckPreset(value);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("preset was rejected");
  return result.preset;
}

function rejectedBecause(value: unknown, pattern: RegExp): void {
  const result = validateDeckPreset(value);
  assert.equal(result.ok, false, `expected rejection matching ${pattern}`);
  if (result.ok) return;
  assert.match(result.errors.join("\n"), pattern);
}

function surrender(state: MatchState) {
  const actorId = state.activePlayerId;
  assert.ok(actorId);
  const result = handleCommand(state, {
    type: "SURRENDER",
    matchId: state.matchId,
    commandId: "surrender",
    actorId,
    expectedRevision: state.revision,
    occurredAt: NOW
  });
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("surrender was rejected");
  return result;
}

function temporaryDirectory(cleanup: (callback: () => void) => void): string {
  const directory = mkdtempSync(join(tmpdir(), "goodfield-t066-"));
  cleanup(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("T-066 the standard deck is exactly the standard grant pool", () => {
  assert.equal(STANDARD_DECK_PRESET.presetId, STANDARD_DECK_PRESET_ID);
  assert.equal(STANDARD_DECK_PRESET.schemaVersion, DECK_PRESET_SCHEMA_VERSION);
  assert.equal(STANDARD_DECK_PRESET.cards.length, 237);
  assert.equal(
    STANDARD_DECK_PRESET.cards.reduce((sum, { weight }) => sum + weight, 0),
    500
  );
  const byKey = (left: { key: string }, right: { key: string }) =>
    left.key < right.key ? -1 : 1;
  assert.deepEqual(
    deckGrantPool(STANDARD_DECK_PRESET).sort(byKey),
    [...NORMAL_GRANT_POOL].sort(byKey)
  );
  assert.deepEqual(OFFICIAL_DECK_PRESETS[0], STANDARD_DECK_PRESET);
  assert.equal(
    officialDeckPreset(STANDARD_DECK_PRESET_ID),
    STANDARD_DECK_PRESET
  );
  assert.equal(officialDeckPreset("official-unknown"), null);
  for (const official of OFFICIAL_DECK_PRESETS) {
    assert.deepEqual(accepted(official), official);
  }
});

test("T-066 accepts valid presets and returns a sorted fresh copy", () => {
  const input = preset({
    cards: [
      { cardDefinitionId: "exchange", weight: 100 },
      { cardDefinitionId: "bronze-club", weight: 1 }
    ]
  });
  const normalized = accepted(input);
  assert.deepEqual(
    normalized.cards.map(({ cardDefinitionId }) => cardDefinitionId),
    ["bronze-club", "exchange"]
  );
  assert.equal(input.cards[0]?.cardDefinitionId, "exchange");
  assert.notEqual(normalized.cards[0], input.cards[1]);

  // Length is counted in code points, so 20 surrogate pairs still fit.
  accepted(preset({ name: "\u{1F5E1}".repeat(20) }));
  accepted(preset({ description: "" }));
  accepted(preset({ description: "あ".repeat(100) }));
  accepted(preset({ presetId: `user-${"a".repeat(35)}` }));
  accepted(JSON.parse(JSON.stringify(preset())));
  assert.equal(
    accepted(preset({ cardPoolVersion: "OLDER_POOL" })).cardPoolVersion,
    "OLDER_POOL"
  );
});

test("T-066 rejects malformed preset fields", () => {
  for (const value of [undefined, null, 1, "deck", [], [preset()]]) {
    rejectedBecause(value, /must be an object/u);
  }
  rejectedBecause({}, /schemaVersion.*\n.*presetId.*\nname.*\ndescription/u);
  rejectedBecause({ ...preset(), extra: 1 }, /unknown fields/u);
  rejectedBecause(
    JSON.parse(
      JSON.stringify(preset()).replace("{", '{"__proto__":{"a":1},')
    ),
    /unknown fields/u
  );
  rejectedBecause(Object.create(preset()), /schemaVersion/u);
  for (const schemaVersion of [0, 4, "1", null]) {
    rejectedBecause({ ...preset(), schemaVersion }, /schemaVersion/u);
  }
  for (const presetId of [
    "", "3f2a9c", "custom-a", "user-A", "user_a", "user-a\n",
    `user-${"a".repeat(36)}`, 1
  ]) {
    rejectedBecause({ ...preset(), presetId }, /presetId/u);
  }
  for (const name of [
    "", " ", " a", "a ", "\u3000a", "a\nb", "a\u0000b", "a\u0085b",
    "a\ud800", "あ".repeat(21), "\u{1F5E1}".repeat(21), "a".repeat(100_000), 1
  ]) {
    rejectedBecause({ ...preset(), name }, /^name/mu);
  }
  for (const description of ["a\tb", "\u007f", "あ".repeat(101), null]) {
    rejectedBecause({ ...preset(), description }, /description/u);
  }
  for (const cardPoolVersion of ["", "a".repeat(65), "a\n", 1, null]) {
    rejectedBecause({ ...preset(), cardPoolVersion }, /cardPoolVersion/u);
  }
});

test("T-066 rejects malformed card lists", () => {
  const weapon = { cardDefinitionId: "bronze-club", weight: 1 };
  for (const cards of [undefined, null, {}, "bronze-club"]) {
    rejectedBecause({ ...preset(), cards }, /cards must be an array/u);
  }
  rejectedBecause(preset({ cards: [] }), /1 to 237 entries/u);
  const oversized = validateDeckPreset(
    preset({ cards: new Array(1_000_000).fill(weapon) })
  );
  assert.deepEqual(oversized, {
    ok: false,
    errors: ["cards must have 1 to 237 entries"]
  });
  rejectedBecause({ ...preset(), cards: [weapon, null] }, /cards\[1\] must/u);
  rejectedBecause(
    { ...preset(), cards: [{ ...weapon, extra: 1 }] },
    /cards\[0\] has unknown fields/u
  );
  rejectedBecause(preset({ cards: [weapon, weapon] }), /duplicated/u);

  const ungrantable = [...CARD_DEFINITIONS_BY_ID.values()]
    .filter(({ grantWeight }) => grantWeight === undefined)
    .map(({ cardDefinitionId }) => cardDefinitionId);
  assert.equal(ungrantable.length, 59);
  for (const cardDefinitionId of [
    ...ungrantable, "unknown", "__proto__", "constructor", "", 1
  ]) {
    rejectedBecause(
      { ...preset(), cards: [weapon, { cardDefinitionId, weight: 1 }] },
      /cards\[1\]\.cardDefinitionId is not a grantable card/u
    );
  }
  for (const weight of [0, -1, 101, 1.5, Number.NaN, Infinity, "1", null]) {
    rejectedBecause(
      { ...preset(), cards: [{ ...weapon, weight }] },
      /cards\[0\]\.weight/u
    );
  }
  rejectedBecause(
    preset({ cards: [{ cardDefinitionId: "exchange", weight: 1 }] }),
    /weapon that can attack alone/u
  );
});

test("T-066 omitting the deck equals choosing the standard deck", () => {
  const implicit = createMatch(matchInput("deck-default"));
  assert.deepEqual(
    createMatch(matchInput("deck-default", STANDARD_DECK_PRESET)),
    implicit
  );
  assert.deepEqual(implicit.state.deck, STANDARD_DECK_PRESET);
  assert.notEqual(implicit.state.deck, STANDARD_DECK_PRESET);
});

test("T-066 createMatch rejects an invalid deck", () => {
  assert.throws(
    () => createMatch(matchInput("deck-invalid", preset({ cards: [] }))),
    /Invalid deck preset: cards must have/u
  );
});

test("T-066 card order does not change a match", () => {
  const deck = preset({ cards: [...STANDARD_DECK_PRESET.cards] });
  const reversed = preset({ cards: [...deck.cards].reverse() });
  const play = (chosen: DeckPreset) => {
    const created = createMatch(matchInput("deck-order", chosen, "CPU"));
    return advanceCpuControllers(created.state, NOW, 100);
  };
  assert.deepEqual(play(reversed), play(deck));
});

test("T-066 a small deck limits every grant and dream disguise", () => {
  // Two same-usage weapons, so each has exactly one possible disguise.
  const twin = NORMAL_GRANT_POOL.find(({ value }) => {
    const club = CARD_DEFINITIONS_BY_ID.get("bronze-club");
    return (
      value.cardDefinitionId !== "bronze-club" &&
      value.category === "WEAPON" &&
      value.element === club?.element &&
      value.instructions.length === 1 &&
      value.instructions[0]?.kind === "ATTACK" &&
      value.instructions[0].additive === false
    );
  });
  assert.ok(twin);
  const allowed = new Set([...SMALL_DECK_IDS, twin.key]);
  const deck = preset({
    cards: [...allowed].map((cardDefinitionId) => ({
      cardDefinitionId,
      weight: 10
    }))
  });
  let normalGrants = 0;
  const disguises = new Set<string>();
  for (let seed = 0; seed < 10; seed += 1) {
    const created = createMatch(matchInput(`small-${seed}`, deck, "CPU"));
    const dreaming: MatchState = {
      ...created.state,
      players: Object.fromEntries(
        Object.entries(created.state.players).map(([playerId, player]) => [
          playerId,
          { ...player, calamities: { DREAM: true as const } }
        ])
      )
    };
    const played = advanceCpuControllers(dreaming, NOW, 200);
    for (const event of [...created.events, ...played.events]) {
      if (event.type !== "CARD_GRANTED") continue;
      normalGrants += 1;
      assert.equal(allowed.has(event.card.cardDefinitionId), true);
      const disguise = event.card.dreamDisguiseCardDefinitionId;
      if (disguise !== null) {
        assert.equal(allowed.has(disguise), true, disguise);
        disguises.add(disguise);
      }
    }
  }
  assert.ok(normalGrants > 300, `only ${normalGrants} grants`);
  assert.equal(disguises.has("bronze-club"), true);
  assert.equal(disguises.has(twin.key), true);
});

test("T-066 later preset edits do not reach the match", () => {
  const deck = preset();
  const created = createMatch(matchInput("deck-owned", deck));
  const before = structuredClone(created.state);
  deck.name = "変更後";
  deck.cards[0]!.weight = 99;
  deck.cards.push({ cardDefinitionId: "buy", weight: 1 });
  assert.deepEqual(created.state, before);
  assert.throws(() => {
    STANDARD_DECK_PRESET.cards[0]!.weight = 99;
  }, TypeError);
});

test("T-066 the client view does not carry the deck", () => {
  const created = createMatch(matchInput("deck-view", preset()));
  for (const viewer of ["alice", null]) {
    assert.equal("deck" in projectGameView(created.state, viewer), false);
  }
});

test("T-066 file storage keeps the deck and rejects a changed one", (context) => {
  const directory = temporaryDirectory((callback) => context.after(callback));
  const persistence = new FileMatchPersistence({ directory, clock: () => NOW });
  const created = createMatch(matchInput("deck-file", preset()));
  persistence.saveMatchCreated(created.state, created.events);
  const next = surrender(created.state);
  assert.throws(
    () =>
      persistence.saveTransition(
        { ...next.state, deck: structuredClone(STANDARD_DECK_PRESET) },
        [],
        next.events
      ),
    /deck cannot change/u
  );
  persistence.saveTransition(next.state, [], next.events);
  assert.deepEqual(
    persistence.loadMatch("deck-match")?.state.deck,
    accepted(preset())
  );
});

test("T-066 a file journal without decks resumes with the standard deck", (context) => {
  const directory = temporaryDirectory((callback) => context.after(callback));
  const persistence = new FileMatchPersistence({ directory, clock: () => NOW });
  const created = createMatch(matchInput("deck-legacy"));
  persistence.saveMatchCreated(created.state, created.events);
  const file = join(directory, readdirSync(directory)[0]!);
  const stripDecks = () => {
    const lines = readFileSync(file, "utf8").trim().split("\n");
    writeFileSync(
      file,
      lines
        .map((line) => {
          const entry = JSON.parse(line) as { state: { deck?: unknown } };
          delete entry.state.deck;
          return `${JSON.stringify(entry)}\n`;
        })
        .join(""),
      "utf8"
    );
  };

  stripDecks();
  const api = new GameCommandApi({ clock: () => NOW, persistence });
  assert.deepEqual(api.restoreMatch("deck-match"), created.state);

  const next = surrender(created.state);
  persistence.saveTransition(next.state, [], next.events);
  stripDecks();
  assert.deepEqual(persistence.loadMatch("deck-match")?.state, next.state);
});

test("T-066 restore fills the deck for injected stores", () => {
  const created = createMatch(matchInput("deck-injected"));
  const { deck: _deck, ...legacy } = created.state;
  const api = new GameCommandApi({
    persistence: {
      saveMatchCreated() {},
      saveTransition() {},
      loadMatch: () => ({
        schemaVersion: 1,
        metadata: {
          matchId: legacy.matchId,
          rulesetVersion: legacy.rulesetVersion,
          cardPoolVersion: legacy.cardPoolVersion,
          mode: legacy.mode,
          endTimeThreshold: legacy.endTimeThreshold,
          playerCount: 2,
          createdAt: NOW,
          updatedAt: NOW,
          phase: legacy.phase
        },
        seed: legacy.rng.seed,
        commands: [],
        events: created.events,
        state: legacy as MatchState
      })
    }
  });
  assert.deepEqual(api.restoreMatch("deck-match"), created.state);
});

/** Single-row stand-in that reorders keys the way a jsonb column may. */
class JsonbClient implements TransactionalSqlClient {
  row: { revision: number; event_sequence: number; payload: unknown } | null =
    null;

  transaction<T>(operation: (client: TransactionalSqlClient) => T): T {
    return operation(this);
  }

  query(statement: string, parameters: readonly unknown[] = []): SqlQueryResult {
    if (/^\s*(?:INSERT|UPDATE)/u.test(statement)) {
      const reversed = (value: unknown): unknown =>
        Array.isArray(value)
          ? value.map(reversed)
          : typeof value === "object" && value !== null
            ? Object.fromEntries(
                Object.entries(value)
                  .reverse()
                  .map(([key, child]) => [key, reversed(child)])
              )
            : value;
      this.row = {
        revision: Number(parameters[1]),
        event_sequence: Number(parameters[2]),
        payload: reversed(JSON.parse(String(parameters[4])))
      };
      return { rows: [], rowCount: 1 };
    }
    return /^\s*SELECT/u.test(statement) && this.row
      ? { rows: [this.row], rowCount: 1 }
      : { rows: [], rowCount: 0 };
  }
}

test("T-066 the durable store keeps, guards, and backfills the deck", () => {
  const client = new JsonbClient();
  const store = new PostgresGoodFieldStore({ client, clock: () => NOW });
  const created = createMatch(matchInput("deck-durable", preset()));
  const next = surrender(created.state);
  store.saveMatchCreated(created.state, created.events);
  assert.throws(
    () =>
      store.saveTransition(
        { ...next.state, deck: structuredClone(STANDARD_DECK_PRESET) },
        [],
        next.events
      ),
    /deck cannot change/u
  );
  store.saveTransition(next.state, [], next.events);
  assert.deepEqual(store.loadMatch("deck-match")?.state, next.state);

  const legacyClient = new JsonbClient();
  const legacyStore = new PostgresGoodFieldStore({
    client: legacyClient,
    clock: () => NOW
  });
  const standard = createMatch(matchInput("deck-durable-legacy"));
  legacyStore.saveMatchCreated(standard.state, standard.events);
  const payload = legacyClient.row?.payload as { state: { deck?: unknown } };
  delete payload.state.deck;
  assert.deepEqual(legacyStore.loadMatch("deck-match")?.state, standard.state);
  const continued = surrender(standard.state);
  legacyStore.saveTransition(continued.state, [], continued.events);
  assert.deepEqual(
    legacyStore.loadMatch("deck-match")?.state,
    continued.state
  );
});
