import assert from "node:assert/strict";
import test from "node:test";

import { GameCommandApi } from "../packages/server/src/command-api.ts";
import { chooseCpuCommand } from "../packages/server/src/cpu.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type { GameCommand } from "../packages/shared/src/model.ts";
import type { GameCommandApiResponse } from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const EMOJI = "\u{1F5E1}";

/** The most custom cards, each with as much in it as it can have. */
function largestCustomDeck(): DeckPreset {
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
    category: "MIRACLE",
    element: "PHYSICAL",
    mpCost: 30,
    form: "ATTACK",
    attack: 30,
    hitRate: 100,
    calamity: "HEAVEN_SICKNESS",
    imageId: null,
    effects: [effect, effect, effect]
  }));
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t091",
    cards: [
      ...STANDARD_DECK_PRESET.cards,
      ...customCards.map(({ cardDefinitionId }) => ({
        cardDefinitionId,
        weight: 100
      }))
    ],
    customCards
  });
  if (!checked.ok) assert.fail(checked.errors.join("; "));
  return checked.preset;
}

function created(deck: DeckPreset) {
  return createMatch({
    matchId: "m",
    seed: "t091",
    mode: "ONLINE",
    now: NOW,
    deck,
    players: ["p0", "p1", "p2"].map((playerId) => ({
      playerId,
      displayName: playerId
    }))
  }).state;
}

type Sent = { command: GameCommand; response: GameCommandApiResponse };

/** Plays the match as CPU players would, keeping every response. */
function play(deck: DeckPreset, turns: number) {
  const api = new GameCommandApi(() => NOW);
  api.registerMatch(created(deck));
  const sent: Sent[] = [];
  const execute = (command: GameCommand) =>
    api.execute({
      authenticatedPlayerId: command.actorId,
      matchId: "m",
      body: command
    });
  for (let turn = 0; turn < turns; turn += 1) {
    const state = api.matchState("m")!;
    if (state.result) break;
    let command: GameCommand | null = null;
    for (const playerId of Object.keys(state.players)) {
      command = chooseCpuCommand(projectGameView(state, playerId), {
        seed: `t091-${turn}`,
        commandId: `command-${turn}`
      });
      if (command) break;
    }
    assert.ok(command);
    delete (command as { occurredAt?: string }).occurredAt;
    sent.push({ command, response: structuredClone(execute(command)) });
    assert.equal(sent.at(-1)!.response.ok, true);
  }
  // A rejection by the engine is kept for resends as well.
  const stale: GameCommand = {
    type: "PRAY",
    matchId: "m",
    commandId: "stale",
    actorId: "p0",
    expectedRevision: 0
  };
  sent.push({ command: stale, response: structuredClone(execute(stale)) });
  assert.equal(sent.at(-1)!.response.ok, false);
  return { api, sent, execute };
}

const bytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value));

const fullBytes = (sent: readonly Sent[]): number =>
  sent.reduce((total, { response }) => total + bytes(response), 0);

test("T-091 resends are equal to the originals and take little memory", (context) => {
  const { api, sent, execute } = play(largestCustomDeck(), 30);
  const customCards = sent[0]!.response.snapshot!.customCards!;
  assert.equal(customCards.length, 20);
  for (const { command, response } of sent) {
    const resent = execute(command);
    assert.deepStrictEqual(resent, response);
    // Nothing handed out is shared with what is kept.
    resent.snapshot!.customCards!.length = 0;
    resent.snapshot!.players.length = 0;
    assert.deepStrictEqual(execute(command), response);
  }
  const before = fullBytes(sent);
  const after = api.retainedResponseBytes("m");
  context.diagnostic(
    `${sent.length} responses: ${before} bytes full, ${after} bytes kept, ` +
      `${bytes(customCards)} bytes of custom cards`
  );
  // The flag that stands for them takes a few bytes of what they took.
  assert.ok(after <= before - sent.length * (bytes(customCards) - 32));
  assert.ok(after / sent.length < 8 * 1024);
});

test("T-091 a resend shows each viewer what the original showed", () => {
  const { sent, execute } = play(largestCustomDeck(), 30);
  assert.ok(new Set(sent.map(({ command }) => command.actorId)).size > 1);
  for (const { command } of sent) {
    const { snapshot } = execute(command);
    assert.equal(snapshot!.self!.playerId, command.actorId);
    assert.equal(snapshot!.customCardsOmitted, undefined);
    assert.ok(snapshot!.players.every((player) => !("hand" in player)));
  }
});

test("T-091 a match without custom cards is kept as before", () => {
  const { api, sent, execute } = play(STANDARD_DECK_PRESET, 30);
  for (const { command, response } of sent) {
    const resent = execute(command);
    assert.deepStrictEqual(resent, response);
    assert.ok(!("customCards" in resent.snapshot!));
    assert.ok(!("customCardsOmitted" in resent.snapshot!));
  }
  assert.equal(api.retainedResponseBytes("m"), fullBytes(sent));
});

test("T-091 a reused commandId with another payload is still rejected", () => {
  const { api, sent, execute } = play(largestCustomDeck(), 3);
  const { command, response } = sent[0]!;
  const conflict = execute({
    ...command,
    expectedRevision: command.expectedRevision + 1
  });
  assert.equal(conflict.ok, false);
  assert.equal(!conflict.ok && conflict.code, "DUPLICATE_COMMAND_CONFLICT");
  assert.deepStrictEqual(
    conflict.snapshot,
    projectGameView(api.matchState("m")!, command.actorId)
  );
  assert.deepStrictEqual(execute(command), response);
});
