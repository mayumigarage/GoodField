import assert from "node:assert/strict";
import test from "node:test";

import { renderBattleScreen } from "../packages/client/src/battle-screen.ts";
import {
  cardText,
  customCardSummary,
  findCustomCard,
  renderCustomCardArt
} from "../packages/client/src/card-view.ts";
import {
  checkCustomCardForm,
  customCardForm,
  effectiveWeaponChoices,
  newCustomCardForm,
  renderCustomCardForm,
  renderCustomCardPreview,
  renderKindFields
} from "../packages/client/src/custom-card-editor.ts";
import type { CustomCardForm } from "../packages/client/src/custom-card-editor.ts";
import {
  applyCategoryAction,
  deckFromDraft,
  deleteCustomCard,
  draftProblems,
  draftTotals,
  duplicateCustomCard,
  editDeckDraft,
  hasDraftProblems,
  isDraftChanged,
  newDeckDraft,
  putCustomCard,
  renderCustomCardRows,
  renderDeckEditor,
  renderDeckList,
  setDraftWeight,
  sortedCustomCards
} from "../packages/client/src/deck-editor.ts";
import {
  createCustomCardId,
  exportDeckText,
  importDeckText,
  loadUserDecks,
  saveUserDeck
} from "../packages/client/src/deck-store.ts";
import type { DeckStorage } from "../packages/client/src/deck-store.ts";
import { sameCustomCards } from "../packages/client/src/deck-view.ts";
import {
  renderDeckContents,
  renderLobbyDeck
} from "../packages/client/src/online-lobby.ts";
import {
  advancePresentationClock,
  createPresentationQueue,
  enqueuePresentationEvents
} from "../packages/client/src/presentation-queue.ts";
import { isDefensePenalty } from "../packages/client/src/sound-effects.ts";
import {
  actionPreview,
  initialUiState,
  reactionPreview,
  selectActionCard,
  selectDefenseCard,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import {
  projectDomainEvent,
  projectGameView
} from "../packages/server/src/projection.ts";
import {
  CUSTOM_CARD_CALAMITIES,
  CUSTOM_CARD_ELEMENTS,
  customCardText,
  MAX_CUSTOM_CARDS
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomArmor,
  CustomCard,
  CustomCardCategory,
  CustomGoods,
  CustomWeapon
} from "../packages/shared/src/custom-card.ts";
import {
  grantableCustomCards,
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type {
  CustomCardsDeckPreset,
  DeckCardEntry
} from "../packages/shared/src/deck-preset.ts";
import type {
  CommandSuccess,
  DomainEvent,
  GameCommand,
  MatchState,
  PlayerState
} from "../packages/shared/src/model.ts";
import type { GameViewState } from "../packages/shared/src/protocol.ts";

const NOW = "2026-12-27T00:00:00.000Z";
/** As hostile as 12 characters can be. */
const HOSTILE_NAMES = [`"><img src=>`, `'"onload=x '`.trim(), "</style><b>&"];

function weapon(overrides: Partial<CustomWeapon> = {}): CustomWeapon {
  return {
    cardDefinitionId: "custom-blade",
    name: "霧の剣",
    category: "WEAPON",
    element: "WATER",
    price: 10,
    attack: 8,
    additive: false,
    hitRate: 100,
    calamity: "FOG",
    ...overrides
  };
}

function armor(overrides: Partial<CustomArmor> = {}): CustomArmor {
  return {
    cardDefinitionId: "custom-plate",
    name: "火の鎧",
    category: "ARMOR",
    element: "FIRE",
    price: 8,
    defense: 6,
    ...overrides
  };
}

function goods(overrides: Partial<CustomGoods> = {}): CustomGoods {
  return {
    cardDefinitionId: "custom-drink",
    name: "霧の薬",
    category: "GOODS",
    element: "PHYSICAL",
    price: 5,
    hp: 10,
    mp: 5,
    cure: "MILD",
    ...overrides
  };
}

const CARDS: CustomCard[] = [weapon(), armor(), goods()];

function customDeck(
  customCards: CustomCard[] = CARDS,
  cards: DeckCardEntry[] = customCards.map(({ cardDefinitionId }) => ({
    cardDefinitionId,
    weight: 10
  }))
): CustomCardsDeckPreset {
  const validation = validateDeckPreset({
    schemaVersion: 2,
    presetId: "user-custom",
    name: "自作デッキ",
    description: "",
    cardPoolVersion: STANDARD_DECK_PRESET.cardPoolVersion,
    cards,
    customCards
  });
  if (!validation.ok) throw new Error(validation.errors.join());
  assert.equal(validation.preset.schemaVersion, 2);
  return validation.preset as CustomCardsDeckPreset;
}

function filledForm(
  category: CustomCardCategory,
  overrides: Partial<CustomCardForm> = {}
): CustomCardForm {
  return {
    ...newCustomCardForm(category, "custom-new"),
    name: "新しい札",
    ...overrides
  };
}

function problemsOf(
  form: CustomCardForm,
  others: readonly CustomCard[] = []
): string[] {
  return [...checkCustomCardForm(form, others).problems.keys()];
}

/** Everything outside of quotes and tags that a hostile name could add. */
function assertEscaped(html: string, name: string): void {
  assert.equal(html.includes(name), false, `${name} is not escaped`);
  assert.equal(/<img src=>|<b>|<\/style><b|onload=x '/u.test(html), false);
}

test("T-072 forms make a valid card of every category", () => {
  for (const category of ["WEAPON", "ARMOR", "GOODS"] as const) {
    // An untouched form only lacks its name.
    assert.deepEqual(
      problemsOf(newCustomCardForm(category, "custom-new")),
      ["name"]
    );
    for (const element of CUSTOM_CARD_ELEMENTS[category]) {
      const { result, preview } = checkCustomCardForm(
        filledForm(category, { element }),
        CARDS
      );
      assert.equal(result?.card.category, category);
      assert.equal(result?.card.element, element);
      assert.deepEqual(preview, result?.card);
    }
  }
  // Editing starts from the same card, and saving it unchanged keeps it.
  for (const card of [
    ...CARDS,
    weapon({ hitRate: 25, calamity: "DREAM", element: "DARK" }),
    weapon({ additive: true, calamity: null }),
    goods({ hp: 0, mp: 0, cure: "ALL" })
  ]) {
    assert.deepEqual(checkCustomCardForm(customCardForm(card, 7), []).result, {
      card,
      weight: 7
    });
  }
  assert.equal(
    checkCustomCardForm(filledForm("ARMOR", { name: " 余白 " }), [])
      .result?.card.name,
    "余白"
  );
});

test("T-072 forms name the field of every problem in Japanese", () => {
  const cases: Array<[CustomCardCategory, Partial<CustomCardForm>, string]> = [
    ["WEAPON", { name: "" }, "name"],
    ["WEAPON", { name: "あ".repeat(13) }, "name"],
    ["WEAPON", { name: "a\u202eb" }, "name"],
    ["WEAPON", { name: "銅のこん棒" }, "name"],
    ["WEAPON", { name: "霧の 剣" }, "name"],
    ["WEAPON", { attack: "0" }, "attack"],
    ["WEAPON", { attack: "31" }, "attack"],
    ["WEAPON", { attack: "1.5" }, "attack"],
    ["WEAPON", { attack: "" }, "attack"],
    ["WEAPON", { price: "31" }, "price"],
    ["WEAPON", { hitRate: "60" }, "hitRate"],
    ["WEAPON", { calamity: "PLAGUE" }, "calamity"],
    ["ARMOR", { element: "DARK" }, "element"],
    ["ARMOR", { defense: "31" }, "defense"],
    ["GOODS", { price: "21" }, "price"],
    ["GOODS", { hp: "4" }, "hp"],
    ["GOODS", { mp: "21" }, "mp"],
    ["GOODS", { cure: "SOME" }, "cure"],
    ["GOODS", { hp: "0" }, "effects"],
    ["GOODS", { weight: "101" }, "weight"],
    ["GOODS", { weight: "?" }, "weight"]
  ];
  for (const [category, overrides, field] of cases) {
    const { problems, result } = checkCustomCardForm(
      filledForm(category, overrides),
      CARDS
    );
    assert.deepEqual([...problems.keys()], [field], JSON.stringify(overrides));
    assert.match(problems.get(field as "name") ?? "", /[ぁ-ん].*。$/u);
    assert.equal(result, null);
  }
  // Empty recoveries and weights mean none.
  assert.deepEqual(
    checkCustomCardForm(filledForm("GOODS", { mp: "", weight: "" }), [])
      .result?.weight,
    0
  );
  // A bad name does not hide the effect.
  assert.equal(
    checkCustomCardForm(filledForm("ARMOR", { name: "" }), []).preview
      ?.category,
    "ARMOR"
  );
  assert.equal(
    checkCustomCardForm(filledForm("ARMOR", { defense: "x" }), []).preview,
    null
  );
});

test("T-072 additive weapons always hit and carry no calamity", () => {
  const form = filledForm("WEAPON", { hitRate: "50", calamity: "FOG" });
  assert.deepEqual(effectiveWeaponChoices(form), {
    hitRate: "50",
    calamity: "FOG"
  });
  const additive = { ...form, additive: true };
  const card = checkCustomCardForm(additive, []).result?.card;
  assert.ok(card?.category === "WEAPON");
  assert.deepEqual(
    [card.additive, card.hitRate, card.calamity],
    [true, 100, null]
  );
  // The earlier choices are not lost.
  const restored = checkCustomCardForm({ ...additive, additive: false }, [])
    .result?.card;
  assert.ok(restored?.category === "WEAPON");
  assert.deepEqual([restored.hitRate, restored.calamity], [50, "FOG"]);
});

test("T-072 forms offer exactly the allowed fields and choices", () => {
  const fields = (html: string): string[] =>
    [...html.matchAll(/data-custom-field="(\w+)"/gu)].map(
      ([, field]) => field ?? ""
    );
  const render = (category: CustomCardCategory): string =>
    renderCustomCardForm(filledForm(category), true);
  assert.deepEqual(fields(render("WEAPON")), [
    "name", "kind", "element", "attack", "additive", "hitRate", "calamity",
    "price", "weight"
  ]);
  assert.deepEqual(fields(render("ARMOR")), [
    "name", "kind", "element", "defense", "price", "weight"
  ]);
  assert.deepEqual(fields(render("GOODS")), [
    "name", "kind", "hp", "mp", "cure", "price", "weight"
  ]);
  const values = [
    ...renderKindFields(filledForm("WEAPON"))
      .matchAll(/<option value="(\w*)"/gu)
  ].map(([, value]) => value);
  assert.deepEqual(values, [
    ...CUSTOM_CARD_ELEMENTS.WEAPON,
    "100", "75", "50", "25",
    "", ...CUSTOM_CARD_CALAMITIES
  ]);
  assert.equal(render("ARMOR").includes('value="DARK"'), false);
  assert.match(render("WEAPON"), /必ず命中し、災いは付けられません/u);
  for (const category of ["WEAPON", "ARMOR", "GOODS"] as const) {
    const html = render(category);
    for (const field of fields(html)) {
      assert.ok(html.includes(`<label for="custom-${field}">`));
      assert.ok(html.includes(`id="custom-${field}-error"`));
    }
  }
});

test("T-072 the deck version follows its custom cards", () => {
  const initial = newDeckDraft(STANDARD_DECK_PRESET, []);
  const added = putCustomCard(initial, weapon(), 50);
  assert.equal(isDraftChanged(added, initial), true);
  const deck = deckFromDraft(added, "user-a");
  assert.equal(deck.schemaVersion, 2);
  assert.equal(validateDeckPreset(deck).ok, true);

  const totals = draftTotals(added);
  assert.deepEqual([totals.weight, totals.cardCount], [550, 238]);
  assert.deepEqual(totals.categories.get("WEAPON"), {
    weight: 231,
    cardCount: 108
  });

  // Weight 0 keeps the card as a draft that is not granted.
  const drafted = setDraftWeight(added, "custom-blade", 0);
  assert.equal(draftTotals(drafted).cardCount, 237);
  const draftedDeck = deckFromDraft(drafted, "user-a");
  assert.equal(draftedDeck.schemaVersion, 2);
  assert.equal(draftedDeck.cards.length, 237);
  assert.equal(validateDeckPreset(draftedDeck).ok, true);
  assert.equal(isDraftChanged(drafted, initial), true);
  assert.match(
    draftProblems(setDraftWeight(added, "custom-blade", null)).cards.join(),
    /霧の剣/u
  );

  const removed = deleteCustomCard(added, "custom-blade");
  assert.equal(isDraftChanged(removed, initial), false);
  const standard = deckFromDraft(removed, "user-a");
  assert.equal(standard.schemaVersion, 1);
  assert.equal("customCards" in standard, false);
  assert.equal(validateDeckPreset(standard).ok, true);
});

test("T-072 deck operations include custom cards", () => {
  const deck = customDeck();
  const initial = editDeckDraft(deck);
  assert.equal(isDraftChanged(initial, editDeckDraft(deck)), false);
  const stronger = putCustomCard(initial, weapon({ attack: 9 }), 10);
  assert.equal(stronger.customCards.length, 3);
  assert.equal(isDraftChanged(stronger, initial), true);
  assert.equal(
    isDraftChanged(putCustomCard(stronger, weapon(), 10), initial),
    false
  );

  const doubled = applyCategoryAction(initial, "WEAPON", "DOUBLE");
  assert.equal(doubled.weights.get("custom-blade"), 20);
  assert.equal(doubled.weights.get("custom-plate"), 10);
  const cleared = applyCategoryAction(doubled, "WEAPON", "CLEAR");
  assert.equal(cleared.weights.get("custom-blade"), 0);
  assert.equal(hasDraftProblems(draftProblems(cleared)), true);
  assert.equal(
    isDraftChanged(applyCategoryAction(cleared, "WEAPON", "RESTORE"), initial),
    false
  );
  // A custom weapon alone is enough to attack with.
  assert.equal(hasDraftProblems(draftProblems(initial)), false);

  const copy = newDeckDraft(deck, []);
  assert.deepEqual(copy.customCards, deck.customCards);
  assert.equal(copy.weights.get("custom-blade"), 10);
});

test("T-072 custom cards are duplicated under free names up to the limit", () => {
  let draft = editDeckDraft(customDeck());
  draft = duplicateCustomCard(draft, "custom-blade", "custom-b2");
  draft = duplicateCustomCard(draft, "custom-blade", "custom-b3");
  assert.deepEqual(
    sortedCustomCards(draft).map(({ name }) => name),
    ["霧の剣", "霧の剣2", "霧の剣3", "火の鎧", "霧の薬"]
  );
  assert.equal(draft.weights.get("custom-b3"), 10);
  const long = "あ".repeat(12);
  draft = putCustomCard(draft, armor({ name: long }), 1);
  draft = duplicateCustomCard(draft, "custom-plate", "custom-p2");
  assert.equal(draft.customCards.at(-1)?.name, `${"あ".repeat(11)}2`);

  for (let index = 0; draft.customCards.length < MAX_CUSTOM_CARDS; index += 1) {
    draft = duplicateCustomCard(draft, "custom-drink", `custom-d${index}`);
  }
  assert.equal(validateDeckPreset(deckFromDraft(draft, "user-a")).ok, true);
  assert.equal(
    duplicateCustomCard(draft, "custom-drink", "custom-more"),
    draft
  );
  assert.equal(
    putCustomCard(draft, goods({ cardDefinitionId: "custom-more" }), 1),
    draft
  );
  // Existing cards can still be changed.
  assert.notEqual(putCustomCard(draft, goods({ hp: 20 }), 1), draft);
  assert.match(
    renderCustomCardRows(draft),
    /data-custom-action="DUPLICATE" disabled/u
  );
});

test("T-072 card IDs are random and unique within the deck", () => {
  assert.match(createCustomCardId([]), /^custom-[0-9a-f]{16}$/u);
  const bytes = [1, 1, 2];
  const next = (size: number): Uint8Array =>
    new Uint8Array(size).fill(bytes.shift() ?? 0);
  const first = createCustomCardId([], next);
  assert.equal(createCustomCardId([first], next), `custom-${"02".repeat(8)}`);
});

test("T-072 decks with custom cards survive the store and JSON", () => {
  let text: string | null = null;
  const storage: DeckStorage = {
    getItem: () => text,
    setItem: (_key, value) => {
      text = value;
    }
  };
  const draft = putCustomCard(
    newDeckDraft(STANDARD_DECK_PRESET, []),
    weapon(),
    100
  );
  const withDraft = putCustomCard(draft, goods(), 0);
  const deck = deckFromDraft(withDraft, "user-a");
  assert.deepEqual(saveUserDeck(storage, deck), { ok: true });
  const saved = loadUserDecks(storage).decks[0];
  assert.ok(saved);
  assert.equal(isDraftChanged(editDeckDraft(saved), {
    ...withDraft,
    presetId: "user-a"
  }), false);
  const imported = importDeckText(exportDeckText(saved), "user-b");
  assert.ok(imported.ok);
  assert.deepEqual(imported.deck, { ...saved, presetId: "user-b" });
  assert.match(
    renderDeckList({ decks: [saved], unreadableCount: 0, available: true }),
    /238種類・自作カード2枚/u
  );
});

test("T-072 the editor lists custom cards with labelled controls", () => {
  const draft = setDraftWeight(
    editDeckDraft(customDeck()),
    "custom-drink",
    0
  );
  const html = renderDeckEditor(draft);
  assert.equal(html.match(/<input type="number"/gu)?.length, 240);
  assert.equal(html.match(/<label for="deck-card-custom-/gu)?.length, 3);
  assert.match(html, /水属性・攻8 \/ ダメージで霧・¥10/u);
  assert.match(html, /aria-label="霧の剣：複製"/u);
  assert.match(
    renderDeckEditor(newDeckDraft(STANDARD_DECK_PRESET, [])),
    /まだありません/u
  );
});

test("T-072 card texts prefer standard cards and use shared pictures", () => {
  const impostor = weapon({ cardDefinitionId: "bronze-club" });
  assert.equal(findCustomCard("bronze-club", [impostor]), undefined);
  assert.equal(cardText("bronze-club", [impostor]).name, "銅のこん棒");
  assert.deepEqual(cardText("custom-blade", CARDS), customCardText(weapon()));
  assert.deepEqual(cardText("custom-blade"), {
    name: "custom-blade",
    effect: ""
  });
  assert.equal(customCardSummary(goods()).includes("属性"), false);
  const art = renderCustomCardArt(armor(), "art");
  assert.match(art, /data-custom-art="ARMOR-FIRE"/u);
  assert.match(art, />自作</u);
  assert.equal(/<img|url\(|href=|src=/u.test(art), false);
  assert.equal(
    renderCustomCardArt(armor({ cardDefinitionId: "custom-x" }), "art"),
    art
  );
});

type Battle = { state: MatchState; actorId: string; targetId: string };

function battle(
  customCards: CustomCard[],
  actorHand: string[],
  targetHand: string[] = [],
  target: Partial<PlayerState> = {}
): Battle {
  const { state } = createMatch({
    matchId: "t072",
    seed: "t072",
    mode: "TRAINING",
    deck: customDeck(customCards),
    now: NOW,
    players: ["p1", "p2"].map((playerId) => ({
      playerId,
      displayName: playerId,
      controller: "HUMAN" as const
    }))
  });
  const actorId = state.activePlayerId;
  assert.ok(actorId);
  const targetId = actorId === "p1" ? "p2" : "p1";
  const hand = (ids: string[]): PlayerState["hand"] =>
    ids.map((cardDefinitionId, index) => ({
      instanceId: `i-${cardDefinitionId}-${index}`,
      cardDefinitionId,
      dreamDisguiseCardDefinitionId: null
    }));
  return {
    actorId,
    targetId,
    state: {
      ...state,
      players: {
        [actorId]: { ...state.players[actorId]!, hand: hand(actorHand) },
        [targetId]: {
          ...state.players[targetId]!,
          hand: hand(targetHand),
          ...target
        }
      }
    }
  };
}

type CommandBody<T> = T extends GameCommand
  ? Omit<T, "matchId" | "commandId" | "actorId" | "expectedRevision">
  : never;

function send(
  state: MatchState,
  actorId: string,
  body: CommandBody<GameCommand>
): CommandSuccess {
  const result = handleCommand(state, {
    ...body,
    matchId: state.matchId,
    commandId: `c-${state.revision}`,
    actorId,
    expectedRevision: state.revision
  } as GameCommand);
  if (!result.ok) throw new Error(result.message);
  return result;
}

/** Every screen of these events, until the presentation is over. */
function presentedScreens(
  events: readonly DomainEvent[],
  view: GameViewState,
  viewerId: string
): string[] {
  const visible = events.flatMap(
    (event) => projectDomainEvent(event, viewerId) ?? []
  );
  const ui = synchronizeUiState(initialUiState(), view);
  let now = 0;
  let queue = enqueuePresentationEvents(
    createPresentationQueue(),
    visible,
    view,
    now
  );
  const screens: string[] = [];
  while (queue.activeStep && screens.length < 1_000) {
    screens.push(renderBattleScreen(view, ui, {}, queue, now));
    now += 200;
    queue = advancePresentationClock(queue, now);
  }
  assert.equal(queue.activeStep, null);
  screens.push(renderBattleScreen(view, ui, {}, queue, now));
  return screens;
}

function region(html: string, name: string): string {
  const start = html.indexOf(`data-region="${name}"`);
  assert.ok(start >= 0);
  return html.slice(start, html.indexOf("</section>", start));
}

test("T-072 hand, hover and attack preview show custom cards", () => {
  const { state, actorId, targetId } = battle(
    [...CARDS, weapon({
      cardDefinitionId: "custom-add",
      name: "追い風",
      attack: 4,
      additive: true,
      calamity: null
    })],
    ["custom-blade", "custom-add", "custom-drink", "custom-plate"]
  );
  const view = projectGameView(state, actorId);
  const ui = synchronizeUiState(initialUiState(), view);
  const html = renderBattleScreen(view, ui, {}, null, 0, "custom-blade");
  const hand = region(html, "hand");
  assert.match(hand, /霧の剣<\/span><span class="sr-only">自作カード/u);
  assert.match(hand, /title="攻8 \/ ダメージで霧"/u);
  assert.match(hand, /data-card-element="WATER"/u);
  assert.match(hand, /data-custom-art="GOODS-PHYSICAL"/u);
  assert.equal(html.includes("/images/cards/custom-"), false);
  const detail = html.slice(html.indexOf("data-card-detail"));
  assert.match(detail, /gf-field-card__name">霧の剣</u);
  assert.match(detail, /gf-field-card__effect">攻8 \/ ダメージで霧</u);
  assert.match(detail, /gf-field-card__price">¥10</u);
  // An ID that the match does not define has no detail.
  assert.equal(
    renderBattleScreen(view, ui, {}, null, 0, "custom-other")
      .includes("data-card-detail"),
    false
  );

  const attacking = selectActionCard(ui, "i-custom-blade-0", view);
  assert.equal(actionPreview(attacking, view).attackPower, 8);
  assert.equal(actionPreview(attacking, view).element, "WATER");
  assert.deepEqual(attacking.selectedTargetIds, [targetId]);
  const added = selectActionCard(attacking, "i-custom-add-1", view);
  assert.equal(actionPreview(added, view).attackPower, 12);
  const composed = region(renderBattleScreen(view, added), "action");
  assert.match(composed, /霧の剣/u);
  assert.match(composed, /追い風/u);

  // Helpful goods are used on oneself unless another target is chosen.
  const healing = selectActionCard(ui, "i-custom-drink-2", view);
  assert.deepEqual(healing.selectedTargetIds, [actorId]);
});

test("T-072 attack, reaction and result screens show custom cards", () => {
  const strong = weapon({ attack: 30, element: "PHYSICAL" });
  const { state, actorId, targetId } = battle(
    [strong, armor(), goods()],
    ["custom-blade"],
    ["custom-plate"],
    { hp: 5 }
  );
  const attack = send(state, actorId, {
    type: "DECLARE_ACTION",
    cardInstanceIds: ["i-custom-blade-0"],
    targetPlayerId: targetId
  });
  const reacting = projectGameView(attack.state, targetId);
  const ui = synchronizeUiState(initialUiState(), reacting);
  assert.equal(ui.mode, "COMPOSING_REACTION");
  const defending = selectDefenseCard(ui, "i-custom-plate-0", reacting);
  assert.equal(reactionPreview(defending, reacting).totalDefense, 6);
  const html = renderBattleScreen(reacting, defending);
  assert.match(region(html, "action"), /霧の剣/u);
  assert.match(region(html, "response"), /火の鎧/u);

  assert.equal(attack.state.pendingAction?.kind, "ATTACK");
  if (attack.state.pendingAction?.kind !== "ATTACK") return;
  const finished = send(attack.state, targetId, {
    type: "DECLARE_REACTION",
    reactionId: attack.state.pendingAction.attack.reactionId,
    defenseCardInstanceIds: ["i-custom-plate-0"]
  });
  assert.equal(finished.state.phase, "MATCH_ENDED");
  // The queue still plays the attack after the match is over.
  for (const viewer of [actorId, targetId, null]) {
    const view = projectGameView(finished.state, viewer);
    const screens = presentedScreens(
      [...attack.events, ...finished.events],
      view,
      viewer ?? "nobody"
    );
    const actions = screens.map((screen) => region(screen, "action"));
    assert.ok(actions.some((action) =>
      action.includes("霧の剣") && action.includes("火の鎧")
    ));
    assert.match(screens.at(-1) ?? "", /data-winner-player-ids="p\d"/u);
    for (const screen of screens) {
      assert.equal(/>custom-|\/custom-/u.test(screen), false);
    }
  }
});

test("T-072 trades show custom products to both sides", () => {
  const { state, actorId, targetId } = battle(
    CARDS,
    ["sell", "custom-drink"]
  );
  const sale = send(state, actorId, {
    type: "SELL_CARD",
    cardInstanceId: "i-sell-0",
    productCardInstanceId: "i-custom-drink-1",
    targetPlayerId: targetId
  });
  const pending = projectGameView(sale.state, targetId);
  assert.match(
    region(
      renderBattleScreen(pending, synchronizeUiState(initialUiState(), pending)),
      "action"
    ),
    /霧の薬/u
  );
  assert.ok(
    presentedScreens(sale.events, pending, targetId)
      .some((screen) => region(screen, "action").includes("霧の薬"))
  );

  const offered = battle(CARDS, ["buy"], ["custom-blade"]);
  const buy = send(offered.state, offered.actorId, {
    type: "DECLARE_BUY",
    cardInstanceId: "i-buy-0",
    targetPlayerId: offered.targetId
  });
  let current = buy.state;
  if (current.pendingAction?.kind === "ATTACK") {
    current = send(current, offered.targetId, {
      type: "DECLARE_REACTION",
      reactionId: current.pendingAction.attack.reactionId,
      defenseCardInstanceIds: []
    }).state;
  }
  const buyer = projectGameView(current, offered.actorId);
  assert.ok(buyer.self?.tradeConfirmation);
  const html = renderBattleScreen(
    buyer,
    synchronizeUiState(initialUiState(), buyer)
  );
  assert.match(region(html, "response"), /からの商品 霧の剣/u);
  assert.match(region(html, "action"), /gf-trade-swap__product[\s\S]*霧の剣/u);
});

test("T-072 hostile names are escaped on every screen", () => {
  for (const name of HOSTILE_NAMES) {
    const cards = [weapon({ name }), armor({ name: `${name.slice(0, 11)}2` })];
    const deck = customDeck(cards);
    const draft = editDeckDraft(deck);
    const summary = {
      presetId: "user-custom",
      name: deck.name,
      description: "",
      contentKey: "key"
    };
    const { state, actorId } = battle(cards, ["custom-blade", "custom-plate"]);
    const view = projectGameView(state, actorId);
    const ui = selectActionCard(
      synchronizeUiState(initialUiState(), view),
      "i-custom-blade-0",
      view
    );
    for (const html of [
      renderDeckEditor(draft),
      renderCustomCardForm(customCardForm(cards[0]!, 1), false),
      renderCustomCardPreview(cards[0]!),
      renderDeckContents(deck.cards, deck.customCards),
      renderLobbyDeck(summary, {
        editable: true,
        contentsOpen: true,
        contents: { ...summary, cards: deck.cards, customCards: cards },
        userDecks: [deck]
      }),
      renderBattleScreen(view, ui, {}, null, 0, "custom-blade")
        .replace(/<style>[\s\S]*?<\/style>/u, "")
    ]) {
      assertEscaped(html, name);
      assert.match(html, /&(?:lt|gt|quot|amp|#39);/u);
    }
  }
});

test("T-072 the lobby explains custom cards to guests", () => {
  const cards = [weapon(), armor(), goods()];
  const html = renderDeckContents(
    [
      { cardDefinitionId: "bronze-club", weight: 60 },
      { cardDefinitionId: "custom-blade", weight: 30 },
      { cardDefinitionId: "silver-club", weight: 10 }
    ],
    cards
  );
  assert.match(html, /武器\s*<small>3種 100\.0%/u);
  assert.match(
    html,
    /銅のこん棒[\s\S]*60\.0%[\s\S]*霧の剣<span class="gf-custom-mark">自作<\/span>[\s\S]*水属性・攻8 \/ ダメージで霧・¥10[\s\S]*30\.0%[\s\S]*銀のこん棒/u
  );
  assert.equal(html.match(/gf-custom-mark/gu)?.length, 1);
});

test("T-072 the lobby compares only the custom cards a room shows", () => {
  const cards = [{ cardDefinitionId: "custom-blade", weight: 10 }];
  const deck = customDeck([weapon(), goods()], cards);
  const summary = {
    presetId: deck.presetId,
    name: deck.name,
    description: deck.description,
    contentKey: "key"
  };
  const selected = (saved: CustomCardsDeckPreset): boolean =>
    /value="user-custom" selected/u.test(renderLobbyDeck(summary, {
      editable: true,
      contentsOpen: false,
      contents: { ...summary, cards: deck.cards, ...grantableCustomCards(deck) },
      userDecks: [saved]
    }));
  assert.equal(selected(deck), true);
  // Drafts are unknown to the room, so changing them changes nothing.
  assert.equal(selected(customDeck([weapon(), goods({ hp: 20 })], cards)), true);
  assert.equal(selected(customDeck([weapon({ attack: 9 }), goods()], cards)), false);
  assert.equal(selected(customDeck([weapon({ name: "別の剣" })], cards)), false);

  assert.equal(sameCustomCards([weapon(), armor()], [armor(), weapon()]), true);
  assert.equal(sameCustomCards([weapon()], [weapon(), armor()]), false);
});

test("T-072 custom cards do not change standard screens and sounds", () => {
  const { state } = createMatch({
    matchId: "standard",
    seed: "standard",
    mode: "TRAINING",
    now: NOW,
    players: ["p1", "p2"].map((playerId) => ({ playerId, displayName: playerId }))
  });
  const view = projectGameView(state, "p1");
  assert.equal("customCards" in view, false);
  const ui = synchronizeUiState(initialUiState(), view);
  const hovered = view.self?.hand[0]?.cardDefinitionId ?? null;
  const html = renderBattleScreen(view, ui, {}, null, 0, hovered);
  assert.equal(/自作|data-custom-art/u.test(html), false);
  assert.equal(
    renderBattleScreen({ ...view, customCards: CARDS }, ui, {}, null, 0, hovered),
    html
  );

  // Only standard armor can harm its user, also next to custom armor.
  const reaction = (ids: string[]): DomainEvent => ({
    type: "REACTION_DECLARED",
    eventSeq: 1,
    playerId: "p1",
    defenseCardDefinitionIds: ids
  } as unknown as DomainEvent);
  const dream = {
    type: "CALAMITY_APPLIED",
    eventSeq: 2,
    playerId: "p1",
    calamity: "DREAM"
  } as unknown as DomainEvent;
  assert.equal(isDefensePenalty(dream, [reaction(["custom-plate"])], CARDS), false);
  assert.equal(
    isDefensePenalty(dream, [reaction(["custom-plate", "dreaming-hat"])], CARDS),
    isDefensePenalty(dream, [reaction(["dreaming-hat"])])
  );
});
