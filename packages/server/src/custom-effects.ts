/**
 * Applies the assembled effects of custom cards (docs/CARD_SCHEMA.md 9.4 to
 * 9.6). Everything that has to survive waiting for an answer is kept in
 * `MatchState.customEffectRun`, so a stored match continues where it stopped.
 */
import type { Calamity, CardDefinition } from "../../shared/src/card-types.ts";
import { instructionsOfKind } from "../../shared/src/cards.ts";
import { MAX_CUSTOM_EFFECT_AMOUNT } from "../../shared/src/custom-effect.ts";
import type {
  CustomEffect,
  CustomEffectAction,
  CustomEffectAmount,
  CustomEffectCondition,
  CustomEffectWhen
} from "../../shared/src/custom-effect.ts";
import { deckCardDefinition } from "../../shared/src/deck-preset.ts";
import {
  LASTING_EFFECT_ORDER,
  LASTING_EFFECT_RANGES,
  sameLastingKind
} from "../../shared/src/lasting-effect.ts";
import type { LastingEffect } from "../../shared/src/lasting-effect.ts";
import { MAX_HAND_SIZE, clampResource } from "../../shared/src/model.ts";
import type {
  CustomEffectAnswer,
  CustomEffectContinuation,
  CustomEffectQuestion,
  CustomEffectRun,
  CustomEffectStep,
  MatchState,
  PendingAttack,
  PlayerState,
  ResolvedDefense
} from "../../shared/src/model.ts";
import type {
  RandomContext,
  WeightedCandidate
} from "../../shared/src/rng.ts";
import type { EngineContext, EventPayload } from "./engine.ts";
import type { EventVisibility } from "../../shared/src/model.ts";

const SINGLE_TARGET_THINK_MS = 50_000;
const GROUP_TARGET_THINK_MS = 30_000;

/** The standard rules that custom effects are made of. */
export type CustomEffectRules = {
  maxReactionDepth: number;
  emit(
    context: EngineContext,
    payload: EventPayload,
    visibility?: EventVisibility
  ): unknown;
  draw<T>(
    context: EngineContext,
    candidates: readonly WeightedCandidate<T>[],
    reason: RandomContext
  ): T;
  drawPlayer(
    context: EngineContext,
    players: readonly PlayerState[]
  ): string | null;
  alivePlayers(state: MatchState): PlayerState[];
  isEnemy(actor: PlayerState, target: PlayerState): boolean;
  isDecided(state: MatchState): boolean;
  deadlineFor(context: EngineContext, playerId: string): string | null;
  resolveHpZero(
    context: EngineContext,
    playerId: string,
    sourcePlayerId: string | null
  ): void;
  loseHpWithGuardian(
    context: EngineContext,
    playerId: string,
    hpLoss: number
  ): void;
  applyCalamity(
    context: EngineContext,
    playerId: string,
    calamity: Calamity
  ): void;
  removeCalamities(
    context: EngineContext,
    playerId: string,
    scope: "MILD" | "ALL"
  ): void;
  grantCard(context: EngineContext, playerId: string): void;
  discardCards(context: EngineContext, playerId: string, count: number): void;
  forgetMiracles(context: EngineContext, playerId: string, count: number): void;
  assignGuardian(context: EngineContext, playerId: string): void;
  addLastingEffect(
    context: EngineContext,
    playerId: string,
    effect: Omit<LastingEffect, "waits">
  ): void;
  applyBasicRecovery(
    context: EngineContext,
    ownerId: string,
    targetId: string,
    definition: CardDefinition
  ): void;
};

/** What the finished effects hand over to the rest of the turn. */
export type FinishedCustomEffects = {
  run: CustomEffectRun;
  /** Every revival since the action started. */
  revivalGrantCounts: Record<string, number>;
  defenseGrantCounts: Record<string, number>;
};

function matchDefinition(
  state: MatchState,
  cardDefinitionId: string
): CardDefinition {
  const definition = deckCardDefinition(state.deck, cardDefinitionId);
  if (!definition) throw new Error(`Unknown card ${cardDefinitionId}`);
  return definition;
}

/** Whether using the goods card or miracle takes a chosen enemy (9.4, 8). */
export function customUseTakesOpponent(definition: CardDefinition): boolean {
  return (definition.effects ?? []).some(
    ({ when, target, conditions }) =>
      when === "USED" &&
      (target === "OPPONENT" ||
        conditions.some(
          (condition) => "who" in condition && condition.who === "OPPONENT"
        ))
  );
}

/** The effects of these cards at these moments, in the order they apply. */
export function customEffectSteps(
  state: MatchState,
  cardDefinitionIds: readonly string[],
  moments: readonly CustomEffectWhen[]
): CustomEffectStep[] {
  return cardDefinitionIds.flatMap((cardDefinitionId) =>
    (matchDefinition(state, cardDefinitionId).effects ?? []).flatMap(
      ({ when }, effectIndex) =>
        moments.includes(when) ? [{ cardDefinitionId, effectIndex }] : []
    )
  );
}

/** The effects of the armor once its attack has dealt its damage. */
export function defenseEffectSteps(
  state: MatchState,
  defense: ResolvedDefense
): CustomEffectStep[] {
  return customEffectSteps(state, defense.cardDefinitionIds, [
    "DEFENDED",
    defense.receivedDamage > 0 ? "DAMAGE_TAKEN" : "FULLY_BLOCKED"
  ]);
}

/** Defense that a card adds to the answer to a custom effect; null for none. */
export function customEffectDefense(
  definition: CardDefinition,
  question: CustomEffectQuestion
): number | null {
  return question.armorUsable
    ? instructionsOfKind(definition, "DEFENSE")[0]?.amount ?? null
    : null;
}

function losesHp(action: CustomEffectAction): boolean {
  return (
    (action.kind === "STEAL_RESOURCE" && action.resource === "HP") ||
    (action.kind === "CHANGE_RESOURCE" &&
      action.resource === "HP" &&
      action.direction === "LOSE")
  );
}

function isWelcome(action: CustomEffectAction): boolean {
  return (
    (action.kind === "CHANGE_RESOURCE" && action.direction === "GAIN") ||
    action.kind === "REMOVE_CALAMITIES" ||
    action.kind === "GRANT_CARDS" ||
    action.kind === "ASSIGN_GUARDIAN" ||
    (action.kind === "ADD_LASTING" && action.direction === "GAIN")
  );
}

function currentRun(context: EngineContext): CustomEffectRun {
  const run = context.state.customEffectRun;
  if (!run) throw new Error("Custom effect state disappeared");
  return run;
}

function updateRun(
  context: EngineContext,
  changes: Partial<CustomEffectRun>
): CustomEffectRun {
  const run = { ...currentRun(context), ...changes };
  context.state = { ...context.state, customEffectRun: run };
  return run;
}

function player(context: EngineContext, playerId: string): PlayerState {
  const found = context.state.players[playerId];
  if (!found) throw new Error(`Unknown player ${playerId}`);
  return found;
}

function stepEffect(
  state: MatchState,
  step: CustomEffectStep
): CustomEffect | null {
  if (step.effectIndex === null) return null;
  const effect = matchDefinition(state, step.cardDefinitionId).effects?.[
    step.effectIndex
  ];
  if (!effect) throw new Error("Custom effect does not exist");
  return effect;
}

function pendingSeries(
  state: MatchState,
  seriesId: string
): PendingAttack | null {
  return state.pendingAction?.kind === "ATTACK" &&
    state.pendingAction.attack.seriesId === seriesId
    ? state.pendingAction
    : null;
}

function compares(
  actual: number,
  compare: "AT_LEAST" | "AT_MOST",
  value: number
): boolean {
  return compare === "AT_LEAST" ? actual >= value : actual <= value;
}

function resourceOf(
  target: PlayerState,
  resource: "HP" | "MP" | "MONEY"
): number {
  return resource === "HP"
    ? target.hp
    : resource === "MP"
      ? target.mp
      : target.money;
}

function conditionHolds(
  context: EngineContext,
  rules: CustomEffectRules,
  run: CustomEffectRun,
  condition: Exclude<CustomEffectCondition, { kind: "CHANCE" }>
): boolean {
  const { state } = context;
  switch (condition.kind) {
    case "RESOURCE":
    case "CALAMITY": {
      // Without an opponent nothing can be said about one.
      const subjectId =
        condition.who === "SELF" ? run.ownerId : run.opponentId;
      if (subjectId === null) return false;
      const subject = player(context, subjectId);
      if (condition.kind === "RESOURCE") {
        return compares(
          resourceOf(subject, condition.resource),
          condition.compare,
          condition.value
        );
      }
      const has =
        condition.calamity === "ANY"
          ? Object.keys(subject.calamities).length > 0
          : subject.calamities[condition.calamity] === true;
      return has === condition.has;
    }
    case "HAND_COUNT":
      return compares(
        player(context, run.ownerId).hand.length,
        condition.compare,
        condition.value
      );
    case "SURVIVORS":
      return rules.alivePlayers(state).length <= condition.value;
    case "GF_COUNT":
      return state.gfCount >= condition.value;
    case "END_TIME":
      return state.endTimeActive === condition.active;
  }
}

/** Everyone the effect can reach, from its owner on in seat order. */
function candidateTargets(
  context: EngineContext,
  rules: CustomEffectRules,
  run: CustomEffectRun,
  effect: CustomEffect
): PlayerState[] {
  const owner = player(context, run.ownerId);
  const alive = rules.alivePlayers(context.state);
  const fromOwner = [
    ...alive.filter(({ seat }) => seat >= owner.seat),
    ...alive.filter(({ seat }) => seat < owner.seat)
  ];
  switch (effect.target) {
    case "SELF":
      return [owner];
    case "OPPONENT":
      return fromOwner.filter(({ playerId }) => playerId === run.opponentId);
    case "ALL_ENEMIES":
    case "RANDOM_ENEMY":
      return fromOwner.filter((target) => rules.isEnemy(owner, target));
    case "EVERYONE":
    case "RANDOM_PLAYER":
      return fromOwner;
  }
}

/** Checks the conditions once and returns who the effect reaches. */
function triggeredTargets(
  context: EngineContext,
  rules: CustomEffectRules,
  run: CustomEffectRun,
  step: CustomEffectStep
): string[] {
  const effect = stepEffect(context.state, step);
  if (effect === null || step.effectIndex === null) {
    return run.basicTargetId === null ? [] : [run.basicTargetId];
  }
  let chance: number | null = null;
  for (const condition of effect.conditions) {
    if (condition.kind === "CHANCE") chance = condition.percent;
    else if (!conditionHolds(context, rules, run, condition)) return [];
  }
  const targets = candidateTargets(context, rules, run, effect);
  if (targets.length === 0) return [];
  const succeeded =
    chance === null
      ? null
      : rules.draw(
          context,
          [
            { key: "SUCCESS", weight: chance, value: true },
            { key: "FAILURE", weight: 100 - chance, value: false }
          ],
          "CUSTOM_EFFECT_CHANCE"
        );
  rules.emit(context, {
    type: "CUSTOM_EFFECT_TRIGGERED",
    playerId: run.ownerId,
    cardDefinitionId: step.cardDefinitionId,
    effectIndex: step.effectIndex,
    chanceSucceeded: succeeded
  });
  if (succeeded === false) return [];
  if (effect.target === "RANDOM_ENEMY" || effect.target === "RANDOM_PLAYER") {
    const drawn = rules.drawPlayer(context, targets);
    return drawn === null ? [] : [drawn];
  }
  return targets.map(({ playerId }) => playerId);
}

/** Whether others answer the step before it reaches them. */
function isAnswerable(state: MatchState, step: CustomEffectStep): boolean {
  const effect = stepEffect(state, step);
  // Recovery of another player is answered like that of a standard goods card.
  return effect === null || !effect.actions.every(isWelcome);
}

function amountFor(
  context: EngineContext,
  rules: CustomEffectRules,
  run: CustomEffectRun,
  amount: CustomEffectAmount,
  receiverId: string
): number {
  if (amount.base === "FIXED") return amount.value;
  const bases = {
    DAMAGE: run.damage,
    OWN_MP: player(context, run.ownerId).mp,
    TARGET_CALAMITIES: Object.keys(player(context, receiverId).calamities)
      .length,
    SURVIVORS: rules.alivePlayers(context.state).length
  };
  return Math.max(
    0,
    Math.min(
      MAX_CUSTOM_EFFECT_AMOUNT,
      Math.floor((bases[amount.base] * amount.percent) / 100)
    )
  );
}

function changeResource(
  context: EngineContext,
  rules: CustomEffectRules,
  playerId: string,
  resource: "HP" | "MP" | "MONEY",
  delta: number
): void {
  rules.emit(context, {
    type: "RESOURCE_CHANGED",
    playerId,
    resource,
    delta,
    valueAfter: clampResource(
      resourceOf(player(context, playerId), resource) + delta
    ),
    reason: "CARD_EFFECT"
  });
}

/** Takes a resource, after the defense of the answer, and returns the loss. */
function takeResource(
  context: EngineContext,
  rules: CustomEffectRules,
  receiverId: string,
  giverId: string,
  resource: "HP" | "MP" | "MONEY",
  amount: number
): number {
  let taken = amount;
  const { answers } = currentRun(context);
  const answer = answers[receiverId];
  if (resource === "HP" && receiverId !== giverId && answer) {
    const reduced = Math.min(answer.defense, taken);
    taken -= reduced;
    updateRun(context, {
      answers: {
        ...answers,
        [receiverId]: { ...answer, defense: answer.defense - reduced }
      }
    });
  }
  const loss = Math.min(
    taken,
    resourceOf(player(context, receiverId), resource)
  );
  if (loss > 0) changeResource(context, rules, receiverId, resource, -loss);
  return loss;
}

function settleHpLoss(
  context: EngineContext,
  rules: CustomEffectRules,
  receiverId: string,
  giverId: string,
  loss: number
): void {
  if (loss === 0) return;
  rules.resolveHpZero(
    context,
    receiverId,
    giverId === receiverId ? null : giverId
  );
  rules.loseHpWithGuardian(context, receiverId, loss);
}

function stealCards(
  context: EngineContext,
  rules: CustomEffectRules,
  fromPlayerId: string,
  toPlayerId: string,
  count: number
): void {
  for (let index = 0; index < count; index += 1) {
    const { hand } = player(context, fromPlayerId);
    if (
      hand.length === 0 ||
      player(context, toPlayerId).hand.length >= MAX_HAND_SIZE
    ) {
      return;
    }
    const stolen = rules.draw(
      context,
      hand.map((card) => ({ key: card.instanceId, weight: 1, value: card })),
      "CARD_STEAL"
    );
    rules.emit(
      context,
      {
        type: "CARD_TRANSFERRED",
        fromPlayerId,
        toPlayerId,
        card: { ...stolen, dreamDisguiseCardDefinitionId: null }
      },
      { scope: "PLAYERS", playerIds: [toPlayerId, fromPlayerId] }
    );
  }
}

/** `giverId` gets what is stolen: the owner, or whoever reflected to them. */
function applyAction(
  context: EngineContext,
  rules: CustomEffectRules,
  action: CustomEffectAction,
  receiverId: string,
  giverId: string
): void {
  const run = currentRun(context);
  switch (action.kind) {
    case "CHANGE_RESOURCE": {
      const amount = amountFor(context, rules, run, action.amount, receiverId);
      if (amount === 0) return;
      if (action.direction === "GAIN") {
        changeResource(context, rules, receiverId, action.resource, amount);
        return;
      }
      const loss = takeResource(
        context,
        rules,
        receiverId,
        giverId,
        action.resource,
        amount
      );
      if (action.resource === "HP") {
        settleHpLoss(context, rules, receiverId, giverId, loss);
      }
      return;
    }
    case "STEAL_RESOURCE": {
      if (receiverId === giverId) return;
      const loss = takeResource(
        context,
        rules,
        receiverId,
        giverId,
        action.resource,
        amountFor(context, rules, run, action.amount, receiverId)
      );
      if (loss > 0 && player(context, giverId).alive) {
        changeResource(context, rules, giverId, action.resource, loss);
      }
      if (action.resource === "HP") {
        settleHpLoss(context, rules, receiverId, giverId, loss);
      }
      return;
    }
    case "ADD_CALAMITY":
      rules.applyCalamity(context, receiverId, action.calamity);
      return;
    case "REMOVE_CALAMITIES":
      rules.removeCalamities(context, receiverId, action.scope);
      return;
    case "DISCARD_CARDS":
      rules.discardCards(context, receiverId, action.count);
      return;
    case "STEAL_CARDS":
      if (receiverId !== giverId && player(context, giverId).alive) {
        stealCards(context, rules, receiverId, giverId, action.count);
      }
      return;
    case "GRANT_CARDS":
      for (let index = 0; index < action.count; index += 1) {
        rules.grantCard(context, receiverId);
      }
      return;
    case "FORGET_MIRACLES":
      rules.forgetMiracles(context, receiverId, action.count);
      return;
    case "ASSIGN_GUARDIAN":
      rules.assignGuardian(context, receiverId);
      return;
    case "ADD_LASTING": {
      const { resource, direction, value, turns } = action;
      rules.addLastingEffect(context, receiverId, {
        resource,
        direction,
        value,
        turns
      });
      return;
    }
    case "DISMISS_GUARDIAN": {
      const { guardian } = player(context, receiverId);
      if (guardian) {
        rules.emit(context, {
          type: "GUARDIAN_DEPARTED",
          playerId: receiverId,
          guardianId: guardian.guardianId,
          reason: "CARD_EFFECT"
        });
      }
      return;
    }
  }
}

function isStopped(context: EngineContext, rules: CustomEffectRules): boolean {
  return (
    !player(context, currentRun(context).ownerId).alive ||
    rules.isDecided(context.state)
  );
}

/** Does the current step to one player. */
function applyStep(
  context: EngineContext,
  rules: CustomEffectRules,
  receiverId: string,
  giverId: string
): void {
  const run = currentRun(context);
  const step = run.steps[run.stepIndex];
  if (!step) throw new Error("Custom effect step does not exist");
  const effect = stepEffect(context.state, step);
  if (effect === null) {
    rules.applyBasicRecovery(
      context,
      run.ownerId,
      receiverId,
      matchDefinition(context.state, step.cardDefinitionId)
    );
    return;
  }
  for (const action of effect.actions) {
    if (!player(context, receiverId).alive || isStopped(context, rules)) return;
    applyAction(context, rules, action, receiverId, giverId);
  }
}

function requestAnswer(
  context: EngineContext,
  rules: CustomEffectRules,
  targetId: string,
  actorId: string
): void {
  const run = currentRun(context);
  const step = run.steps[run.stepIndex];
  if (!step) throw new Error("Custom effect step does not exist");
  const effect = stepEffect(context.state, step);
  // The answer also counts for the armor that follows in the same attack.
  const armorSteps =
    run.then.kind === "DEFENSE" &&
    player(context, run.then.defense.defenderId).alive
      ? defenseEffectSteps(context.state, run.then.defense)
      : [];
  const armorUsable = [
    ...run.steps.slice(run.stepIndex),
    ...armorSteps
  ].some((remaining) => {
    const candidate = stepEffect(context.state, remaining);
    return (
      candidate !== null &&
      candidate.target !== "SELF" &&
      candidate.actions.some(losesHp)
    );
  });
  const attackId =
    `${run.seriesId}:effect:${context.state.eventSequence + 1}`;
  const reactionId = `${attackId}:reaction:1`;
  rules.emit(context, {
    type: "ATTACK_CREATED",
    attack: {
      attackId,
      reactionId,
      reactionDepth: 1,
      seriesId: run.seriesId,
      attackNumber: 1,
      totalAttacks: 1,
      targetIndex: 0,
      totalTargets: 1,
      attackKind: "TARGETED_CARD",
      actorId,
      targetPlayerId: targetId,
      sourceCardInstanceIds: [],
      sourceLearnedMiracleIds: [],
      sourceCardDefinitionIds: [step.cardDefinitionId],
      element: "PHYSICAL",
      power: 0,
      hit: true
    },
    actionOwnerId: run.ownerId,
    targetPlayerIds: [targetId],
    hitRate: 100,
    attackerGrantCount: 0,
    completion: "FINISH_TURN",
    deferredTargetedCardEffect: {
      kind: "CUSTOM_EFFECT",
      ownerId: run.ownerId,
      cardDefinitionId: step.cardDefinitionId,
      effectIndex: step.effectIndex,
      position: run.askPosition,
      total: run.askTotal,
      armorUsable,
      inputThinkMs:
        effect?.target === "ALL_ENEMIES" || effect?.target === "EVERYONE"
          ? GROUP_TARGET_THINK_MS
          : SINGLE_TARGET_THINK_MS
    }
  });
  rules.emit(context, {
    type: "REACTION_REQUESTED",
    reactionId,
    attackId,
    playerId: targetId,
    inputDeadlineAt: rules.deadlineFor(context, targetId)
  });
}

function finishRun(context: EngineContext): FinishedCustomEffects {
  const run = currentRun(context);
  const counts = pendingSeries(context.state, run.seriesId);
  const revivalGrantCounts = { ...run.revivalGrantCounts };
  for (const [playerId, count] of Object.entries(
    counts?.revivalGrantCounts ?? {}
  )) {
    revivalGrantCounts[playerId] =
      (revivalGrantCounts[playerId] ?? 0) + count;
  }
  const { customEffectRun: _finished, ...state } = context.state;
  context.state =
    run.suspendedAttack && counts
      ? {
          ...state,
          pendingAction: {
            ...run.suspendedAttack,
            usedDefenseCardInstanceIds: counts.usedDefenseCardInstanceIds,
            defenseGrantCounts: counts.defenseGrantCounts,
            revivalGrantCounts: counts.revivalGrantCounts
          }
        }
      : state;
  return {
    run,
    revivalGrantCounts,
    defenseGrantCounts: { ...counts?.defenseGrantCounts }
  };
}

/** Continues until an answer is needed (null) or every effect is done. */
export function advanceCustomEffects(
  context: EngineContext,
  rules: CustomEffectRules
): FinishedCustomEffects | null {
  for (;;) {
    const run = currentRun(context);
    const step = run.steps[run.stepIndex];
    if (!step || isStopped(context, rules)) return finishRun(context);
    const answerable = run.asks && isAnswerable(context.state, step);
    if (run.targetIds === null) {
      const targetIds = triggeredTargets(context, rules, run, step);
      updateRun(context, {
        targetIds,
        targetIndex: 0,
        askPosition: 0,
        askTotal: answerable
          ? targetIds.filter((targetId) => {
              const answer = run.answers[targetId];
              return targetId !== run.ownerId && (!answer || answer.reflects);
            }).length
          : 0
      });
      continue;
    }
    const targetId = run.targetIds[run.targetIndex];
    if (targetId === undefined) {
      updateRun(context, { stepIndex: run.stepIndex + 1, targetIds: null });
      continue;
    }
    if (player(context, targetId).alive) {
      const answer = run.answers[targetId];
      if (
        answerable &&
        targetId !== run.ownerId &&
        (!answer || answer.reflects)
      ) {
        updateRun(context, { askPosition: run.askPosition + 1 });
        if (answer) requestAnswer(context, rules, run.ownerId, targetId);
        else requestAnswer(context, rules, targetId, run.ownerId);
        return null;
      }
      applyStep(context, rules, targetId, run.ownerId);
    }
    updateRun(context, { targetIndex: run.targetIndex + 1 });
  }
}

export type StartCustomEffectsInput = {
  seriesId: string;
  ownerId: string;
  opponentId: string | null;
  basicTargetId?: string;
  damage?: number;
  asks?: boolean;
  steps: CustomEffectStep[];
  answers?: Readonly<Record<string, CustomEffectAnswer>>;
  suspendedAttack: PendingAttack | null;
  then: CustomEffectContinuation;
};

export function startCustomEffects(
  context: EngineContext,
  rules: CustomEffectRules,
  input: StartCustomEffectsInput
): FinishedCustomEffects | null {
  context.state = {
    ...context.state,
    customEffectRun: {
      seriesId: input.seriesId,
      ownerId: input.ownerId,
      opponentId: input.opponentId === input.ownerId ? null : input.opponentId,
      basicTargetId: input.basicTargetId ?? null,
      damage: input.damage ?? 0,
      asks: input.asks ?? true,
      steps: input.steps,
      stepIndex: 0,
      targetIds: null,
      targetIndex: 0,
      askPosition: 0,
      askTotal: 0,
      answers: { ...input.answers },
      revivalGrantCounts: {},
      suspendedAttack: input.suspendedAttack,
      then: input.then
    }
  };
  return advanceCustomEffects(context, rules);
}

/** Uses the validated and committed answer of the asked player. */
export function answerCustomEffect(
  context: EngineContext,
  rules: CustomEffectRules,
  pending: PendingAttack,
  reaction: {
    reflects: boolean;
    defense: number;
    applySelfEffects: () => void;
  }
): FinishedCustomEffects | null {
  const run = currentRun(context);
  const playerId = pending.attack.targetPlayerId;
  const targetId = run.targetIds?.[run.targetIndex];
  if (targetId === undefined) throw new Error("Custom effect has no target");
  const otherId = playerId === run.ownerId ? targetId : run.ownerId;
  const nextTarget = (): FinishedCustomEffects | null => {
    updateRun(context, { targetIndex: run.targetIndex + 1 });
    return advanceCustomEffects(context, rules);
  };
  updateRun(context, {
    answers: {
      ...run.answers,
      [playerId]: {
        reflects: reaction.reflects,
        defense:
          (run.answers[playerId]?.defense ?? 0) +
          (reaction.reflects ? 0 : reaction.defense)
      }
    }
  });
  if (!reaction.reflects) {
    applyStep(context, rules, playerId, otherId);
    reaction.applySelfEffects();
    return nextTarget();
  }
  reaction.applySelfEffects();
  const { attackId, reactionDepth } = pending.attack;
  if (reactionDepth >= rules.maxReactionDepth) {
    rules.emit(context, {
      type: "REACTION_CHAIN_ABORTED",
      attackId,
      maxDepth: rules.maxReactionDepth
    });
    return nextTarget();
  }
  if (!player(context, otherId).alive || isStopped(context, rules)) {
    return nextTarget();
  }
  const reactionId = `${attackId}:reaction:${reactionDepth + 1}`;
  rules.emit(context, {
    type: "ATTACK_REDIRECTED",
    attackId,
    reactionId,
    actorId: playerId,
    targetPlayerId: otherId,
    reactionDepth: reactionDepth + 1,
    redirectType: "REFLECT"
  });
  rules.emit(context, {
    type: "REACTION_REQUESTED",
    reactionId,
    attackId,
    playerId: otherId,
    inputDeadlineAt: rules.deadlineFor(context, otherId)
  });
  return null;
}

function assertStoredLastingEffects(state: MatchState): void {
  const within = (value: unknown, range: { min: number; max: number }) =>
    Number.isInteger(value) &&
    (value as number) >= range.min &&
    (value as number) <= range.max;
  for (const { lastingEffects } of Object.values(state.players)) {
    if (lastingEffects === undefined) continue;
    const valid =
      Array.isArray(lastingEffects) &&
      lastingEffects.every(
        (effect) =>
          LASTING_EFFECT_ORDER.some((kind) => sameLastingKind(kind, effect)) &&
          within(effect.value, LASTING_EFFECT_RANGES.value) &&
          within(effect.turns, LASTING_EFFECT_RANGES.turns)
      ) &&
      lastingEffects.every(
        (effect, index) =>
          lastingEffects.findIndex((other) => sameLastingKind(other, effect)) ===
          index
      );
    if (!valid) throw new Error("Stored lasting effects are incompatible");
  }
}

/** Refuses a stored match whose unfinished custom effects cannot continue. */
export function assertStoredCustomEffects(state: MatchState): void {
  assertStoredLastingEffects(state);
  const run = state.customEffectRun;
  const pending =
    state.pendingAction?.kind === "ATTACK" ? state.pendingAction : null;
  const asked = pending?.deferredTargetedCardEffect?.kind === "CUSTOM_EFFECT";
  if (!run && !asked) return;
  const invalid = (): never => {
    throw new Error("Stored custom effect state is incompatible");
  };
  if (!run || !pending || !asked || state.phase !== "REACTION_SELECTION") {
    return invalid();
  }
  const isPlayer = (value: unknown): boolean =>
    typeof value === "string" && Object.hasOwn(state.players, value);
  const isCount = (value: unknown): boolean =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const isRecord = (value: unknown): boolean =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (
    run.seriesId !== pending.attack.seriesId ||
    !isPlayer(run.ownerId) ||
    (run.opponentId !== null && !isPlayer(run.opponentId)) ||
    (run.basicTargetId !== null && !isPlayer(run.basicTargetId)) ||
    typeof run.asks !== "boolean" ||
    ![
      run.damage,
      run.stepIndex,
      run.targetIndex,
      run.askPosition,
      run.askTotal
    ].every(isCount) ||
    !Array.isArray(run.steps) ||
    !Array.isArray(run.targetIds) ||
    !run.targetIds.every(isPlayer) ||
    ![run.ownerId, run.targetIds[run.targetIndex]].includes(
      pending.attack.targetPlayerId
    ) ||
    run.targetIndex >= run.targetIds.length ||
    run.stepIndex >= run.steps.length ||
    !isRecord(run.answers) ||
    !Object.entries(run.answers).every(
      ([playerId, answer]) =>
        isPlayer(playerId) &&
        isRecord(answer) &&
        typeof answer.reflects === "boolean" &&
        isCount(answer.defense)
    ) ||
    !isRecord(run.revivalGrantCounts) ||
    !Object.entries(run.revivalGrantCounts).every(
      ([playerId, count]) => isPlayer(playerId) && isCount(count)
    ) ||
    (run.suspendedAttack !== null &&
      run.suspendedAttack?.attack?.seriesId !== run.seriesId) ||
    !isRecord(run.then) ||
    ![
      "DEFENSE",
      "COUNTER",
      "NEXT_ATTACK",
      "COMPLETE_ATTACK",
      "COMPLETE_GOODS"
    ].includes(run.then.kind) ||
    (run.then.kind !== "COMPLETE_ATTACK" &&
      run.then.kind !== "COMPLETE_GOODS" &&
      run.suspendedAttack === null) ||
    ((run.then.kind === "DEFENSE" || run.then.kind === "COUNTER") &&
      !isPlayer(run.then.defense?.defenderId)) ||
    (run.then.kind === "COMPLETE_ATTACK" &&
      (!isPlayer(run.then.actionOwnerId) ||
        !isCount(run.then.attackerGrantCount) ||
        !["FINISH_TURN", "RESUME_POST_TURN", "RESUME_PHENOMENON"].includes(
          run.then.completion
        ))) ||
    (run.then.kind === "COMPLETE_GOODS" && !isCount(run.then.grantCount))
  ) {
    return invalid();
  }
  // Throws for a step that the deck of the match does not have.
  for (const step of run.steps) {
    if (!isRecord(step)) return invalid();
    matchDefinition(state, step.cardDefinitionId);
    stepEffect(state, step);
  }
  if (run.then.kind === "DEFENSE" || run.then.kind === "COUNTER") {
    const {
      cardDefinitionIds,
      learnedMiracleDefinitionIds,
      receivedDamage
    } = run.then.defense;
    if (
      !Array.isArray(cardDefinitionIds) ||
      !Array.isArray(learnedMiracleDefinitionIds) ||
      !isCount(receivedDamage)
    ) {
      return invalid();
    }
    for (const id of [...cardDefinitionIds, ...learnedMiracleDefinitionIds]) {
      matchDefinition(state, id);
    }
  }
}
