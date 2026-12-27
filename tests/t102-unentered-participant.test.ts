import assert from "node:assert/strict";
import test from "node:test";

import { GameCommandApi } from "../packages/server/src/command-api.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { mountOnlineLobby } from "../packages/client/src/online-lobby.ts";
import type {
  OnlineRoom,
  OnlineRoomTransport
} from "../packages/client/src/online-lobby.ts";
import {
  OnlineRoomError,
  OnlineRoomService
} from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { RuntimeMatchService } from "../packages/server/src/runtime-match.ts";

const NOW = "2026-12-28T00:00:00.000Z";

function services() {
  let counter = 0;
  const clock = () => NOW;
  const random = (size: number): Uint8Array => {
    counter += 1;
    return Uint8Array.from(
      { length: size },
      (_, index) => (counter * 31 + index) % 256
    );
  };
  const matches = new RuntimeMatchService({
    commandApi: new GameCommandApi(clock),
    realtimeHub: new RealtimeMatchHub({ clock }),
    clock,
    random
  });
  const rooms = new OnlineRoomService({
    matchService: matches,
    sessions: new OnlineSessionStore({
      clock,
      random,
      secret: "session-secret-".padEnd(32, "s")
    }),
    clock,
    random,
    secret: "room-secret-".padEnd(32, "r")
  });
  return { rooms, matches };
}

function startedWithoutGuest(allowSpectators: boolean) {
  const { rooms, matches } = services();
  const host = rooms.create({
    displayName: "Host",
    passphrase: "unentered",
    seatCount: 3,
    cpuCount: 1,
    allowSpectators
  });
  const guest = rooms.joinByPassphrase({
    displayName: "Guest",
    passphrase: "unentered"
  });
  rooms.setEntry(guest.session.session, false);
  rooms.start(host.session.session);
  return { rooms, matches, guest };
}

test("T-102 a participant who left the entry watches without any hand", () => {
  const { rooms, matches, guest } = startedWithoutGuest(true);
  assert.deepEqual(
    rooms.authorizeMatch(guest.session.session)?.viewer,
    { kind: "SPECTATOR" }
  );
  const snapshot = rooms.snapshot(guest.session.session);
  assert.equal(snapshot.self, null);
  assert.doesNotMatch(JSON.stringify(snapshot), /"hand":/u);
  matches.close();
});

test("T-102 a room without spectators still refuses the match", () => {
  const { rooms, matches, guest } = startedWithoutGuest(false);
  assert.equal(rooms.authorizeMatch(guest.session.session), null);
  assert.throws(
    () => rooms.snapshot(guest.session.session),
    (error: unknown) =>
      error instanceof OnlineRoomError && error.code === "ROOM_STARTED"
  );
  matches.close();
});

test("T-102 the lobby stops asking when the match cannot be watched", async () => {
  const shown = async (allowSpectators: boolean) => {
    const calls = { view: 0, match: 0, shutOut: [] as string[] };
    const room = {
      roomId: "room",
      hostParticipantId: "host",
      accessMode: "PASSPHRASE",
      status: "STARTED",
      seatCount: 2,
      allowSpectators,
      endTimeThreshold: 100,
      deck: { presetId: "d", name: "d", description: "", contentKey: "d" },
      seats: [],
      matchId: "match",
      canStart: false
    } as unknown as OnlineRoom;
    const root = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const lobby = mountOnlineLobby(root, room, {
      roomId: "room",
      participantId: "guest",
      csrfToken: "csrf",
      pollIntervalMs: 1,
      clipboard: { writeText: async () => {} },
      transport: {
        view: async () => {
          calls.view += 1;
          return room;
        },
        match: () => {
          calls.match += 1;
          return new Promise(() => {});
        }
      } as unknown as OnlineRoomTransport,
      onStarted() {},
      onShutOut: (message) => calls.shutOut.push(message)
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    lobby.dispose();
    return calls;
  };
  const refused = await shown(false);
  assert.equal(refused.view, 1);
  assert.equal(refused.match, 0);
  assert.equal(refused.shutOut.length, 1);
  assert.match(refused.shutOut[0]!, /観戦できません/u);
  const watching = await shown(true);
  assert.ok(watching.match > 0);
  assert.equal(watching.shutOut.length, 0);
});

test("T-102 a name taken over does not give its new seat to who left", () => {
  const { rooms, matches } = services();
  const host = rooms.create({
    displayName: "Host",
    passphrase: "reused",
    seatCount: 3,
    cpuCount: 1,
    allowSpectators: true
  });
  const first = rooms.joinByPassphrase({
    displayName: "Guest",
    passphrase: "reused"
  });
  rooms.leave(first.session.session);
  const second = rooms.joinByPassphrase({
    displayName: "Guest",
    passphrase: "reused"
  });
  rooms.start(host.session.session);
  const seated = rooms.authorizeMatch(second.session.session);
  assert.equal(seated?.viewer.kind, "PLAYER");
  assert.notEqual(
    rooms.authorizeMatch(first.session.session)?.playerId,
    seated?.playerId
  );
  matches.close();
});
