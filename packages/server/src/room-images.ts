/** About 80 rooms with the largest possible set of pictures. */
export const DEFAULT_ROOM_IMAGE_STORAGE_BYTES = 64 * 1024 * 1024;

type SharedImage = {
  bytes: Uint8Array;
  roomIds: Set<string>;
};

/**
 * The card pictures of all rooms, in memory only. Equal pictures are kept
 * once, but a room has only those it was sent itself: a hash alone must not
 * open the picture of another room.
 */
export class RoomImageStore {
  readonly #maxBytes: number;
  readonly #images = new Map<string, SharedImage>();
  #totalBytes = 0;

  /** A limit of 0 turns pictures off. */
  constructor(maxBytes = DEFAULT_ROOM_IMAGE_STORAGE_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
      throw new Error("Image storage limit must be a non-negative integer");
    }
    this.#maxBytes = maxBytes;
  }

  get totalBytes(): number {
    return this.#totalBytes;
  }

  has(roomId: string, imageId: string): boolean {
    return this.#images.get(imageId)?.roomIds.has(roomId) ?? false;
  }

  get(roomId: string, imageId: string): Uint8Array | null {
    const image = this.#images.get(imageId);
    return image?.roomIds.has(roomId) ? image.bytes : null;
  }

  /** Returns false when the picture does not fit any more. */
  put(roomId: string, imageId: string, bytes: Uint8Array): boolean {
    const known = this.#images.get(imageId);
    if (known) {
      known.roomIds.add(roomId);
      return true;
    }
    if (this.#totalBytes + bytes.byteLength > this.#maxBytes) return false;
    this.#images.set(imageId, { bytes, roomIds: new Set([roomId]) });
    this.#totalBytes += bytes.byteLength;
    return true;
  }

  /** Releases the pictures of the room except the ones it still needs. */
  release(roomId: string, neededIds: readonly string[] = []): void {
    for (const [imageId, { bytes, roomIds }] of this.#images) {
      if (neededIds.includes(imageId) || !roomIds.delete(roomId)) continue;
      if (roomIds.size > 0) continue;
      this.#images.delete(imageId);
      this.#totalBytes -= bytes.byteLength;
    }
  }

  clear(): void {
    this.#images.clear();
    this.#totalBytes = 0;
  }
}
