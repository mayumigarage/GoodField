import {
  CUSTOM_IMAGE_SIDE,
  customImageProblem,
  withoutJpegMetadata
} from "../../shared/src/custom-image.ts";

/** Turns a picture file into the small square JPEG of a card. */

export const MAX_IMAGE_SOURCE_BYTES = 10 * 1024 * 1024;
/** Decoding needs four bytes per pixel, which a small file can hide. */
export const MAX_IMAGE_SOURCE_PIXELS = 64_000_000;
export const MAX_CROP_ZOOM = 4;

export type ImageSourceInfo = {
  type: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
};

function jpegSize(data: DataView): [number, number] | null {
  let at = 2;
  while (at + 9 <= data.byteLength) {
    if (data.getUint8(at) !== 0xff) return null;
    const marker = data.getUint8(at + 1);
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Frames are 0xC0 to 0xCF, among them three other kinds of segments.
    if (
      marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      return [data.getUint16(at + 7), data.getUint16(at + 5)];
    }
    at += 2 + data.getUint16(at + 2);
  }
  return null;
}

function webpSize(data: DataView, chunk: string): [number, number] | null {
  if (data.byteLength < 30) return null;
  const uint24 = (at: number): number =>
    data.getUint16(at, true) + data.getUint8(at + 2) * 0x10000;
  if (chunk === "VP8X") return [uint24(24) + 1, uint24(27) + 1];
  if (chunk === "VP8L") {
    const bits = data.getUint32(21, true);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return chunk === "VP8 "
    ? [data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff]
    : null;
}

/** What the bytes are, whatever the name and the type of the file say. */
export function imageSourceInfo(bytes: Uint8Array): ImageSourceInfo | null {
  const text = (start: number, end: number): string =>
    String.fromCharCode(...bytes.subarray(start, end));
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let type: ImageSourceInfo["type"];
  let size: [number, number] | null = null;
  if (text(0, 8) === "\x89PNG\r\n\x1a\n" && text(12, 16) === "IHDR") {
    type = "image/png";
    if (bytes.length >= 24) size = [data.getUint32(16), data.getUint32(20)];
  } else if (text(0, 3) === "\xff\xd8\xff") {
    type = "image/jpeg";
    size = jpegSize(data);
  } else if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") {
    type = "image/webp";
    size = webpSize(data, text(12, 16));
  } else {
    return null;
  }
  return size && size[0] > 0 && size[1] > 0
    ? { type, width: size[0], height: size[1] }
    : null;
}

/** Which square of the picture is used. */
export type CropView = {
  centerX: number;
  centerY: number;
  /** 1 for the largest square that fits. */
  zoom: number;
};

type Size = { width: number; height: number };

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

export function cropSide({ width, height }: Size, zoom: number): number {
  return Math.min(width, height) / zoom;
}

/** The view with its square inside the picture. */
export function clampCrop(size: Size, view: CropView): CropView {
  const zoom = clamp(view.zoom, 1, MAX_CROP_ZOOM);
  const half = cropSide(size, zoom) / 2;
  return {
    centerX: clamp(view.centerX, half, size.width - half),
    centerY: clamp(view.centerY, half, size.height - half),
    zoom
  };
}

export function centeredCrop({ width, height }: Size): CropView {
  return { centerX: width / 2, centerY: height / 2, zoom: 1 };
}

export class ImagePickError extends Error {}

const UNREADABLE = "この画像は読み込めませんでした。別の画像を選んでください。";

/** Decodes the file. Throws an ImagePickError with a text for the player. */
export async function openImageSource(file: Blob): Promise<HTMLCanvasElement> {
  if (file.size > MAX_IMAGE_SOURCE_BYTES) {
    throw new ImagePickError("画像が大きすぎます。10MBまでの画像を選んでください。");
  }
  let bitmap: ImageBitmap | null = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = imageSourceInfo(bytes);
    if (!info) {
      throw new ImagePickError(
        "使えるのはPNG、JPEG、WebPの画像だけです。別の画像を選んでください。"
      );
    }
    if (info.width * info.height > MAX_IMAGE_SOURCE_PIXELS) {
      throw new ImagePickError(
        "画像の縦と横が大きすぎます。小さくした画像を選んでください。"
      );
    }
    bitmap = await createImageBitmap(new Blob([bytes], { type: info.type }));
    // Enough for a sharp picture at the largest zoom, and light to move.
    const scale = Math.min(
      1,
      (CUSTOM_IMAGE_SIDE * MAX_CROP_ZOOM) /
        Math.min(bitmap.width, bitmap.height),
      4096 / Math.max(bitmap.width, bitmap.height)
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new ImagePickError(UNREADABLE);
    context.imageSmoothingQuality = "high";
    // JPEG has no transparency, and would turn it black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch (error) {
    throw error instanceof ImagePickError
      ? error
      : new ImagePickError(UNREADABLE);
  } finally {
    bitmap?.close();
  }
}

/** Draws the chosen square over a whole canvas of 240x240. */
export function drawCrop(
  canvas: HTMLCanvasElement,
  source: HTMLCanvasElement,
  view: CropView
): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const side = cropSide(source, view.zoom);
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, CUSTOM_IMAGE_SIDE, CUSTOM_IMAGE_SIDE);
  context.drawImage(
    source,
    view.centerX - side / 2,
    view.centerY - side / 2,
    side,
    side,
    0,
    0,
    CUSTOM_IMAGE_SIDE,
    CUSTOM_IMAGE_SIDE
  );
}

const QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1] as const;

/** The first encoding, from the best quality on, that is a valid image. */
export function firstValidJpeg(
  encode: (quality: number) => Uint8Array
): Uint8Array | null {
  for (const quality of QUALITIES) {
    const bytes = withoutJpegMetadata(encode(quality));
    if (customImageProblem(bytes) === null) return bytes;
  }
  return null;
}

/** The JPEG of the chosen square. Throws an ImagePickError. */
export function encodeCrop(
  source: HTMLCanvasElement,
  view: CropView
): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = CUSTOM_IMAGE_SIDE;
  canvas.height = CUSTOM_IMAGE_SIDE;
  drawCrop(canvas, source, view);
  // toBlob waits for an idle moment, up to a second for every quality.
  const bytes = firstValidJpeg((quality) => {
    const [, content = ""] = canvas.toDataURL("image/jpeg", quality).split(",");
    return Uint8Array.from(atob(content), (byte) => byte.charCodeAt(0));
  });
  if (!bytes) {
    throw new ImagePickError(
      "このブラウザでは画像を変換できませんでした。カードの絵は変わっていません。"
    );
  }
  return bytes;
}
