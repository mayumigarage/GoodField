import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";

import {
  areSharedImagesHidden,
  customImageElementId,
  findCustomImage,
  forgetSharedImages,
  knownCustomImage,
  putCustomImage,
  removeCustomImage,
  setSharedImagesHidden
} from "../packages/client/src/custom-image-registry.ts";
import {
  createRoomImageTransport,
  MAX_IMAGE_ATTEMPTS,
  renderHideSharedImagesControl,
  startRoomImageSharing
} from "../packages/client/src/custom-image-sharing.ts";
import type {
  RoomImageSharing
} from "../packages/client/src/custom-image-sharing.ts";
import {
  deckImageIds,
  exportDeckText,
  importDeckText,
  MAX_DECK_FILE_SIZE,
  MAX_DECK_IMPORT_SIZE
} from "../packages/client/src/deck-store.ts";
import { renderLobbyDeck } from "../packages/client/src/online-lobby.ts";
import { versionedCustomCards } from "../packages/shared/src/custom-card.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import {
  customImageId,
  MAX_CUSTOM_IMAGE_BYTES
} from "../packages/shared/src/custom-image.ts";
import {
  customCardsOf,
  deckSelectionFor,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import type { OnlineRoomImages } from "../packages/shared/src/protocol.ts";

const segment = (marker: number, body: readonly number[]): number[] =>
  [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];

/** A valid picture; the seed and the size make different ones. */
function picture(seed: number, scanBytes = 4): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8,
    ...segment(0xdb, [0, ...Array<number>(64).fill(1)]),
    ...segment(0xc0, [
      8, 0, 240, 0, 240, 3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0
    ]),
    ...segment(0xc4, [0, 1, ...Array<number>(15).fill(0), 7]),
    ...segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
    ...Array<number>(scanBytes).fill(1), seed,
    0xff, 0xd9
  ]);
}

function deckWith(pictures: readonly Uint8Array[]): DeckPreset {
  const cards = pictures.map((bytes, index): CustomCard => ({
    cardDefinitionId: `custom-shield${index}`,
    name: `絵の盾${index}`,
    category: "ARMOR",
    element: "FIRE",
    price: 3,
    defense: 4,
    effects: [],
    imageId: customImageId(bytes)
  }));
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t095",
    name: "絵のデッキ",
    ...versionedCustomCards(cards)
  });
  if (!checked.ok) assert.fail(checked.errors.join("; "));
  return checked.preset;
}

/** Lets every promise that does not wait for a timer finish. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function room(
  context: TestContext,
  stored: Map<string, Uint8Array>,
  mayUpload = false
) {
  const state = {
    imageIds: [] as string[],
    listFails: false,
    loadFails: false,
    sendFails: false,
    lists: 0,
    loads: 0,
    sent: [] as string[],
    notices: [] as string[],
    timers: [] as { callback: () => void; delayMs: number }[]
  };
  const sharing: RoomImageSharing = startRoomImageSharing({
    roomId: "room_1",
    csrfToken: "csrf",
    transport: {
      async list(): Promise<OnlineRoomImages> {
        state.lists += 1;
        if (state.listFails) throw new Error("offline");
        return {
          imageIds: state.imageIds,
          missingImageIds: state.imageIds.filter((id) => !stored.has(id)),
          mayUpload
        };
      },
      async load(_roomId, id) {
        state.loads += 1;
        if (state.loadFails) throw new Error("offline");
        return stored.get(id) ?? null;
      },
      async send(_roomId, csrfToken, id, bytes) {
        assert.equal(csrfToken, "csrf");
        state.sent.push(id);
        if (state.sendFails) throw new Error("full");
        stored.set(id, bytes);
      }
    },
    onNotice: (message) => state.notices.push(message),
    setTimer(callback, delayMs) {
      const timer = { callback, delayMs };
      state.timers.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(timer) {
      state.timers = state.timers.filter((other) => other !== timer as unknown);
    }
  });
  context.after(() => sharing.dispose());
  const tick = async (): Promise<number> => {
    assert.equal(state.timers.length, 1);
    const { callback, delayMs } = state.timers.pop()!;
    callback();
    await settle();
    return delayMs;
  };
  return { state, sharing, tick };
}

test("T-095 the host sends what the server lacks, also later again", async (context) => {
  const [first, second] = [picture(1), picture(2)];
  const ids = [first, second].map(customImageId);
  for (const bytes of [first, second]) {
    putCustomImage(customImageId(bytes), bytes);
  }
  context.after(() => ids.forEach(removeCustomImage));
  const stored = new Map<string, Uint8Array>();
  const { state, sharing, tick } = room(context, stored, true);
  state.imageIds = ids;
  sharing.follow("deck1", "p1");
  // The lobby is rendered again and again.
  sharing.follow("deck1", "p1");
  await settle();
  assert.equal(state.lists, 1);
  assert.deepEqual(state.sent, ids);
  assert.deepEqual([...stored.keys()], ids);

  // The server was restarted.
  stored.clear();
  await tick();
  assert.deepEqual(state.sent, [...ids, ...ids]);
  assert.equal(state.loads, 0);
  assert.deepEqual(state.notices, []);
  // They were the player's own, so leaving does not forget them.
  sharing.dispose();
  assert.equal(state.timers.length, 0);
  assert.equal(knownCustomImage(ids[0]!), first);
});

test("T-095 failed uploads end after some attempts with one notice", async (context) => {
  const bytes = picture(3);
  const id = customImageId(bytes);
  putCustomImage(id, bytes);
  context.after(() => removeCustomImage(id));
  const { state, sharing, tick } = room(context, new Map(), true);
  state.imageIds = [id];
  state.sendFails = true;
  sharing.follow("deck1", "p1");
  await settle();
  for (let time = 0; time < 9; time += 1) await tick();
  assert.equal(state.sent.length, MAX_IMAGE_ATTEMPTS);
  assert.equal(state.notices.length, 1);
  assert.match(state.notices[0]!, /共通の絵/u);

  // A picture that this browser does not have cannot be sent at all.
  state.imageIds = [customImageId(picture(4))];
  sharing.follow("deck2", "p1");
  await settle();
  assert.equal(state.sent.length, MAX_IMAGE_ATTEMPTS);
  assert.equal(state.notices.length, 2);
});

test("T-095 others fetch pictures that arrive late and forget them after the room", async (context) => {
  const bytes = picture(5);
  const id = customImageId(bytes);
  const stored = new Map<string, Uint8Array>();
  const { state, sharing, tick } = room(context, stored);
  state.imageIds = [id];
  // A card is drawn before anything is known.
  assert.equal(await findCustomImage(id), null);
  sharing.follow("deck1", "p1");
  await settle();
  assert.equal(state.loads, 0);
  assert.equal(await tick(), 1_000);
  stored.set(id, bytes);
  state.loadFails = true;
  assert.equal(await tick(), 2_000);
  assert.equal(state.loads, 1);
  state.loadFails = false;
  assert.equal(await tick(), 4_000);
  assert.equal(knownCustomImage(id), bytes);
  assert.equal(state.loads, 2);
  assert.equal(await tick(), 30_000);
  assert.equal(state.loads, 2);
  assert.deepEqual(state.sent, []);

  // Another deck without the picture.
  state.imageIds = [];
  sharing.follow("deck2", "p1");
  await settle();
  assert.equal(knownCustomImage(id), null);
  assert.equal(state.timers.length, 0);

  state.imageIds = [id];
  sharing.follow("deck3", "p1");
  await settle();
  assert.equal(knownCustomImage(id), bytes);
  sharing.dispose();
  assert.equal(knownCustomImage(id), null);
  assert.equal(await findCustomImage(id), null);
});

test("T-095 fetching is not repeated without an end", async (context) => {
  const id = customImageId(picture(6));
  // The server answers with something else than the named picture.
  const stored = new Map([[id, picture(7)]]);
  const { state, sharing, tick } = room(context, stored);
  state.imageIds = [id];
  sharing.follow("deck1", "p1");
  await settle();
  for (let time = 0; time < 9; time += 1) await tick();
  assert.equal(state.loads, MAX_IMAGE_ATTEMPTS);
  assert.equal(knownCustomImage(id), null);

  state.listFails = true;
  while (state.timers.length > 0) await tick();
  assert.ok(state.lists < 25);
  // A new connection starts again.
  state.listFails = false;
  sharing.refresh();
  await settle();
  assert.equal(state.loads, MAX_IMAGE_ATTEMPTS + 1);
});

test("T-095 leaving during a download drops the picture", async () => {
  const bytes = picture(8);
  const id = customImageId(bytes);
  let answer: (value: Uint8Array) => void = () => {};
  const sharing = startRoomImageSharing({
    roomId: "room_1",
    csrfToken: "csrf",
    transport: {
      list: async () => ({
        imageIds: [id], missingImageIds: [], mayUpload: false
      }),
      load: () => new Promise((resolve) => { answer = resolve; }),
      send: async () => {}
    }
  });
  sharing.refresh();
  await settle();
  sharing.dispose();
  answer(bytes);
  await settle();
  assert.equal(knownCustomImage(id), null);
});

test("T-095 hiding works at once and spares the player's own pictures", async (context) => {
  type FakeElement = { id: string; remove: () => void };
  const elements = new Map<string, FakeElement>();
  const create = () => {
    const element = {
      id: "",
      style: {},
      firstElementChild: null as unknown,
      setAttribute() {},
      append(child: FakeElement) {
        element.firstElementChild ??= child;
        if (child.id) elements.set(child.id, child);
      },
      remove() { elements.delete(element.id); }
    };
    return element;
  };
  Object.assign(globalThis, {
    document: {
      body: create(),
      createElementNS: create,
      getElementById: (id: string) => elements.get(id) ?? null
    }
  });
  const [own, shared] = [picture(9), picture(10)];
  const [ownId, sharedId] = [customImageId(own), customImageId(shared)];
  context.after(() => {
    setSharedImagesHidden(false);
    removeCustomImage(ownId);
    Reflect.deleteProperty(globalThis, "document");
  });
  const isShown = (id: string): boolean =>
    elements.has(customImageElementId(id));
  putCustomImage(ownId, own);
  const { state, sharing } = room(
    context,
    new Map([[ownId, own], [sharedId, shared]])
  );
  state.imageIds = [ownId, sharedId];

  setSharedImagesHidden(true);
  assert.match(renderHideSharedImagesControl(), / checked/u);
  sharing.follow("deck1", "p1");
  await settle();
  assert.equal(state.loads, 0);
  assert.deepEqual([ownId, sharedId].map(isShown), [true, false]);

  setSharedImagesHidden(false);
  assert.equal(areSharedImagesHidden(), false);
  assert.doesNotMatch(renderHideSharedImagesControl(), / checked/u);
  sharing.refresh();
  await settle();
  assert.equal(state.loads, 1);
  assert.deepEqual([ownId, sharedId].map(isShown), [true, true]);

  setSharedImagesHidden(true);
  assert.deepEqual([ownId, sharedId].map(isShown), [true, false]);
  setSharedImagesHidden(false);
  assert.deepEqual([ownId, sharedId].map(isShown), [true, true]);

  // Once imported it is the player's own and stays.
  setSharedImagesHidden(true);
  putCustomImage(sharedId, shared);
  assert.equal(isShown(sharedId), true);
  forgetSharedImages();
  assert.equal(isShown(sharedId), true);
  removeCustomImage(sharedId);
});

test("T-095 requests carry no secret in the address", async () => {
  const requests: [string, RequestInit | undefined][] = [];
  let status = 200;
  const transport = createRoomImageTransport(async (input, init) => {
    requests.push([String(input), init]);
    return new Response(Uint8Array.from([1, 2]), { status });
  });
  assert.deepEqual(
    await transport.load("room/1", "ab"),
    Uint8Array.from([1, 2])
  );
  await transport.send("room/1", "secret", "ab", Uint8Array.from([3]));
  assert.deepEqual(
    requests.map(([url]) => url),
    Array(2).fill("/api/rooms/room%2F1/images/ab")
  );
  assert.equal(requests[1]![1]?.method, "PUT");
  assert.equal(
    new Headers(requests[1]![1]?.headers).get("x-goodfield-csrf"),
    "secret"
  );
  status = 404;
  assert.equal(await transport.load("r", "ab"), null);
  status = 500;
  await assert.rejects(transport.load("r", "ab"));
  await assert.rejects(transport.send("r", "s", "ab", Uint8Array.from([3])));
});

test("T-095 the lobby offers hiding only for decks with pictures", () => {
  const deck = deckWith([picture(1)]);
  const plain = STANDARD_DECK_PRESET;
  const render = (shown: DeckPreset): string => {
    const { presetId, name, description, cards } = shown;
    const customCards = customCardsOf(shown);
    const summary = { presetId, name, description, contentKey: "k" };
    return renderLobbyDeck(summary, {
      editable: false,
      contentsOpen: true,
      contents: {
        ...summary, cards: [
          ...cards.slice(0, 3),
          ...customCards.map(({ cardDefinitionId }) =>
            ({ cardDefinitionId, weight: 1 }))
        ],
        customCards: [...customCards]
      }
    });
  };
  assert.match(render(deck), /data-hide-shared-images/u);
  assert.ok(render(deck).includes(
    `<use href="#${customImageElementId(deckImageIds(deck)[0]!)}"`
  ));
  assert.doesNotMatch(render(plain), /data-hide-shared-images/u);
});

test("T-095 a deck file brings its pictures", () => {
  const pictures = [picture(1), picture(2)];
  const deck = deckWith(pictures);
  const images = new Map(pictures.map((bytes) =>
    [customImageId(bytes), bytes] as const
  ));
  const text = exportDeckText(deck, images);
  assert.match(text, /^\{\n {2}"format": "goodfield-deck",\n {2}"version": 1,/u);
  for (const input of [text, `\ufeff${text}`]) {
    assert.deepEqual(importDeckText(input, "user-new"), {
      ok: true,
      deck: { ...deck, presetId: "user-new" },
      images
    });
  }
  // Without pictures the file is the same as before, and so is its import.
  assert.deepEqual(JSON.parse(exportDeckText(deck)), deck);
  assert.deepEqual(importDeckText(exportDeckText(deck), "user-new"), {
    ok: true,
    deck: { ...deck, presetId: "user-new" }
  });
  // A deck request never has them.
  assert.equal(
    JSON.stringify(deckSelectionFor(deck)).includes("images"),
    false
  );
});

test("T-095 bad pictures are left out and the deck still comes", () => {
  const good = picture(1);
  const deck = deckWith([good, picture(2)]);
  const [goodId, badId] = deckImageIds(deck) as [string, string];
  const base64 = (bytes: Uint8Array): string =>
    Buffer.from(bytes).toString("base64");
  const read = (images: unknown): ReadonlyMap<string, Uint8Array> => {
    const result = importDeckText(JSON.stringify({
      format: "goodfield-deck", version: 1, deck, images
    }), "user-new");
    if (!result.ok) assert.fail(result.errors.join());
    assert.equal(result.deck.cards.length, deck.cards.length);
    return result.images!;
  };
  for (const bad of [
    undefined, null, 1, "", "%%%%", "AAAAA", {}, [],
    base64(good),
    `data:image/jpeg;base64,${base64(picture(2))}`,
    base64(Buffer.from("<svg onload=alert(1)>")),
    base64(new Uint8Array(MAX_CUSTOM_IMAGE_BYTES + 3)),
    "A".repeat(200_000)
  ]) {
    assert.deepEqual(
      [...read({ [goodId]: base64(good), [badId]: bad }).keys()],
      [goodId]
    );
  }
  for (const images of [undefined, null, [], "x"]) {
    assert.equal(read(images).size, 0);
  }
  // A valid picture that no card has.
  assert.equal(read({
    [customImageId(picture(3))]: base64(picture(3))
  }).size, 0);

  for (const change of [
    { format: "other" }, { version: 2 }, { deck: null }, { deck: {} }
  ]) {
    const result = importDeckText(JSON.stringify({
      format: "goodfield-deck", version: 1, deck, images: {}, ...change
    }), "user-new");
    assert.equal(result.ok, false);
  }
});

test("T-095 the largest file still imports and a larger one does not", () => {
  const size = MAX_CUSTOM_IMAGE_BYTES - picture(0, 0).length;
  const pictures = Array.from({ length: 20 }, (_, index) =>
    picture(index, size)
  );
  const images = new Map(pictures.map((bytes) =>
    [customImageId(bytes), bytes] as const
  ));
  const text = exportDeckText(deckWith(pictures), images)
    .replaceAll("\n", "\r\n");
  assert.ok(text.length > 1024 * 1024 && text.length < MAX_DECK_FILE_SIZE);
  const imported = importDeckText(text, "user-new");
  assert.ok(imported.ok && imported.images?.size === 20);
  assert.ok(MAX_DECK_FILE_SIZE < 1.3 * 1024 * 1024);
  for (const input of [
    text.padEnd(MAX_DECK_FILE_SIZE + 1),
    exportDeckText(STANDARD_DECK_PRESET).padEnd(MAX_DECK_IMPORT_SIZE + 1)
  ]) {
    const refused = importDeckText(input, "user-new");
    assert.match(refused.ok ? "" : refused.errors.join(), /大きすぎ/u);
  }
});
