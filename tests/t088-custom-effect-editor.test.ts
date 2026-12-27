import assert from "node:assert/strict";
import test from "node:test";

import { renderBattleScreen } from "../packages/client/src/battle-screen.ts";
import {
  customCardSummary,
  renderCustomCardArt
} from "../packages/client/src/card-view.ts";
import {
  checkCustomCardForm,
  CUSTOM_KIND_LABELS,
  customCardForm,
  kindChangeNote,
  newCustomCardForm,
  renderCustomCardExamples,
  renderCustomCardForm,
  renderCustomCardPreview,
  renderKindFields
} from "../packages/client/src/custom-card-editor.ts";
import type { CustomCardForm } from "../packages/client/src/custom-card-editor.ts";
import { CUSTOM_CARD_EXAMPLES } from "../packages/client/src/custom-card-examples.ts";
import { customCardStrength } from "../packages/client/src/custom-card-strength.ts";
import {
  runCardTrial,
  trialScenes
} from "../packages/client/src/custom-card-trial.ts";
import type { TrialEngine } from "../packages/client/src/custom-card-trial.ts";
import {
  applyEffectCommand,
  effectChoices,
  effectForms,
  newEffectForm,
  renderEffectForms,
  setEffectControl
} from "../packages/client/src/custom-effect-form.ts";
import type { EffectForm } from "../packages/client/src/custom-effect-form.ts";
import {
  deckFromDraft,
  duplicateCustomCard,
  editDeckDraft,
  exampleCardForm,
  isDraftChanged,
  newDeckDraft,
  putCustomCard,
  renderDeckEditor,
  renderDeckList
} from "../packages/client/src/deck-editor.ts";
import {
  exportDeckText,
  importDeckText,
  loadUserDecks,
  saveUserDeck
} from "../packages/client/src/deck-store.ts";
import type { DeckStorage } from "../packages/client/src/deck-store.ts";
import {
  DECK_ISSUE_TEXT,
  sameCustomCards
} from "../packages/client/src/deck-view.ts";
import { renderDeckContents } from "../packages/client/src/online-lobby.ts";
import {
  initialUiState,
  synchronizeUiState
} from "../packages/client/src/ui-machine.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { projectGameView } from "../packages/server/src/projection.ts";
import {
  checkCustomCards,
  customCardElements,
  customCardKind,
  versionedCustomCards
} from "../packages/shared/src/custom-card.ts";
import type {
  CustomCard,
  CustomCardKind
} from "../packages/shared/src/custom-card.ts";
import {
  CUSTOM_EFFECT_ACTION_KINDS,
  CUSTOM_EFFECT_WHENS_BY_CATEGORY
} from "../packages/shared/src/custom-effect.ts";
import type { CustomEffect } from "../packages/shared/src/custom-effect.ts";
import {
  STANDARD_DECK_PRESET,
  validateDeckPreset
} from "../packages/shared/src/deck-preset.ts";
import type { DeckPreset } from "../packages/shared/src/deck-preset.ts";

const ENGINE: TrialEngine = { createMatch, handleCommand };
const KINDS = Object.keys(CUSTOM_KIND_LABELS) as CustomCardKind[];
/** The kinds that can have assembled effects. */
const EFFECT_KINDS = KINDS.filter((kind) =>
  CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind].length > 0
);
const EXAMPLES = CUSTOM_CARD_EXAMPLES.map(({ card }) => card);
const PLAIN: CustomCard = {
  cardDefinitionId: "custom-plain",
  name: "ただの盾",
  category: "ARMOR",
  element: "PHYSICAL",
  price: 3,
  defense: 4
};

function deckOf(customCards: CustomCard[]): DeckPreset {
  const checked = validateDeckPreset({
    ...STANDARD_DECK_PRESET,
    presetId: "user-t088",
    name: "効果のデッキ",
    cards: [
      { cardDefinitionId: "bronze-club", weight: 5 },
      ...customCards.map(({ cardDefinitionId }) =>
        ({ cardDefinitionId, weight: 3 })
      )
    ],
    ...versionedCustomCards(customCards)
  });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return checked.preset;
}

function memoryStorage(): DeckStorage {
  let text: string | null = null;
  return {
    getItem: () => text,
    setItem: (_key, value) => {
      text = value;
    }
  };
}

function formOf(
  kind: CustomCardKind,
  overrides: Partial<CustomCardForm> = {}
): CustomCardForm {
  return {
    ...newCustomCardForm(kind, "custom-new"),
    name: "新しい札",
    effects: EFFECT_KINDS.includes(kind) ? [newEffectForm(kind)] : [],
    // These two forms of miracle consist of specials.
    specials: kind === "DEFENSE_MIRACLE"
      ? ["BLOCK_WEAPON"]
      : kind === "SUPPORT_MIRACLE" ? ["DOUBLE_ATTACK"] : [],
    ...overrides
  };
}

function exampleNamed(name: string): CustomCard {
  const card = EXAMPLES.find((example) => example.name === name);
  if (!card) throw new Error(`No example ${name}`);
  return card;
}

test("T-088 decks with effects and miracles lose nothing on any way", () => {
  const deck = deckOf([...EXAMPLES, PLAIN]);
  assert.equal(deck.schemaVersion, 3);
  // Opening and saving without a change.
  const draft = editDeckDraft(deck);
  assert.equal(draft.customCards.length, EXAMPLES.length + 1);
  assert.equal(isDraftChanged(draft, editDeckDraft(deck)), false);
  const storage = memoryStorage();
  assert.deepEqual(
    saveUserDeck(storage, deckFromDraft(draft, deck.presetId)),
    { ok: true }
  );
  assert.deepEqual(loadUserDecks(storage).decks, [deck]);
  // Export and import, and a copy as a new deck.
  const imported = importDeckText(exportDeckText(deck), "user-other");
  assert.ok(imported.ok);
  assert.deepEqual(imported.deck, { ...deck, presetId: "user-other" });
  const copy = deckFromDraft(
    { ...newDeckDraft(deck, []), name: deck.name },
    deck.presetId
  );
  assert.deepEqual(validateDeckPreset(copy), { ok: true, preset: deck });
  // Every card through its form, and as a duplicate.
  assert.ok(deck.schemaVersion === 3);
  for (const card of deck.customCards) {
    const { result } = checkCustomCardForm(customCardForm(card, 3), []);
    assert.ok(result, card.name);
    assert.equal(sameCustomCards([result.card], [card]), true, card.name);
    const doubled = duplicateCustomCard(
      draft,
      card.cardDefinitionId,
      "custom-copy"
    ).customCards.at(-1);
    assert.deepEqual(doubled, {
      ...card,
      cardDefinitionId: "custom-copy",
      name: doubled?.name
    });
  }
  assert.match(
    renderDeckList({ decks: [deck], unreadableCount: 0, available: true }),
    /自作カード13枚/u
  );
});

test("T-088 decks keep the oldest version that can hold them", () => {
  const empty = editDeckDraft(deckOf([EXAMPLES[0]!]));
  const versionOf = (customCards: CustomCard[]): number =>
    deckFromDraft({ ...empty, customCards }, "user-a").schemaVersion;
  assert.equal(versionOf([]), 1);
  assert.equal(versionOf([PLAIN]), 2);
  assert.equal(versionOf([{ ...PLAIN, effects: [], imageId: null }]), 2);
  assert.equal(versionOf([PLAIN, EXAMPLES[0]!]), 3);
  const saved = deckFromDraft(
    { ...empty, customCards: [{ ...PLAIN, effects: [], imageId: null }] },
    "user-a"
  );
  assert.ok(saved.schemaVersion !== 1);
  assert.deepEqual(saved.customCards, [PLAIN]);
  // A miracle needs version 3 even without effects.
  const { result } = checkCustomCardForm(
    formOf("ATTACK_MIRACLE", { effects: [] }),
    []
  );
  assert.ok(result);
  assert.equal(versionOf([result.card]), 3);
});

test("T-088 custom cards are compared by their contents", () => {
  const card = EXAMPLES[8]!;
  const reversed = Object.fromEntries(
    Object.entries(structuredClone(card)).reverse()
  ) as unknown as CustomCard;
  assert.equal(sameCustomCards([card, PLAIN], [PLAIN, reversed]), true);
  assert.equal(
    sameCustomCards([PLAIN], [{ ...PLAIN, effects: [], imageId: null }]),
    true
  );
  const changed = structuredClone(card);
  changed.effects![0]!.conditions = [];
  assert.equal(sameCustomCards([card], [changed]), false);
  assert.equal(sameCustomCards([card, card], [card, PLAIN]), false);
  // The order of effects and actions matters to the rules.
  const twoEffects = exampleNamed("恵みの雨");
  assert.equal(
    sameCustomCards([twoEffects], [{
      ...twoEffects,
      effects: twoEffects.effects!.toReversed()
    } as CustomCard]),
    false
  );
});

/** Every value that the selects of the rendered effects offer. */
function offered(
  html: string
): Array<{ path: string; control: string; values: string[] }> {
  return [...html.matchAll(
    /<select id="[^"]*" data-effect-path="([^"]*)"\s+data-effect-control="(\w+)"[^>]*>(.*?)<\/select>/gsu
  )].map(([, path = "", control = "", options = ""]) => ({
    path,
    control,
    values: [...options.matchAll(/value="([^"]*)"/gu)].map(
      ([, value = ""]) => value
    )
  }));
}

test("T-088 every offered choice makes a valid card", () => {
  const seen = new Set<string>();
  const valid = (kind: CustomCardKind, effects: readonly EffectForm[]): void => {
    const check = checkCustomCardForm(formOf(kind, { effects }), []);
    assert.ok(
      check.result,
      `${kind} ${JSON.stringify(effects)} ${JSON.stringify([...check.effectProblems])}`
    );
  };
  for (const kind of KINDS) {
    for (const element of customCardElements(kind)) {
      assert.ok(checkCustomCardForm(formOf(kind, { element }), []).result);
    }
    if (!EFFECT_KINDS.includes(kind)) continue;
    for (const [when] of effectChoices(newEffectForm(kind), kind).whens) {
      const base = { ...newEffectForm(kind), when };
      for (const [target] of effectChoices(base, kind).targets) {
        const aimed = { ...base, target };
        const { actionKinds, conditionKinds } = effectChoices(aimed, kind);
        for (const [action] of actionKinds) {
          for (const [condition] of conditionKinds(0)) {
            const [effect] = setEffectControl(
              setEffectControl(
                applyEffectCommand([aimed], "ADD_CONDITION", "0", kind)
                  .effects,
                "0.conditions.0",
                "kind",
                condition
              ),
              "0.actions.0",
              "kind",
              action
            );
            assert.ok(effect);
            valid(kind, [effect]);
            for (const { path, control, values } of offered(
              renderEffectForms([effect], kind)
            )) {
              // These change what else is offered, as the loops above do.
              if (["when", "target", "kind"].includes(control)) continue;
              for (const value of values) {
                valid(kind, setEffectControl([effect], path, control, value));
                seen.add(`${path}.${control}.${value}`);
              }
            }
          }
          seen.add(action);
        }
      }
      seen.add(`${kind}.${when}`);
    }
  }
  for (const action of CUSTOM_EFFECT_ACTION_KINDS) assert.ok(seen.has(action));
  for (const kind of KINDS) {
    for (const when of CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind]) {
      assert.ok(seen.has(`${kind}.${when}`));
    }
  }
  for (const value of ["DAMAGE", "OWN_MP", "TARGET_CALAMITIES", "SURVIVORS"]) {
    assert.ok(seen.has(`0.actions.0.base.${value}`), value);
  }
});

test("T-088 choices that do not fit are not offered", () => {
  const values = (options: ReadonlyArray<readonly [string, string]>): string[] =>
    options.map(([value]) => value);
  const finished: EffectForm = {
    ...newEffectForm("WEAPON"),
    when: "ATTACK_FINISHED"
  };
  const late = effectChoices(finished, "WEAPON");
  assert.equal(values(late.targets).includes("OPPONENT"), false);
  assert.deepEqual(values(late.whos), ["SELF"]);
  assert.equal(values(late.bases).includes("DAMAGE"), false);
  assert.ok(
    values(effectChoices(newEffectForm("WEAPON"), "WEAPON").bases)
      .includes("DAMAGE")
  );
  const own = effectChoices(newEffectForm("GOODS"), "GOODS");
  assert.equal(
    values(own.actionKinds).some((kind) => kind.startsWith("STEAL")),
    false
  );
  const lucky = applyEffectCommand(
    applyEffectCommand([newEffectForm("GOODS")], "ADD_CONDITION", "0", "GOODS")
      .effects,
    "ADD_CONDITION",
    "0",
    "GOODS"
  ).effects[0]!;
  assert.deepEqual(lucky.conditions.map(({ kind }) => kind), [
    "RESOURCE",
    "CHANCE"
  ]);
  const { conditionKinds } = effectChoices(lucky, "GOODS");
  assert.equal(values(conditionKinds(0)).includes("CHANCE"), false);
  assert.ok(values(conditionKinds(1)).includes("CHANCE"));
});

test("T-088 entries are added, moved and removed within the limits", () => {
  const kind = "GOODS";
  let effects: readonly EffectForm[] = [];
  for (const expected of [1, 2, 3, 3]) {
    effects = applyEffectCommand(effects, "ADD_EFFECT", "", kind).effects;
    assert.equal(effects.length, expected);
  }
  for (const expected of [2, 3, 3]) {
    effects = applyEffectCommand(effects, "ADD_ACTION", "1", kind).effects;
    assert.equal(effects[1]?.actions.length, expected);
  }
  for (const expected of [1, 2, 2]) {
    effects = applyEffectCommand(effects, "ADD_CONDITION", "1", kind).effects;
    assert.equal(effects[1]?.conditions.length, expected);
  }
  assert.ok(checkCustomCardForm(formOf(kind, { effects }), []).result);
  effects = setEffectControl(effects, "1.actions.2", "value", "9");
  const moved = applyEffectCommand(effects, "UP", "1.actions.2", kind);
  assert.equal(moved.path, "1.actions.1");
  assert.equal(moved.effects[1]?.actions[1]?.value, "9");
  const front = applyEffectCommand(moved.effects, "UP", "1", kind);
  assert.deepEqual([front.path, front.effects[0]], ["0", moved.effects[1]]);
  // Nothing moves past the ends.
  assert.deepEqual(
    applyEffectCommand(front.effects, "UP", "0", kind).effects,
    front.effects
  );
  const removed = applyEffectCommand(front.effects, "REMOVE", "0.actions.1", kind);
  assert.equal(
    removed.effects[0]?.actions.some(({ value }) => value === "9"),
    false
  );
  assert.equal(
    applyEffectCommand(removed.effects, "REMOVE", "0", kind).effects.length,
    2
  );
});

test("T-088 changing the kind drops nothing and says what to correct", () => {
  const armor = customCardForm(exampleNamed("いばらの鎧"), 5);
  const weapon = { ...armor, kind: "WEAPON" as const };
  const check = checkCustomCardForm(weapon, []);
  assert.equal(check.result, null);
  assert.match(
    check.effectProblems.get("0")?.[0]?.text ?? "",
    /使えない「いつ」/u
  );
  assert.equal(check.effectProblems.get("0")?.[0]?.control, "when");
  assert.match(kindChangeNote(weapon, check), /武器に変えた.*効果1/u);
  assert.match(
    renderEffectForms(weapon.effects, "WEAPON"),
    /value="DEFENDED" selected>防御に使ったとき（ここでは使えない）/u
  );
  // Going back brings the same card back.
  assert.deepEqual(
    checkCustomCardForm({ ...weapon, kind: "ARMOR" }, []).result?.card,
    exampleNamed("いばらの鎧")
  );
  const dark = formOf("WEAPON", { element: "DARK", effects: [] });
  const asArmor = { ...dark, kind: "ARMOR" as const };
  assert.match(renderKindFields(asArmor), /闇（防具では使えない）/u);
  assert.match(
    kindChangeNote(asArmor, checkCustomCardForm(asArmor, [])),
    /属性/u
  );
  // Goods have no element to choose, so the earlier one does no harm.
  assert.equal(
    checkCustomCardForm({ ...dark, kind: "GOODS" }, []).result?.card.element,
    "PHYSICAL"
  );
});

test("T-088 every problem is explained at its entry in Japanese", () => {
  for (const [code, text] of Object.entries(DECK_ISSUE_TEXT)) {
    assert.match(text, /[ぁ-ん].*。$/u, code);
  }
  const effect: EffectForm = {
    ...newEffectForm("GOODS"),
    conditions: effectForms([{
      when: "USED",
      target: "SELF",
      conditions: [
        { kind: "RESOURCE", who: "SELF", resource: "HP", compare: "AT_MOST", value: 10 },
        { kind: "RESOURCE", who: "SELF", resource: "HP", compare: "AT_LEAST", value: 20 }
      ],
      actions: []
    }])[0]!.conditions
  };
  const problemsAt = (
    form: EffectForm,
    path: string,
    kind: CustomCardKind = "GOODS"
  ): string[] =>
    (checkCustomCardForm(formOf(kind, { effects: [form] }), [])
      .effectProblems.get(path) ?? []).map(({ control }) => String(control));
  assert.deepEqual(problemsAt(effect, "0.conditions.1"), ["kind"]);
  const [first] = effect.conditions;
  assert.deepEqual(problemsAt({
    ...effect,
    conditions: [first!, first!]
  }, "0.conditions.1"), ["kind"]);
  for (const value of ["", "?", "1.5", "0", "31", "-1"]) {
    const [broken] = setEffectControl(
      [newEffectForm("GOODS")],
      "0.actions.0",
      "value",
      value
    );
    assert.deepEqual(problemsAt(broken!, "0.actions.0"), ["value"], value);
  }
  const steal = setEffectControl(
    [newEffectForm("GOODS")],
    "0.actions.0",
    "kind",
    "STEAL_CARDS"
  )[0]!;
  assert.deepEqual(problemsAt(steal, "0.actions.0"), ["kind"]);
  // A spell without effects does nothing.
  const spell = checkCustomCardForm(formOf("EFFECT_MIRACLE", { effects: [] }), []);
  assert.match(spell.problems.get("effects") ?? "", /効果を1つ以上/u);
  for (const mpCost of ["1", "31", "", "x"]) {
    assert.match(
      checkCustomCardForm(formOf("ATTACK_MIRACLE", { mpCost }), [])
        .problems.get("mpCost") ?? "",
      /2～30/u
    );
  }
});

test("T-088 the form has three labelled sections and no dead controls", () => {
  const html = renderCustomCardForm(
    customCardForm(exampleNamed("濃霧の波"), 5),
    true
  );
  assert.deepEqual(
    [...html.matchAll(/data-custom-tab="(\w+)"/gu)].map(([, id]) => id),
    ["basic", "effects", "art"]
  );
  const art = html.slice(html.indexOf('id="custom-panel-art"'));
  assert.match(art, /共通の絵が使われます/u);
  // Nothing can be cropped or removed before there is an image.
  assert.match(art, /data-custom-image-remove hidden/u);
  assert.match(art, /data-custom-crop hidden/u);
  const ids = [...html.matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, refs = ""] of html.matchAll(/aria-describedby="([^"]+)"/gu)) {
    for (const id of refs.split(" ")) assert.ok(ids.includes(id), id);
  }
});

test("T-088 the examples are valid, different and can be added together", () => {
  assert.equal(EXAMPLES.length, 12);
  assert.deepEqual(checkCustomCards(EXAMPLES, 3).issues, []);
  assert.deepEqual(
    new Set(EXAMPLES.map(customCardKind)),
    new Set(KINDS)
  );
  // No two of them do the same things to the same people.
  const characters = EXAMPLES.map(({ category, effects, specials }) =>
    JSON.stringify([category, specials, effects?.map(({ when, target, actions }) =>
      [when, target, actions.map(({ kind }) => kind)]
    )])
  );
  assert.equal(new Set(characters).size, EXAMPLES.length);
  let draft = newDeckDraft(STANDARD_DECK_PRESET, []);
  for (let round = 0; round < 2; round += 1) {
    for (const [index, example] of EXAMPLES.entries()) {
      if (draft.customCards.length >= 20) break;
      const form = exampleCardForm(draft, example, `custom-e${round}x${index}`);
      const { result } = checkCustomCardForm(form, draft.customCards);
      assert.ok(result, example.name);
      draft = putCustomCard(draft, result.card, result.weight);
    }
  }
  assert.equal(draft.customCards.length, 20);
  assert.equal(validateDeckPreset(deckFromDraft(draft, "user-a")).ok, true);
  assert.equal(
    renderCustomCardExamples().match(/data-custom-example=/gu)?.length,
    12
  );
});

test("T-088 the strength guide follows its written formula", () => {
  const base = { ...PLAIN };
  const strength = (card: CustomCard) => customCardStrength(card);
  assert.deepEqual(strength(base), { score: 4, label: "ひかえめ" });
  const withEffect = (effect: Partial<CustomEffect>): CustomCard => ({
    ...base,
    effects: [{
      when: "DEFENDED",
      conditions: [],
      target: "OPPONENT",
      actions: [{
        kind: "CHANGE_RESOURCE",
        resource: "HP",
        direction: "LOSE",
        amount: { base: "FIXED", value: 10 }
      }],
      ...effect
    }],
    imageId: null
  });
  // 4 + 10
  assert.equal(strength(withEffect({})).score, 14);
  // 4 + 10 x 50%
  assert.equal(
    strength(withEffect({ conditions: [{ kind: "CHANCE", percent: 50 }] })).score,
    9
  );
  // 4 + 10 x 2 enemies
  assert.equal(strength(withEffect({ target: "ALL_ENEMIES" })).score, 24);
  assert.deepEqual(
    strength(withEffect({ target: "SELF" })),
    { score: -6, label: "自分に不利" }
  );
  // A larger number never makes a harmful card look weaker.
  let last = -Infinity;
  for (let value = 1; value <= 30; value += 1) {
    const { score } = strength(withEffect({
      actions: [{
        kind: "STEAL_RESOURCE",
        resource: "HP",
        amount: { base: "FIXED", value }
      }]
    }));
    assert.ok(score >= last);
    last = score;
  }
  for (const card of EXAMPLES) assert.ok(Number.isInteger(strength(card).score));
});

function tried(card: CustomCard, scene = "NORMAL", attempt = 1): string[] {
  const result = runCardTrial(ENGINE, card, scene, attempt);
  assert.ok(result.ok, card.name);
  return result.lines;
}

test("T-088 the last finished card stays in sight while correcting", () => {
  const card = exampleNamed("吸血の牙");
  const stale = renderCustomCardPreview(null, card);
  assert.match(stale, /直す前の見本/u);
  assert.ok(stale.includes("吸血の牙"));
  assert.match(renderCustomCardPreview(null), /直すと/u);
});

test("T-088 a trial tells what one use does", () => {
  assert.deepEqual(tried(exampleNamed("吸血の牙")), [
    "敵A：8ダメージ",
    "効果1が発動",
    "あなた：HP+4"
  ]);
  assert.deepEqual(tried(exampleNamed("いばらの鎧")), [
    "あなた：0ダメージ",
    "効果1が発動",
    "敵A：HP-4"
  ]);
  assert.deepEqual(tried(exampleNamed("恵みの雨")), [
    "あなた：MP6を払う",
    "効果1が発動",
    "あなた：HP+5",
    "敵A：HP+5",
    "敵B：HP+5",
    "効果2が発動（変化なし）"
  ]);
  // The condition holds in the pinch only.
  assert.match(tried(exampleNamed("背水の刃")).at(-1) ?? "", /効果1は.*条件に合わず/u);
  assert.ok(
    tried(exampleNamed("背水の刃"), "PINCH").includes("効果1が発動")
  );
  assert.match(
    tried(exampleNamed("瞑想の盾"), "NORMAL_HURT").join(),
    /あなた：5ダメージ.*起きなかった/u
  );
  // The luck depends on nothing but the number of the attempt.
  const wave = exampleNamed("濃霧の波");
  const results = Array.from({ length: 12 }, (_, index) =>
    tried(wave, "NORMAL", index + 1).join()
  );
  assert.ok(new Set(results).size > 1);
  assert.equal(tried(wave, "NORMAL", 3).join(), results[2]);
});

test("T-088 every kind of effect can be tried in every scene", () => {
  for (const kind of KINDS) {
    const elements = customCardElements(kind);
    if (!EFFECT_KINDS.includes(kind)) continue;
    for (const [when] of effectChoices(newEffectForm(kind), kind).whens) {
      const base = { ...newEffectForm(kind), when };
      for (const [target] of effectChoices(base, kind).targets) {
        const aimed = { ...base, target };
        effectChoices(aimed, kind).actionKinds.forEach(([action], index) => {
          const { preview } = checkCustomCardForm(formOf(kind, {
            name: "",
            element: elements[index % elements.length]!,
            hitRate: "50",
            defense: "30",
            mpCost: "30",
            effects: setEffectControl([aimed], "0.actions.0", "kind", action)
          }), []);
          assert.ok(preview);
          for (const { id } of trialScenes(kind)) {
            assert.ok(tried(preview, id).length > 0);
          }
        });
      }
    }
  }
});

test("T-088 a trial refuses bad input and never runs on", () => {
  const broken = {
    ...exampleNamed("吸血の牙"),
    attack: 99
  } as CustomCard;
  assert.equal(runCardTrial(ENGINE, broken, "NORMAL").ok, false);
  assert.equal(
    runCardTrial(ENGINE, exampleNamed("吸血の牙"), "nowhere").ok,
    true
  );
  // Rules that kept asking for answers would be given up on.
  let commands = 0;
  const endless: TrialEngine = {
    createMatch,
    handleCommand(state, command) {
      commands += 1;
      const result = handleCommand(state, command);
      return commands === 1 || !result.ok
        ? result
        : { ...result, state, events: [] };
    }
  };
  assert.equal(
    runCardTrial(endless, exampleNamed("吸血の牙"), "NORMAL").ok,
    false
  );
  assert.ok(commands < 100);
  const card = structuredClone(exampleNamed("恵みの雨"));
  runCardTrial(ENGINE, card, "NORMAL");
  assert.deepEqual(card, exampleNamed("恵みの雨"));
});

test("T-088 miracles are shown with their MP on every screen", () => {
  const wave = exampleNamed("濃霧の波");
  const rain = exampleNamed("恵みの雨");
  assert.match(customCardSummary(wave), /^水属性・攻6.*・MP8$/u);
  assert.match(customCardSummary(rain), /^使ったとき.*・MP6$/u);
  const art = renderCustomCardArt(wave, "art");
  assert.match(art, /data-custom-art="MIRACLE-WATER"/u);
  const deck = deckOf([wave, rain]);
  const { state } = createMatch({
    matchId: "t088",
    seed: "t088",
    mode: "TRAINING",
    deck,
    players: ["p1", "p2"].map((playerId) => ({ playerId, displayName: playerId }))
  });
  const self = state.players.p1!;
  const view = projectGameView({
    ...state,
    players: {
      ...state.players,
      p1: {
        ...self,
        hand: [{
          instanceId: "h1",
          cardDefinitionId: wave.cardDefinitionId,
          dreamDisguiseCardDefinitionId: null
        }],
        learnedMiracles: [{
          learnedMiracleId: "l1",
          cardDefinitionId: rain.cardDefinitionId
        }]
      }
    }
  }, "p1");
  const battle = renderBattleScreen(
    view,
    synchronizeUiState(initialUiState(), view),
    {},
    null,
    0,
    rain.cardDefinitionId
  );
  assert.match(battle, /gf-field-card__cost">MP6</u);
  // The small card only hints at the effects, and names them all on hover.
  assert.match(battle, /title="使ったとき[^"]*"\s+data-custom-effects="true">効果</u);
  const screens = [
    renderDeckContents(deck.cards, [wave, rain]),
    renderDeckEditor(editDeckDraft(deck)),
    renderCustomCardPreview(rain),
    battle
  ];
  for (const html of screens) {
    assert.equal(html.includes("undefined"), false);
    assert.ok(html.includes("恵みの雨"));
  }
});

test("T-088 hostile names and values never become markup", () => {
  const name = `"><img src=>`;
  const card = { ...exampleNamed("恵みの雨"), name } as CustomCard;
  const hostile = formOf("WEAPON", {
    name,
    price: name,
    element: name,
    effects: [{
      ...newEffectForm("WEAPON"),
      when: name,
      target: name,
      conditions: [{
        kind: name, who: name, resource: name, compare: name, value: name,
        calamity: name, has: name, active: name, percent: name
      }],
      actions: [{
        ...newEffectForm("WEAPON").actions[0]!,
        base: name,
        value: name,
        percent: name
      }]
    }]
  });
  for (const html of [
    renderCustomCardForm(customCardForm(card, 1), false),
    renderCustomCardForm(hostile, true),
    renderCustomCardPreview(card),
    renderDeckEditor(editDeckDraft(deckOf([card]))),
    renderDeckContents([{ cardDefinitionId: card.cardDefinitionId, weight: 1 }], [card])
  ]) {
    assert.equal(html.includes(name), false);
    assert.equal(html.includes("<img"), false);
    assert.match(html, /&lt;img src=&gt;/u);
  }
  assert.equal(checkCustomCardForm(hostile, []).result, null);
  assert.equal(tried(card).join().includes("img"), false);
});
