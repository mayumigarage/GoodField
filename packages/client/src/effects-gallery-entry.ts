import { mountEffectsGallery } from "./effects-gallery.ts";
import { installSoundControls } from "./sound-control.ts";

const root = document.querySelector<HTMLElement>("#effects");

if (!root) {
  throw new Error("GoodField effects gallery root was not found");
}

// A debug tool: it stays closed on any host other than this machine.
if (["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)) {
  installSoundControls(document);
  mountEffectsGallery(root);
} else {
  root.textContent = "演出ギャラリーはローカル環境でのみ利用できます。";
}
