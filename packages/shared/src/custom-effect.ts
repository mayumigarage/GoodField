/**
 * The effects of a schemaVersion 3 custom card (docs/CARD_SCHEMA.md 9.2 to
 * 9.3 and 9.7): their shape, the choices an editor offers, the validation of
 * untrusted input and the generated Japanese text.
 */
import type { Calamity } from "./card-types.ts";
import type { CustomCardKind } from "./custom-card.ts";
import {
  hasUnknownKeys,
  isIntegerBetween,
  isRecord,
  ownValue
} from "./input-checks.ts";
import { LASTING_EFFECT_RANGES } from "./lasting-effect.ts";

export const MAX_CUSTOM_EFFECTS = 3;
export const MAX_CUSTOM_EFFECT_CONDITIONS = 2;
export const MAX_CUSTOM_EFFECT_ACTIONS = 3;

export const CUSTOM_EFFECT_WHENS = [
  "USED",
  "DAMAGE_DEALT",
  "ATTACK_FINISHED",
  "DEFENDED",
  "FULLY_BLOCKED",
  "DAMAGE_TAKEN"
] as const;
export type CustomEffectWhen = (typeof CUSTOM_EFFECT_WHENS)[number];

/** Which moments each category of card, or form of miracle, has. */
export const CUSTOM_EFFECT_WHENS_BY_CATEGORY = {
  WEAPON: ["DAMAGE_DEALT", "ATTACK_FINISHED"],
  ARMOR: ["DEFENDED", "FULLY_BLOCKED", "DAMAGE_TAKEN"],
  GOODS: ["USED"],
  ATTACK_MIRACLE: ["DAMAGE_DEALT", "ATTACK_FINISHED"],
  EFFECT_MIRACLE: ["USED"],
  DEFENSE_MIRACLE: [],
  SUPPORT_MIRACLE: ["DAMAGE_DEALT", "ATTACK_FINISHED"]
} as const satisfies Record<CustomCardKind, readonly CustomEffectWhen[]>;

/** The only moments that have a damage to measure an amount by. */
export const CUSTOM_EFFECT_DAMAGE_WHENS = [
  "DAMAGE_DEALT",
  "DAMAGE_TAKEN"
] as const satisfies readonly CustomEffectWhen[];

export const CUSTOM_EFFECT_TARGETS = [
  "SELF",
  "OPPONENT",
  "ALL_ENEMIES",
  "EVERYONE",
  "RANDOM_ENEMY",
  "RANDOM_PLAYER"
] as const;
export type CustomEffectTarget = (typeof CUSTOM_EFFECT_TARGETS)[number];

export const CUSTOM_EFFECT_CALAMITIES = [
  "COLD",
  "FEVER",
  "HELL_SICKNESS",
  "HEAVEN_SICKNESS",
  "FOG",
  "FLASH",
  "DREAM",
  "DARK_CLOUD"
] as const satisfies readonly Calamity[];

export const CUSTOM_CALAMITY_NAMES: Readonly<Record<Calamity, string>> = {
  COLD: "風邪",
  FEVER: "熱病",
  HELL_SICKNESS: "地獄病",
  HEAVEN_SICKNESS: "天国病",
  FOG: "霧",
  FLASH: "閃光",
  DREAM: "夢",
  DARK_CLOUD: "暗雲"
};

export const CUSTOM_EFFECT_CONDITION_KINDS = [
  "RESOURCE",
  "CALAMITY",
  "HAND_COUNT",
  "SURVIVORS",
  "GF_COUNT",
  "END_TIME",
  "CHANCE"
] as const;
export const CUSTOM_EFFECT_WHOS = ["SELF", "OPPONENT"] as const;
export const CUSTOM_EFFECT_RESOURCES = ["HP", "MP", "MONEY"] as const;
export const CUSTOM_EFFECT_COMPARES = ["AT_LEAST", "AT_MOST"] as const;
/** A calamity condition can also ask about having any calamity. */
export const CUSTOM_EFFECT_CONDITION_CALAMITIES = [
  ...CUSTOM_EFFECT_CALAMITIES,
  "ANY"
] as const;
export const CUSTOM_EFFECT_CHANCES = [
  10, 20, 30, 40, 50, 60, 70, 80, 90
] as const;

export const CUSTOM_EFFECT_ACTION_KINDS = [
  "CHANGE_RESOURCE",
  "STEAL_RESOURCE",
  "ADD_CALAMITY",
  "REMOVE_CALAMITIES",
  "DISCARD_CARDS",
  "STEAL_CARDS",
  "GRANT_CARDS",
  "FORGET_MIRACLES",
  "ASSIGN_GUARDIAN",
  "DISMISS_GUARDIAN",
  "ADD_LASTING"
] as const;
export type CustomEffectActionKind =
  (typeof CUSTOM_EFFECT_ACTION_KINDS)[number];
export const CUSTOM_EFFECT_DIRECTIONS = ["GAIN", "LOSE"] as const;
export const CUSTOM_EFFECT_SCOPES = ["MILD", "ALL"] as const;
export const CUSTOM_EFFECT_AMOUNT_BASES = [
  "FIXED",
  "DAMAGE",
  "OWN_MP",
  "TARGET_CALAMITIES",
  "SURVIVORS"
] as const;
export const CUSTOM_EFFECT_PERCENTS = [50, 100, 200, 500] as const;

type Range = Readonly<{ min: number; max: number }>;

/** The value of each condition that compares a number. */
export const CUSTOM_EFFECT_CONDITION_RANGES = {
  RESOURCE: { min: 0, max: 99 },
  HAND_COUNT: { min: 0, max: 18 },
  SURVIVORS: { min: 2, max: 8 },
  GF_COUNT: { min: 1, max: 200 }
} as const satisfies Record<string, Range>;
/** `count` of each action that has one. */
export const CUSTOM_EFFECT_CARD_COUNTS = {
  DISCARD_CARDS: { min: 1, max: 3 },
  STEAL_CARDS: { min: 1, max: 2 },
  GRANT_CARDS: { min: 1, max: 3 },
  FORGET_MIRACLES: { min: 1, max: 2 }
} as const satisfies Record<string, Range>;
export const CUSTOM_EFFECT_FIXED_AMOUNT = { min: 1, max: 30 } as const;
/** An amount measured by a base is rounded down and kept from 0 to this. */
export const MAX_CUSTOM_EFFECT_AMOUNT = CUSTOM_EFFECT_FIXED_AMOUNT.max;

type Who = (typeof CUSTOM_EFFECT_WHOS)[number];
type Resource = (typeof CUSTOM_EFFECT_RESOURCES)[number];
type Compare = (typeof CUSTOM_EFFECT_COMPARES)[number];

export type CustomEffectCondition =
  | {
      kind: "RESOURCE";
      who: Who;
      resource: Resource;
      compare: Compare;
      value: number;
    }
  | {
      kind: "CALAMITY";
      who: Who;
      calamity: Calamity | "ANY";
      has: boolean;
    }
  | { kind: "HAND_COUNT"; compare: Compare; value: number }
  | { kind: "SURVIVORS" | "GF_COUNT"; value: number }
  | { kind: "END_TIME"; active: boolean }
  | { kind: "CHANCE"; percent: (typeof CUSTOM_EFFECT_CHANCES)[number] };

export type CustomEffectAmount =
  | { base: "FIXED"; value: number }
  | {
      base: Exclude<(typeof CUSTOM_EFFECT_AMOUNT_BASES)[number], "FIXED">;
      percent: (typeof CUSTOM_EFFECT_PERCENTS)[number];
    };

export type CustomEffectAction =
  | {
      kind: "CHANGE_RESOURCE";
      resource: Resource;
      direction: (typeof CUSTOM_EFFECT_DIRECTIONS)[number];
      amount: CustomEffectAmount;
    }
  | {
      kind: "STEAL_RESOURCE";
      resource: Resource;
      amount: CustomEffectAmount;
    }
  | { kind: "ADD_CALAMITY"; calamity: Calamity }
  | {
      kind: "REMOVE_CALAMITIES";
      scope: (typeof CUSTOM_EFFECT_SCOPES)[number];
    }
  | {
      kind:
        | "DISCARD_CARDS"
        | "STEAL_CARDS"
        | "GRANT_CARDS"
        | "FORGET_MIRACLES";
      count: number;
    }
  | { kind: "ASSIGN_GUARDIAN" | "DISMISS_GUARDIAN" }
  | {
      kind: "ADD_LASTING";
      resource: Resource;
      direction: (typeof CUSTOM_EFFECT_DIRECTIONS)[number];
      value: number;
      turns: number;
    };

export type CustomEffect = {
  when: CustomEffectWhen;
  /** All of them have to hold. */
  conditions: CustomEffectCondition[];
  target: CustomEffectTarget;
  /** Applied in this order. */
  actions: CustomEffectAction[];
};

export type CustomEffectIssueCode =
  | "CUSTOM_EFFECTS_NOT_ARRAY"
  | "CUSTOM_EFFECT_COUNT"
  | "CUSTOM_EFFECT_NOT_OBJECT"
  | "CUSTOM_EFFECT_UNKNOWN_FIELDS"
  | "CUSTOM_EFFECT_WHEN"
  | "CUSTOM_EFFECT_WHEN_CATEGORY"
  | "CUSTOM_EFFECT_TARGET"
  | "CUSTOM_EFFECT_NO_OPPONENT_TARGET"
  | "CUSTOM_EFFECT_STEAL_FROM_SELF"
  | "CUSTOM_CONDITIONS_NOT_ARRAY"
  | "CUSTOM_CONDITION_COUNT"
  | "CUSTOM_CONDITION_NOT_OBJECT"
  | "CUSTOM_CONDITION_KIND"
  | "CUSTOM_CONDITION_UNKNOWN_FIELDS"
  | "CUSTOM_CONDITION_WHO"
  | "CUSTOM_CONDITION_NO_OPPONENT"
  | "CUSTOM_CONDITION_RESOURCE"
  | "CUSTOM_CONDITION_COMPARE"
  | "CUSTOM_CONDITION_VALUE"
  | "CUSTOM_CONDITION_CALAMITY"
  | "CUSTOM_CONDITION_HAS"
  | "CUSTOM_CONDITION_ACTIVE"
  | "CUSTOM_CONDITION_PERCENT"
  | "CUSTOM_CONDITION_DUPLICATED"
  | "CUSTOM_CONDITION_CHANCE_TWICE"
  | "CUSTOM_CONDITION_IMPOSSIBLE"
  | "CUSTOM_ACTIONS_NOT_ARRAY"
  | "CUSTOM_ACTION_COUNT"
  | "CUSTOM_ACTION_NOT_OBJECT"
  | "CUSTOM_ACTION_KIND"
  | "CUSTOM_ACTION_UNKNOWN_FIELDS"
  | "CUSTOM_ACTION_RESOURCE"
  | "CUSTOM_ACTION_DIRECTION"
  | "CUSTOM_ACTION_CALAMITY"
  | "CUSTOM_ACTION_SCOPE"
  | "CUSTOM_ACTION_CARD_COUNT"
  | "CUSTOM_ACTION_LASTING_VALUE"
  | "CUSTOM_ACTION_LASTING_TURNS"
  | "CUSTOM_AMOUNT_NOT_OBJECT"
  | "CUSTOM_AMOUNT_UNKNOWN_FIELDS"
  | "CUSTOM_AMOUNT_BASE"
  | "CUSTOM_AMOUNT_NO_DAMAGE"
  | "CUSTOM_AMOUNT_VALUE"
  | "CUSTOM_AMOUNT_PERCENT";

/** The indexes are positions in `effects`, `conditions` and `actions`. */
export type CustomEffectIssue = {
  code: CustomEffectIssueCode;
  message: string;
  effectIndex?: number;
  conditionIndex?: number;
  actionIndex?: number;
};

export type CustomEffectsCheck = {
  issues: CustomEffectIssue[];
  /** A fresh copy of every effect, or null when there is any issue. */
  effects: CustomEffect[] | null;
};

type Report = (code: CustomEffectIssueCode, problem: string) => void;

function oneOf<T>(values: readonly T[], value: unknown): T | undefined {
  return values.find((candidate) => candidate === value);
}

function within(value: unknown, range: Range): value is number {
  return isIntegerBetween(value, range.min, range.max);
}

const AMOUNT_KEYS = ["base", "value"] as const;
const BASE_AMOUNT_KEYS = ["base", "percent"] as const;

function checkAmount(
  value: unknown,
  when: CustomEffectWhen | undefined,
  report: Report
): CustomEffectAmount | null {
  if (!isRecord(value)) {
    report("CUSTOM_AMOUNT_NOT_OBJECT", ".amount must be an object");
    return null;
  }
  const base = oneOf(CUSTOM_EFFECT_AMOUNT_BASES, ownValue(value, "base"));
  if (base === undefined) {
    report(
      "CUSTOM_AMOUNT_BASE",
      `.amount.base must be ${CUSTOM_EFFECT_AMOUNT_BASES.join(", ")}`
    );
    return null;
  }
  const unknownFields = hasUnknownKeys(
    value,
    base === "FIXED" ? AMOUNT_KEYS : BASE_AMOUNT_KEYS
  );
  if (unknownFields) {
    report("CUSTOM_AMOUNT_UNKNOWN_FIELDS", ".amount has unknown fields");
  }
  if (base === "FIXED") {
    const fixed = ownValue(value, "value");
    if (!within(fixed, CUSTOM_EFFECT_FIXED_AMOUNT)) {
      report(
        "CUSTOM_AMOUNT_VALUE",
        `.amount.value must be an integer from ${CUSTOM_EFFECT_FIXED_AMOUNT.min} to ${CUSTOM_EFFECT_FIXED_AMOUNT.max}`
      );
      return null;
    }
    return unknownFields ? null : { base, value: fixed };
  }
  const noDamage =
    base === "DAMAGE" &&
    when !== undefined &&
    oneOf<CustomEffectWhen>(CUSTOM_EFFECT_DAMAGE_WHENS, when) === undefined;
  if (noDamage) {
    report("CUSTOM_AMOUNT_NO_DAMAGE", ".amount.base has no damage to use here");
  }
  const percent = oneOf(CUSTOM_EFFECT_PERCENTS, ownValue(value, "percent"));
  if (percent === undefined) {
    report(
      "CUSTOM_AMOUNT_PERCENT",
      `.amount.percent must be ${CUSTOM_EFFECT_PERCENTS.join(", ")}`
    );
    return null;
  }
  return unknownFields || noDamage ? null : { base, percent };
}

const CONDITION_KEYS: Readonly<
  Record<CustomEffectCondition["kind"], readonly string[]>
> = {
  RESOURCE: ["kind", "who", "resource", "compare", "value"],
  CALAMITY: ["kind", "who", "calamity", "has"],
  HAND_COUNT: ["kind", "compare", "value"],
  SURVIVORS: ["kind", "value"],
  GF_COUNT: ["kind", "value"],
  END_TIME: ["kind", "active"],
  CHANCE: ["kind", "percent"]
};

function checkCondition(
  value: unknown,
  when: CustomEffectWhen | undefined,
  report: Report
): CustomEffectCondition | null {
  if (!isRecord(value)) {
    report("CUSTOM_CONDITION_NOT_OBJECT", " must be an object");
    return null;
  }
  const kind = oneOf(CUSTOM_EFFECT_CONDITION_KINDS, ownValue(value, "kind"));
  if (kind === undefined) {
    report("CUSTOM_CONDITION_KIND", ".kind is not a condition");
    return null;
  }
  let valid = true;
  const fail: Report = (code, problem) => {
    valid = false;
    report(code, problem);
  };
  if (hasUnknownKeys(value, CONDITION_KEYS[kind])) {
    fail("CUSTOM_CONDITION_UNKNOWN_FIELDS", " has unknown fields");
  }
  const who = (): Who => {
    const result = oneOf(CUSTOM_EFFECT_WHOS, ownValue(value, "who"));
    if (result === undefined) {
      fail("CUSTOM_CONDITION_WHO", ".who must be SELF or OPPONENT");
    } else if (result === "OPPONENT" && when === "ATTACK_FINISHED") {
      fail("CUSTOM_CONDITION_NO_OPPONENT", ".who has no opponent here");
    }
    return result as Who;
  };
  const compare = (): Compare => {
    const result = oneOf(CUSTOM_EFFECT_COMPARES, ownValue(value, "compare"));
    if (result === undefined) {
      fail("CUSTOM_CONDITION_COMPARE", ".compare must be AT_LEAST or AT_MOST");
    }
    return result as Compare;
  };
  const amount = (range: Range): number => {
    const result = ownValue(value, "value");
    if (!within(result, range)) {
      fail(
        "CUSTOM_CONDITION_VALUE",
        `.value must be an integer from ${range.min} to ${range.max}`
      );
    }
    return result as number;
  };
  const flag = (
    key: "has" | "active",
    code: "CUSTOM_CONDITION_HAS" | "CUSTOM_CONDITION_ACTIVE"
  ): boolean => {
    const result = ownValue(value, key);
    if (typeof result !== "boolean") fail(code, `.${key} must be a boolean`);
    return result as boolean;
  };
  let condition: CustomEffectCondition;
  switch (kind) {
    case "RESOURCE": {
      const subject = who();
      const resource = oneOf(
        CUSTOM_EFFECT_RESOURCES,
        ownValue(value, "resource")
      );
      if (resource === undefined) {
        fail("CUSTOM_CONDITION_RESOURCE", ".resource must be HP, MP or MONEY");
      }
      condition = {
        kind,
        who: subject,
        resource: resource as Resource,
        compare: compare(),
        value: amount(CUSTOM_EFFECT_CONDITION_RANGES.RESOURCE)
      };
      break;
    }
    case "CALAMITY": {
      const subject = who();
      const calamity = oneOf(
        CUSTOM_EFFECT_CONDITION_CALAMITIES,
        ownValue(value, "calamity")
      );
      if (calamity === undefined) {
        fail("CUSTOM_CONDITION_CALAMITY", ".calamity must be a calamity or ANY");
      }
      condition = {
        kind,
        who: subject,
        calamity: calamity as Calamity | "ANY",
        has: flag("has", "CUSTOM_CONDITION_HAS")
      };
      break;
    }
    case "HAND_COUNT":
      condition = {
        kind,
        compare: compare(),
        value: amount(CUSTOM_EFFECT_CONDITION_RANGES.HAND_COUNT)
      };
      break;
    case "SURVIVORS":
    case "GF_COUNT":
      condition = {
        kind,
        value: amount(CUSTOM_EFFECT_CONDITION_RANGES[kind])
      };
      break;
    case "END_TIME":
      condition = { kind, active: flag("active", "CUSTOM_CONDITION_ACTIVE") };
      break;
    case "CHANCE": {
      const percent = oneOf(CUSTOM_EFFECT_CHANCES, ownValue(value, "percent"));
      if (percent === undefined) {
        fail(
          "CUSTOM_CONDITION_PERCENT",
          ".percent must be 10 to 90 in steps of 10"
        );
      }
      condition = { kind, percent: percent! };
      break;
    }
  }
  return valid ? condition : null;
}

/** A player has at most one of these at a time. */
const SICKNESSES: ReadonlySet<string> = new Set<Calamity>([
  "COLD",
  "FEVER",
  "HELL_SICKNESS",
  "HEAVEN_SICKNESS"
]);

/** Whether no state of a match can satisfy both conditions. */
function contradicts(
  left: CustomEffectCondition,
  right: CustomEffectCondition
): boolean {
  const emptyRange = (
    first: { compare: Compare; value: number },
    second: { compare: Compare; value: number }
  ): boolean =>
    first.compare === "AT_LEAST" &&
    second.compare === "AT_MOST" &&
    first.value > second.value;
  if (left.kind === "RESOURCE" && right.kind === "RESOURCE") {
    return (
      left.who === right.who &&
      left.resource === right.resource &&
      (emptyRange(left, right) || emptyRange(right, left))
    );
  }
  if (left.kind === "HAND_COUNT" && right.kind === "HAND_COUNT") {
    return emptyRange(left, right) || emptyRange(right, left);
  }
  if (left.kind === "END_TIME" && right.kind === "END_TIME") {
    return left.active !== right.active;
  }
  if (left.kind === "CALAMITY" && right.kind === "CALAMITY") {
    if (left.who !== right.who) return false;
    if (left.calamity === right.calamity) return left.has !== right.has;
    // Having one calamity means having any.
    if (left.calamity === "ANY") return !left.has && right.has;
    if (right.calamity === "ANY") return !right.has && left.has;
    return (
      left.has &&
      right.has &&
      SICKNESSES.has(left.calamity) &&
      SICKNESSES.has(right.calamity)
    );
  }
  return false;
}

const ACTION_KEYS: Readonly<
  Record<CustomEffectActionKind, readonly string[]>
> = {
  CHANGE_RESOURCE: ["kind", "resource", "direction", "amount"],
  STEAL_RESOURCE: ["kind", "resource", "amount"],
  ADD_CALAMITY: ["kind", "calamity"],
  REMOVE_CALAMITIES: ["kind", "scope"],
  DISCARD_CARDS: ["kind", "count"],
  STEAL_CARDS: ["kind", "count"],
  GRANT_CARDS: ["kind", "count"],
  FORGET_MIRACLES: ["kind", "count"],
  ASSIGN_GUARDIAN: ["kind"],
  DISMISS_GUARDIAN: ["kind"],
  ADD_LASTING: ["kind", "resource", "direction", "value", "turns"]
};

function checkAction(
  value: unknown,
  when: CustomEffectWhen | undefined,
  target: CustomEffectTarget | undefined,
  report: Report
): CustomEffectAction | null {
  if (!isRecord(value)) {
    report("CUSTOM_ACTION_NOT_OBJECT", " must be an object");
    return null;
  }
  const kind = oneOf(CUSTOM_EFFECT_ACTION_KINDS, ownValue(value, "kind"));
  if (kind === undefined) {
    report("CUSTOM_ACTION_KIND", ".kind is not an action");
    return null;
  }
  let valid = true;
  const fail: Report = (code, problem) => {
    valid = false;
    report(code, problem);
  };
  if (hasUnknownKeys(value, ACTION_KEYS[kind])) {
    fail("CUSTOM_ACTION_UNKNOWN_FIELDS", " has unknown fields");
  }
  if (
    target === "SELF" &&
    (kind === "STEAL_RESOURCE" || kind === "STEAL_CARDS")
  ) {
    fail("CUSTOM_EFFECT_STEAL_FROM_SELF", " cannot steal from oneself");
  }
  const resource = (): Resource => {
    const result = oneOf(
      CUSTOM_EFFECT_RESOURCES,
      ownValue(value, "resource")
    );
    if (result === undefined) {
      fail("CUSTOM_ACTION_RESOURCE", ".resource must be HP, MP or MONEY");
    }
    return result as Resource;
  };
  const amount = (): CustomEffectAmount => {
    const result = checkAmount(ownValue(value, "amount"), when, fail);
    return result as CustomEffectAmount;
  };
  const direction = (): (typeof CUSTOM_EFFECT_DIRECTIONS)[number] => {
    const result = oneOf(
      CUSTOM_EFFECT_DIRECTIONS,
      ownValue(value, "direction")
    );
    if (result === undefined) {
      fail("CUSTOM_ACTION_DIRECTION", ".direction must be GAIN or LOSE");
    }
    return result!;
  };
  const lasting = (
    key: "value" | "turns",
    code: "CUSTOM_ACTION_LASTING_VALUE" | "CUSTOM_ACTION_LASTING_TURNS"
  ): number => {
    const range = LASTING_EFFECT_RANGES[key];
    const result = ownValue(value, key);
    if (!within(result, range)) {
      fail(code, `.${key} must be an integer from ${range.min} to ${range.max}`);
    }
    return result as number;
  };
  let action: CustomEffectAction;
  switch (kind) {
    case "CHANGE_RESOURCE":
      action = {
        kind,
        resource: resource(),
        direction: direction(),
        amount: amount()
      };
      break;
    case "ADD_LASTING":
      action = {
        kind,
        resource: resource(),
        direction: direction(),
        value: lasting("value", "CUSTOM_ACTION_LASTING_VALUE"),
        turns: lasting("turns", "CUSTOM_ACTION_LASTING_TURNS")
      };
      break;
    case "STEAL_RESOURCE":
      action = { kind, resource: resource(), amount: amount() };
      break;
    case "ADD_CALAMITY": {
      const calamity = oneOf(
        CUSTOM_EFFECT_CALAMITIES,
        ownValue(value, "calamity")
      );
      if (calamity === undefined) {
        fail("CUSTOM_ACTION_CALAMITY", ".calamity must be a calamity");
      }
      action = { kind, calamity: calamity! };
      break;
    }
    case "REMOVE_CALAMITIES": {
      const scope = oneOf(CUSTOM_EFFECT_SCOPES, ownValue(value, "scope"));
      if (scope === undefined) {
        fail("CUSTOM_ACTION_SCOPE", ".scope must be MILD or ALL");
      }
      action = { kind, scope: scope! };
      break;
    }
    case "DISCARD_CARDS":
    case "STEAL_CARDS":
    case "GRANT_CARDS":
    case "FORGET_MIRACLES": {
      const range = CUSTOM_EFFECT_CARD_COUNTS[kind];
      const count = ownValue(value, "count");
      if (!within(count, range)) {
        fail(
          "CUSTOM_ACTION_CARD_COUNT",
          `.count must be an integer from ${range.min} to ${range.max}`
        );
      }
      action = { kind, count: count as number };
      break;
    }
    case "ASSIGN_GUARDIAN":
    case "DISMISS_GUARDIAN":
      action = { kind };
      break;
  }
  return valid ? action : null;
}

const EFFECT_KEYS = ["when", "conditions", "target", "actions"] as const;

/** Validates the untrusted `effects` of a card of this kind. */
export function checkCustomEffects(
  value: unknown,
  kind: CustomCardKind
): CustomEffectsCheck {
  const issues: CustomEffectIssue[] = [];
  const effects: CustomEffect[] = [];
  if (!Array.isArray(value)) {
    issues.push({
      code: "CUSTOM_EFFECTS_NOT_ARRAY",
      message: "effects must be an array"
    });
    return { issues, effects: null };
  }
  if (value.length > MAX_CUSTOM_EFFECTS) {
    issues.push({
      code: "CUSTOM_EFFECT_COUNT",
      message: `effects must have at most ${MAX_CUSTOM_EFFECTS} entries`
    });
    return { issues, effects: null };
  }
  for (let effectIndex = 0; effectIndex < value.length; effectIndex += 1) {
    const path = `effects[${effectIndex}]`;
    const report: Report = (code, problem) => {
      issues.push({ code, message: `${path}${problem}`, effectIndex });
    };
    const entry: unknown = value[effectIndex];
    if (!isRecord(entry)) {
      report("CUSTOM_EFFECT_NOT_OBJECT", " must be an object");
      continue;
    }
    if (hasUnknownKeys(entry, EFFECT_KEYS)) {
      report("CUSTOM_EFFECT_UNKNOWN_FIELDS", " has unknown fields");
    }
    const when = oneOf(CUSTOM_EFFECT_WHENS, ownValue(entry, "when"));
    if (when === undefined) {
      report("CUSTOM_EFFECT_WHEN", ".when is not a moment");
    } else if (
      oneOf<CustomEffectWhen>(CUSTOM_EFFECT_WHENS_BY_CATEGORY[kind], when)
        === undefined
    ) {
      report(
        "CUSTOM_EFFECT_WHEN_CATEGORY",
        `.when cannot happen to a card of kind ${kind}`
      );
    }
    const target = oneOf(CUSTOM_EFFECT_TARGETS, ownValue(entry, "target"));
    if (target === undefined) {
      report("CUSTOM_EFFECT_TARGET", ".target is not a target");
    } else if (target === "OPPONENT" && when === "ATTACK_FINISHED") {
      report("CUSTOM_EFFECT_NO_OPPONENT_TARGET", ".target has no opponent here");
    }

    const conditions: CustomEffectCondition[] = [];
    const conditionValues = ownValue(entry, "conditions");
    if (!Array.isArray(conditionValues)) {
      report("CUSTOM_CONDITIONS_NOT_ARRAY", ".conditions must be an array");
    } else if (conditionValues.length > MAX_CUSTOM_EFFECT_CONDITIONS) {
      report(
        "CUSTOM_CONDITION_COUNT",
        `.conditions must have at most ${MAX_CUSTOM_EFFECT_CONDITIONS} entries`
      );
    } else {
      for (let index = 0; index < conditionValues.length; index += 1) {
        const reportCondition: Report = (code, problem) => {
          issues.push({
            code,
            message: `${path}.conditions[${index}]${problem}`,
            effectIndex,
            conditionIndex: index
          });
        };
        const condition = checkCondition(
          conditionValues[index],
          when,
          reportCondition
        );
        if (condition === null) continue;
        // Copies have a fixed key order, so equal conditions serialize alike.
        const serialized = JSON.stringify(condition);
        if (
          conditions.some((other) => JSON.stringify(other) === serialized)
        ) {
          reportCondition("CUSTOM_CONDITION_DUPLICATED", " is duplicated");
        } else if (
          condition.kind === "CHANCE" &&
          conditions.some((other) => other.kind === "CHANCE")
        ) {
          reportCondition(
            "CUSTOM_CONDITION_CHANCE_TWICE",
            " is a second chance"
          );
        } else if (
          conditions.some((other) => contradicts(other, condition))
        ) {
          reportCondition(
            "CUSTOM_CONDITION_IMPOSSIBLE",
            " can never hold together with the other condition"
          );
        }
        conditions.push(condition);
      }
    }

    const actions: CustomEffectAction[] = [];
    const actionValues = ownValue(entry, "actions");
    if (!Array.isArray(actionValues)) {
      report("CUSTOM_ACTIONS_NOT_ARRAY", ".actions must be an array");
    } else if (
      actionValues.length < 1 ||
      actionValues.length > MAX_CUSTOM_EFFECT_ACTIONS
    ) {
      report(
        "CUSTOM_ACTION_COUNT",
        `.actions must have 1 to ${MAX_CUSTOM_EFFECT_ACTIONS} entries`
      );
    } else {
      for (let index = 0; index < actionValues.length; index += 1) {
        const action = checkAction(
          actionValues[index],
          when,
          target,
          (code, problem) => {
            issues.push({
              code,
              message: `${path}.actions[${index}]${problem}`,
              effectIndex,
              actionIndex: index
            });
          }
        );
        if (action !== null) actions.push(action);
      }
    }
    if (when !== undefined && target !== undefined) {
      effects.push({ when, conditions, target, actions });
    }
  }
  return { issues, effects: issues.length === 0 ? effects : null };
}

/** The words of the generated text, also for the choices of an editor. */
export const CUSTOM_EFFECT_WHEN_TEXTS: Readonly<Record<CustomEffectWhen, string>> = {
  USED: "使ったとき",
  DAMAGE_DEALT: "ダメージを与えたとき",
  ATTACK_FINISHED: "攻撃が終わったとき",
  DEFENDED: "防御に使ったとき",
  FULLY_BLOCKED: "防御に使いダメージが0だったとき",
  DAMAGE_TAKEN: "防御に使いダメージを受けたとき"
};
export const CUSTOM_EFFECT_TARGET_TEXTS: Readonly<Record<CustomEffectTarget, string>> = {
  SELF: "自分",
  OPPONENT: "相手",
  ALL_ENEMIES: "敵全員",
  EVERYONE: "みんな",
  RANDOM_ENEMY: "無作為な敵1人",
  RANDOM_PLAYER: "自分を含む無作為な1人"
};
const WHO_TEXTS: Readonly<Record<Who, string>> = {
  SELF: "自分",
  OPPONENT: "相手"
};
const RESOURCE_TEXTS: Readonly<Record<Resource, string>> = {
  HP: "HP",
  MP: "MP",
  MONEY: "¥"
};
const COMPARE_TEXTS: Readonly<Record<Compare, string>> = {
  AT_LEAST: "以上",
  AT_MOST: "以下"
};

function conditionText(
  condition: Exclude<CustomEffectCondition, { kind: "CHANCE" }>
): string {
  switch (condition.kind) {
    case "RESOURCE":
      return `${WHO_TEXTS[condition.who]}の${RESOURCE_TEXTS[condition.resource]}が${condition.value}${COMPARE_TEXTS[condition.compare]}`;
    case "CALAMITY": {
      const calamity =
        condition.calamity === "ANY"
          ? "災い"
          : CUSTOM_CALAMITY_NAMES[condition.calamity];
      return `${WHO_TEXTS[condition.who]}が${calamity}を受けて${condition.has ? "いる" : "いない"}`;
    }
    case "HAND_COUNT":
      return `自分の神器が${condition.value}個${COMPARE_TEXTS[condition.compare]}`;
    case "SURVIVORS":
      return `生き残りが${condition.value}人以下`;
    case "GF_COUNT":
      return `G.F.が${condition.value}以上`;
    case "END_TIME":
      return condition.active ? "終末の時" : "終末の時でない";
  }
}

function amountText(
  amount: CustomEffectAmount,
  when: CustomEffectWhen,
  target: CustomEffectTarget
): string {
  if (amount.base === "FIXED") return String(amount.value);
  const bases = {
    DAMAGE: when === "DAMAGE_TAKEN" ? "受けたダメージ" : "与えたダメージ",
    OWN_MP: "自分のMP",
    TARGET_CALAMITIES: `${
      target === "SELF" ? "自分" : target === "OPPONENT" ? "相手" : "その人"
    }の災いの数`,
    SURVIVORS: "生き残りの人数"
  };
  const factors = { 50: "÷2", 100: "", 200: "×2", 500: "×5" };
  return `{${bases[amount.base]}${factors[amount.percent]}（最大${MAX_CUSTOM_EFFECT_AMOUNT}）}`;
}

function actionText(
  action: CustomEffectAction,
  subject: string,
  when: CustomEffectWhen,
  target: CustomEffectTarget
): string {
  switch (action.kind) {
    case "CHANGE_RESOURCE":
      return `${subject}の${RESOURCE_TEXTS[action.resource]}${action.direction === "GAIN" ? "+" : "-"}${amountText(action.amount, when, target)}`;
    case "STEAL_RESOURCE":
      return `${subject}から${RESOURCE_TEXTS[action.resource]}を${amountText(action.amount, when, target)}奪う`;
    case "ADD_CALAMITY":
      return `${subject}に${CUSTOM_CALAMITY_NAMES[action.calamity]}`;
    case "REMOVE_CALAMITIES":
      return action.scope === "ALL"
        ? `${subject}のすべての災いを払う`
        : `${subject}の風邪 熱病 霧 閃光の災いを払う`;
    case "DISCARD_CARDS":
      return `${subject}の神器を無作為に${action.count}個捨てる`;
    case "STEAL_CARDS":
      return `${subject}から神器を無作為に${action.count}個奪う`;
    case "GRANT_CARDS":
      return `${subject}は神器を${action.count}個授かる`;
    case "FORGET_MIRACLES":
      return `${subject}は起こした奇跡を無作為に${action.count}個忘れる`;
    case "ASSIGN_GUARDIAN":
      return `${subject}に無作為な守護神が宿る`;
    case "DISMISS_GUARDIAN":
      return `${subject}の守護神が去る`;
    case "ADD_LASTING":
      return `${subject}の番の終わりに${RESOURCE_TEXTS[action.resource]}${action.direction === "GAIN" ? "+" : "-"}${action.value}（${action.turns}回）`;
  }
}

/** The sentence of one valid effect, generated so that it matches the rules. */
export function customEffectText(effect: CustomEffect): string {
  const { when, target } = effect;
  const conditions: string[] = [];
  let chance = "";
  for (const condition of effect.conditions) {
    // The chance is drawn only after every other condition holds.
    if (condition.kind === "CHANCE") chance = `${condition.percent}%で`;
    else conditions.push(conditionText(condition));
  }
  const premise =
    (conditions.length > 0 ? `${conditions.join("、かつ")}なら` : "") + chance;
  const isRandom = target === "RANDOM_ENEMY" || target === "RANDOM_PLAYER";
  const actions = effect.actions.map((action, index) =>
    actionText(
      action,
      // One person is drawn for the whole effect, not one for every action.
      isRandom && index > 0 ? "その人" : CUSTOM_EFFECT_TARGET_TEXTS[target],
      when,
      target
    )
  );
  return `${CUSTOM_EFFECT_WHEN_TEXTS[when]}、${premise === "" ? "" : `${premise}、`}${actions.join("、")}`;
}
