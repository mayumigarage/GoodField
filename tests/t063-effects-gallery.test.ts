import assert from "node:assert/strict";
import test from "node:test";

import {
  BATTLE_SCREEN_STYLES,
  renderBattleScreen
} from "../packages/client/src/battle-screen.ts";
import {
  effectScenarios,
  type EffectScenarioRun
} from "../packages/client/src/effects-gallery-scenarios.ts";
import {
  advancePresentationClock,
  createPresentationQueue,
  enqueuePresentationEvents
} from "../packages/client/src/presentation-queue.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";

const NOW_MS = 1_000_000;

// Every picture a scenario puts on screen, one entry per presentation stage.
function renderStages({ view, events }: EffectScenarioRun): string[] {
  const ui = synchronizeUiState(initialUiState(), view);
  let nowMs = NOW_MS;
  let queue = enqueuePresentationEvents(
    createPresentationQueue(),
    events,
    view,
    nowMs
  );
  const render = (): string =>
    renderBattleScreen(view, ui, {}, queue, nowMs).replace(
      /<style>[\s\S]*?<\/style>/u,
      ""
    );
  const stages = [render()];
  while (queue.activeStep) {
    nowMs = queue.activeStep.endsAtMs;
    queue = advancePresentationClock(queue, nowMs);
    stages.push(render());
  }
  return stages;
}

test("every effect scenario has a unique id and renders all of its stages", () => {
  const scenarios = effectScenarios();
  assert.equal(
    new Set(scenarios.map(({ id }) => id)).size,
    scenarios.length
  );
  for (const scenario of scenarios) {
    assert.doesNotThrow(
      () => renderStages(scenario.build(NOW_MS)),
      scenario.id
    );
  }
});

test("the gallery puts every animated effect of the battle screen on screen", () => {
  const html = effectScenarios()
    .flatMap((scenario) => renderStages(scenario.build(NOW_MS)))
    .join("\n");

  // Marks that the battle screen styles animate.
  for (const mark of [
    'data-result="hit"',
    'data-result="miss"',
    'data-result="deflect"',
    'data-result="stopped"',
    'data-result="safe"',
    'data-result="damage"',
    'data-result="recovery"',
    'data-result="trade-notice"',
    'data-element="DARK"',
    'data-effect="calamity"',
    'data-effect="confusion"',
    'data-effect="hand-redraw"',
    'data-calamity="DREAM"',
    "gf-field-card--effect-source",
    "gf-field-card--mortar",
    'data-route-staged="true"',
    'data-redirect-move="true"',
    "data-guardian-summon=",
    'data-intro="true"',
    "gf-trade-swap__coin",
    "gf-trade-swap__stamp",
    'data-trade-kind="GUARDIAN"',
    'data-trade-kind="SELL"',
    'data-exchange-result-stage="2"',
    'data-presentation-scene="ascension-bow"',
    "gf-input-status__bar",
    'data-result-kind="WIN"',
    'data-result-kind="DRAW"'
  ]) {
    assert.ok(html.includes(mark), mark);
  }
});

test("a new battle screen animation has to be added to this gallery check", () => {
  const animations = [
    ...BATTLE_SCREEN_STYLES.matchAll(/@keyframes\s+([\w-]+)/gu)
  ].map(([, name]) => name);
  assert.deepEqual(animations.sort(), [
    "gf-deadline-drain",
    "gf-effect-dream-enter",
    "gf-effect-drop-in",
    "gf-effect-overlay-enter",
    "gf-effect-redraw-enter",
    "gf-effect-rise-in",
    "gf-field-card-effect-source",
    "gf-field-card-mortar-drop",
    "gf-guardian-chip-in",
    "gf-guardian-summon",
    "gf-redirect-slide",
    "gf-route-arrow-reveal",
    "gf-route-target-reveal",
    "gf-trade-coin-left",
    "gf-trade-coin-right",
    "gf-trade-move-left",
    "gf-trade-move-right"
  ]);
});
