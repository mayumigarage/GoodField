import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  cardText,
  renderCustomCardArt
} from "../packages/client/src/card-view.ts";
import {
  checkCustomCardForm,
  customCardForm,
  renderCustomCardForm,
  renderCustomCardPreview
} from "../packages/client/src/custom-card-editor.ts";
import {
  centeredCrop,
  clampCrop,
  cropSide,
  firstValidJpeg,
  imageSourceInfo,
  MAX_CROP_ZOOM,
  MAX_IMAGE_SOURCE_BYTES,
  openImageSource
} from "../packages/client/src/custom-image-picker.ts";
import {
  addCustomImageSource,
  customImageDataUrl,
  customImageElementId,
  findCustomImage,
  knownCustomImage,
  putCustomImage,
  removeCustomImage
} from "../packages/client/src/custom-image-registry.ts";
import {
  cleanUpCustomImages,
  loadStoredCustomImage,
  storeCustomImage,
  UNUSED_IMAGE_KEEP_MS,
  unusedImageAction
} from "../packages/client/src/custom-image-store.ts";
import {
  deckFromDraft,
  duplicateCustomCard,
  editDeckDraft,
  isDraftChanged,
  putCustomCard
} from "../packages/client/src/deck-editor.ts";
import { DECK_ISSUE_TEXT } from "../packages/client/src/deck-view.ts";
import { GameCommandApi } from "../packages/server/src/command-api.ts";
import { OnlineRoomService } from "../packages/server/src/online-room.ts";
import { OnlineSessionStore } from "../packages/server/src/online-session.ts";
import { RealtimeMatchHub } from "../packages/server/src/realtime.ts";
import { RuntimeMatchService } from "../packages/server/src/runtime-match.ts";
import { versionedCustomCards } from "../packages/shared/src/custom-card.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import {
  CUSTOM_IMAGE_SIDE,
  customImageId,
  customImageProblem,
  isCustomImageId,
  MAX_CUSTOM_IMAGE_BYTES,
  MAX_CUSTOM_IMAGES,
  MAX_CUSTOM_IMAGES_TOTAL_BYTES,
  withoutJpegMetadata
} from "../packages/shared/src/custom-image.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";
import { createRng, nextUint32 } from "../packages/shared/src/rng.ts";

const ascii = (text: string): number[] =>
  [...text].map((character) => character.charCodeAt(0));
const segment = (marker: number, body: readonly number[]): number[] => {
  const length = body.length + 2;
  return [0xff, marker, length >> 8, length & 255, ...body];
};
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const JFIF = segment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const DQT = segment(0xdb, [0, ...Array<number>(64).fill(1)]);
const DHT = segment(0xc4, [0, 1, ...Array<number>(15).fill(0), 7]);
const frame = (
  width = CUSTOM_IMAGE_SIDE,
  height = CUSTOM_IMAGE_SIDE,
  marker = 0xc0,
  precision = 8
): number[] =>
  segment(marker, [
    precision, height >> 8, height & 255, width >> 8, width & 255,
    3, 1, 0x22, 0, 2, 0x11, 0, 3, 0x11, 0
  ]);
const SCAN = [
  ...segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]),
  1, 2, 0xff, 0, 3, 0xff, 0xd0, 4
];
const jpeg = (...parts: readonly (readonly number[])[]): Uint8Array =>
  Uint8Array.from(parts.flat());
/** Every part a browser writes; the seed makes different valid images. */
const validJpeg = (seed = 0): Uint8Array =>
  jpeg(SOI, JFIF, DQT, frame(), DHT, SCAN, [seed], EOI);

const SHIELD: CustomCard = {
  cardDefinitionId: "custom-shield",
  name: "絵の盾",
  category: "ARMOR",
  element: "FIRE",
  price: 3,
  defense: 4
};
const PICTURED: CustomCard = {
  ...SHIELD,
  effects: [],
  imageId: customImageId(validJpeg())
};

function deckOf(...customCards: CustomCard[]): DeckPreset {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t090",
    name: "絵のデッキ",
    ...versionedCustomCards(customCards)
  });
  if (!checked.ok) assert.fail(checked.errors.join("; "));
  return checked.preset;
}

test("T-090 image IDs are the SHA-256 of the bytes", () => {
  for (const size of [0, 1, 3, 55, 56, 63, 64, 65, 119, 120, 1000, 40960]) {
    const bytes = Uint8Array.from({ length: size }, (_, at) => at * 7 & 255);
    assert.equal(
      customImageId(bytes),
      createHash("sha256").update(bytes).digest("hex"),
      `${size}`
    );
  }
  assert.ok(isCustomImageId(customImageId(validJpeg())));
  assert.equal(MAX_CUSTOM_IMAGES_TOTAL_BYTES, 800 * 1024);
  assert.equal(MAX_CUSTOM_IMAGES * MAX_CUSTOM_IMAGE_BYTES, 800 * 1024);
});

test("T-090 only one plain 240x240 JPEG is an image", () => {
  const accepted: Uint8Array[] = [
    validJpeg(),
    jpeg(SOI, DQT, frame(), DHT, SCAN, EOI),
    // Progressive, with several scans and a restart interval.
    jpeg(
      SOI, JFIF, DQT, frame(240, 240, 0xc2), segment(0xdd, [0, 4]),
      DHT, SCAN, DHT, SCAN, EOI
    )
  ];
  for (const bytes of accepted) assert.equal(customImageProblem(bytes), null);

  const around = (...parts: number[][]): Uint8Array =>
    jpeg(SOI, JFIF, ...parts, DQT, frame(), DHT, SCAN, EOI);
  const thumbnail = segment(0xe0, [
    ...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 1, 1, 9, 9, 9
  ]);
  const refused: [string, Uint8Array, string][] = [
    ["empty", jpeg(), "NOT_JPEG"],
    ["PNG", Uint8Array.from([0x89, ...ascii("PNG\r\n\x1a\n")]), "NOT_JPEG"],
    ["HTML", Uint8Array.from(ascii("<svg onload=alert(1)>")), "NOT_JPEG"],
    ["only SOI", jpeg(SOI), "STRUCTURE"],
    ["nothing inside", jpeg(SOI, EOI), "STRUCTURE"],
    ["no scan", jpeg(SOI, JFIF, DQT, frame(), DHT, EOI), "STRUCTURE"],
    ["no frame", jpeg(SOI, JFIF, DQT, DHT, SCAN, EOI), "STRUCTURE"],
    ["no EOI", validJpeg().subarray(0, -2), "STRUCTURE"],
    ["two frames", around(frame()), "STRUCTURE"],
    ["two images", jpeg([...validJpeg()], [...validJpeg()]), "TRAILING_DATA"],
    ["trailing byte", jpeg([...validJpeg()], [0]), "TRAILING_DATA"],
    ["Exif", around(segment(0xe1, ascii("Exif\0\0GPS"))), "METADATA"],
    ["ICC", around(segment(0xe2, ascii("ICC_PROFILE\0"))), "METADATA"],
    ["Adobe", around(segment(0xee, ascii("Adobe"))), "METADATA"],
    ["comment", around(segment(0xfe, ascii("hello"))), "METADATA"],
    ["second JFIF", around(JFIF), "METADATA"],
    ["thumbnail", jpeg(
      SOI, thumbnail, DQT, frame(), DHT, SCAN, EOI
    ), "METADATA"],
    ["comment after the scan", jpeg(
      SOI, DQT, frame(), DHT, SCAN, segment(0xfe, [1]), EOI
    ), "METADATA"],
    ["length 0", around([0xff, 0xdb, 0, 0]), "STRUCTURE"],
    ["length 1", around([0xff, 0xdb, 0, 1]), "STRUCTURE"],
    ["length past the end", around([0xff, 0xdb, 0xff, 0xff]), "STRUCTURE"],
    ["short table", around(segment(0xdb, [0, 1])), "STRUCTURE"],
    ["empty table", around(segment(0xdb, [])), "STRUCTURE"],
    ["short Huffman table", around(segment(0xc4, [0, 255])), "STRUCTURE"],
    ["arithmetic coding", around(segment(0xcc, [0, 0])), "STRUCTURE"],
    ["bytes between segments", around([0, 0]), "STRUCTURE"],
    ["empty scan", jpeg(
      SOI, DQT, frame(), DHT, segment(0xda, [1, 1, 0, 0, 63, 0]), EOI
    ), "STRUCTURE"],
    ["scan of an unknown component", jpeg(
      SOI, DQT, frame(), DHT, segment(0xda, [1, 9, 0, 0, 63, 0]), [1], EOI
    ), "STRUCTURE"],
    ["too many scans", jpeg(
      SOI, DQT, frame(), DHT, ...Array<number[]>(65).fill(SCAN), EOI
    ), "STRUCTURE"],
    ["too large", jpeg(
      SOI, DQT, frame(), DHT, SCAN, Array<number>(40 * 1024).fill(1), EOI
    ), "SIZE"]
  ];
  for (const marker of [0xc1, 0xc3, 0xc5, 0xc9, 0xcf]) {
    refused.push([
      `frame ${marker}`,
      jpeg(SOI, DQT, frame(240, 240, marker), DHT, SCAN, EOI),
      "STRUCTURE"
    ]);
  }
  for (const [width, height] of [
    [239, 240], [240, 241], [0, 0], [65535, 65535], [240, 0]
  ] as const) {
    refused.push([
      `${width}x${height}`,
      jpeg(SOI, DQT, frame(width, height), DHT, SCAN, EOI),
      "DIMENSIONS"
    ]);
  }
  refused.push([
    "12 bits",
    jpeg(SOI, DQT, frame(240, 240, 0xc0, 12), DHT, SCAN, EOI),
    "STRUCTURE"
  ]);
  for (const [label, bytes, problem] of refused) {
    assert.equal(customImageProblem(bytes), problem, label);
  }
});

test("T-090 hostile bytes never throw and never loop", () => {
  let state = createRng("t090-hostile");
  const nextInt = (limit: number): number => {
    const next = nextUint32(state);
    state = next.state;
    return next.value % limit;
  };
  const valid = validJpeg();
  for (let length = 0; length < valid.length; length += 1) {
    assert.notEqual(customImageProblem(valid.subarray(0, length)), null);
    withoutJpegMetadata(valid.subarray(0, length));
    imageSourceInfo(valid.subarray(0, length));
  }
  const starts = [
    [], SOI, [...SOI, ...JFIF], [0x89, ...ascii("PNG\r\n\x1a\n\0\0\0\rIHDR")],
    ...["VP8 ", "VP8L", "VP8X"].map((chunk) => ascii(`RIFF\0\0\0\0WEBP${chunk}`))
  ];
  for (let round = 0; round < 4000; round += 1) {
    const bytes = round % 2 === 0
      ? Uint8Array.from([
          ...starts[round / 2 % starts.length]!,
          ...Array.from({ length: nextInt(80) }, () =>
            nextInt(3) === 0 ? 0xff : nextInt(256)
          )
        ])
      : Uint8Array.from(valid);
    if (round % 2 === 1) {
      for (let change = 0; change < 3; change += 1) {
        bytes[nextInt(bytes.length)] = nextInt(256);
      }
    }
    customImageProblem(bytes);
    imageSourceInfo(bytes);
    const stripped = withoutJpegMetadata(bytes);
    assert.ok(stripped.length <= bytes.length);
    if (customImageProblem(bytes) === null) assert.deepEqual(stripped, bytes);
  }
  // The longest input that only scans.
  const filler = new Uint8Array(MAX_CUSTOM_IMAGE_BYTES).fill(0xff);
  filler.set(SOI);
  assert.equal(customImageProblem(filler), "STRUCTURE");
});

test("T-090 metadata that the browser adds is taken out", () => {
  const thumbnail = segment(0xe0, [
    ...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 1, 1, 9, 9, 9
  ]);
  const plain = jpeg(SOI, JFIF, DQT, frame(), DHT, SCAN, DHT, SCAN, EOI);
  const decorated = jpeg(
    SOI, JFIF, segment(0xe1, ascii("Exif\0\0secret")), DQT,
    segment(0xe2, [1]), frame(), DHT, SCAN, segment(0xfe, ascii("secret")),
    DHT, SCAN, EOI
  );
  assert.deepEqual(withoutJpegMetadata(decorated), plain);
  assert.deepEqual(withoutJpegMetadata(plain), plain);
  assert.equal(
    customImageProblem(withoutJpegMetadata(
      jpeg(SOI, thumbnail, DQT, frame(), DHT, SCAN, EOI)
    )),
    null
  );
  // Data after the end is not metadata, and is still refused afterwards.
  assert.equal(
    customImageProblem(withoutJpegMetadata(jpeg([...decorated], [1]))),
    "TRAILING_DATA"
  );
});

test("T-090 the quality goes down until the image is small enough", () => {
  const tried: number[] = [];
  const bytes = firstValidJpeg((quality) => {
    tried.push(quality);
    return quality > 0.65
      ? new Uint8Array(MAX_CUSTOM_IMAGE_BYTES + 1)
      : validJpeg();
  });
  assert.deepEqual(bytes, validJpeg());
  assert.deepEqual(tried, [0.9, 0.8, 0.7, 0.6]);
  assert.equal(
    // A browser that ignores the wanted type returns a PNG.
    firstValidJpeg(() => Uint8Array.from([0x89, 0x50])),
    null
  );
});

test("T-090 picture files are recognized by their bytes", async () => {
  const png = Uint8Array.from([
    0x89, ...ascii("PNG\r\n\x1a\n"), 0, 0, 0, 13, ...ascii("IHDR"),
    0, 0, 1, 0, 0, 0, 0, 5
  ]);
  const webp = (chunk: string, rest: number[]): Uint8Array =>
    Uint8Array.from([
      ...ascii(`RIFF\0\0\0\0WEBP${chunk}`), 0, 0, 0, 0,
      ...rest, ...Array<number>(10 - rest.length).fill(0)
    ]);
  assert.deepEqual(imageSourceInfo(png), {
    type: "image/png", width: 256, height: 5
  });
  assert.deepEqual(imageSourceInfo(jpeg(
    SOI, segment(0xe1, ascii("Exif")), DQT, frame(4000, 3000, 0xc2)
  )), { type: "image/jpeg", width: 4000, height: 3000 });
  assert.deepEqual(
    imageSourceInfo(webp("VP8X", [0, 0, 0, 0, 0xff, 1, 0, 9, 0, 0])),
    { type: "image/webp", width: 512, height: 10 }
  );
  assert.deepEqual(
    imageSourceInfo(webp("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 100, 0, 50, 0])),
    { type: "image/webp", width: 100, height: 50 }
  );
  assert.deepEqual(
    // 14 bits of width - 1, then 14 bits of height - 1.
    imageSourceInfo(webp("VP8L", [0x2f, 99, 0x40, 12, 0])),
    { type: "image/webp", width: 100, height: 50 }
  );

  const huge = Uint8Array.from(png);
  huge.set([0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff], 16);
  const refused: [string, Blob, RegExp][] = [
    ["SVG", new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], {
      type: "image/png"
    }), /PNG、JPEG、WebP/u],
    ["GIF", new Blob(["GIF89a........"]), /PNG、JPEG、WebP/u],
    ["MP4", new Blob(["\0\0\0\x18ftypmp42"], { type: "image/jpeg" }),
      /PNG、JPEG、WebP/u],
    ["empty", new Blob([]), /PNG、JPEG、WebP/u],
    ["pixels", new Blob([huge]), /縦と横/u],
    ["bytes", new Blob([new Uint8Array(MAX_IMAGE_SOURCE_BYTES + 1)]), /10MB/u],
    // Nothing here can decode it, like a browser with a damaged file.
    ["broken", new Blob([png]), /読み込めませんでした/u]
  ];
  for (const [label, file, message] of refused) {
    await assert.rejects(openImageSource(file), { message }, label);
  }
});

test("T-090 the crop is always a square inside the picture", () => {
  const size = { width: 300, height: 200 };
  assert.deepEqual(centeredCrop(size), { centerX: 150, centerY: 100, zoom: 1 });
  assert.equal(cropSide(size, 2), 100);
  assert.deepEqual(
    clampCrop(size, { centerX: -50, centerY: 999, zoom: 1 }),
    { centerX: 100, centerY: 100, zoom: 1 }
  );
  assert.deepEqual(
    clampCrop(size, { centerX: 999, centerY: 0, zoom: 99 }),
    { centerX: 275, centerY: 25, zoom: MAX_CROP_ZOOM }
  );
  assert.equal(clampCrop(size, { centerX: 0, centerY: 0, zoom: 0 }).zoom, 1);
});

test("T-090 an image makes a version 3 deck, and only then", () => {
  assert.deepEqual(versionedCustomCards([SHIELD]), {
    schemaVersion: 2,
    customCards: [SHIELD]
  });
  assert.equal(
    JSON.stringify(versionedCustomCards([{ ...PICTURED, imageId: null }])),
    JSON.stringify({ schemaVersion: 2, customCards: [SHIELD] })
  );
  const plain: CustomCard = {
    ...SHIELD, cardDefinitionId: "custom-zplain", name: "ただの盾"
  };
  const deck = deckOf(PICTURED, plain);
  assert.equal(deck.schemaVersion, 3);
  assert.deepEqual(deck.customCards, [
    PICTURED,
    { ...plain, effects: [], imageId: null }
  ]);
});

test("T-090 another image is another deck for the draft and the room", () => {
  const other = { ...PICTURED, imageId: customImageId(validJpeg(1)) };
  const draft = editDeckDraft(deckOf(PICTURED));
  assert.equal(isDraftChanged(putCustomCard(draft, PICTURED, 0), draft), false);
  assert.equal(isDraftChanged(putCustomCard(draft, other, 0), draft), true);
  assert.equal(
    isDraftChanged(putCustomCard(draft, { ...PICTURED, imageId: null }, 0), draft),
    true
  );
  const copied = duplicateCustomCard(draft, "custom-shield", "custom-copy");
  assert.equal(copied.customCards[1]?.imageId, PICTURED.imageId);
  assert.equal(deckFromDraft(copied, "user-copy").schemaVersion, 3);

  const matchService = new RuntimeMatchService({
    commandApi: new GameCommandApi(),
    realtimeHub: new RealtimeMatchHub()
  });
  const rooms = new OnlineRoomService({
    matchService,
    sessions: new OnlineSessionStore({ secret: "s".repeat(32) }),
    secret: "r".repeat(32)
  });
  const keys = [PICTURED, other, { ...PICTURED, imageId: null }, PICTURED].map(
    (card) =>
      rooms.create({
        displayName: "ホスト",
        seatCount: 2,
        cpuCount: 1,
        deck: { kind: "CUSTOM", preset: deckOf(card) }
      }).room.deck.contentKey
  );
  assert.equal(new Set(keys).size, 3);
  assert.equal(keys[0], keys[3]);
});

test("T-090 the form keeps the image whatever else changes", () => {
  const form = customCardForm(PICTURED, 3);
  assert.equal(form.imageId, PICTURED.imageId);
  assert.deepEqual(checkCustomCardForm(form, []).result?.card, PICTURED);
  const goods = checkCustomCardForm({ ...form, kind: "GOODS" }, []);
  assert.equal(goods.preview?.imageId, PICTURED.imageId);
  assert.deepEqual(
    checkCustomCardForm({ ...form, imageId: null }, []).result?.card,
    SHIELD
  );
  const html = renderCustomCardForm(form, false);
  for (const part of [
    "data-custom-art-panel", "data-custom-image-choose",
    "data-custom-image-remove", "data-custom-crop-canvas",
    'accept="image/png,image/jpeg,image/webp"'
  ]) assert.ok(html.includes(part), part);
  assert.doesNotMatch(DECK_ISSUE_TEXT.CUSTOM_IMAGE_ID, /まだ/u);
});

test("T-090 the picture lies between the common art and the marks", () => {
  const id = PICTURED.imageId!;
  const art = renderCustomCardArt(PICTURED, "art");
  const reference = `<use href="#${customImageElementId(id)}"`;
  assert.ok(art.indexOf('data-custom-art="ARMOR-FIRE"') >= 0);
  assert.ok(art.indexOf("<path") < art.indexOf(reference));
  assert.ok(art.indexOf(reference) < art.indexOf(">自作<"));
  assert.ok(art.indexOf(reference) < art.indexOf(">火<"));
  assert.doesNotMatch(art, /blob:|data:|<img|https?:/u);
  assert.ok(renderCustomCardPreview(PICTURED).includes(reference));

  // Whatever is not an ID never reaches the markup.
  const common = renderCustomCardArt(SHIELD, "art");
  for (const imageId of [null, '"><script>', id.toUpperCase(), `${id}"`]) {
    assert.equal(renderCustomCardArt({ ...SHIELD, imageId }, "art"), common);
  }
  assert.equal(cardText("custom-shield", [PICTURED]).name, "絵の盾");
});

test("T-090 the registry takes only the bytes that belong to the ID", async () => {
  const bytes = validJpeg(20);
  const id = customImageId(bytes);
  assert.equal(await findCustomImage(id), null);
  assert.equal(putCustomImage(id, validJpeg(21)), false);
  const broken = jpeg([...bytes], [0]);
  assert.equal(putCustomImage(customImageId(broken), broken), false);
  assert.equal(knownCustomImage(id), null);

  // A source added later is asked for images that were missed before.
  let asked = 0;
  let answer: Uint8Array | Error = new Error("offline");
  const load = async (wanted: string): Promise<Uint8Array | null> => {
    assert.equal(wanted, id);
    asked += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  let removeSource = addCustomImageSource(load);
  assert.equal(await findCustomImage(id), null);
  assert.equal(await findCustomImage(id), null);
  assert.equal(asked, 1);
  removeSource();
  answer = validJpeg(21);
  removeSource = addCustomImageSource(load);
  assert.equal(await findCustomImage(id), null);
  removeSource();
  answer = bytes;
  removeSource = addCustomImageSource(load);
  assert.deepEqual(await Promise.all([
    findCustomImage(id), findCustomImage(id)
  ]), [bytes, bytes]);
  assert.equal(asked, 3);
  assert.equal(knownCustomImage(id), bytes);
  removeSource();
  removeCustomImage(id);
  assert.equal(knownCustomImage(id), null);
  assert.equal(
    customImageDataUrl(bytes),
    `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`
  );
});

test("T-090 a browser without storage only loses the picture", async () => {
  // Node has no IndexedDB, like a browser that blocks it.
  assert.equal(await loadStoredCustomImage("0".repeat(64)), null);
  await assert.rejects(storeCustomImage(validJpeg()));
  await cleanUpCustomImages("[]");
});

test("T-090 only images long out of use are deleted", () => {
  const now = 10 * UNUSED_IMAGE_KEEP_MS;
  assert.equal(unusedImageAction(null, true, now), "KEEP");
  assert.equal(unusedImageAction(null, false, now), "MARK_UNUSED");
  assert.equal(unusedImageAction(now - 1, false, now), "KEEP");
  assert.equal(unusedImageAction(now + 9, false, now), "KEEP");
  assert.equal(
    unusedImageAction(now - UNUSED_IMAGE_KEEP_MS, false, now),
    "DELETE"
  );
  assert.equal(
    unusedImageAction(now - 2 * UNUSED_IMAGE_KEEP_MS, true, now),
    "MARK_USED"
  );
});

test("T-090 the page never needs a looser content policy", () => {
  for (const name of ["picker", "editor", "registry", "store"]) {
    const source = readFileSync(
      new URL(
        `../packages/client/src/custom-image-${name}.ts`,
        import.meta.url
      ),
      "utf8"
    );
    assert.doesNotMatch(source, /createObjectURL|blob:/u, name);
  }
});
