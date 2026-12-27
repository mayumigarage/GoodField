import {
  customImageId,
  customImageProblem
} from "../../shared/src/custom-image.ts";

/** The player's own card pictures, kept in IndexedDB under their hash. */

const DATABASE_NAME = "goodfield.custom-images";
const STORE_NAME = "images";
/** Some browsers never answer when their storage is blocked. */
const OPEN_TIMEOUT_MS = 5000;
/**
 * How long an image must have been out of use before it is deleted. A draft
 * open in another tab may still use an image that no saved deck has.
 */
export const UNUSED_IMAGE_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

type StoredImage = {
  id: string;
  bytes: Uint8Array<ArrayBuffer>;
  /** When a cleanup first found no deck with it; null while it is in use. */
  unusedSince: number | null;
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Even reading `indexedDB` can throw when storage is not allowed.
    const factory = globalThis.indexedDB as IDBFactory | undefined;
    if (!factory) throw new Error("IndexedDB is missing");
    const request = factory.open(DATABASE_NAME, 1);
    let settled = false;
    const fail = (error: unknown): void => {
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new Error("IndexedDB does not answer")),
      OPEN_TIMEOUT_MS
    );
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onerror = () => fail(request.error);
    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(request.result);
    };
  });
}

/** Runs one transaction; the result is read once it has been committed. */
async function inTransaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => () => T
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      transaction.onabort = () => reject(transaction.error);
      const result = run(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(result());
    });
  } finally {
    database.close();
  }
}

/** Stores the image as one in use. Rejects when the browser cannot. */
export async function storeCustomImage(bytes: Uint8Array): Promise<void> {
  const image: StoredImage = {
    id: customImageId(bytes),
    bytes: new Uint8Array(bytes),
    unusedSince: null
  };
  await inTransaction("readwrite", (store) => {
    store.put(image);
    return () => undefined;
  });
}

/** The stored image, or null when there is none or it cannot be read. */
export async function loadStoredCustomImage(
  id: string
): Promise<Uint8Array | null> {
  try {
    const image = await inTransaction("readonly", (store) => {
      const request = store.get(id) as IDBRequest<StoredImage | undefined>;
      return () => request.result;
    });
    return image?.bytes instanceof Uint8Array &&
        customImageProblem(image.bytes) === null
      ? image.bytes
      : null;
  } catch {
    return null;
  }
}

/** What a cleanup does with an image. */
export function unusedImageAction(
  unusedSince: number | null,
  isUsed: boolean,
  now: number
): "KEEP" | "MARK_USED" | "MARK_UNUSED" | "DELETE" {
  if (isUsed) return unusedSince === null ? "KEEP" : "MARK_USED";
  if (unusedSince === null) return "MARK_UNUSED";
  return now - unusedSince >= UNUSED_IMAGE_KEEP_MS ? "DELETE" : "KEEP";
}

/**
 * Deletes images that have long been out of use. `savedDecks` is the stored
 * text of all decks: searching it also finds the images of entries that this
 * version cannot read. Failures only leave images behind.
 */
export async function cleanUpCustomImages(
  savedDecks: string,
  now = Date.now()
): Promise<void> {
  try {
    await inTransaction("readwrite", (store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const image = cursor.value as StoredImage;
        const action = unusedImageAction(
          image.unusedSince,
          savedDecks.includes(image.id),
          now
        );
        if (action === "DELETE") cursor.delete();
        else if (action !== "KEEP") {
          cursor.update({
            ...image,
            unusedSince: action === "MARK_UNUSED" ? now : null
          });
        }
        cursor.continue();
      };
      return () => undefined;
    });
  } catch {
    // The next visit tries again.
  }
}
