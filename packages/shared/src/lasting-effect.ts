/**
 * Lasting effects (docs/CARD_SCHEMA.md 9.11): what a player carries from turn to
 * turn. The provisional answers to the open questions are all decided here, so
 * that changing one of them changes only this file.
 */

export type LastingResource = "HP" | "MP" | "MONEY";
export type LastingDirection = "GAIN" | "LOSE";

export type LastingEffect = {
  resource: LastingResource;
  direction: LastingDirection;
  value: number;
  /** How many turn ends are left. */
  turns: number;
  /** Set only while the first turn end does not count yet. */
  waits?: true;
};

/** `value` and `turns` of the action that adds one. */
export const LASTING_EFFECT_RANGES = {
  value: { min: 1, max: 10 },
  turns: { min: 1, max: 5 }
} as const;

/**
 * Question 1: an effect that a player gets during their own turn already counts
 * the end of that turn. `false` starts with their next turn.
 */
const COUNTS_THE_TURN_IT_WAS_ADDED: boolean = true;

/** Question 3: whether removing all calamities also removes harmful ones. */
const CURE_ALL_REMOVES_HARMFUL: boolean = false;

/** The order in which they act at a turn end, one kind after another. */
export const LASTING_EFFECT_ORDER: ReadonlyArray<
  Pick<LastingEffect, "resource" | "direction">
> = (["HP", "MP", "MONEY"] as const).flatMap((resource) =>
  (["GAIN", "LOSE"] as const).map((direction) => ({ resource, direction }))
);

export function sameLastingKind(
  left: Pick<LastingEffect, "resource" | "direction">,
  right: Pick<LastingEffect, "resource" | "direction">
): boolean {
  return left.resource === right.resource && left.direction === right.direction;
}

/** A new effect as its receiver gets it. */
export function newLastingEffect(
  added: Omit<LastingEffect, "waits">,
  receiverHasTheTurn: boolean
): LastingEffect {
  return receiverHasTheTurn && !COUNTS_THE_TURN_IT_WAS_ADDED
    ? { ...added, waits: true }
    : { ...added };
}

/**
 * Question 2: effects of one kind do not add up. The one with more left in total
 * stays, and the older one on a tie. Returns null when nothing changes.
 */
export function mergeLastingEffect(
  current: readonly LastingEffect[],
  added: LastingEffect
): LastingEffect[] | null {
  const held = current.find((effect) => sameLastingKind(effect, added));
  if (held && held.value * held.turns >= added.value * added.turns) return null;
  const all = [
    ...current.filter((effect) => !sameLastingKind(effect, added)),
    added
  ];
  return LASTING_EFFECT_ORDER.flatMap((kind) =>
    all.filter((effect) => sameLastingKind(effect, kind))
  );
}

/** What remains after removing all calamities. */
export function lastingEffectsAfterCureAll(
  current: readonly LastingEffect[]
): LastingEffect[] {
  return CURE_ALL_REMOVES_HARMFUL
    ? current.filter(({ direction }) => direction !== "LOSE")
    : [...current];
}
