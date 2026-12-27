import {
  CUSTOM_IMAGE_SIDE,
  customImageId
} from "../../shared/src/custom-image.ts";
import {
  centeredCrop,
  clampCrop,
  cropSide,
  drawCrop,
  encodeCrop,
  ImagePickError,
  MAX_CROP_ZOOM,
  openImageSource
} from "./custom-image-picker.ts";
import type { CropView } from "./custom-image-picker.ts";
import { findCustomImage, putCustomImage } from "./custom-image-registry.ts";
import { storeCustomImage } from "./custom-image-store.ts";

/** The part of the card editor in which the picture is chosen and cropped. */

const CROP_STEP = 0.05;
const ZOOM_STEP = 0.1;

export function renderCustomImageEditor(): string {
  return `
    <p id="custom-image-hint">
      PNG、JPEG、WebP（10MBまで）を選び、使う所を正方形に切り抜きます。
      画像はこのブラウザに保存されます。選ばなければ、種類と属性に合わせた共通の絵が使われます。
    </p>
    <div class="gf-custom-art" data-custom-image-current>
      <div data-custom-image-art></div>
      <div class="gf-deck-buttons">
        <button type="button" data-custom-image-choose
          aria-describedby="custom-image-hint">画像を選ぶ</button>
        <button type="button" class="gf-deck-danger"
          data-custom-image-remove hidden>画像を外す</button>
      </div>
    </div>
    <div class="gf-custom-crop" data-custom-crop hidden>
      <canvas width="${CUSTOM_IMAGE_SIDE}" height="${CUSTOM_IMAGE_SIDE}"
        tabindex="0" role="application"
        aria-label="切り抜く範囲。矢印キーで動かし、プラスとマイナスで拡大と縮小"
        data-custom-crop-canvas></canvas>
      <div>
        <p>画像を動かして、枠の中に入れたい所を合わせてください。
          キーボードでは矢印キーと＋・－を使えます。</p>
        <label>
          <span>拡大</span>
          <input type="range" min="1" max="${MAX_CROP_ZOOM}" step="0.01"
            value="1" data-custom-crop-zoom>
        </label>
        <div class="gf-deck-buttons">
          <button type="button" data-custom-crop-use>この範囲を使う</button>
          <button type="button" data-custom-crop-cancel>切り抜きをやめる</button>
        </div>
      </div>
    </div>
    <input type="file" accept="image/png,image/jpeg,image/webp" hidden
      aria-label="カードの画像" data-custom-image-file>
    <p class="gf-custom-note" role="status" data-custom-image-status></p>
  `;
}

export type CustomImageEditor = {
  /** Whether a chosen picture has not become the card's image yet. */
  isBusy: () => boolean;
  /** Tells the player to finish or give up the picture first. */
  askToFinish: () => void;
};

function storeFailureText(error: unknown): string {
  return error instanceof Error && error.name === "QuotaExceededError"
    ? "ブラウザの保存容量が足りないため、画像を保存できませんでした。カードの絵は変わっていません。"
    : "このブラウザの設定では画像を保存できません。カードの絵は変わっていません。";
}

export function mountCustomImageEditor(
  panel: HTMLElement,
  initialImageId: string | null,
  onChange: (imageId: string | null) => void
): CustomImageEditor {
  const find = <T extends HTMLElement>(selector: string): T => {
    const element = panel.querySelector<T>(selector);
    if (!element) throw new Error(`Image editor is missing ${selector}`);
    return element;
  };
  const current = find("[data-custom-image-current]");
  const chooseButton = find<HTMLButtonElement>("[data-custom-image-choose]");
  const removeButton = find<HTMLButtonElement>("[data-custom-image-remove]");
  const cropArea = find("[data-custom-crop]");
  const canvas = find<HTMLCanvasElement>("[data-custom-crop-canvas]");
  const zoomInput = find<HTMLInputElement>("[data-custom-crop-zoom]");
  const useButton = find<HTMLButtonElement>("[data-custom-crop-use]");
  const fileInput = find<HTMLInputElement>("[data-custom-image-file]");
  let imageId = initialImageId;
  let source: HTMLCanvasElement | null = null;
  let view: CropView = { centerX: 0, centerY: 0, zoom: 1 };
  /** Counts the choices, so that the result of an abandoned one is dropped. */
  let choice = 0;
  let working = false;

  const report = (text: string): void => {
    find("[data-custom-image-status]").textContent = text;
  };
  const showButtons = (): void => {
    chooseButton.textContent = imageId === null ? "画像を選ぶ" : "画像を変える";
    removeButton.hidden = imageId === null;
  };
  const setWorking = (value: boolean): void => {
    working = value;
    useButton.disabled = value;
    chooseButton.disabled = value;
    removeButton.disabled = value;
  };
  const setView = (next: CropView): void => {
    if (!source) return;
    view = clampCrop(source, next);
    zoomInput.value = String(view.zoom);
    drawCrop(canvas, source, view);
  };
  /** Moves the square by parts of its side. */
  const move = (x: number, y: number): void => {
    if (!source) return;
    const side = cropSide(source, view.zoom);
    setView({
      ...view,
      centerX: view.centerX + x * side,
      centerY: view.centerY + y * side
    });
  };
  const showCrop = (next: HTMLCanvasElement | null): void => {
    source = next;
    cropArea.hidden = next === null;
    current.hidden = next !== null;
    // On a phone the crop area needs the room.
    find("#custom-image-hint").hidden = next !== null;
    if (next) setView(centeredCrop(next));
  };

  const openFile = async (file: File): Promise<void> => {
    choice += 1;
    const own = choice;
    setWorking(true);
    report("画像を読み込んでいます…");
    try {
      const opened = await openImageSource(file);
      if (own !== choice) return;
      setWorking(false);
      report("");
      showCrop(opened);
      if (!panel.hidden) canvas.focus();
    } catch (error) {
      if (own !== choice) return;
      setWorking(false);
      report(
        error instanceof ImagePickError
          ? error.message
          : "この画像は読み込めませんでした。別の画像を選んでください。"
      );
    }
  };

  const useCrop = async (): Promise<void> => {
    if (!source || working) return;
    choice += 1;
    const own = choice;
    setWorking(true);
    report("画像を保存しています…");
    let failure: string | null = null;
    let id = "";
    try {
      const bytes = encodeCrop(source, view);
      id = customImageId(bytes);
      await storeCustomImage(bytes);
      if (own === choice) putCustomImage(id, bytes);
    } catch (error) {
      failure = error instanceof ImagePickError
        ? error.message
        : storeFailureText(error);
    }
    if (own !== choice) return;
    setWorking(false);
    if (failure !== null) {
      report(failure);
      return;
    }
    imageId = id;
    showCrop(null);
    showButtons();
    report("画像を付けました。");
    onChange(id);
    if (!panel.hidden) chooseButton.focus();
  };

  const cancelCrop = (): void => {
    choice += 1;
    setWorking(false);
    showCrop(null);
    report("");
    chooseButton.focus();
  };

  chooseButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    // Choosing the same file again has to be noticed too.
    fileInput.value = "";
    if (file) void openFile(file);
  });
  removeButton.addEventListener("click", () => {
    imageId = null;
    showButtons();
    report("画像を外しました。共通の絵を使います。");
    onChange(null);
    chooseButton.focus();
  });
  useButton.addEventListener("click", () => void useCrop());
  find("[data-custom-crop-cancel]").addEventListener("click", cancelCrop);
  zoomInput.addEventListener("input", () =>
    setView({ ...view, zoom: Number(zoomInput.value) })
  );
  canvas.addEventListener("keydown", (event) => {
    const directions: Partial<Record<string, readonly [number, number]>> = {
      ArrowLeft: [-CROP_STEP, 0],
      ArrowRight: [CROP_STEP, 0],
      ArrowUp: [0, -CROP_STEP],
      ArrowDown: [0, CROP_STEP]
    };
    const direction = directions[event.key];
    if (direction) move(...direction);
    else if (event.key === "+" || event.key === ";") {
      setView({ ...view, zoom: view.zoom + ZOOM_STEP });
    } else if (event.key === "-") {
      setView({ ...view, zoom: view.zoom - ZOOM_STEP });
    } else return;
    event.preventDefault();
  });
  let dragged: { pointerId: number; x: number; y: number } | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    if (dragged || event.button !== 0) return;
    dragged = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (dragged?.pointerId !== event.pointerId) return;
    const shown = canvas.getBoundingClientRect();
    if (shown.width === 0) return;
    // The picture follows the pointer, so the square goes the other way.
    move(
      (dragged.x - event.clientX) / shown.width,
      (dragged.y - event.clientY) / shown.height
    );
    dragged = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(type, (event) => {
      if (dragged?.pointerId === event.pointerId) dragged = null;
    });
  }

  showButtons();
  if (initialImageId !== null) {
    void findCustomImage(initialImageId).then((bytes) => {
      if (bytes === null && imageId === initialImageId && choice === 0) {
        report(
          "このカードの画像はこのブラウザにありません。共通の絵で表示しています。"
        );
      }
    });
  }
  return {
    isBusy: () => working || source !== null,
    askToFinish() {
      report(
        working
          ? "画像を処理しています。終わってからもう一度押してください。"
          : "切り抜きの途中です。「この範囲を使う」か「切り抜きをやめる」を選んでください。"
      );
      if (!working) useButton.focus();
    }
  };
}
