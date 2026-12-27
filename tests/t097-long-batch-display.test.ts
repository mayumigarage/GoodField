import assert from "node:assert/strict";
import test from "node:test";

import {
  mountBattleScreen,
  renderBattleScreen
} from "../packages/client/src/battle-screen.ts";
import {
  applyRealtimePresentationMessage,
  createPresentationQueue,
  exchangeAudience,
  isPresentationSettled,
  offersFastForward,
  skipCurrentPresentation,
  tradePresentationStage,
  type PresentationQueueState,
  type PresentationStep
} from "../packages/client/src/presentation-queue.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import {
  applyEvent,
  createMatch,
  handleCommand
} from "../packages/server/src/engine.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { advanceCpuControllers } from "../packages/server/src/session.ts";
import type {
  DomainEvent,
  MatchState
} from "../packages/shared/src/model.ts";
import type {
  GameViewState,
  RealtimeMatchMessage
} from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const VIEWER = { kind: "PLAYER" as const, playerId: "me" };

type Batch = {
  before: MatchState;
  events: DomainEvent[];
  after: MatchState;
  message: RealtimeMatchMessage;
};

type LongMatch = {
  hub: RealtimeMatchHub;
  initial: RealtimeMatchMessage;
  batches: Batch[];
};

/** The human gives up, and the server plays the CPUs to the end at once. */
function longMatch(seed: string, endTimeThreshold: 75 | 150 = 75): LongMatch {
  const created = createMatch({
    matchId: seed,
    seed,
    mode: "TRAINING",
    endTimeThreshold,
    now: NOW,
    players: Array.from({ length: 9 }, (_, index) => ({
      playerId: index === 0 ? "me" : `cpu-${index}`,
      displayName: index === 0 ? "私" : `CPU ${index}`,
      controller: index === 0 ? "HUMAN" as const : "CPU" as const
    }))
  });
  const hub = new RealtimeMatchHub({ clock: () => NOW });
  hub.registerMatch(created.state, created.events);
  const messages: RealtimeMatchMessage[] = [];
  hub.subscribe({
    request: { type: "SYNC_MATCH", matchId: seed, lastEventSeq: null },
    viewer: VIEWER,
    send: (message) => messages.push(message)
  });
  const batches: Batch[] = [];
  let state = created.state;
  const publish = (after: MatchState, events: DomainEvent[]): void => {
    hub.publish(after, events);
    batches.push({ before: state, events, after, message: messages.at(-1)! });
    state = after;
  };
  const opening = advanceCpuControllers(state, NOW);
  if (opening.events.length > 0) publish(opening.state, opening.events);
  assert.equal(state.activePlayerId, "me", seed);
  const surrendered = handleCommand(
    state,
    {
      type: "SURRENDER",
      matchId: seed,
      commandId: "give-up",
      actorId: "me",
      expectedRevision: state.revision
    },
    "HUMAN"
  );
  assert.ok(surrendered.ok);
  publish(surrendered.state, surrendered.events);
  while (state.phase !== "MATCH_ENDED") {
    const rest = advanceCpuControllers(state, NOW);
    publish(rest.state, rest.events);
  }
  return { hub, initial: messages[0]!, batches };
}

type Shown = {
  gf: string;
  active: string;
  players: Record<string, string>;
};

/** Reads the values back from the page, as a player would. */
function shownOn(html: string): Shown {
  const field = (part: string, pattern: RegExp): string =>
    pattern.exec(part)?.[1]?.trim() ?? "";
  const list = html.slice(0, html.indexOf("</ol>"));
  return {
    gf: field(html, /G\.F\.(\d+)/u),
    active: field(html, /<span>手番<\/span>\s*<strong>([^<]*)</u),
    players: Object.fromEntries(
      list.split('<li class="gf-player-list__item">').slice(1).map((part) => [
        field(part, /data-player-id="([^"]+)"/u),
        [
          field(part, /data-alive="([^"]+)"/u),
          field(part, /<dt>HP<\/dt><dd>(\d+)/u),
          field(part, /<dt>MP<\/dt><dd>(\d+)/u),
          field(part, /<dt>所持金<\/dt><dd>¥(\d+)/u),
          field(part, /aria-label="守護神 ([^"]+)"/u),
          [...part.matchAll(/data-calamity="([^"]+)"/gu)]
            .map(([, name]) => name)
            .sort()
            .join("+")
        ].join("/")
      ])
    )
  };
}

function expectedOn(state: MatchState): Omit<Shown, "active"> {
  return {
    gf: String(state.gfCount),
    players: Object.fromEntries(
      Object.values(state.players).map((player) => [
        player.playerId,
        [
          player.alive,
          player.hp,
          player.mp,
          player.money,
          player.guardian?.guardianName ?? "",
          Object.keys(player.calamities).sort().join("+")
        ].join("/")
      ])
    )
  };
}

function draw(view: GameViewState, presentation: PresentationQueueState) {
  return renderBattleScreen(
    view,
    synchronizeUiState(initialUiState(), view),
    {},
    presentation,
    0
  );
}

function snapshotOf(message: RealtimeMatchMessage): GameViewState {
  assert.notEqual(message.type, "SYNC_ERROR");
  if (message.type === "SYNC_ERROR") throw new Error(message.message);
  return message.snapshot;
}

function waitsForItsEnd({ step }: NonNullable<
  PresentationQueueState["activeStep"]
>): boolean {
  const { event } = step;
  return (
    event.type === "RESOURCES_EXCHANGED" ||
    (event.type === "RESOURCE_CHANGED" &&
      event.resource === "MONEY" &&
      (event.reason === "PHENOMENON" ||
        (step.kind === "TRADE" && tradePresentationStage(step) !== "SETTLE"))) ||
    (event.type === "TRADE_PAYMENT_COLLECTED" &&
      tradePresentationStage(step) !== "SETTLE")
  );
}

/** Plays everything, comparing the page with the server's state at each step. */
function comparePlayback(match: LongMatch, drawEvery: number): number {
  let presentation = applyRealtimePresentationMessage(
    createPresentationQueue(),
    match.initial,
    0
  );
  while (!isPresentationSettled(presentation)) {
    presentation = skipCurrentPresentation(presentation, 0);
  }
  let reference = match.batches[0]!.before;
  const events = match.batches.flatMap((batch) => batch.events);
  // All of them arrive while the first is still playing.
  for (const { message } of match.batches) {
    presentation = applyRealtimePresentationMessage(presentation, message, 0);
  }
  const view = snapshotOf(match.batches.at(-1)!.message);
  let next = 0;
  let steps = 0;
  while (presentation.activeStep) {
    const active = presentation.activeStep;
    const through = active.step.eventSeq - (waitsForItsEnd(active) ? 1 : 0);
    while ((events[next]?.eventSeq ?? Infinity) <= through) {
      reference = applyEvent(reference, events[next]!);
      next += 1;
    }
    if (steps % drawEvery === 0) {
      const html = draw(view, presentation);
      const { active: turn, ...shown } = shownOn(html);
      assert.deepEqual(shown, expectedOn(reference), active.step.stepId);
      if (active.step.event.type === "ACTION_DECLARED") {
        assert.equal(
          turn,
          reference.players[active.step.event.playerId]?.displayName
        );
      }
      if (active.step.kind !== "RESULT") {
        assert.equal(html.includes("対戦終了"), false, active.step.stepId);
        assert.doesNotMatch(html, /data-winner-player-ids/u);
      }
    }
    steps += 1;
    presentation = skipCurrentPresentation(presentation, 0);
  }
  const final = draw(view, presentation);
  assert.deepEqual(
    shownOn(final).players,
    expectedOn(match.batches.at(-1)!.after).players
  );
  assert.match(final, /対戦終了/u);
  assert.match(final, /data-winner-player-ids/u);
  return steps;
}

const SEEDS = ["t097-a", "t097-b", "t097-c"];

test("T-097 the board follows the step on screen through a whole match", () => {
  for (const seed of SEEDS) {
    const match = longMatch(seed);
    const count = match.batches.reduce(
      (total, { events }) => total + events.length,
      0
    );
    assert.ok(count > 1_000, `${seed}: ${count} events`);
    assert.ok(comparePlayback(match, 5) > 300);
  }
});

test("T-097 the server sends every event of a batch beyond its history", () => {
  const { batches } = longMatch(SEEDS[0]!);
  const longest = batches.reduce((left, right) =>
    left.events.length > right.events.length ? left : right
  );
  assert.ok(longest.events.length > 512);
  const { message } = longest;
  assert.equal(message.type, "EVENT_BATCH");
  if (message.type !== "EVENT_BATCH") return;
  assert.deepEqual(
    message.events.map(({ eventSeq }) => eventSeq),
    longest.events
      .filter(
        ({ visibility }) =>
          visibility.scope === "PUBLIC" ||
          (visibility.scope === "PLAYER" && visibility.playerId === "me") ||
          (visibility.scope === "PLAYERS" &&
            visibility.playerIds.includes("me"))
      )
      .map(({ eventSeq }) => eventSeq)
  );
});

test("T-097 the board is made only of what the viewer was sent", () => {
  const { initial, batches } = longMatch(SEEDS[0]!);
  let presentation = applyRealtimePresentationMessage(
    createPresentationQueue(),
    initial,
    0
  );
  for (const { message } of batches) {
    presentation = applyRealtimePresentationMessage(presentation, message, 0);
  }
  while (presentation.shownBoard === null) {
    presentation = skipCurrentPresentation(presentation, 0);
  }
  for (const player of presentation.shownBoard.players) {
    assert.equal("hand" in player, false);
  }
});

test("T-097 a reconnect shows the latest values at once", () => {
  const { hub, batches } = longMatch(SEEDS[0]!);
  const ended = hub.synchronize(
    { type: "SYNC_MATCH", matchId: SEEDS[0]!, lastEventSeq: null },
    VIEWER
  );
  const settled = applyRealtimePresentationMessage(
    createPresentationQueue(),
    ended,
    0
  );
  assert.equal(isPresentationSettled(settled), true);

  // In the middle of a match the latest events play over the latest values.
  const { after, events } = batches.find(
    (batch) => batch.after.phase !== "MATCH_ENDED" && batch.events.length > 5
  )!;
  const midway = new RealtimeMatchHub({ clock: () => NOW });
  midway.registerMatch(after, events);
  const message = midway.synchronize(
    { type: "SYNC_MATCH", matchId: after.matchId, lastEventSeq: null },
    VIEWER
  );
  assert.equal(message.type, "FULL_SNAPSHOT");
  const replay = applyRealtimePresentationMessage(
    createPresentationQueue(),
    message,
    0
  );
  assert.equal(replay.shownBoard, null);
  assert.deepEqual(
    shownOn(draw(snapshotOf(message), replay)).gf,
    String(after.gfCount)
  );
});

test("T-097 fast-forward is offered through a batch until the match ends", () => {
  const { initial, batches } = longMatch(SEEDS[1]!);
  let presentation = applyRealtimePresentationMessage(
    createPresentationQueue(),
    initial,
    0
  );
  for (const { message } of batches) {
    presentation = applyRealtimePresentationMessage(presentation, message, 0);
  }
  // The viewer giving up concerns the viewer.
  while (presentation.activeStep?.step.event.type !== "PLAYER_ASCENDED") {
    presentation = skipCurrentPresentation(presentation, 0);
  }
  assert.equal(offersFastForward(presentation), false);
  let offered = 0;
  let refused = 0;
  while (presentation.activeStep) {
    const step: PresentationStep = presentation.activeStep.step;
    const audience = exchangeAudience(presentation, step.eventSeq);
    if (audience === "CPU") {
      assert.equal(offersFastForward(presentation), true, step.stepId);
      offered += 1;
    } else if (audience === "CONCERNED") {
      assert.equal(offersFastForward(presentation), false, step.stepId);
      refused += 1;
    }
    presentation = skipCurrentPresentation(presentation, 0);
  }
  assert.ok(offered > 300 && refused > 0, `${offered} ${refused}`);
});

test("T-097 a mounted screen keeps the end hidden and stays quick", () => {
  const { initial, batches } = longMatch(SEEDS[2]!, 150);
  let html = "";
  const container = {
    set innerHTML(next: string) {
      html = next;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    ownerDocument: null
  } as unknown as HTMLElement;
  const view = snapshotOf(initial);
  let nowMs = 0;
  const screen = mountBattleScreen(
    container,
    view,
    synchronizeUiState(initialUiState(), view),
    {},
    { now: () => nowMs }
  );
  try {
    screen.applyRealtimeMessage(initial, nowMs);
    for (const { message } of batches) {
      screen.applyRealtimeMessage(message, nowMs);
    }
    const events = batches.reduce((sum, batch) => sum + batch.events.length, 0);
    let beats = 0;
    const startedAt = performance.now();
    while (!screen.isPresentationSettled() && beats < 400) {
      nowMs += 1_000;
      screen.tick(nowMs);
      assert.equal(html.includes("対戦終了"), false);
      beats += 1;
    }
    const perBeat = (performance.now() - startedAt) / beats;
    // A drawing takes about a millisecond; this only catches a blow-up.
    assert.ok(perBeat < 50, `${perBeat} ms a beat for ${events} events`);
    if (process.env.GOODFIELD_MEASURE) {
      console.log(`${events} events, ${perBeat.toFixed(2)} ms a beat`);
    }
  } finally {
    screen.dispose();
  }
});
