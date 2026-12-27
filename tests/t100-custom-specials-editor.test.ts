import assert from "node:assert/strict";
import test from "node:test";

import {
  checkCustomCardForm,
  customCardForm,
  newCustomCardForm,
  renderCustomCardForm,
  renderKindFields
} from "../packages/client/src/custom-card-editor.ts";
import type { CustomCardForm } from "../packages/client/src/custom-card-editor.ts";
import { customCardStrength } from "../packages/client/src/custom-card-strength.ts";
import {
  runCardTrial,
  trialScenes
} from "../packages/client/src/custom-card-trial.ts";
import type { TrialEngine } from "../packages/client/src/custom-card-trial.ts";
import { applyEffectCommand } from "../packages/client/src/custom-effect-form.ts";
import { sameCustomCards } from "../packages/client/src/deck-view.ts";
import { createMatch, handleCommand } from "../packages/server/src/engine.ts";
import { customCardKind } from "../packages/shared/src/custom-card.ts";
import type { CustomCard } from "../packages/shared/src/custom-card.ts";
import { SPECIAL_CARDS } from "./fixtures/custom-special-cards.ts";

const ENGINE: TrialEngine = { createMatch, handleCommand };

function card(id: string): CustomCard {
  const found = SPECIAL_CARDS.find(
    ({ cardDefinitionId }) => cardDefinitionId === `custom-${id}`
  );
  assert.ok(found, id);
  return found;
}

function lines(id: string, scene = "NORMAL"): string {
  const result = runCardTrial(ENGINE, card(id), scene);
  assert.ok(result.ok, `${id} ${scene}`);
  return result.lines.join("\n");
}

test("T-100 every card with specials goes through its form unchanged", () => {
  for (const original of SPECIAL_CARDS) {
    const form = customCardForm(original, 3);
    const { result, problems } = checkCustomCardForm(form, []);
    assert.ok(result, `${original.name} ${[...problems]}`);
    assert.equal(sameCustomCards([result.card], [original]), true);
    const html = renderCustomCardForm(form, false);
    for (const special of original.specials ?? []) {
      assert.match(
        html,
        new RegExp(`data-custom-special="${special}" checked`, "u")
      );
    }
    assert.ok(Number.isInteger(customCardStrength(result.card).score));
  }
});

test("T-100 the specials offered follow the kind and keep what was picked", () => {
  const goods = renderCustomCardForm(newCustomCardForm("GOODS", "custom-a"), true);
  assert.match(goods, /data-custom-special="CALL_PHENOMENON"/u);
  assert.doesNotMatch(goods, /data-custom-special="ATTACK_TWICE"/u);
  const moved: CustomCardForm = {
    ...newCustomCardForm("GOODS", "custom-a"),
    specials: ["ATTACK_TWICE"]
  };
  assert.match(
    renderCustomCardForm(moved, true),
    /data-custom-special="ATTACK_TWICE" checked>二回攻撃する（この種類では使えない）/u
  );
  const ward = newCustomCardForm("DEFENSE_MIRACLE", "custom-a");
  assert.doesNotMatch(renderCustomCardForm(ward, true), /ADD_EFFECT/u);
  assert.deepEqual(
    applyEffectCommand([], "ADD_EFFECT", "", "DEFENSE_MIRACLE").effects,
    []
  );
  assert.match(renderKindFields(ward), /消費MP/u);
});

test("T-100 problems of specials are said in their own place", () => {
  const base = { ...newCustomCardForm("ARMOR", "custom-a"), name: "盾" };
  assert.ok(checkCustomCardForm({
    ...base, defense: "0", specials: ["BLOCK_WEAPON"]
  }, []).result);
  assert.match(
    checkCustomCardForm({ ...base, defense: "0" }, [])
      .problems.get("defense") ?? "",
    /1～30/u
  );
  assert.match(
    checkCustomCardForm({
      ...base, specials: ["CUT_COST", "REDRAW_HAND"]
    }, []).problems.get("specials") ?? "",
    /一緒に付けられません/u
  );
  assert.match(
    checkCustomCardForm({
      ...newCustomCardForm("SUPPORT_MIRACLE", "custom-a"), name: "号令"
    }, []).problems.get("specials") ?? "",
    /1つ以上/u
  );
});

test("T-100 specials change the strength guide", () => {
  const score = (specials: CustomCardForm["specials"]): number => {
    const { result } = checkCustomCardForm({
      ...newCustomCardForm("WEAPON", "custom-a"), name: "刃", specials
    }, []);
    assert.ok(result);
    return customCardStrength(result.card).score;
  };
  assert.equal(score([]), 5);
  assert.equal(score(["ATTACK_TWICE"]), 10);
  assert.equal(score(["DEAL_SAME_DAMAGE"]), 0);
  assert.equal(score(["ABSORB_HP"]), 9);
});

test("T-100 defense miracles and armor of 0 can be tried", () => {
  for (const id of ["ward", "glass", "mirror", "spring", "sieve"]) {
    const tried = card(id);
    const scenes = trialScenes(customCardKind(tried), tried);
    assert.ok(scenes.some(({ label }) => label.includes("奇跡")), id);
    for (const scene of scenes) assert.ok(lines(id, scene.id), id);
  }
  assert.match(lines("ward"), /はね返した/u);
  assert.match(lines("mirror", "NORMAL_MIRACLE"), /はね返した/u);
  assert.match(lines("spring"), /弾いた/u);
  assert.match(lines("spring", "NORMAL_MIRACLE"), /攻撃を止めた/u);
  assert.match(lines("sieve"), /こし取られた/u);
});

test("T-100 every special can be tried in every scene", () => {
  for (const special of SPECIAL_CARDS) {
    for (const { id } of trialScenes(customCardKind(special), special)) {
      assert.ok(
        lines(special.cardDefinitionId.slice("custom-".length), id),
        special.name
      );
    }
  }
  assert.match(lines("storm"), /超常現象が起こった/u);
});
