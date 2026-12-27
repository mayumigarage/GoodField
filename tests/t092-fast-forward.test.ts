import assert from "node:assert/strict";
import test from "node:test";

import {
  BATTLE_SCREEN_STYLES,
  mountBattleScreen,
  renderBattleScreen
} from "../packages/client/src/battle-screen.ts";
import {
  advancePresentationClock,
  createPresentationQueue,
  enqueuePresentationEvents,
  exchangeAudience,
  FAST_FORWARD_RATE,
  isPresentationSettled,
  offersFastForward,
  presentationElapsedMs,
  replacePresentationFromSnapshot,
  toggleFastForward,
  type PresentationQueueState
} from "../packages/client/src/presentation-queue.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import type { DomainEvent } from "../packages/shared/src/model.ts";
import type { GameViewState } from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const base = {
  revision: 1,
  occurredAt: NOW,
  visibility: { scope: "PUBLIC" as const }
};

function viewFor(viewer: string | null): GameViewState {
  const view = projectGameView(
    createMatch({
      matchId: "ff",
      seed: "ff",
      now: NOW,
      players: [
        { playerId: "me", displayName: "私", controller: "HUMAN" },
        { playerId: "friend", displayName: "友", controller: "HUMAN" },
        { playerId: "cpu1", displayName: "CPU1", controller: "CPU" },
        { playerId: "cpu2", displayName: "CPU2", controller: "CPU" }
      ]
    }).state,
    "me"
  );
  return viewer === null ? { ...view, self: null } : view;
}

const declared = (
  eventSeq: number,
  playerId: string,
  targetPlayerId: string
): DomainEvent => ({
  ...base,
  eventSeq,
  type: "ACTION_DECLARED",
  playerId,
  actionType: "DECLARE_ACTION",
  targetPlayerId,
  actionCardDefinitionIds: ["spring"]
});

const damaged = (eventSeq: number, playerId: string): DomainEvent => ({
  ...base,
  eventSeq,
  type: "DAMAGE_APPLIED",
  attackId: "attack",
  playerId,
  amount: 3,
  hpAfter: 30
});

const exchange = (
  firstSeq: number,
  actor: string,
  target: string
): DomainEvent[] => [
  declared(firstSeq, actor, target),
  damaged(firstSeq + 1, target)
];

function queue(
  events: DomainEvent[],
  view: GameViewState = viewFor("me")
): PresentationQueueState {
  return enqueuePresentationEvents(createPresentationQueue(), events, view, 0);
}

type Shown = { id: string; atMs: number; durationMs: number; fast: boolean };

function play(state: PresentationQueueState, fromMs = 0) {
  const shown: Shown[] = [];
  let current = state;
  for (let nowMs = fromMs; !isPresentationSettled(current); nowMs += 5) {
    current = advancePresentationClock(current, nowMs);
    const active = current.activeStep;
    if (active && shown.at(-1)?.id !== active.step.stepId) {
      shown.push({
        id: active.step.stepId,
        atMs: nowMs,
        durationMs: active.endsAtMs - active.startedAtMs,
        fast: current.fastForward
      });
    }
  }
  return { shown, state: current };
}

test("T-092 the button is offered only for exchanges between CPUs", () => {
  const offered = (events: DomainEvent[], viewer: string | null = "me") =>
    offersFastForward(queue(events, viewFor(viewer)));
  assert.equal(offered(exchange(1, "cpu1", "cpu2")), true);
  assert.equal(offered(exchange(1, "cpu1", "me")), false);
  assert.equal(offered(exchange(1, "me", "cpu1")), false);
  assert.equal(offered(exchange(1, "cpu1", "friend")), false);
  assert.equal(offered(exchange(1, "cpu1", "me"), null), false);
  assert.equal(offered(exchange(1, "cpu1", "cpu2"), null), true);

  // Anything later in the same exchange counts, also a request to answer.
  assert.equal(
    offered([
      ...exchange(1, "cpu1", "cpu2"),
      {
        ...base,
        eventSeq: 3,
        type: "REACTION_REQUESTED",
        reactionId: "r",
        attackId: "attack",
        playerId: "me",
        inputDeadlineAt: null
      }
    ]),
    false
  );
  assert.equal(
    offered([
      ...exchange(1, "cpu1", "cpu2"),
      {
        ...base,
        eventSeq: 3,
        type: "MATCH_ENDED",
        result: { kind: "WIN", winnerPlayerIds: ["cpu1"], winnerTeamId: null }
      }
    ]),
    false
  );
  // The next turn is the viewer's, which is another exchange.
  assert.equal(
    offered([
      ...exchange(1, "cpu1", "cpu2"),
      { ...base, eventSeq: 3, type: "TURN_OPENED", playerId: "me" }
    ]),
    true
  );
});

test("T-092 the end of a turn alone neither offers nor hides the button", () => {
  const turnEnd = (eventSeq: number, turnActorId: string): DomainEvent[] => [
    {
      ...base,
      eventSeq,
      type: "POST_TURN_AUTOMATIC_EFFECTS_STARTED",
      turnActorId,
      guardianPlayerIds: []
    },
    {
      ...base,
      eventSeq: eventSeq + 1,
      type: "POST_TURN_AUTOMATIC_EFFECTS_COMPLETED",
      turnActorId
    }
  ];
  assert.equal(offersFastForward(queue(turnEnd(1, "cpu1"))), false);
  const followedBy = (target: string) =>
    offersFastForward(
      queue([...turnEnd(1, "cpu1"), ...exchange(3, "cpu2", target)])
    );
  assert.equal(followedBy("cpu1"), true);
  assert.equal(followedBy("me"), false);
});

test("T-092 nothing is shortened until the button is pressed", () => {
  const events = exchange(1, "cpu1", "cpu2");
  const { shown } = play(queue(events));
  assert.ok(shown.every(({ fast }) => !fast));
  assert.deepEqual(
    shown.map(({ durationMs }) => durationMs),
    [500, 1_000]
  );
});

test("T-092 pressed, it plays every step in order four times as fast", () => {
  const events = [
    ...exchange(1, "cpu1", "cpu2"),
    { ...base, eventSeq: 3, type: "GF_COUNT_CHANGED" as const, gfCount: 2 },
    ...exchange(4, "cpu2", "cpu1")
  ];
  const normal = play(queue(events));
  const fast = play(toggleFastForward(queue(events), 0));
  assert.deepEqual(
    fast.shown.map(({ id }) => id),
    normal.shown.map(({ id }) => id)
  );
  assert.deepEqual(
    fast.shown.map(({ durationMs }) => durationMs),
    normal.shown.map(({ durationMs }) => durationMs / FAST_FORWARD_RATE)
  );
  // It goes on through the GF update and ends with the queue.
  assert.ok(fast.shown.every((step) => step.fast));
  assert.equal(fast.state.fastForward, false);
  assert.deepEqual(
    { ...fast.state, activeStep: null },
    { ...normal.state, activeStep: null }
  );
  // The next exchange starts at normal speed again.
  const next = enqueuePresentationEvents(
    fast.state,
    exchange(6, "cpu1", "cpu2"),
    viewFor("me"),
    9_000
  );
  assert.equal(next.fastForward, false);
  assert.equal(next.activeStep!.endsAtMs, 9_500);
});

test("T-092 normal speed returns before the viewer or a human", () => {
  for (const human of ["me", "friend"]) {
    const events = [
      ...exchange(1, "cpu1", "cpu2"),
      ...exchange(3, "cpu2", human),
      ...exchange(5, "cpu1", "cpu2")
    ];
    const { shown } = play(toggleFastForward(queue(events), 0));
    assert.deepEqual(
      shown.map(({ fast }) => fast),
      [true, true, false, false, false, false]
    );
    assert.deepEqual(
      shown.map(({ durationMs }) => durationMs),
      [125, 250, 500, 1_000, 500, 1_000]
    );
  }
});

test("T-092 a step on screen keeps its progress when the speed changes", () => {
  const started = queue(exchange(1, "cpu1", "cpu2"));
  const fast = toggleFastForward(started, 100);
  assert.equal(presentationElapsedMs(fast, 100), 100);
  assert.equal(fast.activeStep!.endsAtMs, 200);
  const normal = toggleFastForward(fast, 150);
  assert.equal(presentationElapsedMs(normal, 150), 300);
  assert.equal(normal.activeStep!.endsAtMs, 350);
});

test("T-092 later news about the viewer ends the fast forward at once", () => {
  const fast = toggleFastForward(queue([declared(1, "cpu1", "cpu2")]), 0);
  const next = enqueuePresentationEvents(
    fast,
    [damaged(2, "me")],
    viewFor("me"),
    0
  );
  assert.equal(next.fastForward, false);
  assert.equal(next.activeStep!.endsAtMs, 500);
  assert.equal(exchangeAudience(next, 1), "CONCERNED");
});

test("T-092 a full resynchronization clears the fast forward", () => {
  const events = exchange(1, "cpu1", "cpu2");
  const next = replacePresentationFromSnapshot(
    toggleFastForward(queue(events), 0),
    events,
    viewFor("me"),
    50
  );
  assert.equal(next.fastForward, false);
});

test("T-092 the button is a labelled button that states its speed", () => {
  const view = viewFor("me");
  const ui = synchronizeUiState(initialUiState(), view);
  const events = exchange(1, "cpu1", "cpu2");
  const html = (state: PresentationQueueState): string =>
    renderBattleScreen(view, ui, {}, state, 0);
  assert.match(
    html(queue(events)),
    /<button\s+type="button"\s+class="gf-fast-forward"\s+data-fast-forward\s+aria-pressed="false"\s*>.*早送り<\/button>/u
  );
  assert.match(
    html(toggleFastForward(queue(events), 0)),
    /data-fast-forward\s+aria-pressed="true"/u
  );
  assert.doesNotMatch(
    html(queue(exchange(1, "cpu1", "me"))),
    /<button[^>]*data-fast-forward/u
  );
  assert.match(BATTLE_SCREEN_STYLES, /\.gf-fast-forward \{/u);
});

test("T-092 on the screen it is pressed, silent and gone afterwards", () => {
  const view = viewFor("me");
  const heard: string[] = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "Audio");
  Object.defineProperty(globalThis, "Audio", {
    configurable: true,
    value: class {
      volume = 0;
      private readonly source: string;
      constructor(source: string) {
        this.source = source;
      }
      play(): void {
        heard.push(this.source);
      }
    }
  });
  let html = "";
  let press: (() => void) | null = null;
  const animation = { playbackRate: 1, animationName: "gf-effect-rise-in" };
  const deadline = { playbackRate: 1, animationName: "gf-deadline-drain" };
  const button = {
    addEventListener: (type: string, listener: () => void) => {
      if (type === "click") press = listener;
    },
    focus: () => undefined
  };
  const container = {
    set innerHTML(next: string) {
      html = next;
    },
    querySelector: (selector: string) =>
      selector === "[data-fast-forward]" &&
      /<button[^>]*data-fast-forward/u.test(html)
        ? button
        : null,
    querySelectorAll: () => [],
    getAnimations: () => [animation, deadline],
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  } as unknown as HTMLElement;
  let clockMs = 0;
  const screen = mountBattleScreen(
    container,
    view,
    synchronizeUiState(initialUiState(), view),
    {},
    { now: () => clockMs }
  );
  try {
    const events = [
      ...exchange(1, "cpu1", "cpu2"),
      ...exchange(3, "cpu2", "cpu1")
    ];
    screen.applyRealtimeMessage({
      type: "EVENT_BATCH",
      matchId: view.matchId,
      afterEventSeq: 0,
      eventSeq: 4,
      events,
      snapshot: view
    });
    const heardBefore = heard.length;
    assert.ok(press);
    (press as () => void)();
    assert.equal(animation.playbackRate, FAST_FORWARD_RATE);
    assert.equal(deadline.playbackRate, 1);
    while (!screen.isPresentationSettled()) {
      clockMs += 25;
      screen.tick(clockMs);
    }
    assert.ok(clockMs <= 750, String(clockMs));
    assert.equal(heard.length, heardBefore);
    assert.doesNotMatch(html, /<button[^>]*data-fast-forward/u);
  } finally {
    screen.dispose();
    if (original) Object.defineProperty(globalThis, "Audio", original);
    else Reflect.deleteProperty(globalThis, "Audio");
  }
});
