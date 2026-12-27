import assert from "node:assert/strict";
import test from "node:test";

import { renderBattleScreen } from "../packages/client/src/battle-screen.ts";
import {
  advancePresentationClock,
  createPresentationQueue,
  enqueuePresentationEvents
} from "../packages/client/src/presentation-queue.ts";
import type { PresentationQueueState } from "../packages/client/src/presentation-queue.ts";
import {
  initialUiState,
  prepareDeclareActionSubmission,
  selectActionCard,
  selectDefenseCard,
  selectTarget,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import {
  projectDomainEvent,
  projectGameView
} from "../packages/server/src/projection.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import type {
  CustomEffect,
  CustomEffectAction
} from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  DomainEvent,
  GameCommand,
  MatchState
} from "../packages/shared/src/model.ts";

const NOW = "2026-12-27T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);

const lose = (
  resource: "HP" | "MP" | "MONEY",
  value: number
): CustomEffectAction => ({
  kind: "CHANGE_RESOURCE",
  resource,
  direction: "LOSE",
  amount: { base: "FIXED", value }
});

function used(
  target: CustomEffect["target"],
  actions: CustomEffectAction[],
  conditions: CustomEffect["conditions"] = []
): CustomEffect {
  return { when: "USED", conditions, target, actions };
}

function goods(id: string, effects: CustomEffect[], hp = 0): CustomCard {
  return {
    cardDefinitionId: `custom-${id}`,
    name: id,
    category: "GOODS",
    element: "PHYSICAL",
    price: 5,
    hp,
    mp: 0,
    cure: "NONE",
    effects,
    imageId: null
  };
}

class Battle {
  state: MatchState;

  constructor(cards: CustomCard[], hands: string[][], seed = "t085") {
    const checked = validateDeckPreset({
      ...STANDARD_DECK_PRESET,
      schemaVersion: 3,
      presetId: "user-t085",
      cards: ["bronze-club", ...cards.map((card) => card.cardDefinitionId)]
        .map((cardDefinitionId) => ({ cardDefinitionId, weight: 1 })),
      customCards: cards
    });
    if (!checked.ok) throw new Error(checked.errors.join("; "));
    const ids = hands.map((_, seat) => `p${seat}`);
    const { state } = createMatch({
      matchId: "t085",
      seed,
      mode: "ONLINE",
      deck: checked.preset,
      now: NOW,
      players: ids.map((playerId, seat) => ({
        playerId,
        displayName: `P${seat}`
      }))
    });
    this.state = {
      ...state,
      activePlayerId: "p0",
      turnOrder: ids,
      turnCursor: 0,
      players: Object.fromEntries(
        ids.map((playerId, seat) => [
          playerId,
          {
            ...state.players[playerId]!,
            hp: 40,
            mp: 10,
            money: 20,
            hand: hands[seat]!.map((cardDefinitionId, index) => ({
              instanceId: `${playerId}-${index}`,
              cardDefinitionId,
              dreamDisguiseCardDefinitionId: null
            }))
          }
        ])
      )
    };
  }

  send(command: Record<string, unknown>): DomainEvent[] {
    const result = handleCommand(this.state, {
      matchId: this.state.matchId,
      commandId: `c${this.state.revision}`,
      expectedRevision: this.state.revision,
      occurredAt: NOW,
      ...command
    } as unknown as GameCommand);
    if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    this.state = result.state;
    return [...result.events];
  }

  /** A card without a chosen target is used on its owner. */
  use(): DomainEvent[] {
    const targets = this.view("p0").self!.legalActions.flatMap((action) =>
      action.type === "DECLARE_ACTION" && action.cardInstanceIds.includes("p0-0")
        ? [...action.targetPlayerIds]
        : []
    );
    const targetPlayerId = targets.includes("p1") ? "p1" : "p0";
    return this.send({
      type: "DECLARE_ACTION",
      actorId: "p0",
      cardInstanceIds: ["p0-0"],
      targetPlayerId
    });
  }

  answer(...cards: string[]): DomainEvent[] {
    const { pendingAction } = this.state;
    if (pendingAction?.kind !== "ATTACK") throw new Error("Nobody is asked");
    return this.send({
      type: "DECLARE_REACTION",
      actorId: pendingAction.attack.targetPlayerId,
      reactionId: pendingAction.attack.reactionId,
      defenseCardInstanceIds: cards,
      defenseLearnedMiracleIds: []
    });
  }

  view(playerId: string) {
    return projectGameView(this.state, playerId);
  }

  ui(playerId: string) {
    return synchronizeUiState(initialUiState(), this.view(playerId));
  }

  html(playerId: string, ui = this.ui(playerId)): string {
    return renderBattleScreen(this.view(playerId), ui, {}, null, NOW_MS);
  }

  queue(playerId: string, events: DomainEvent[]): PresentationQueueState {
    return enqueuePresentationEvents(
      createPresentationQueue(),
      events.flatMap((event) => projectDomainEvent(event, playerId) ?? []),
      this.view(playerId),
      NOW_MS
    );
  }

  /** Every screen until the presentation is over, and how long it took. */
  play(playerId: string, events: DomainEvent[]) {
    let queue = this.queue(playerId, events);
    let nowMs = NOW_MS;
    const screens: string[] = [];
    while (queue.activeStep && screens.length < 2_000) {
      screens.push(
        renderBattleScreen(this.view(playerId), this.ui(playerId), {}, queue, nowMs)
      );
      nowMs += 250;
      queue = advancePresentationClock(queue, nowMs);
    }
    assert.equal(queue.activeStep, null);
    assert.equal(queue.pendingSteps.length, 0);
    return { screens, ms: nowMs - NOW_MS };
  }
}

/** The words of the page, without its style sheet and markup. */
function words(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gu, "")
    .replace(/<[^>]*>/gu, " ")
    .replace(/\s+/gu, " ");
}

function part(html: string, start: string, end: string): string {
  const from = html.indexOf(start);
  if (from < 0) return "";
  return words(`<${html.slice(from, html.indexOf(end, from))}`);
}

const question = (html: string): string =>
  part(html, 'data-region="effect-question"', "</aside>");
const notice = (html: string): string =>
  part(html, 'data-region="presentation"', "</aside>");

const STORM = goods("storm", [
  used("ALL_ENEMIES", [lose("HP", 9), lose("MONEY", 3)]),
  used("SELF", [lose("MP", 1)])
]);

test("T-085 the asked player learns the effect and has three answers", () => {
  const battle = new Battle(
    [STORM],
    [["custom-storm"], ["leather-cap", "super-mirror"], []]
  );
  battle.use();
  const html = battle.html("p1");
  assert.match(question(html), /P0の「storm」/u);
  assert.match(question(html), /敵全員のHP-9/u);
  assert.match(question(html), /あなたの応答（2人中1人目）/u);
  assert.match(question(html), /はね返す・防具でHPの減少を減らす・許す/u);
  assert.match(question(html), /続きの効果にも使われます/u);
  assert.match(html, /data-submit-forgive[\s\S]{0,200}data-label="許す"/u);
  assert.doesNotMatch(words(html), /への攻撃/u);

  const view = battle.view("p1");
  const armor = selectDefenseCard(battle.ui("p1"), "p1-0", view);
  assert.match(battle.html("p1", armor), /data-label="防具で減らす（守\d+）"/u);
  const mirror = selectDefenseCard(battle.ui("p1"), "p1-1", view);
  assert.match(battle.html("p1", mirror), /data-label="はね返す"/u);

  battle.answer("p1-1");
  assert.match(question(battle.html("p0")), /「storm」がはね返された/u);
});

test("T-085 a basic recovery is received, and no armor is offered for it", () => {
  const battle = new Battle(
    [goods("drink", [used("SELF", [lose("MP", 1)])], 10)],
    [["custom-drink"], ["leather-cap"]]
  );
  battle.use();
  const html = battle.html("p1");
  assert.equal(battle.view("p1").pendingAttack?.customEffect?.effectIndex, null);
  assert.match(html, /data-submit-forgive[\s\S]{0,200}data-label="受け取る"/u);
  assert.match(question(html), /防具では減らせません/u);
});

test("T-085 the others see who is asked, but not what that player holds", () => {
  const waiting = [["leather-cap", "super-mirror"], ["bronze-club", "bronze-club"]]
    .map((hand) => {
      const battle = new Battle([STORM], [["custom-storm"], hand, []]);
      battle.use();
      return ["p0", "p2"].map((playerId) => battle.html(playerId));
    });
  for (const html of waiting[0]!) {
    assert.match(question(html), /P1の応答を待っています（2人中1人目）/u);
    assert.doesNotMatch(question(html), /あなたの応答|はね返す・/u);
  }
  assert.deepEqual(waiting[0], waiting[1]);
});

test("T-085 the timer has the seconds of the question, without the grace", () => {
  for (const [target, seconds] of [["ALL_ENEMIES", 30], ["OPPONENT", 50]] as const) {
    const battle = new Battle(
      [goods("x", [used(target, [lose("HP", 1)])])],
      [["custom-x"], [], []]
    );
    battle.use();
    const view = battle.view("p1");
    const at = (ms: number): string =>
      renderBattleScreen(view, battle.ui("p1"), {}, null, NOW_MS + ms);
    assert.match(at(0), new RegExp(`data-remaining-seconds="${seconds}"`, "u"));
    assert.match(at(0), new RegExp(`--gf-deadline-total: ${seconds}000ms`, "u"));
    assert.match(at(25_000), new RegExp(`data-remaining-seconds="${seconds - 10}"`, "u"));
    assert.equal(Date.parse(view.inputDeadlineAt!) - NOW_MS, (seconds + 15) * 1_000);
  }
});

test("T-085 effects announce themselves, their chance and their results", () => {
  const seen = { failed: false, succeeded: false };
  for (let seed = 0; seed < 20 && !(seen.failed && seen.succeeded); seed += 1) {
    const battle = new Battle(
      [goods("luck", [
        used("EVERYONE", [lose("MP", 2)], [{ kind: "CHANCE", percent: 50 }])
      ])],
      [["custom-luck"], []],
      `luck-${seed}`
    );
    const events = battle.use();
    const triggered = events.find(({ type }) => type === "CUSTOM_EFFECT_TRIGGERED");
    assert.ok(triggered?.type === "CUSTOM_EFFECT_TRIGGERED");
    const notices = battle.play("p1", events).screens.map(notice).join("\n");
    if (triggered.chanceSucceeded) {
      seen.succeeded = true;
      assert.match(notices, /確率に成功 P0の「luck」/u);
    } else {
      seen.failed = true;
      assert.match(notices, /確率に失敗 効果は起きなかった/u);
    }
  }
  assert.deepEqual(seen, { failed: true, succeeded: true });
});

test("T-085 a stolen card is named to its two players only", () => {
  const battle = new Battle(
    [goods("thief", [
      used("OPPONENT", [{ kind: "STEAL_CARDS", count: 1 }, lose("HP", 2)])
    ])],
    [["custom-thief"], ["leather-cap"], []]
  );
  const events = [...battle.use(), ...battle.answer()];
  const shown = (playerId: string): string =>
    battle.play(playerId, events).screens.map(words).join("\n");
  const name = /「[^」]*」がP0へ/u;
  assert.match(shown("p0"), name);
  assert.match(shown("p1"), name);
  assert.doesNotMatch(shown("p2"), name);
  assert.match(shown("p2"), /HP-2|2 ダメージ/u);
  for (const playerId of ["p0", "p1", "p2"]) {
    // Neither a trade nor an attack.
    assert.doesNotMatch(shown(playerId), /取引成立|への攻撃/u);
    const { players } = battle.view(playerId);
    for (const player of players) {
      assert.equal(
        player.handCount,
        battle.state.players[player.playerId]!.hand.length
      );
    }
  }
});

test("T-085 the detail holds the whole text and the hand only a hint", () => {
  const long = goods("long", [1, 2, 3].map((value) =>
    used("EVERYONE", [lose("HP", value), lose("MP", value), lose("MONEY", value)])
  ), 5);
  const battle = new Battle([long], [["custom-long"], []]);
  const html = renderBattleScreen(
    battle.view("p0"), battle.ui("p0"), {}, null, NOW_MS, "custom-long"
  );
  const detail = part(html, "data-card-detail", "</aside>");
  for (const value of [1, 2, 3]) {
    assert.ok(detail.includes(`みんなのHP-${value}`), detail);
    assert.ok(detail.includes(`みんなの¥-${value}`), detail);
  }
  assert.match(html, /data-effect-cards="true"/u);
  assert.match(
    html,
    /class="gf-card__effect" title="[^"]*みんなの¥-3[^"]*" data-custom-effects="true">[^<]{1,12}\+効果</u
  );
  assert.match(html, /\.gf-card-detail \.gf-field-card__effect\[data-custom-effects\] \{[^}]*overflow-y: auto/u);
});

test("T-085 the targets of an effect are those that the server offers", () => {
  const battle = new Battle(
    [goods("aim", [used("OPPONENT", [lose("HP", 3)])]), STORM],
    [["custom-aim", "custom-storm"], [], []]
  );
  const view = battle.view("p0");
  const targetsOf = (instanceId: string) =>
    view.self!.legalActions.flatMap((action) =>
      action.type === "DECLARE_ACTION" &&
      action.cardInstanceIds.includes(instanceId)
        ? [...action.targetPlayerIds]
        : []
    );
  assert.ok(targetsOf("p0-0").includes("p2"));
  let ui = selectActionCard(battle.ui("p0"), "p0-0", view);
  ui = selectTarget(ui, "p2", view);
  const prepared = prepareDeclareActionSubmission(ui, view, () => "t085");
  assert.ok(prepared);
  assert.ok(JSON.stringify(prepared).includes('"targetPlayerId":"p2"'));
  const html = battle.html("p0", ui);
  assert.match(html, /data-use="true"/u);
  const offered = [...html.matchAll(/data-select-target="([^"]+)"/gu)]
    .map(([, id]) => id).sort();
  assert.deepEqual(offered, [...new Set(targetsOf("p0-0"))].sort());
});

test("T-085 the largest burst of events ends soon and loses nothing", () => {
  const all = [1, 2, 3].map(() =>
    used("EVERYONE", [lose("HP", 1), lose("MP", 1), lose("MONEY", 1)])
  );
  const battle = new Battle(
    [goods("burst", all)],
    Array.from({ length: 9 }, (_, seat) => (seat === 0 ? ["custom-burst"] : []))
  );
  let events = battle.use();
  let questions = 0;
  while (battle.state.customEffectRun) {
    events = [...events, ...battle.answer()];
    questions += 1;
    assert.ok(questions < 100);
  }
  assert.ok(questions >= 8);
  const changes = events.filter(({ type }) => type === "RESOURCE_CHANGED");
  assert.ok(changes.length >= 81, `${changes.length}`);
  const { screens, ms } = battle.play("p0", events);
  assert.ok(ms <= 20_000, `${ms} ms`);
  const notices = screens.map(notice).join("\n");
  for (let seat = 0; seat < 9; seat += 1) {
    assert.match(notices, new RegExp(`P${seat} HP-1`, "u"));
  }
});
