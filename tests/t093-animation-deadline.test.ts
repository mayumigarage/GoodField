import assert from "node:assert/strict";
import test from "node:test";

import { renderBattleScreen } from "../packages/client/src/battle-screen.ts";
import {
  customEffectSourceOf,
  endsCustomEffect as endsOnScreen
} from "../packages/client/src/custom-effect-view.ts";
import {
  advancePresentationClock,
  applyRealtimePresentationMessage,
  createPresentationQueue,
  isPresentationSettled
} from "../packages/client/src/presentation-queue.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { chooseCpuCommand } from "../packages/server/src/cpu.ts";
import {
  createMatch,
  handleCommand,
  pendingInputPlayerId
} from "../packages/server/src/engine.ts";
import { withStoredDeck } from "../packages/server/src/persistence.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import {
  advanceCpuControllers,
  processInputDeadline,
  setPlayerConnectionState
} from "../packages/server/src/session.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  DomainEvent,
  GameCommand,
  MatchMode,
  MatchState
} from "../packages/shared/src/model.ts";
import {
  advancePresentationEstimate,
  endsCustomEffect,
  startsCustomEffect
} from "../packages/shared/src/presentation-timing.ts";
import type { RealtimeMatchMessage } from "../packages/shared/src/protocol.ts";

const START_MS = Date.parse("2026-12-27T00:00:00.000Z");
const iso = (ms: number): string => new Date(START_MS + ms).toISOString();
const msOf = (value: string | null | undefined): number => {
  assert.ok(value);
  return Date.parse(value) - START_MS;
};

type Entry = { command: GameCommand; authority: "HUMAN" | "CPU" };
type Pause = { atMs: number; state: MatchState };

function online(
  seats: number,
  humans: number,
  seed: string,
  mode: MatchMode = "ONLINE"
) {
  return createMatch({
    matchId: "t093",
    seed,
    mode,
    now: iso(0),
    players: Array.from({ length: seats }, (_, seat) => ({
      playerId: `p${seat}`,
      displayName: `P${seat}`,
      controller: seat < humans ? "HUMAN" : "CPU"
    }))
  });
}

/** Humans answer like a CPU, one second after their screen is ready. */
function play(seats: number, humans: number, seed: string, inputs: number) {
  const created = online(seats, humans, seed);
  let nowMs = 0;
  const hub = new RealtimeMatchHub({ clock: () => iso(nowMs) });
  hub.registerMatch(created.state, created.events);
  let state = created.state;
  const log: Entry[] = [];
  const pauses: Pause[] = [];
  const messages: { atMs: number; message: RealtimeMatchMessage }[] = [];
  const advance = (): void => {
    const cpu = advanceCpuControllers(state, iso(nowMs));
    if (cpu.events.length === 0) return;
    state = cpu.state;
    for (const command of cpu.commands) log.push({ command, authority: "CPU" });
    hub.publish(state, cpu.events);
  };
  advance();
  nowMs = 500;
  hub.subscribe({
    viewer: { kind: "PLAYER", playerId: "p0" },
    request: { type: "SYNC_MATCH", matchId: "t093", lastEventSeq: null },
    send: (message) => messages.push({ atMs: nowMs, message })
  });
  for (let index = 0; index < inputs; index += 1) {
    const playerId = pendingInputPlayerId(state);
    if (!playerId || state.inputDeadlineAt === null) break;
    pauses.push({ atMs: pauses.length === 0 ? 0 : nowMs, state });
    // Whoever joins first watches a replay of the last few events.
    nowMs =
      index === 0
        ? 15_000
        : Math.max(nowMs, msOf(state.presentationClock?.endsAt)) + 1_000;
    const command = chooseCpuCommand(projectGameView(state, playerId), {
      seed: `${seed}:${index}`,
      occurredAt: iso(nowMs)
    });
    assert.ok(command);
    const result = handleCommand(state, command);
    assert.ok(result.ok);
    log.push({ command, authority: "HUMAN" });
    state = result.state;
    hub.publish(state, result.events);
    const next = pendingInputPlayerId(state);
    if (next && state.players[next]?.controller === "CPU") {
      nowMs += 100;
      advance();
    }
  }
  return { created, state, log, pauses, messages };
}

const graceMs = ({ atMs, state }: Pause): number =>
  msOf(state.inputDeadlineAt) - atMs - 50_000;

const LONG = play(9, 1, "t093-long", 12);
const longPause = LONG.pauses.find((pause) => graceMs(pause) > 20_000);

test("T-093 short animations keep the 65 seconds", () => {
  const { state } = online(2, 2, "t093-short");
  assert.equal(state.inputDeadlineAt, iso(65_000));
  const actorId = pendingInputPlayerId(state)!;
  const command = chooseCpuCommand(projectGameView(state, actorId), {
    seed: "short",
    occurredAt: iso(10_000)
  });
  const result = handleCommand(state, command!);
  assert.ok(result.ok);
  assert.ok(msOf(result.state.presentationClock?.endsAt) > 10_000);
  assert.equal(result.state.inputDeadlineAt, iso(75_000));
});

test("T-093 a long chain of CPU turns extends the deadline by its length", () => {
  assert.ok(longPause);
  const { atMs, state } = longPause;
  assert.equal(
    msOf(state.inputDeadlineAt),
    msOf(state.presentationClock?.endsAt) + 50_000
  );

  // The countdown waits at the thinking time until the animations are over.
  const view = projectGameView(state, "p0");
  const seconds = (ms: number): string | undefined =>
    /data-remaining-seconds="(\d+)"/u.exec(
      renderBattleScreen(
        view,
        synchronizeUiState(initialUiState(), view),
        {},
        null,
        START_MS + ms
      )
    )?.[1];
  assert.equal(seconds(atMs), "50");
  assert.equal(seconds(msOf(state.inputDeadlineAt) - 40_000), "40");

  // Nobody loses the turn before that, and at that moment it is lost.
  const deadlineMs = msOf(state.inputDeadlineAt);
  assert.ok(deadlineMs > atMs + 70_000);
  for (const early of [atMs + 65_000, deadlineMs - 1]) {
    assert.equal(processInputDeadline(state, iso(early)).state, state);
  }
  assert.equal(processInputDeadline(state, iso(deadlineMs)).timedOutPlayerId, "p0");
});

test("T-093 the estimate follows what the screen really plays", () => {
  const BEAT_MS = 255;
  let queue = createPresentationQueue();
  let nowMs = 0;
  let longestMs = 0;
  for (const [index, { atMs, message }] of LONG.messages.entries()) {
    while (!isPresentationSettled(queue) && nowMs + BEAT_MS <= atMs) {
      nowMs += BEAT_MS;
      queue = advancePresentationClock(queue, nowMs);
    }
    nowMs = atMs;
    queue = applyRealtimePresentationMessage(queue, message, nowMs);
    const pause = LONG.pauses.find((candidate) => candidate.atMs === atMs);
    // The first message has only a few of the events before it.
    if (!pause || index === 0) continue;
    let rest = queue;
    let endMs = nowMs;
    while (!isPresentationSettled(rest)) {
      endMs += BEAT_MS;
      rest = advancePresentationClock(rest, endMs);
    }
    const realMs = endMs - atMs;
    const estimateMs = msOf(pause.state.presentationClock?.endsAt) - atMs;
    assert.ok(estimateMs >= realMs - 500, `${estimateMs} < ${realMs}`);
    assert.ok(estimateMs <= realMs * 1.2 + 500, `${estimateMs} > ${realMs}`);
    longestMs = Math.max(longestMs, realMs);
  }
  assert.ok(longestMs > 20_000);
});

test("T-093 commands of one moment add up, together or one by one", () => {
  const { state: before } = LONG.pauses[LONG.pauses.indexOf(longPause!) - 1]!;
  const from = LONG.log.findIndex(
    ({ command }) => command.expectedRevision === before.revision
  );
  const [human, ...rest] = LONG.log.slice(from);
  const answered = handleCommand(before, human!.command);
  assert.ok(answered.ok);
  let state = answered.state;
  let endsAtMs = msOf(state.presentationClock?.endsAt);
  const until = rest.findIndex(({ authority }) => authority === "HUMAN");
  const cpuCommands = until < 0 ? rest : rest.slice(0, until);
  assert.ok(cpuCommands.length > 3);
  for (const { command } of cpuCommands) {
    const result = handleCommand(state, command, "CPU");
    assert.ok(result.ok);
    state = result.state;
    assert.ok(msOf(state.presentationClock?.endsAt) > endsAtMs);
    endsAtMs = msOf(state.presentationClock?.endsAt);
  }
  assert.deepEqual(state, longPause!.state);
});

test("T-093 the many effects of one batch are hurried together", () => {
  const events = Array.from({ length: 6 }, (_, index): DomainEvent => ({
    eventSeq: index + 1,
    revision: 1,
    occurredAt: iso(0),
    visibility: { scope: "PUBLIC" },
    type: "CUSTOM_EFFECT_TRIGGERED",
    playerId: "p1",
    cardDefinitionId: "custom-x",
    effectIndex: 0,
    chanceSucceeded: null
  }));
  const input = { events, leadEvents: [], occurredAt: iso(0) };
  const one = advancePresentationEstimate(undefined, { ...input, byCpu: true });
  const both = advancePresentationEstimate(one, { ...input, byCpu: true });
  const apart = advancePresentationEstimate(
    advancePresentationEstimate(undefined, { ...input, byCpu: false }),
    { ...input, byCpu: true }
  );
  // 1250 ms are five beats; twelve of them together are cut to three each.
  assert.equal(msOf(one.endsAt), 6 * 5 * 260);
  assert.equal(msOf(both.endsAt), 12 * 3 * 260);
  assert.equal(msOf(apart.endsAt), 2 * 6 * 5 * 260);
});

test("T-093 turns before anybody can connect are not waited for", () => {
  const seed = Array.from({ length: 50 }, (_, index) => `t093-open-${index}`)
    .find((candidate) =>
      online(9, 1, candidate).state.turnOrder.indexOf("p0") > 5
    );
  assert.ok(seed);
  const opened = advanceCpuControllers(online(9, 1, seed).state, iso(0)).state;
  assert.equal(pendingInputPlayerId(opened), "p0");
  assert.equal(opened.inputDeadlineAt, iso(65_000));
});

test("T-093 the animations count for at most five minutes", () => {
  const { state } = online(2, 2, "t093-cap");
  const actorId = pendingInputPlayerId(state)!;
  const answer = (endsAt: string): string | null => {
    const waiting: MatchState = { ...state, presentationClock: { endsAt } };
    const command = chooseCpuCommand(projectGameView(waiting, actorId), {
      seed: "cap",
      occurredAt: iso(1_000)
    });
    const result = handleCommand(waiting, command!);
    assert.ok(result.ok);
    return result.state.inputDeadlineAt;
  };
  assert.equal(answer(iso(60 * 60_000)), iso(1_000 + 350_000));
  assert.ok(msOf(answer(iso(60_000))) > 110_000);
  assert.equal(answer("broken"), iso(66_000));
});

test("T-093 the same seed and commands give the same deadlines", () => {
  let state = online(9, 1, "t093-long").state;
  for (const { command, authority } of LONG.log) {
    const result = handleCommand(state, command, authority);
    assert.ok(result.ok);
    state = result.state;
  }
  assert.deepEqual(state, LONG.state);
});

test("T-093 a match saved without the estimate continues", () => {
  const { atMs, state } = longPause!;
  const { presentationClock: _missing, ...old } = JSON.parse(
    JSON.stringify(state)
  ) as MatchState;
  const restored = withStoredDeck(old);
  const nowMs = atMs + 30_000;
  const command = chooseCpuCommand(projectGameView(restored, "p0"), {
    seed: "old",
    occurredAt: iso(nowMs)
  });
  const result = handleCommand(restored, command!);
  assert.ok(result.ok);
  assert.ok(msOf(result.state.presentationClock?.endsAt) > nowMs);

  // A saved estimate goes on exactly as it was.
  const saved = withStoredDeck(JSON.parse(JSON.stringify(state)) as MatchState);
  assert.deepEqual(handleCommand(saved, command!), handleCommand(state, command!));
});

test("T-093 training has neither a deadline nor an estimate", () => {
  let { state } = online(3, 1, "t093-training", "TRAINING");
  for (let index = 0; index < 5; index += 1) {
    state = advanceCpuControllers(state, iso(index * 1_000)).state;
    assert.equal(state.inputDeadlineAt, null);
    assert.ok(!("presentationClock" in state));
    const playerId = pendingInputPlayerId(state);
    if (!playerId) break;
    const command = chooseCpuCommand(projectGameView(state, playerId), {
      seed: `${index}`,
      occurredAt: iso(index * 1_000)
    });
    const result = handleCommand(state, command!);
    assert.ok(result.ok);
    state = result.state;
  }
});

test("T-093 nobody is sent the estimate itself", () => {
  assert.ok(longPause!.state.presentationClock?.batch);
  const sent = JSON.stringify([
    LONG.messages,
    projectGameView(longPause!.state, "p0"),
    projectGameView(longPause!.state, null)
  ]);
  assert.doesNotMatch(sent, /presentationClock|"endsAt"|plainMs|effectSteps/u);
});

test("T-093 a player who gets the seat back also gets the animation time", () => {
  const { state } = longPause!;
  const endsAtMs = msOf(state.presentationClock?.endsAt);
  const takenOver: MatchState = {
    ...state,
    inputDeadlineAt: null,
    players: {
      ...state.players,
      p0: { ...state.players.p0!, controller: "CPU", disconnected: true }
    }
  };
  const back = (ms: number): string | null =>
    setPlayerConnectionState(takenOver, "p0", true, iso(ms)).state
      .inputDeadlineAt;
  assert.equal(back(endsAtMs - 20_000), iso(endsAtMs + 50_000));
  assert.equal(back(endsAtMs - 5_000), iso(endsAtMs + 60_000));
  assert.equal(back(endsAtMs + 90_000), iso(endsAtMs + 155_000));
});

test("T-093 questions of custom effects wait for the animations as well", () => {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t093",
    customCards: [{
      cardDefinitionId: "custom-storm",
      name: "storm",
      category: "GOODS",
      element: "PHYSICAL",
      price: 5,
      hp: 0,
      mp: 0,
      cure: "NONE",
      effects: [{
        when: "USED",
        conditions: [],
        target: "ALL_ENEMIES",
        actions: [{
          kind: "CHANGE_RESOURCE",
          resource: "HP",
          direction: "LOSE",
          amount: { base: "FIXED", value: 1 }
        }]
      }],
      imageId: null
    }]
  });
  assert.ok(checked.ok, checked.ok ? "" : checked.errors.join("; "));
  const created = online(3, 3, "t093-question").state;
  const actorId = created.activePlayerId!;
  const start = (endsAt: string): MatchState => {
    const result = handleCommand(
      {
        ...created,
        deck: checked.preset,
        presentationClock: { endsAt },
        players: {
          ...created.players,
          [actorId]: {
            ...created.players[actorId]!,
            hand: [{
              instanceId: "storm",
              cardDefinitionId: "custom-storm",
              dreamDisguiseCardDefinitionId: null
            }]
          }
        }
      },
      {
        type: "DECLARE_ACTION",
        matchId: "t093",
        commandId: "storm",
        actorId,
        expectedRevision: created.revision,
        occurredAt: iso(1_000),
        cardInstanceIds: ["storm"],
        targetPlayerId: actorId
      }
    );
    assert.ok(result.ok, result.ok ? "" : result.message);
    assert.ok(result.state.customEffectRun);
    return result.state;
  };
  assert.equal(start(iso(0)).inputDeadlineAt, iso(46_000));
  const late = start(iso(40_000));
  const endsAtMs = msOf(late.presentationClock?.endsAt);
  assert.ok(endsAtMs > 40_000);
  assert.equal(late.inputDeadlineAt, iso(endsAtMs + 30_000));
});

test("T-093 server and screen agree on where custom effects begin and end", () => {
  const events = [
    ...LONG.created.events,
    ...LONG.messages.flatMap(({ message }) =>
      message.type === "EVENT_BATCH" ? message.events : []
    )
  ];
  assert.ok(new Set(events.map(({ type }) => type)).size > 15);
  for (const event of events) {
    assert.equal(startsCustomEffect(event), customEffectSourceOf(event) !== null);
    assert.equal(endsCustomEffect(event), endsOnScreen(event));
  }
});
