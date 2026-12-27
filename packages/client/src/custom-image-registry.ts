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
/** The known images that came from another player and not from this device. */
const sharedIds = new Set<string>();
let sharedImagesHidden = false;
const lookups = new Map<string, Promise<Uint8Array | null>>();
/** Sources of other players' images, asked after the own storage. */
const sharedSources: CustomImageSource[] = [];

/** The ID of the element that cards refer to. */
export function customImageElementId(id: string): string {
  return `gf-custom-image-${id}`;
}

export function customImageDataUrl(bytes: Uint8Array): string {
  const characters = Array.from(bytes, (byte) => String.fromCharCode(byte));
  return `data:image/jpeg;base64,${btoa(characters.join(""))}`;
}

function hideImage(id: string): void {
  (globalThis.document as Document | undefined)
    ?.getElementById(customImageElementId(id))?.remove();
}

function showImage(id: string, bytes: Uint8Array): void {
  // There is no document in tests and on a server.
  const documentObject = globalThis.document as Document | undefined;
  if (!documentObject?.body) return;
  if (sharedImagesHidden && sharedIds.has(id)) return;
  if (documentObject.getElementById(customImageElementId(id))) return;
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

function putImage(id: string, bytes: Uint8Array, isShared: boolean): boolean {
  const known = images.get(id);
  if (known) {
    // The player has it as well, so it is not only somebody else's any more.
    if (!isShared && sharedIds.delete(id)) showImage(id, known);
    return true;
  }
  if (customImageProblem(bytes) !== null || customImageId(bytes) !== id) {
    return false;
  }
  images.set(id, bytes);
  if (isShared) sharedIds.add(id);
  lookups.delete(id);
  showImage(id, bytes);
  return true;
}

/**
 * Makes an image of the player's own known and shows it on all cards that
 * have it. Returns false for bytes that are not a valid image with exactly
 * this ID.
 */
export function putCustomImage(id: string, bytes: Uint8Array): boolean {
  return putImage(id, bytes, false);
}

/** Forgets an image, so that its cards show the common art again. */
export function removeCustomImage(id: string): void {
  images.delete(id);
  sharedIds.delete(id);
  lookups.delete(id);
  hideImage(id);
}

/** Forgets the images of other players, except those that are still needed. */
export function forgetSharedImages(neededIds: readonly string[] = []): void {
  for (const id of sharedIds) {
    if (!neededIds.includes(id)) removeCustomImage(id);
  }
}

export function areSharedImagesHidden(): boolean {
  return sharedImagesHidden;
}

/** Takes effect at once, wherever cards are shown. */
export function setSharedImagesHidden(hidden: boolean): void {
  sharedImagesHidden = hidden;
  for (const id of sharedIds) {
    const bytes = images.get(id);
    if (hidden) hideImage(id);
    else if (bytes) showImage(id, bytes);
  }
}

export function knownCustomImage(id: string): Uint8Array | null {
  return images.get(id) ?? null;
}

async function askSources(id: string): Promise<Uint8Array | null> {
  for (const source of [loadStoredCustomImage, ...sharedSources]) {
    try {
      const bytes = await source(id);
      const isShared = source !== loadStoredCustomImage;
      if (bytes && putImage(id, bytes, isShared)) return bytes;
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

/** Looks again for an image that was not found before. */
export function findCustomImageAgain(id: string): Promise<Uint8Array | null> {
  lookups.delete(id);
  return findCustomImage(id);
}

/**
 * Adds a place with images of other players. It is asked after the player's
 * own storage, also for images missed so far.
 */
export function addCustomImageSource(source: CustomImageSource): () => void {
  sharedSources.push(source);
  lookups.clear();
  return () => {
    const index = sharedSources.indexOf(source);
    if (index >= 0) sharedSources.splice(index, 1);
  };
}
