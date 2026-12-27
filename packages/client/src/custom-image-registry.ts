import {
  customImageId,
  customImageProblem
} from "../../shared/src/custom-image.ts";
import { loadStoredCustomImage } from "./custom-image-store.ts";

/**
 * The card pictures known to this page, whoever they came from.
 *
 * Each one is a single <image> in a hidden <svg> of the document, and cards
 * point to it with <use>. The markup of a card therefore stays short and is
 * the same before and after its picture is known: a picture that arrives late
 * appears by itself over the common art, wherever the card is shown.
 */

/** Finds an image by its ID, for example in a storage or on the server. */
export type CustomImageSource = (id: string) => Promise<Uint8Array | null>;

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const SPRITE_ID = "gf-custom-images";

const images = new Map<string, Uint8Array>();
const lookups = new Map<string, Promise<Uint8Array | null>>();
const sources: CustomImageSource[] = [loadStoredCustomImage];

/** The ID of the element that cards refer to. */
export function customImageElementId(id: string): string {
  return `gf-custom-image-${id}`;
}

export function customImageDataUrl(bytes: Uint8Array): string {
  const characters = Array.from(bytes, (byte) => String.fromCharCode(byte));
  return `data:image/jpeg;base64,${btoa(characters.join(""))}`;
}

function showImage(id: string, bytes: Uint8Array): void {
  // There is no document in tests and on a server.
  const documentObject = globalThis.document as Document | undefined;
  if (!documentObject?.body) return;
  let sprite = documentObject.getElementById(SPRITE_ID);
  if (!sprite) {
    const created = documentObject.createElementNS(SVG_NAMESPACE, "svg");
    created.id = SPRITE_ID;
    created.setAttribute("width", "0");
    created.setAttribute("height", "0");
    created.setAttribute("aria-hidden", "true");
    created.style.position = "absolute";
    created.append(documentObject.createElementNS(SVG_NAMESPACE, "defs"));
    documentObject.body.append(created);
    sprite = created as unknown as HTMLElement;
  }
  const image = documentObject.createElementNS(SVG_NAMESPACE, "image");
  image.id = customImageElementId(id);
  image.setAttribute("width", "100");
  image.setAttribute("height", "100");
  image.setAttribute("href", customImageDataUrl(bytes));
  sprite.firstElementChild?.append(image);
}

/**
 * Makes an image known and shows it on all cards that have it. Returns false
 * for bytes that are not a valid image with exactly this ID.
 */
export function putCustomImage(id: string, bytes: Uint8Array): boolean {
  if (images.has(id)) return true;
  if (customImageProblem(bytes) !== null || customImageId(bytes) !== id) {
    return false;
  }
  images.set(id, bytes);
  lookups.delete(id);
  showImage(id, bytes);
  return true;
}

/** Forgets an image, so that its cards show the common art again. */
export function removeCustomImage(id: string): void {
  images.delete(id);
  lookups.delete(id);
  (globalThis.document as Document | undefined)
    ?.getElementById(customImageElementId(id))?.remove();
}

export function knownCustomImage(id: string): Uint8Array | null {
  return images.get(id) ?? null;
}

async function askSources(id: string): Promise<Uint8Array | null> {
  for (const source of sources) {
    try {
      const bytes = await source(id);
      if (bytes && putCustomImage(id, bytes)) return bytes;
    } catch {
      // The next source may have it; otherwise the common art stays.
    }
  }
  return images.get(id) ?? null;
}

/**
 * Looks for an image that is not known yet. Rendering calls this again and
 * again, so each ID is looked for only once, also when nothing was found.
 */
export function findCustomImage(id: string): Promise<Uint8Array | null> {
  const known = images.get(id);
  if (known) return Promise.resolve(known);
  let lookup = lookups.get(id);
  if (!lookup) {
    lookup = askSources(id);
    lookups.set(id, lookup);
  }
  return lookup;
}

/** Adds a place to look, asked after the others, also for images missed so far. */
export function addCustomImageSource(source: CustomImageSource): () => void {
  sources.push(source);
  lookups.clear();
  return () => {
    const index = sources.indexOf(source);
    if (index >= 0) sources.splice(index, 1);
  };
}
