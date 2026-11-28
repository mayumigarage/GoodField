import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import test from "node:test";

import { GoodFieldServer } from "../packages/server/src/runtime-server.ts";
import {
  parseSoundBoardRequest,
  SoundBoard,
  type SoundBoardChange,
  type SoundBoardRequest
} from "../packages/server/src/sound-board.ts";

const PATH = "asetts/pack/hit00.wav";

function request(
  changes: SoundBoardChange[],
  overrides: Partial<SoundBoardRequest> = {}
): SoundBoardRequest {
  return { client: "a", epoch: null, since: 0, slot: 1, changes, ...overrides };
}

test("sound board keeps the newest mark and sends only what is missing", () => {
  const board = new SoundBoard(() => 1_000);
  const first = board.sync(request([["r", 9, PATH, 1, 100]]));
  assert.deepEqual(first.changes, [["r", 9, PATH, 1, 100]]);

  const stale = board.sync(request([["r", 9, PATH, 0, 50]], { client: "b" }));
  assert.deepEqual(stale.changes, [["r", 9, PATH, 1, 100]]);

  const removed = board.sync(request(
    [["r", 9, PATH, 0, 200]],
    { client: "b", epoch: board.epoch, since: first.revision }
  ));
  assert.deepEqual(removed.changes, [["r", 9, PATH, 0, 200]]);

  const idle = board.sync(request([], { epoch: board.epoch, since: removed.revision }));
  assert.deepEqual(idle.changes, []);
});

test("sound board sends everything to a caller from before a restart", () => {
  const board = new SoundBoard(() => 1_000);
  board.sync(request([["x", 1, PATH, 1, 1]]));
  const response = board.sync(request([], { epoch: "earlier", since: 999 }));
  assert.equal(response.changes.length, 1);
});

test("sound board reports where others are, until they go quiet", () => {
  let now = 0;
  const board = new SoundBoard(() => now);
  board.sync(request([], { client: "a", slot: 7 }));
  assert.deepEqual(board.sync(request([], { client: "b" })).peers, [7]);
  now = 60_000;
  assert.deepEqual(board.sync(request([], { client: "b" })).peers, []);
});

test("sound board rejects requests outside its shape", () => {
  const valid = request([["g", 0, PATH, 1, 1]]);
  assert.notEqual(parseSoundBoardRequest(valid, 0), null);
  const invalid: unknown[] = [
    ["g", 1, PATH, 1, 1],
    ["r", 0, PATH, 1, 1],
    ["r", 61, PATH, 1, 1],
    ["q", 1, PATH, 1, 1],
    ["r", 1, "../secret", 1, 1],
    ["r", 1, PATH, 2, 1],
    ["r", 1, PATH, 1, Number.MAX_SAFE_INTEGER]
  ];
  for (const change of invalid) {
    assert.equal(parseSoundBoardRequest({ ...valid, changes: [change] }, 0), null);
  }
});

test("sound board over HTTP needs the passphrase", async (context) => {
  const server = new GoodFieldServer({
    port: 0,
    staticDirectory: "packages/client/public",
    soundBoardPassphrase: "test-passphrase"
  });
  context.after(() => server.stop());
  const { url } = await server.start();
  const post = (passphrase: string) => fetch(`${url}/api/sound-board/sync`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${passphrase}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(request([["r", 1, PATH, 1, 1]]))
  });

  const refused = await post("wrong-passphrase");
  assert.equal(refused.status, 401);
  assert.equal("changes" in (await refused.json() as object), false);

  const accepted = await post("test-passphrase");
  assert.equal(accepted.status, 200);
  const body = await accepted.json() as { changes: unknown[] };
  assert.equal(body.changes.length, 1);

  const page = await fetch(`${url}/sound-matcher/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") ?? "", /media-src 'self' blob:/u);
  const moved = await fetch(`${url}/sound-matcher`, { redirect: "manual" });
  assert.equal(moved.headers.get("location"), "/sound-matcher/");
  const game = await fetch(`${url}/`);
  assert.doesNotMatch(game.headers.get("content-security-policy") ?? "", /blob:/u);
});

test("sound matcher page publishes no audio or video", async () => {
  const files = await readdir("packages/client/public/sound-matcher", { recursive: true });
  assert.deepEqual(files.filter((file) => /\.(wav|mp3|mp4|zip)$/iu.test(file)), []);
});
