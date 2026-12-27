import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  createCustomCardKeeper,
  fetchKeepingCustomCards,
  mountGoodFieldBrowserApp
} from "../packages/client/src/browser-app.ts";
import type {
  LocalActorCredential,
  LocalMatchCreatedResponse,
  LocalMatchTransport
} from "../packages/client/src/browser-app.ts";
import {
  customEffectSourceOf,
  endsCustomEffect,
  latestCustomEffect
} from "../packages/client/src/custom-effect-view.ts";
import { createMatch } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import {
  connectRealtimeSocket,
  parseMatchSyncRequest,
  RealtimeMatchHub
} from "../packages/server/src/realtime.ts";
import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import {
  advanceCpuControllers,
  setPlayerConnectionState
} from "../packages/server/src/session.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import type { CustomEffect } from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type {
  DomainEvent,
  MatchState
} from "../packages/shared/src/model.ts";
import type {
  GameCommandApiResponse,
  GameViewState,
  RealtimeMatchMessage,
  RealtimeViewer
} from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";

type SyncedMessage = Exclude<RealtimeMatchMessage, { type: "SYNC_ERROR" }>;

const loseHp = {
  kind: "CHANGE_RESOURCE",
  resource: "HP",
  direction: "LOSE",
  amount: { base: "FIXED", value: 1 }
} as const;
const loseMoney = { ...loseHp, resource: "MONEY" } as const;

function goods(
  id: string,
  name: string,
  target: CustomEffect["target"]
): CustomCard {
  const effect: CustomEffect = {
    when: "USED",
    conditions: [],
    target,
    actions: [loseHp, loseMoney, loseHp]
  };
  return {
    cardDefinitionId: `custom-${id}`,
    name,
    category: "GOODS",
    element: "PHYSICAL",
    price: 5,
    hp: 0,
    mp: 0,
    cure: "NONE",
    effects: [effect, effect, effect],
    imageId: null
  };
}

function deckOf(customCards: CustomCard[], standard: string[]): DeckPreset {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    schemaVersion: 3,
    presetId: "user-t089",
    cards: [...standard, ...customCards.map((card) => card.cardDefinitionId)]
      .map((cardDefinitionId) => ({ cardDefinitionId, weight: 1 })),
    customCards
  });
  if (!checked.ok) assert.fail(checked.errors.join("; "));
  return checked.preset;
}

function twentyCards(): CustomCard[] {
  return Array.from({ length: 20 }, (_, index) =>
    goods(`${index}`, `自作の札${index}`, "ALL_ENEMIES")
  );
}

/** A match whose first player holds the first custom card. */
function match(matchId: string, customCards: CustomCard[]): MatchState {
  const { state } = createMatch({
    matchId,
    seed: matchId,
    mode: "ONLINE",
    now: NOW,
    deck: deckOf(customCards, ["bronze-club"]),
    players: ["p0", "p1"].map((playerId) => ({
      playerId,
      displayName: playerId
    }))
  });
  const p0 = state.players.p0!;
  return {
    ...state,
    players: {
      ...state.players,
      p0: {
        ...p0,
        hand: [{
          instanceId: "held",
          cardDefinitionId: customCards[0]!.cardDefinitionId,
          dreamDisguiseCardDefinitionId: null
        }]
      }
    }
  };
}

/** A hub whose matches change whenever `change` is called. */
function channel(...states: MatchState[]) {
  const hub = new RealtimeMatchHub({ clock: () => NOW });
  const current = new Map(states.map((state) => [state.matchId, state]));
  for (const state of states) hub.registerMatch(state);
  return {
    hub,
    state: (matchId: string) => current.get(matchId)!,
    change(matchId: string): void {
      const state = current.get(matchId)!;
      const next = setPlayerConnectionState(
        state,
        "p1",
        state.players.p1!.disconnected,
        NOW
      );
      assert.ok(next.events.length > 0);
      current.set(matchId, next.state);
      hub.publish(next.state, next.events);
    }
  };
}

function subscribe(
  hub: RealtimeMatchHub,
  viewer: RealtimeViewer,
  request: Record<string, unknown>
): SyncedMessage[] {
  const received: SyncedMessage[] = [];
  connectRealtimeSocket(hub, {
    request: { type: "SYNC_MATCH", ...request },
    viewer,
    socket: { send: (data) => received.push(JSON.parse(data)) }
  });
  return received;
}

const bytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value));

test("T-089 custom cards are sent once per connection", (context) => {
  const customCards = twentyCards();
  const { hub, state, change } = channel(match("m", customCards));
  for (const viewer of [
    { kind: "PLAYER", playerId: "p0" },
    { kind: "SPECTATOR" }
  ] as const) {
    const keeping = subscribe(hub, viewer, {
      matchId: "m",
      lastEventSeq: null,
      keepsCustomCards: true
    });
    const older = subscribe(hub, viewer, { matchId: "m", lastEventSeq: null });
    change("m");
    change("m");
    assert.equal(keeping.length, 3);
    assert.equal(keeping[0]!.snapshot.customCards?.length, 20);
    // A client that does not ask gets every message as before.
    assert.ok(older.every(({ snapshot }) => snapshot.customCards));
    assert.ok(older.every(({ snapshot }) => !snapshot.customCardsOmitted));

    const keeper = createCustomCardKeeper();
    const views = keeping.map(({ snapshot }) => keeper.restore(snapshot));
    assert.deepEqual(views, older.map(({ snapshot }) => snapshot));
    assert.equal(keeping[2]!.snapshot.customCardsOmitted, true);
    const [before, after] = [bytes(older[2]), bytes(keeping[2])];
    context.diagnostic(`${viewer.kind} update bytes: ${before} -> ${after}`);
    assert.ok(after < 3_000 && before > after + bytes(customCards) * 0.9);

    // Missed updates and lost history both begin with the definitions.
    const seq = state("m").eventSequence;
    for (const lastEventSeq of [seq - 1, seq, 0, seq + 9]) {
      const [first] = subscribe(hub, viewer, {
        matchId: "m",
        lastEventSeq,
        keepsCustomCards: true
      });
      assert.equal(first!.snapshot.customCards?.length, 20, `${lastEventSeq}`);
    }
  }
  assert.equal(
    parseMatchSyncRequest({
      type: "SYNC_MATCH",
      matchId: "m",
      lastEventSeq: null,
      keepsCustomCards: "yes"
    }),
    null
  );
});

test("T-089 the kept custom cards belong to one match only", () => {
  const view = (matchId: string, name: string): GameViewState =>
    projectGameView(match(matchId, [goods("same", name, "SELF")]), "p0");
  const omitted = ({ customCards: _, ...rest }: GameViewState) => ({
    ...rest,
    customCardsOmitted: true as const
  });
  const keeper = createCustomCardKeeper();
  const [first, second] = [view("m1", "前の札"), view("m2", "次の札")];
  assert.equal(keeper.restore(omitted(first)), null);
  assert.equal(keeper.restore(first), first);
  assert.deepEqual(keeper.restore(omitted(first)), first);
  assert.equal(keeper.restore(omitted(second)), null);
  keeper.restore(second);
  assert.deepEqual(keeper.restore(omitted(second)), second);
  assert.equal(keeper.holds("m1"), false);
  // A match without custom cards never gets those of another one.
  const { customCards: _, ...plain } = view("m3", "札");
  assert.equal(keeper.restore(plain), plain);
});

test("T-089 command answers leave out the custom cards on request", async (context) => {
  const server = new GoodFieldServer({
    host: "127.0.0.1",
    port: 0,
    staticDirectory: path.resolve("packages/client/public"),
    assetDirectory: path.resolve("dist/packages")
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  const created = await (await fetch(`${url}/api/matches`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: "P",
      cpuCount: 1,
      mode: "TRAINING",
      deck: { kind: "CUSTOM", preset: deckOf(twentyCards(), ["bronze-club"]) }
    })
  })).json() as LocalMatchCreatedResponse;
  assert.equal(created.snapshot.customCards?.length, 20);

  const keeper = createCustomCardKeeper();
  const request = fetchKeepingCustomCards(keeper.holds, (input, init) =>
    fetch(`${url}${String(input)}`, init)
  );
  const headers = {
    authorization: `Bearer ${created.creator.accessToken}`,
    "content-type": "application/json"
  };
  const route = `/api/matches/${created.matchId}`;
  const send = async (): Promise<GameCommandApiResponse> =>
    await (await request(`${route}/commands`, {
      method: "POST",
      headers,
      // The same command again, so that both answers are the same.
      body: JSON.stringify({
        type: "SURRENDER",
        matchId: created.matchId,
        commandId: "c1",
        actorId: created.creator.playerId,
        expectedRevision: 99_999
      })
    })).json() as GameCommandApiResponse;

  const full = await send();
  assert.equal(full.snapshot?.customCards?.length, 20);
  keeper.restore(created.snapshot);
  const short = await send();
  assert.equal(short.snapshot?.customCards, undefined);
  assert.deepEqual(keeper.restore(short.snapshot!), full.snapshot);
  context.diagnostic(`command answer bytes: ${bytes(full)} -> ${bytes(short)}`);
  assert.ok(bytes(short) * 3 < bytes(full));

  // Reloading the tab always brings everything.
  const reloaded = await (await request(route, { headers })).json() as {
    snapshot: GameViewState;
  };
  assert.equal(reloaded.snapshot.customCards?.length, 20);
});

class FakeSocket {
  readyState = 1;
  readonly sent: Record<string, unknown>[] = [];
  readonly received: SyncedMessage[] = [];
  readonly #listeners = new Map<string, ((event: unknown) => void)[]>();
  readonly #hub: RealtimeMatchHub;
  #unsubscribe = (): void => {};
  /** Loses the next message on its way. */
  dropNext = false;

  constructor(hub: RealtimeMatchHub) {
    this.#hub = hub;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }

  send(data: string): void {
    const request = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(request);
    this.#unsubscribe();
    this.#unsubscribe = connectRealtimeSocket(this.#hub, {
      request,
      viewer: { kind: "PLAYER", playerId: "p0" },
      socket: {
        send: (message) => {
          if (this.dropNext) {
            this.dropNext = false;
            return;
          }
          this.received.push(JSON.parse(message));
          this.emit("message", { data: message });
        }
      }
    });
  }

  close(code = 1000): void {
    this.#unsubscribe();
    this.readyState = 3;
    this.emit("close", { code });
  }
}

test("T-089 the screen knows the custom cards after every way back", async () => {
  const live = channel(
    match("m1", [goods("same", "前の札", "SELF")]),
    match("m2", [goods("same", "次の札", "SELF")])
  );
  const element = () => ({
    innerHTML: "",
    dataset: {},
    append() {},
    prepend() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  });
  const shown: ReturnType<typeof element>[] = [];
  const root = {
    ...element(),
    append: (child: ReturnType<typeof element>) => void shown.push(child)
  };
  const saved = new Map<string, string>();
  const use = (matchId: string): void => {
    const credential: LocalActorCredential = {
      matchId,
      playerId: "p0",
      accessToken: "token",
      lastEventSeq: null
    };
    saved.set("goodfield.local-actor.v1", JSON.stringify(credential));
  };
  const sockets: FakeSocket[] = [];
  const timers: (() => void)[] = [];
  let answersWithoutCards = false;
  const app = mountGoodFieldBrowserApp(root as unknown as HTMLElement, {
    storage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => void saved.set(key, value),
      removeItem: (key: string) => void saved.delete(key)
    } as unknown as Storage,
    document: {
      createElement: element,
      getElementById: () => null,
      head: element()
    } as unknown as Document,
    location: {
      href: "http://localhost/",
      protocol: "http:",
      host: "localhost",
      hostname: "localhost"
    } as Location,
    history: {} as History,
    transport: {
      restoreMatch: async ({ matchId }: LocalActorCredential) => {
        const { customCards, ...view } = projectGameView(
          live.state(matchId),
          "p0"
        );
        return answersWithoutCards ? view : { ...view, customCards };
      }
    } as unknown as LocalMatchTransport,
    createWebSocket: () => {
      const socket = new FakeSocket(live.hub);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    setReconnectTimer: (callback) => {
      timers.push(callback);
      return 0 as unknown as ReturnType<typeof setTimeout>;
    },
    clearReconnectTimer: () => {}
  });
  const screen = (): string => shown.at(-1)!.innerHTML;
  try {
    use("m1");
    await app.restore();
    sockets[0]!.emit("open");
    live.change("m1");
    assert.equal(sockets[0]!.received.length, 2);
    assert.equal(sockets[0]!.received[1]!.snapshot.customCardsOmitted, true);
    assert.match(screen(), /前の札/u);

    // Updates are missed while the connection is lost.
    sockets[0]!.close(1006);
    live.change("m1");
    timers.pop()!();
    sockets[1]!.emit("open");
    assert.equal(sockets[1]!.received[0]!.type, "EVENT_BATCH");
    assert.ok(sockets[1]!.received[0]!.snapshot.customCards);
    live.change("m1");
    assert.match(screen(), /前の札/u);

    // The next match has a card with the same ID.
    use("m2");
    await app.restore();
    sockets[2]!.emit("open");
    live.change("m2");
    assert.match(screen(), /次の札/u);
    assert.doesNotMatch(screen(), /前の札/u);

    // Whatever arrives late from the match before changes nothing.
    sockets[1]!.emit("message", {
      data: JSON.stringify(sockets[1]!.received[0])
    });
    live.change("m2");
    assert.equal(sockets[2]!.sent.length, 1);
    assert.match(screen(), /次の札/u);

    // Without the definitions the client asks again before it draws.
    use("m1");
    answersWithoutCards = true;
    await app.restore();
    sockets[3]!.dropNext = true;
    sockets[3]!.emit("open");
    live.change("m1");
    assert.equal(sockets[3]!.sent.length, 2);
    assert.ok(sockets[3]!.received.at(-1)!.snapshot.customCards);
    assert.match(screen(), /前の札/u);
  } finally {
    app.dispose();
  }
});

/** Everything a new connection could be shown while CPUs play the match. */
function replays(
  deck: DeckPreset,
  visit: (history: DomainEvent[], recent: DomainEvent[], all: DomainEvent[]) => void
): void {
  for (let seed = 0; seed < 4; seed += 1) {
    const created = createMatch({
      matchId: "replay",
      seed: `t089-${seed}`,
      mode: "ONLINE",
      now: NOW,
      deck,
      players: Array.from({ length: 6 }, (_, seat) => ({
        playerId: `p${seat}`,
        displayName: `P${seat}`,
        controller: "CPU" as const
      }))
    });
    let state = created.state;
    const history = [...created.events];
    for (let turn = 0; turn < 60 && !state.result; turn += 1) {
      const next = advanceCpuControllers(state, NOW, 1);
      if (next.events.length === 0) break;
      state = next.state;
      history.push(...next.events);
      const eventsWith = (options: object): DomainEvent[] => {
        const hub = new RealtimeMatchHub({
          clock: () => NOW,
          eventHistoryLimit: 100_000,
          ...options
        });
        hub.registerMatch(state, history);
        const message = hub.synchronize(
          { type: "SYNC_MATCH", matchId: "replay", lastEventSeq: null },
          { kind: "SPECTATOR" }
        );
        assert.ok(message.type === "FULL_SNAPSHOT");
        return message.recentEvents;
      };
      visit(
        history,
        eventsWith({}),
        eventsWith({ recentImportantEventLimit: 100_000 })
      );
    }
  }
}

test("T-089 a replay does not begin among the results of an effect", () => {
  const cards = [
    goods("few", "小さな札", "SELF"),
    goods("many", "大きな札", "EVERYONE")
  ];
  const counts = { same: 0, extended: 0, shortened: 0 };
  replays(deckOf(cards, ["bronze-club"]), (history, recent, all) => {
    assert.ok(recent.length <= 24);
    // The end of the match is never cut off.
    assert.deepEqual(recent, recent.length === 0 ? [] : all.slice(-recent.length));
    const [first] = recent;
    if (first && !customEffectSourceOf(first) && !endsCustomEffect(first)) {
      const before = history.filter(({ eventSeq }) => eventSeq < first.eventSeq);
      assert.equal(latestCustomEffect(before), null, first.type);
    }
    if (recent.length > 12) {
      assert.ok(customEffectSourceOf(first!));
      counts.extended += 1;
    } else if (recent.length < Math.min(12, all.length)) {
      counts.shortened += 1;
    } else {
      counts.same += 1;
    }
  });
  assert.ok(Object.values(counts).every((count) => count > 0), JSON.stringify(counts));
});

test("T-089 standard cards are replayed as before", () => {
  replays(STANDARD_DECK_PRESET, (_history, recent, all) => {
    // Private events are taken out after the twelve were counted.
    assert.ok(recent.length <= 12);
    assert.deepEqual(recent, recent.length === 0 ? [] : all.slice(-recent.length));
  });
});
