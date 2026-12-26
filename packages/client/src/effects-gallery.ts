// Debug screen that replays every effect on the real battle screen.
import { mountBattleScreen, type BattleScreenMount } from "./battle-screen.ts";
import {
  effectScenarios,
  type EffectScenario
} from "./effects-gallery-scenarios.ts";
import {
  SOUND_EFFECT_FILES,
  SoundEffectPlayer,
  type SoundEffect
} from "./sound-effects.ts";
import { renderSoundControl } from "./sound-control.ts";
import { initialUiState, synchronizeUiState } from "./ui-machine.ts";

const STAGE_WIDTH = 1080;
// How long a finished effect stays up before the next or repeated one.
const SETTLED_HOLD_MS = 900;
// Scenarios without events (the input timer) have nothing to wait for.
const MINIMUM_PLAY_MS = 2_500;
const POLL_MS = 100;

export function mountEffectsGallery(root: HTMLElement): void {
  const documentObject = root.ownerDocument;
  const scenarios = effectScenarios();
  const sounds = new SoundEffectPlayer();
  const groups = [...new Set(scenarios.map(({ group }) => group))];

  root.innerHTML = `
    <aside class="fx-menu">
      <h1>演出ギャラリー</h1>
      <div class="fx-controls">
        <button type="button" data-fx-all>全部順番に再生</button>
        <button type="button" data-fx-stop>停止</button>
        <button type="button" data-fx-replay>もう一度</button>
        <label><input type="checkbox" data-fx-repeat> 繰り返し</label>
        <label>速さ
          <select data-fx-speed>
            <option value="1">1倍</option>
            <option value="0.5">0.5倍</option>
            <option value="0.25">0.25倍</option>
          </select>
        </label>
        ${renderSoundControl("fx-sound")}
        <input type="search" data-fx-filter placeholder="絞り込み" aria-label="絞り込み">
      </div>
      ${groups
        .map(
          (group) => `
          <section data-fx-group>
            <h2>${group}</h2>
            ${scenarios
              .filter((candidate) => candidate.group === group)
              .map(
                ({ id, label }) =>
                  `<button type="button" data-fx-scenario="${id}">${label}</button>`
              )
              .join("")}
          </section>`
        )
        .join("")}
      <section data-fx-group>
        <h2>効果音だけ</h2>
        ${Object.entries(SOUND_EFFECT_FILES)
          .map(
            ([name, file]) =>
              `<button type="button" data-fx-sound="${name}">${name}（${file}）</button>`
          )
          .join("")}
      </section>
    </aside>
    <div class="fx-main">
      <p class="fx-status" role="status" data-fx-status>左の一覧から演出を選んでください</p>
      <div class="fx-viewport" data-fx-viewport>
        <div class="fx-stage" data-fx-stage></div>
      </div>
    </div>`;

  const query = <T extends Element>(selector: string): T => {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`Effects gallery is missing ${selector}`);
    return element;
  };
  const viewport = query<HTMLElement>("[data-fx-viewport]");
  const stage = query<HTMLElement>("[data-fx-stage]");
  const status = query<HTMLElement>("[data-fx-status]");
  const repeat = query<HTMLInputElement>("[data-fx-repeat]");
  const speedSelect = query<HTMLSelectElement>("[data-fx-speed]");

  let screen: BattleScreenMount | null = null;
  let current: EffectScenario | null = null;
  let playingAll = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let speed = 1;
  let clockBaseMs = Date.now();
  let clockStartedAt = performance.now();
  // The battle screen runs on this clock, so slowing it slows the stages.
  const now = (): number =>
    clockBaseMs + Math.round((performance.now() - clockStartedAt) * speed);

  const applySpeedToAnimations = (): void => {
    for (const animation of documentObject.getAnimations()) {
      animation.updatePlaybackRate(speed);
    }
  };
  // Every render rebuilds the DOM and so starts new animations.
  new MutationObserver(applySpeedToAnimations).observe(stage, {
    childList: true,
    subtree: true
  });

  const stopTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const watch = (startedAtMs: number, settledAtMs: number | null): void => {
    timer = setTimeout(() => {
      if (!screen || !current) return;
      const clock = now();
      const settled =
        screen.isPresentationSettled() &&
        clock - startedAtMs >= (screen.hasPlayedEvents() ? 0 : MINIMUM_PLAY_MS);
      const since = settled ? settledAtMs ?? clock : null;
      if (since === null || clock - since < SETTLED_HOLD_MS) {
        watch(startedAtMs, since);
        return;
      }
      if (playingAll) {
        const next = scenarios[scenarios.indexOf(current) + 1];
        if (next) {
          play(next);
          return;
        }
        playingAll = false;
        status.textContent = `全${scenarios.length}件を再生しました`;
        return;
      }
      if (repeat.checked) play(current);
    }, POLL_MS);
  };

  function play(scenario: EffectScenario): void {
    stopTimer();
    screen?.dispose();
    current = scenario;
    const startedAtMs = now();
    const { view, events } = scenario.build(startedAtMs);
    const container = documentObject.createElement("div");
    stage.replaceChildren(container);
    screen = mountBattleScreen(
      container,
      view,
      synchronizeUiState(initialUiState(), view),
      {},
      { now }
    );
    if (events.length > 0) {
      screen.applyRealtimeMessage({
        type: "EVENT_BATCH",
        matchId: view.matchId,
        afterEventSeq: 0,
        eventSeq: events.at(-1)!.eventSeq,
        events,
        snapshot: view
      });
    }
    status.textContent = `${scenarios.indexOf(scenario) + 1} / ${scenarios.length}　${scenario.group} › ${scenario.label}`;
    for (const button of root.querySelectorAll<HTMLElement>(
      "[data-fx-scenario]"
    )) {
      const active = button.dataset.fxScenario === scenario.id;
      button.setAttribute("aria-current", String(active));
      if (active && playingAll) button.scrollIntoView({ block: "nearest" });
    }
    watch(startedAtMs, null);
  }

  const fitStage = (): void => {
    const scale = Math.min(1, viewport.clientWidth / STAGE_WIDTH);
    // The transform also keeps the screen's fixed overlays inside the stage.
    stage.style.transform = `scale(${scale})`;
  };
  new ResizeObserver(fitStage).observe(viewport);

  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button");
    if (!button) return;
    const { fxScenario, fxSound } = button.dataset;
    if (fxScenario) {
      playingAll = false;
      const picked = scenarios.find(({ id }) => id === fxScenario);
      if (picked) play(picked);
    } else if (fxSound) {
      sounds.play(fxSound as SoundEffect);
    } else if (button.matches("[data-fx-all]")) {
      playingAll = true;
      // Starts from the selected effect, or from the top after the last one.
      const from = current === scenarios.at(-1) ? null : current;
      play(from ?? scenarios[0]!);
    } else if (button.matches("[data-fx-stop]")) {
      playingAll = false;
      repeat.checked = false;
      stopTimer();
      screen?.dispose();
    } else if (button.matches("[data-fx-replay]") && current) {
      play(current);
    }
  });
  speedSelect.addEventListener("change", () => {
    // Re-base so that the clock does not jump when the rate changes.
    clockBaseMs = now();
    clockStartedAt = performance.now();
    speed = Number(speedSelect.value);
    applySpeedToAnimations();
  });
  query<HTMLInputElement>("[data-fx-filter]").addEventListener(
    "input",
    (event) => {
      const text = (event.target as HTMLInputElement).value.trim().toLowerCase();
      for (const section of root.querySelectorAll<HTMLElement>(
        "[data-fx-group]"
      )) {
        const heading =
          section.querySelector("h2")?.textContent?.toLowerCase() ?? "";
        let visible = 0;
        for (const button of section.querySelectorAll<HTMLElement>("button")) {
          button.hidden = !`${heading} ${button.textContent}`
            .toLowerCase()
            .includes(text);
          if (!button.hidden) visible += 1;
        }
        section.hidden = visible === 0;
      }
    }
  );
}
