import type { CustomCardKind } from "../../shared/src/custom-card.ts";
import {
  checkCustomEffects,
  CUSTOM_CALAMITY_NAMES,
  CUSTOM_EFFECT_ACTION_KINDS,
  CUSTOM_EFFECT_AMOUNT_BASES,
  CUSTOM_EFFECT_CALAMITIES,
  CUSTOM_EFFECT_CARD_COUNTS,
  CUSTOM_EFFECT_CHANCES,
  CUSTOM_EFFECT_COMPARES,
  CUSTOM_EFFECT_CONDITION_CALAMITIES,
  CUSTOM_EFFECT_CONDITION_KINDS,
  CUSTOM_EFFECT_CONDITION_RANGES,
  CUSTOM_EFFECT_DIRECTIONS,
  CUSTOM_EFFECT_FIXED_AMOUNT,
  CUSTOM_EFFECT_PERCENTS,
  CUSTOM_EFFECT_RESOURCES,
  CUSTOM_EFFECT_SCOPES,
  CUSTOM_EFFECT_TARGET_TEXTS,
  CUSTOM_EFFECT_TARGETS,
  CUSTOM_EFFECT_WHEN_TEXTS,
  CUSTOM_EFFECT_WHENS_BY_CATEGORY,
  CUSTOM_EFFECT_WHOS,
  MAX_CUSTOM_EFFECT_ACTIONS,
  MAX_CUSTOM_EFFECT_CONDITIONS,
  MAX_CUSTOM_EFFECTS
} from "../../shared/src/custom-effect.ts";
import { LASTING_EFFECT_RANGES } from "../../shared/src/lasting-effect.ts";
import type {
  CustomEffect,
  CustomEffectWhen,
  CustomEffectAction,
  CustomEffectActionKind,
  CustomEffectCondition,
  CustomEffectIssue,
  CustomEffectIssueCode
} from "../../shared/src/custom-effect.ts";
import { DECK_ISSUE_TEXT, escapeHtml } from "./deck-view.ts";

/**
 * The part of the custom card editor that assembles effects. Which choices
 * exist and fit together is always asked of the shared validation.
 */

/** The inputs as chosen. Those that the kind does not use are kept. */
export type ConditionForm = {
  kind: string;
  who: string;
  resource: string;
  compare: string;
  value: string;
  calamity: string;
  has: string;
  active: string;
  percent: string;
};
export type ActionForm = {
  kind: string;
  resource: string;
  direction: string;
  base: string;
  value: string;
  percent: string;
  calamity: string;
  scope: string;
  count: string;
  turns: string;
};
export type EffectForm = {
  when: string;
  target: string;
  conditions: readonly ConditionForm[];
  actions: readonly ActionForm[];
};

type EffectList = "conditions" | "actions";
/** "0", "0.conditions.1" or "0.actions.2". */
export type EffectPath = string;
export type EffectControl =
  | "when"
  | "target"
  | "turns"
  | keyof ConditionForm
  | keyof ActionForm;
export type EffectCommand =
  | "ADD_EFFECT"
  | "ADD_CONDITION"
  | "ADD_ACTION"
  | "REMOVE"
  | "UP"
  | "DOWN";
export type EffectProblem = { control: EffectControl | null; text: string };

const DEFAULT_CONDITION: ConditionForm = {
  kind: "RESOURCE",
  who: "SELF",
  resource: "HP",
  compare: "AT_MOST",
  value: "10",
  calamity: "ANY",
  has: "true",
  active: "true",
  percent: "50"
};
const DEFAULT_ACTION: ActionForm = {
  kind: "CHANGE_RESOURCE",
  resource: "HP",
  direction: "LOSE",
  base: "FIXED",
  value: "5",
  percent: "100",
  calamity: "FOG",
  scope: "MILD",
  count: "1",
  turns: "3"
};

/** Null for text that is not a whole number, which no rule accepts. */
export function wholeNumber(text: string): number | null {
  const value = text.trim();
  return /^\d{1,4}$/u.test(value) ? Number(value) : null;
}

function conditionInput(form: ConditionForm): Record<string, unknown> {
  const { kind, who, compare } = form;
  const value = wholeNumber(form.value);
  switch (kind) {
    case "RESOURCE":
      return { kind, who, resource: form.resource, compare, value };
    case "CALAMITY":
      return { kind, who, calamity: form.calamity, has: form.has === "true" };
    case "HAND_COUNT":
      return { kind, compare, value };
    case "END_TIME":
      return { kind, active: form.active === "true" };
    case "CHANCE":
      return { kind, percent: wholeNumber(form.percent) };
    default:
      return { kind, value };
  }
}

function actionInput(form: ActionForm): Record<string, unknown> {
  const { kind, resource } = form;
  const amount = form.base === "FIXED"
    ? { base: form.base, value: wholeNumber(form.value) }
    : { base: form.base, percent: wholeNumber(form.percent) };
  switch (kind) {
    case "CHANGE_RESOURCE":
      return { kind, resource, direction: form.direction, amount };
    case "STEAL_RESOURCE":
      return { kind, resource, amount };
    case "ADD_CALAMITY":
      return { kind, calamity: form.calamity };
    case "REMOVE_CALAMITIES":
      return { kind, scope: form.scope };
    case "ASSIGN_GUARDIAN":
    case "DISMISS_GUARDIAN":
      return { kind };
    case "ADD_LASTING":
      return {
        kind,
        resource,
        direction: form.direction,
        value: wholeNumber(form.value),
        turns: wholeNumber(form.turns)
      };
    default:
      return { kind, count: wholeNumber(form.count) };
  }
}

/** Unchecked values in the shape of an effect. */
export function effectInput(form: EffectForm): Record<string, unknown> {
  return {
    when: form.when,
    conditions: form.conditions.map(conditionInput),
    target: form.target,
    actions: form.actions.map(actionInput)
  };
}

function conditionForm(condition: CustomEffectCondition): ConditionForm {
  return {
    ...DEFAULT_CONDITION,
    ...Object.fromEntries(
      Object.entries(condition).map(([key, value]) => [key, String(value)])
    )
  };
}

function actionForm(action: CustomEffectAction): ActionForm {
  const { amount, ...fields } = "amount" in action
    ? action
    : { ...action, amount: {} };
  return {
    ...DEFAULT_ACTION,
    ...Object.fromEntries(
      Object.entries({ ...fields, ...amount }).map(
        ([key, value]) => [key, String(value)]
      )
    )
  };
}

export function effectForms(
  effects: readonly CustomEffect[] = []
): EffectForm[] {
  return effects.map(({ when, target, conditions, actions }) => ({
    when,
    target,
    conditions: conditions.map(conditionForm),
    actions: actions.map(actionForm)
  }));
}

/** A valid effect to start from: goods help oneself, all others hurt. */
export function newEffectForm(kind: CustomCardKind): EffectForm {
  const whens: readonly CustomEffectWhen[] =
    CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind];
  const when = whens[0];
  if (when === undefined) throw new Error(`${kind} cards take no effects`);
  const helps = when === "USED";
  return {
    when,
    target: helps ? "SELF" : "OPPONENT",
    conditions: [],
    actions: [{ ...DEFAULT_ACTION, direction: helps ? "GAIN" : "LOSE" }]
  };
}

type PathParts = { effect: number; list?: EffectList; item?: number };

function pathParts(path: EffectPath): PathParts {
  const [effect, list, item] = path.split(".");
  return list === "conditions" || list === "actions"
    ? { effect: Number(effect), list, item: Number(item) }
    : { effect: Number(effect) };
}

function replaceItem<T>(
  items: readonly T[],
  index: number,
  change: (item: T) => T
): T[] {
  return items.map((item, position) => position === index ? change(item) : item);
}

export function setEffectControl(
  effects: readonly EffectForm[],
  path: EffectPath,
  control: string,
  value: string
): EffectForm[] {
  const { effect: index, list, item = -1 } = pathParts(path);
  return replaceItem(effects, index, (effect) =>
    list === undefined
      ? { ...effect, [control]: value }
      : {
          ...effect,
          [list]: replaceItem<ConditionForm | ActionForm>(
            effect[list],
            item,
            (entry) => ({ ...entry, [control]: value })
          )
        }
  );
}

/** Moves or removes one entry; the same list when that is not possible. */
function rearranged<T>(
  items: readonly T[],
  index: number,
  command: EffectCommand
): { items: readonly T[]; index: number } {
  if (command === "REMOVE") {
    return { items: items.filter((_, position) => position !== index), index };
  }
  const other = index + (command === "UP" ? -1 : 1);
  const [moved, replaced] = [items[index], items[other]];
  if (moved === undefined || replaced === undefined) return { items, index };
  return {
    items: items.with(other, moved).with(index, replaced),
    index: other
  };
}

/** The changed effects, and the entry that the keyboard focus belongs to. */
export function applyEffectCommand(
  effects: readonly EffectForm[],
  command: EffectCommand,
  path: EffectPath,
  kind: CustomCardKind
): { effects: readonly EffectForm[]; path: EffectPath | null } {
  if (command === "ADD_EFFECT") {
    return effects.length >= MAX_CUSTOM_EFFECTS ||
        CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind].length === 0
      ? { effects, path: null }
      : {
          effects: [...effects, newEffectForm(kind)],
          path: String(effects.length)
        };
  }
  const { effect: index, list, item = -1 } = pathParts(path);
  const effect = effects[index];
  if (!effect) return { effects, path: null };
  const change = (changes: Partial<EffectForm>): EffectForm[] =>
    replaceItem(effects, index, (entry) => ({ ...entry, ...changes }));
  if (command === "ADD_CONDITION") {
    const { conditions } = effect;
    if (conditions.length >= MAX_CUSTOM_EFFECT_CONDITIONS) {
      return { effects, path: null };
    }
    // A second condition on the same thing would be a duplicate at first.
    const added = {
      ...DEFAULT_CONDITION,
      kind: conditions[0]?.kind === "CHANCE" || conditions.length === 0
        ? "RESOURCE"
        : "CHANCE"
    };
    return {
      effects: change({ conditions: [...conditions, added] }),
      path: `${index}.conditions.${conditions.length}`
    };
  }
  if (command === "ADD_ACTION") {
    const { actions } = effect;
    if (actions.length >= MAX_CUSTOM_EFFECT_ACTIONS) {
      return { effects, path: null };
    }
    const direction = actions.at(-1)?.direction ?? DEFAULT_ACTION.direction;
    return {
      effects: change({
        actions: [...actions, { ...DEFAULT_ACTION, direction }]
      }),
      path: `${index}.actions.${actions.length}`
    };
  }
  if (list === undefined) {
    const moved = rearranged(effects, index, command);
    return {
      effects: moved.items,
      path: command === "REMOVE" ? null : String(moved.index)
    };
  }
  const moved = rearranged<ConditionForm | ActionForm>(
    effect[list],
    item,
    command
  );
  return {
    effects: change({ [list]: moved.items }),
    path: command === "REMOVE" ? String(index) : `${index}.${list}.${moved.index}`
  };
}

/** The control that each issue is about; null for the entry as a whole. */
const ISSUE_CONTROLS: Readonly<
  Record<CustomEffectIssueCode, EffectControl | null>
> = {
  CUSTOM_EFFECTS_NOT_ARRAY: null,
  CUSTOM_EFFECT_COUNT: null,
  CUSTOM_EFFECT_NOT_OBJECT: null,
  CUSTOM_EFFECT_UNKNOWN_FIELDS: null,
  CUSTOM_EFFECT_WHEN: "when",
  CUSTOM_EFFECT_WHEN_CATEGORY: "when",
  CUSTOM_EFFECT_TARGET: "target",
  CUSTOM_EFFECT_NO_OPPONENT_TARGET: "target",
  CUSTOM_EFFECT_STEAL_FROM_SELF: "kind",
  CUSTOM_CONDITIONS_NOT_ARRAY: null,
  CUSTOM_CONDITION_COUNT: null,
  CUSTOM_CONDITION_NOT_OBJECT: null,
  CUSTOM_CONDITION_KIND: "kind",
  CUSTOM_CONDITION_UNKNOWN_FIELDS: null,
  CUSTOM_CONDITION_WHO: "who",
  CUSTOM_CONDITION_NO_OPPONENT: "who",
  CUSTOM_CONDITION_RESOURCE: "resource",
  CUSTOM_CONDITION_COMPARE: "compare",
  CUSTOM_CONDITION_VALUE: "value",
  CUSTOM_CONDITION_CALAMITY: "calamity",
  CUSTOM_CONDITION_HAS: "has",
  CUSTOM_CONDITION_ACTIVE: "active",
  CUSTOM_CONDITION_PERCENT: "percent",
  CUSTOM_CONDITION_DUPLICATED: "kind",
  CUSTOM_CONDITION_CHANCE_TWICE: "kind",
  CUSTOM_CONDITION_IMPOSSIBLE: "kind",
  CUSTOM_ACTIONS_NOT_ARRAY: null,
  CUSTOM_ACTION_COUNT: null,
  CUSTOM_ACTION_NOT_OBJECT: null,
  CUSTOM_ACTION_KIND: "kind",
  CUSTOM_ACTION_UNKNOWN_FIELDS: null,
  CUSTOM_ACTION_RESOURCE: "resource",
  CUSTOM_ACTION_DIRECTION: "direction",
  CUSTOM_ACTION_CALAMITY: "calamity",
  CUSTOM_ACTION_SCOPE: "scope",
  CUSTOM_ACTION_CARD_COUNT: "count",
  CUSTOM_ACTION_LASTING_VALUE: "value",
  CUSTOM_ACTION_LASTING_TURNS: "turns",
  CUSTOM_AMOUNT_NOT_OBJECT: "base",
  CUSTOM_AMOUNT_UNKNOWN_FIELDS: "base",
  CUSTOM_AMOUNT_BASE: "base",
  CUSTOM_AMOUNT_NO_DAMAGE: "base",
  CUSTOM_AMOUNT_VALUE: "value",
  CUSTOM_AMOUNT_PERCENT: "percent"
};

/** The problems of each entry, in the order they were found. */
export function effectProblems(
  issues: ReadonlyArray<Omit<CustomEffectIssue, "message">>
): Map<EffectPath, EffectProblem[]> {
  const problems = new Map<EffectPath, EffectProblem[]>();
  for (const { code, effectIndex, conditionIndex, actionIndex } of issues) {
    if (effectIndex === undefined) continue;
    const path = conditionIndex !== undefined
      ? `${effectIndex}.conditions.${conditionIndex}`
      : actionIndex !== undefined
        ? `${effectIndex}.actions.${actionIndex}`
        : String(effectIndex);
    problems.set(path, [
      ...(problems.get(path) ?? []),
      { control: ISSUE_CONTROLS[code], text: DECK_ISSUE_TEXT[code] }
    ]);
  }
  return problems;
}

type Choice = readonly [value: string, label: string];

const RESOURCE_LABELS = { HP: "HP", MP: "MP", MONEY: "¥" } as const;
const WHO_LABELS = { SELF: "自分", OPPONENT: "相手" } as const;
const COMPARE_LABELS = { AT_LEAST: "以上", AT_MOST: "以下" } as const;
const DIRECTION_LABELS = { GAIN: "増やす", LOSE: "減らす" } as const;
const SCOPE_LABELS = {
  MILD: "風邪・熱病・霧・閃光",
  ALL: "すべての災い"
} as const;
const CONDITION_LABELS: Readonly<
  Record<CustomEffectCondition["kind"], string>
> = {
  RESOURCE: "HP・MP・¥の量",
  CALAMITY: "災い",
  HAND_COUNT: "自分の神器の数",
  SURVIVORS: "生き残りの人数",
  GF_COUNT: "G.F.",
  END_TIME: "終末の時",
  CHANCE: "確率"
};
const ACTION_LABELS: Readonly<Record<CustomEffectActionKind, string>> = {
  CHANGE_RESOURCE: "HP・MP・¥を変える",
  STEAL_RESOURCE: "HP・MP・¥を奪う",
  ADD_CALAMITY: "災いを付ける",
  REMOVE_CALAMITIES: "災いを払う",
  DISCARD_CARDS: "神器を捨てさせる",
  STEAL_CARDS: "神器を奪う",
  GRANT_CARDS: "神器を授ける",
  FORGET_MIRACLES: "奇跡を忘れさせる",
  ASSIGN_GUARDIAN: "守護神を付ける",
  DISMISS_GUARDIAN: "守護神を去らせる",
  ADD_LASTING: "続く効果を付ける"
};
const BASE_LABELS = {
  FIXED: "決まった数",
  DAMAGE: "ダメージ",
  OWN_MP: "自分のMP",
  TARGET_CALAMITIES: "対象の災いの数",
  SURVIVORS: "生き残りの人数"
} as const;
const PERCENT_LABELS = {
  50: "の半分",
  100: "と同じ",
  200: "の2倍",
  500: "の5倍"
} as const;

function choices<T extends string | number>(
  values: readonly T[],
  labels: Readonly<Record<T, string>>
): Choice[] {
  return values.map((value) => [String(value), labels[value]]);
}

function fits(form: EffectForm, kind: CustomCardKind): boolean {
  return checkCustomEffects([effectInput(form)], kind).issues.every(
    // A moment of another kind is reported by itself.
    ({ code }) => code === "CUSTOM_EFFECT_WHEN_CATEGORY"
  );
}

/** The choices of each control that fit the rest of the effect. */
export function effectChoices(
  effect: EffectForm,
  kind: CustomCardKind
): {
  whens: Choice[];
  targets: Choice[];
  whos: Choice[];
  actionKinds: Choice[];
  bases: Choice[];
  conditionKinds: (index: number) => Choice[];
} {
  const harmless = { ...DEFAULT_ACTION, kind: "DISMISS_GUARDIAN" };
  const allows = (changes: Partial<EffectForm>): boolean =>
    fits({
      when: effect.when,
      target: "RANDOM_ENEMY",
      conditions: [],
      actions: [harmless],
      ...changes
    }, kind);
  return {
    whens: choices(
      CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind],
      CUSTOM_EFFECT_WHEN_TEXTS
    ),
    targets: choices(CUSTOM_EFFECT_TARGETS, CUSTOM_EFFECT_TARGET_TEXTS)
      .filter(([target]) => allows({ target })),
    whos: choices(CUSTOM_EFFECT_WHOS, WHO_LABELS).filter(([who]) =>
      allows({ conditions: [{ ...DEFAULT_CONDITION, who }] })
    ),
    actionKinds: choices(CUSTOM_EFFECT_ACTION_KINDS, ACTION_LABELS)
      .filter(([action]) => allows({
        // What the target refuses does not depend on the moment.
        target: effect.target === "SELF" ? "SELF" : "RANDOM_ENEMY",
        actions: [{ ...DEFAULT_ACTION, kind: action }]
      })),
    bases: choices(CUSTOM_EFFECT_AMOUNT_BASES, BASE_LABELS).filter(([base]) =>
      allows({ actions: [{ ...DEFAULT_ACTION, base }] })
    ),
    conditionKinds: (index) =>
      choices(CUSTOM_EFFECT_CONDITION_KINDS, CONDITION_LABELS).filter(
        ([condition]) => allows({
          conditions: [
            ...effect.conditions
              .filter(({ kind: other }, position) =>
                position !== index && other === "CHANCE"
              )
              .map((other) => ({ ...other, percent: "10" })),
            { ...DEFAULT_CONDITION, kind: condition }
          ]
        })
      )
  };
}

const calamityChoices = choices(
  CUSTOM_EFFECT_CONDITION_CALAMITIES,
  { ...CUSTOM_CALAMITY_NAMES, ANY: "何かの災い" }
);

export function effectControlId(path: EffectPath, control: string): string {
  return `effect-${path.replaceAll(".", "-")}-${control}`;
}

/** Selects and inputs of one entry, which all share its error text. */
function entryControls(path: EffectPath, name: string): {
  select: (
    control: EffectControl,
    label: string,
    value: string,
    options: readonly Choice[]
  ) => string;
  number: (
    control: EffectControl,
    label: string,
    value: string,
    range: { min: number; max: number }
  ) => string;
} {
  const attributes = (control: EffectControl, label: string): string =>
    `id="${effectControlId(path, control)}" data-effect-path="${path}"
      data-effect-control="${control}" aria-label="${name} ${label}"
      aria-describedby="${effectControlId(path, "error")}"`;
  return {
    select: (control, label, value, options) => {
      // Never drop what was chosen: say that it does not fit instead.
      const shown: readonly Choice[] =
        options.some(([option]) => option === value)
          ? options
          : [[value, `${unfitLabel(control, value)}（ここでは使えない）`],
              ...options];
      return `<select ${attributes(control, label)}>${shown.map(
        ([option, text]) =>
          `<option value="${escapeHtml(option)}"${
            option === value ? " selected" : ""
          }>${escapeHtml(text)}</option>`
      ).join("")}</select>`;
    },
    number: (control, label, value, { min, max }) =>
      `<input type="number" min="${min}" max="${max}" step="1"
        inputmode="numeric" value="${escapeHtml(value)}"
        title="${min}～${max}" ${attributes(control, label)}>`
  };
}

function unfitLabel(control: EffectControl, value: string): string {
  const labels: Partial<Record<EffectControl, Readonly<Record<string, string>>>> = {
    when: CUSTOM_EFFECT_WHEN_TEXTS,
    target: CUSTOM_EFFECT_TARGET_TEXTS,
    who: WHO_LABELS,
    base: BASE_LABELS,
    kind: { ...CONDITION_LABELS, ...ACTION_LABELS }
  };
  return labels[control]?.[value] ?? value;
}

function commandButton(
  command: EffectCommand,
  path: EffectPath,
  text: string,
  label: string,
  disabled = false
): string {
  return `<button type="button" data-effect-command="${command}"
    data-effect-path="${path}" aria-label="${label}"${
      command === "REMOVE" ? ' class="gf-deck-danger"' : ""
    }${disabled ? " disabled" : ""}>${text}</button>`;
}

function entryButtons(
  path: EffectPath,
  name: string,
  index: number,
  count: number,
  removable = true
): string {
  return `<span class="gf-effect-buttons">${
    count === 1
      ? ""
      : commandButton("UP", path, "↑", `${name}を前へ`, index === 0) +
        commandButton("DOWN", path, "↓", `${name}を後へ`, index === count - 1)
  }${
    removable ? commandButton("REMOVE", path, "削除", `${name}を削除`) : ""
  }</span>`;
}

function entryError(path: EffectPath): string {
  return `<p class="gf-deck-error" id="${effectControlId(path, "error")}"
    role="status" data-effect-error="${path}"></p>`;
}

function renderCondition(
  effect: EffectForm,
  effectIndex: number,
  index: number,
  kind: CustomCardKind
): string {
  const form = effect.conditions[index]!;
  const path = `${effectIndex}.conditions.${index}`;
  const name = `効果${effectIndex + 1} 条件${index + 1}`;
  const { select, number } = entryControls(path, name);
  const { whos, conditionKinds } = effectChoices(effect, kind);
  const who = (): string => select("who", "だれの", form.who, whos);
  const compare = (): string => select(
    "compare",
    "以上か以下か",
    form.compare,
    choices(CUSTOM_EFFECT_COMPARES, COMPARE_LABELS)
  );
  const value = (range: { min: number; max: number }): string =>
    number("value", "数値", form.value, range);
  const ranges = CUSTOM_EFFECT_CONDITION_RANGES;
  const sentence = (): string => {
    switch (form.kind) {
      case "RESOURCE":
        return `${who()}の${select(
          "resource",
          "HP・MP・¥",
          form.resource,
          choices(CUSTOM_EFFECT_RESOURCES, RESOURCE_LABELS)
        )}が${value(ranges.RESOURCE)}${compare()}`;
      case "CALAMITY":
        return `${who()}が${select(
          "calamity",
          "災い",
          form.calamity,
          calamityChoices
        )}を受けて${select(
          "has",
          "いるかいないか",
          form.has,
          [["true", "いる"], ["false", "いない"]]
        )}`;
      case "HAND_COUNT":
        return `${value(ranges.HAND_COUNT)}個${compare()}`;
      case "SURVIVORS":
        return `${value(ranges.SURVIVORS)}人以下`;
      case "GF_COUNT":
        return `${value(ranges.GF_COUNT)}以上`;
      case "END_TIME":
        return select(
          "active",
          "終末の時かどうか",
          form.active,
          [["true", "である"], ["false", "でない"]]
        );
      case "CHANCE":
        return `${select(
          "percent",
          "確率",
          form.percent,
          CUSTOM_EFFECT_CHANCES.map((percent) =>
            [String(percent), `${percent}%`] as const
          )
        )}で起きる`;
      default:
        return "";
    }
  };
  return `
    <li>
      <div class="gf-effect-row">
        ${select("kind", "種類", form.kind, conditionKinds(index))}
        <span class="gf-effect-words">${sentence()}</span>
        ${entryButtons(path, name, index, effect.conditions.length)}
      </div>
      ${entryError(path)}
    </li>`;
}

function renderAction(
  effect: EffectForm,
  effectIndex: number,
  index: number,
  kind: CustomCardKind
): string {
  const form = effect.actions[index]!;
  const path = `${effectIndex}.actions.${index}`;
  const name = `効果${effectIndex + 1} 内容${index + 1}`;
  const { select, number } = entryControls(path, name);
  const { actionKinds, bases } = effectChoices(effect, kind);
  const resource = (): string => select(
    "resource",
    "HP・MP・¥",
    form.resource,
    choices(CUSTOM_EFFECT_RESOURCES, RESOURCE_LABELS)
  );
  const amount = (): string =>
    select("base", "量の基準", form.base, bases) +
    (form.base === "FIXED"
      ? number("value", "量", form.value, CUSTOM_EFFECT_FIXED_AMOUNT)
      : select(
          "percent",
          "割合",
          form.percent,
          choices(CUSTOM_EFFECT_PERCENTS, PERCENT_LABELS)
        ));
  const sentence = (): string => {
    switch (form.kind) {
      case "CHANGE_RESOURCE":
        return `${resource()}を${amount()}だけ${select(
          "direction",
          "増やすか減らすか",
          form.direction,
          choices(CUSTOM_EFFECT_DIRECTIONS, DIRECTION_LABELS)
        )}`;
      case "STEAL_RESOURCE":
        return `${resource()}を${amount()}だけ奪う`;
      case "ADD_CALAMITY":
        return select(
          "calamity",
          "災い",
          form.calamity,
          choices(CUSTOM_EFFECT_CALAMITIES, CUSTOM_CALAMITY_NAMES)
        );
      case "ADD_LASTING":
        return `番の終わりに${resource()}を${number(
          "value",
          "量",
          form.value,
          LASTING_EFFECT_RANGES.value
        )}だけ${select(
          "direction",
          "増やすか減らすか",
          form.direction,
          choices(CUSTOM_EFFECT_DIRECTIONS, DIRECTION_LABELS)
        )}を${number(
          "turns",
          "回数",
          form.turns,
          LASTING_EFFECT_RANGES.turns
        )}回`;
      case "REMOVE_CALAMITIES":
        return select(
          "scope",
          "払う災い",
          form.scope,
          choices(CUSTOM_EFFECT_SCOPES, SCOPE_LABELS)
        );
      case "DISCARD_CARDS":
      case "STEAL_CARDS":
      case "GRANT_CARDS":
      case "FORGET_MIRACLES":
        return `${number(
          "count",
          "個数",
          form.count,
          CUSTOM_EFFECT_CARD_COUNTS[form.kind]
        )}個`;
      default:
        return "";
    }
  };
  const words = sentence();
  return `
    <li>
      <div class="gf-effect-row">
        ${select("kind", "種類", form.kind, actionKinds)}
        ${words === "" ? "" : `<span class="gf-effect-words">${words}</span>`}
        ${
          // An effect has at least one action.
          effect.actions.length === 1
            ? ""
            : entryButtons(path, name, index, effect.actions.length)
        }
      </div>
      ${entryError(path)}
    </li>`;
}

export function renderEffectForms(
  effects: readonly EffectForm[],
  kind: CustomCardKind
): string {
  const full = effects.length >= MAX_CUSTOM_EFFECTS;
  return `
    ${
      effects.length === 0
        ? `<p>効果はまだありません。「いつ・だれに・何が起きるか」を選んで組み立てます。</p>`
        : ""
    }
    ${effects.map((effect, index) => {
      const path = String(index);
      const name = `効果${index + 1}`;
      const { select } = entryControls(path, name);
      const { whens, targets } = effectChoices(effect, kind);
      return `
        <fieldset class="gf-effect" data-effect="${index}">
          <legend tabindex="-1">${name}</legend>
          ${entryButtons(path, name, index, effects.length)}
          <div class="gf-effect-part">
            <span>いつ</span>
            ${select("when", "いつ", effect.when, whens)}
          </div>
          <div class="gf-effect-part">
            <span>条件</span>
            <div>
              ${
                effect.conditions.length === 0
                  ? "<small>なし（いつでも起きる）</small>"
                  : `<ul>${effect.conditions.map((_, item) =>
                      renderCondition(effect, index, item, kind)
                    ).join("")}</ul>`
              }
              ${commandButton(
                "ADD_CONDITION",
                path,
                "条件を足す",
                `${name}に条件を足す`,
                effect.conditions.length >= MAX_CUSTOM_EFFECT_CONDITIONS
              )}
            </div>
          </div>
          <div class="gf-effect-part">
            <span>だれに</span>
            ${select("target", "だれに", effect.target, targets)}
          </div>
          <div class="gf-effect-part">
            <span>内容</span>
            <div>
              <ul>${effect.actions.map((_, item) =>
                renderAction(effect, index, item, kind)
              ).join("")}</ul>
              ${commandButton(
                "ADD_ACTION",
                path,
                "内容を足す",
                `${name}に内容を足す`,
                effect.actions.length >= MAX_CUSTOM_EFFECT_ACTIONS
              )}
            </div>
          </div>
          ${entryError(path)}
        </fieldset>`;
    }).join("")}
    <button type="button" data-effect-command="ADD_EFFECT" data-effect-path=""
      ${full ? "disabled" : ""}>効果を足す（${
        effects.length
      } / ${MAX_CUSTOM_EFFECTS}）</button>
  `;
}
