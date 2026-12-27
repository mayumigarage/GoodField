import type { CardDefinition, Element } from "../../shared/src/card-types.ts";
import { instructionsOfKind } from "../../shared/src/cards.ts";
import {
  deckCardDefinition,
  grantableCustomCards
} from "../../shared/src/deck-preset.ts";
import type {
  CardInstance,
  CustomEffectQuestion,
  DomainEvent,
  MatchState,
  PlayerState
} from "../../shared/src/model.ts";
import type {
  GameViewState,
  LegalActionView,
  PendingTradeView,
  PlayerPublicView,
  SaleProductView,
  SelfPrivateView
} from "../../shared/src/protocol.ts";
import {
  canDeclareAttack,
  canDefenseBlock,
  canPray,
  directEffectTargetsEnemy,
  hasCounterOrFilterEffect,
  isArtifactOnSale,
  isDiscardableDefinition,
  isSupportedDirectAction,
  isSupportiveDirectAction,
  reactionEffectFor,
  targetedCardAnswer
} from "./engine.ts";

function matchCardDefinition(
  state: MatchState,
  card: CardInstance
): CardDefinition {
  const definition = deckCardDefinition(state.deck, card.cardDefinitionId);
  if (!definition) throw new Error(`Missing definition ${card.cardDefinitionId}`);
  return definition;
}

function isEnemy(actor: PlayerState, target: PlayerState): boolean {
  if (actor.playerId === target.playerId || !target.alive) return false;
  return actor.teamId === null || target.teamId === null || actor.teamId !== target.teamId;
}

function publicPlayer(
  player: PlayerState,
  turnOrderIndex: number
): PlayerPublicView {
  return {
    playerId: player.playerId,
    displayName: player.displayName,
    teamId: player.teamId,
    seatIndex: player.seat,
    ...(turnOrderIndex >= 0 ? { turnOrderIndex } : {}),
    controller: player.controller,
    connectionState: player.disconnected ? "DISCONNECTED" : "CONNECTED",
    hp: player.hp,
    mp: player.mp,
    money: player.money,
    alive: player.alive,
    calamities: { ...player.calamities },
    guardian: player.guardian ? { ...player.guardian } : null,
    ...(player.lastingEffects
      ? { lastingEffects: player.lastingEffects.map((effect) => ({ ...effect })) }
      : {}),
    handCount: player.hand.length,
    learnedMiracleCount: player.learnedMiracles.length,
    lastMiracleCardDefinitionId: player.lastMiracleCardDefinitionId ?? null
  };
}

function visibleOwnCard(card: CardInstance): CardInstance {
  if (!card.dreamDisguiseCardDefinitionId) {
    return { ...card, dreamDisguiseCardDefinitionId: null };
  }
  return {
    ...card,
    cardDefinitionId: card.dreamDisguiseCardDefinitionId,
    dreamDisguiseCardDefinitionId: null
  };
}

function canViewEvent(
  event: DomainEvent,
  viewerPlayerId: string | null
): boolean {
  if (event.visibility.scope === "SERVER") return false;
  if (event.visibility.scope === "PUBLIC") return true;
  if (event.visibility.scope === "PLAYERS") {
    return (
      viewerPlayerId !== null &&
      event.visibility.playerIds.includes(viewerPlayerId)
    );
  }
  return event.visibility.playerId === viewerPlayerId;
}

export function projectDomainEvent(
  event: DomainEvent,
  viewerPlayerId: string | null
): DomainEvent | null {
  if (!canViewEvent(event, viewerPlayerId)) return null;
  if (event.type === "CARD_GRANTED") {
    return {
      ...structuredClone(event),
      card: visibleOwnCard(event.card)
    };
  }
  if (event.type === "CARD_TRANSFERRED") {
    return {
      ...structuredClone(event),
      card: visibleOwnCard(event.card)
    };
  }
  return structuredClone(event);
}

function composesWithPrimaryAttack(definition: CardDefinition): boolean {
  const attack = instructionsOfKind(definition, "ATTACK")[0];
  if (attack?.additive) return true;
  return instructionsOfKind(definition, "SPECIAL").some(
    ({ operation }) =>
      operation === "ATTACK_EVERY_ENEMY" ||
      operation === "DOUBLE_ATTACK" ||
      operation === "CUT_COST"
  );
}

function isPrimaryAttack(definition: CardDefinition): boolean {
  return instructionsOfKind(definition, "ATTACK")[0]?.additive === false;
}

function isPureCostCutter(definition: CardDefinition): boolean {
  return (
    instructionsOfKind(definition, "SPECIAL").some(
      ({ operation }) => operation === "CUT_COST"
    ) &&
    instructionsOfKind(definition, "ATTACK").length === 0
  );
}

function minimumActionCards(
  definition: CardDefinition,
  player: PlayerState,
  primaryCardInstanceIds: readonly string[],
  costCutterCardInstanceIds: readonly string[]
): {
  cardInstanceIds: string[];
  additiveCardInstanceIds: string[];
  /** Direct-use miracles accept one cost cutter in total. */
  directAdditiveCardInstanceIds: string[];
} {
  const requiredCostCutter =
    definition.category === "MIRACLE" &&
    (definition.mpCost ?? 0) > player.mp
      ? costCutterCardInstanceIds[0]
      : undefined;
  return {
    cardInstanceIds: requiredCostCutter
      ? [...primaryCardInstanceIds, requiredCostCutter]
      : [...primaryCardInstanceIds],
    additiveCardInstanceIds: costCutterCardInstanceIds.filter(
      (instanceId) => instanceId !== requiredCostCutter
    ),
    directAdditiveCardInstanceIds: requiredCostCutter
      ? []
      : [...costCutterCardInstanceIds]
  };
}

export function legalActionsFor(
  state: MatchState,
  playerId: string
): LegalActionView[] {
  const player = state.players[playerId];
  if (!player?.alive || state.phase === "MATCH_ENDED") return [];
  const actions: LegalActionView[] = [];
  const definitionFor = (card: CardInstance): CardDefinition =>
    matchCardDefinition(state, card);

  if (
    state.phase === "TRADE_CONFIRMATION" &&
    state.pendingAction?.kind === "TRADE_CONFIRMATION" &&
    state.pendingAction.actorId === playerId
  ) {
    return [
      {
        type: "CONFIRM_BUY",
        tradeId: state.pendingAction.tradeId,
        offeredCardInstanceId: state.pendingAction.offeredCardInstanceId,
        price: state.pendingAction.price,
        canAfford: state.pendingAction.canAfford
      }
    ];
  }

  if (
    state.phase === "REACTION_SELECTION" &&
    state.pendingAction?.kind === "ATTACK" &&
    state.pendingAction.attack.targetPlayerId === playerId
  ) {
    const { attack, deferredTargetedCardEffect } = state.pendingAction;
    const usableHand = player.hand.filter(
      ({ instanceId }) => !isArtifactOnSale(state, instanceId)
    );
    const canFilterElement = usableHand.some((card) =>
      instructionsOfKind(definitionFor(card), "SPECIAL").some(
        ({ operation }) => operation === "FILTER_ATTACK_ELEMENT"
      )
    );
    const effectiveAttackElement = canFilterElement
      ? "PHYSICAL"
      : attack.element;
    const cardCanReact = (
      definition: CardDefinition,
      element: Element
    ): boolean => {
      const defense = instructionsOfKind(definition, "DEFENSE")[0];
      const reactionEffect = reactionEffectFor(
        definition,
        attack.attackKind,
        element
      );
      if (attack.attackKind === "TARGETED_CARD") {
        return (
          targetedCardAnswer(definition, deferredTargetedCardEffect) !== null &&
          (definition.category !== "MIRACLE" ||
            (definition.mpCost ?? 0) <= player.mp)
        );
      }
      return (
        ((defense !== undefined &&
          canDefenseBlock(definition.element, element)) ||
          reactionEffect !== null ||
          hasCounterOrFilterEffect(definition)) &&
        (definition.category !== "MIRACLE" ||
          (definition.mpCost ?? 0) <= player.mp)
      );
    };
    const learnedCanReact = (
      definition: CardDefinition | undefined,
      element: Element
    ): boolean => {
      if (definition === undefined) return false;
      const reactionEffect = reactionEffectFor(
        definition,
        attack.attackKind,
        element
      );
      return (
        (attack.attackKind === "TARGETED_CARD"
          ? reactionEffect === "REFLECT"
          : reactionEffect !== null || hasCounterOrFilterEffect(definition)) &&
        (definition.mpCost ?? 0) <= player.mp
      );
    };
    const defenseCardInstanceIds = usableHand
      .filter((card) => cardCanReact(definitionFor(card), effectiveAttackElement))
      .map(({ instanceId }) => instanceId);
    const filterOnlyCardInstanceIds = player.hand
      .filter(
        (card) =>
          defenseCardInstanceIds.includes(card.instanceId) &&
          !cardCanReact(definitionFor(card), attack.element)
      )
      .map(({ instanceId }) => instanceId);
    const defenseValueByCardInstanceId = Object.fromEntries(
      player.hand
        .filter(({ instanceId }) =>
          defenseCardInstanceIds.includes(instanceId)
        )
        .map((card) => {
          const definition = definitionFor(card);
          // A disguised card is worth what its visible face says, or the
          // number would give the dream away. Both have the same element.
          const visibleDefinition = definitionFor(visibleOwnCard(card));
          if (attack.attackKind === "TARGETED_CARD") {
            return [
              card.instanceId,
              targetedCardAnswer(visibleDefinition, deferredTargetedCardEffect)
                ?.defense ?? 0
            ];
          }
          const defense = instructionsOfKind(visibleDefinition, "DEFENSE")[0];
          return [
            card.instanceId,
            defense &&
            canDefenseBlock(definition.element, effectiveAttackElement)
              ? defense.amount
              : 0
          ];
        })
    );
    const learnedDefinition = (cardDefinitionId: string) =>
      deckCardDefinition(state.deck, cardDefinitionId);
    const defenseLearnedMiracleIds = player.learnedMiracles
      .filter((miracle) =>
        learnedCanReact(
          learnedDefinition(miracle.cardDefinitionId),
          effectiveAttackElement
        )
      )
      .map(({ learnedMiracleId }) => learnedMiracleId);
    const filterOnlyLearnedMiracleIds = player.learnedMiracles
      .filter(
        (miracle) =>
          defenseLearnedMiracleIds.includes(miracle.learnedMiracleId) &&
          !learnedCanReact(
            learnedDefinition(miracle.cardDefinitionId),
            attack.element
          )
      )
      .map(({ learnedMiracleId }) => learnedMiracleId);
    return [
      {
        type: "DECLARE_REACTION",
        reactionId: attack.reactionId,
        defenseCardInstanceIds,
        defenseValueByCardInstanceId,
        defenseLearnedMiracleIds,
        filterOnlyCardInstanceIds,
        filterOnlyLearnedMiracleIds,
        maxDefenseCards: player.calamities.FLASH ? 1 : null,
        canForgive: true
      }
    ];
  }

  if (state.phase !== "ACTION_SELECTION" || state.activePlayerId !== playerId) {
    return [];
  }
  actions.push({ type: "SURRENDER" });
  const targetPlayerIds = Object.values(state.players)
    .filter((target) => isEnemy(player, target))
    .sort((left, right) => left.seat - right.seat)
    .map(({ playerId: targetId }) => targetId);
  const supportiveTargetPlayerIds = Object.values(state.players)
    .filter((target) => target.alive)
    .sort((left, right) => {
      if (left.playerId === playerId) return -1;
      if (right.playerId === playerId) return 1;
      return left.seat - right.seat;
    })
    .map(({ playerId: targetId }) => targetId);
  // Single-target attacks (weapons, miracles, ...) may also be aimed at the
  // actor; `%` (hit-rate) and every-enemy attacks never take a chosen target.
  const attackTargetsFor = (definition: CardDefinition): string[] =>
    instructionsOfKind(definition, "HIT_RATE").length > 0 ||
    instructionsOfKind(definition, "SPECIAL").some(
      (instruction) => instruction.operation === "ATTACK_EVERY_ENEMY"
    )
      ? targetPlayerIds
      : [...targetPlayerIds, playerId];
  const directTargetsFor = (definition: CardDefinition): string[] =>
    isSupportiveDirectAction(definition)
      ? supportiveTargetPlayerIds
      : directEffectTargetsEnemy(definition)
        ? targetPlayerIds
        : [playerId];
  const additiveCardInstanceIds = player.hand
    .filter((card) => {
      const definition = definitionFor(card);
      return (
        (definition.category === "WEAPON" ||
          definition.category === "MIRACLE" ||
          definition.category === "GOODS" ||
          (definition.category === "ARMOR" &&
            canDeclareAttack(definition))) &&
        composesWithPrimaryAttack(definition) &&
        (definition.mpCost ?? 0) <= player.mp
      );
    })
    .map(({ instanceId }) => instanceId);
  const additiveLearnedMiracleIds = player.learnedMiracles
    .filter((miracle) => {
      const definition = deckCardDefinition(
        state.deck,
        miracle.cardDefinitionId
      );
      return (
        definition !== undefined &&
        composesWithPrimaryAttack(definition) &&
        (definition.mpCost ?? 0) <= player.mp
      );
    })
    .map(({ learnedMiracleId }) => learnedMiracleId);
  const primaryAttackCardInstanceIds = player.hand
    .filter((card) => isPrimaryAttack(definitionFor(card)))
    .map(({ instanceId }) => instanceId);
  // An attack has exactly one non-additive source, so a second one (精霊の杖,
  // which also cuts costs) only joins an attack led by an additive card.
  const additiveCardInstanceIdsFor = (definition: CardDefinition): string[] =>
    isPrimaryAttack(definition)
      ? additiveCardInstanceIds.filter(
          (instanceId) => !primaryAttackCardInstanceIds.includes(instanceId)
        )
      : additiveCardInstanceIds;
  const costCutterCardInstanceIds = player.hand
    .filter((card) => isPureCostCutter(definitionFor(card)))
    .map(({ instanceId }) => instanceId);
  for (const card of player.hand) {
    const definition = definitionFor(card);
    if (
      (definition.category === "WEAPON" ||
        definition.category === "MIRACLE" ||
        definition.category === "GOODS" ||
        definition.category === "ARMOR") &&
      canDeclareAttack(definition) &&
      ((definition.mpCost ?? 0) <= player.mp ||
        (definition.category === "MIRACLE" &&
          costCutterCardInstanceIds.length > 0))
    ) {
      const minimum = minimumActionCards(
        definition,
        player,
        [card.instanceId],
        costCutterCardInstanceIds
      );
      actions.push({
        type: "DECLARE_ACTION",
        cardInstanceIds: minimum.cardInstanceIds,
        learnedMiracleIds: [],
        additiveCardInstanceIds: [
          ...additiveCardInstanceIdsFor(definition).filter(
            (instanceId) =>
              !minimum.cardInstanceIds.includes(instanceId)
          ),
          ...minimum.additiveCardInstanceIds.filter(
            (instanceId) =>
              !additiveCardInstanceIds.includes(instanceId)
          )
        ],
        additiveLearnedMiracleIds,
        targetPlayerIds: attackTargetsFor(definition)
      });
    } else if (
      isSupportedDirectAction(definition) &&
      ((definition.mpCost ?? 0) <= player.mp ||
        (definition.category === "MIRACLE" &&
          costCutterCardInstanceIds.length > 0))
    ) {
      const minimum = minimumActionCards(
        definition,
        player,
        [card.instanceId],
        costCutterCardInstanceIds
      );
      actions.push({
        type: "DECLARE_ACTION",
        cardInstanceIds: minimum.cardInstanceIds,
        learnedMiracleIds: [],
        additiveCardInstanceIds:
          definition.category === "MIRACLE"
            ? minimum.directAdditiveCardInstanceIds
            : [],
        additiveLearnedMiracleIds: [],
        targetPlayerIds: directTargetsFor(definition)
      });
    } else if (definition.cardDefinitionId === "exchange") {
      actions.push({
        type: "EXCHANGE_RESOURCES",
        cardInstanceIds: [card.instanceId],
        resourceTotal: player.hp + player.mp + player.money
      });
    } else if (definition.cardDefinitionId === "sell") {
      actions.push({
        type: "SELL_CARD",
        cardInstanceIds: [card.instanceId],
        productCardInstanceIds: player.hand
          .filter(({ instanceId }) => instanceId !== card.instanceId)
          .map(({ instanceId }) => instanceId),
        targetPlayerIds
      });
    } else if (definition.cardDefinitionId === "buy") {
      actions.push({
        type: "DECLARE_BUY",
        cardInstanceIds: [card.instanceId],
        targetPlayerIds: Object.values(state.players)
          .filter(
            (target) => isEnemy(player, target) && target.hand.length > 0
          )
          .sort((left, right) => left.seat - right.seat)
          .map(({ playerId: targetId }) => targetId)
      });
    }
  }
  for (const miracle of player.learnedMiracles) {
    const definition = deckCardDefinition(
      state.deck,
      miracle.cardDefinitionId
    );
    const attack = definition
      ? instructionsOfKind(definition, "ATTACK")[0]
      : undefined;
    if (
      definition?.category === "MIRACLE" &&
      attack &&
      ((definition.mpCost ?? 0) <= player.mp ||
        costCutterCardInstanceIds.length > 0)
    ) {
      const minimum = minimumActionCards(
        definition,
        player,
        [],
        costCutterCardInstanceIds
      );
      actions.push({
        type: "DECLARE_ACTION",
        cardInstanceIds: minimum.cardInstanceIds,
        learnedMiracleIds: [miracle.learnedMiracleId],
        additiveCardInstanceIds: [
          ...additiveCardInstanceIdsFor(definition).filter(
            (instanceId) =>
              !minimum.cardInstanceIds.includes(instanceId)
          ),
          ...minimum.additiveCardInstanceIds.filter(
            (instanceId) =>
              !additiveCardInstanceIds.includes(instanceId)
          )
        ],
        additiveLearnedMiracleIds,
        targetPlayerIds: attackTargetsFor(definition)
      });
    } else if (
      definition !== undefined &&
      isSupportedDirectAction(definition) &&
      ((definition.mpCost ?? 0) <= player.mp ||
        costCutterCardInstanceIds.length > 0)
    ) {
      const minimum = minimumActionCards(
        definition,
        player,
        [],
        costCutterCardInstanceIds
      );
      actions.push({
        type: "DECLARE_ACTION",
        cardInstanceIds: minimum.cardInstanceIds,
        learnedMiracleIds: [miracle.learnedMiracleId],
        additiveCardInstanceIds: minimum.directAdditiveCardInstanceIds,
        additiveLearnedMiracleIds: [],
        targetPlayerIds: directTargetsFor(definition)
      });
    }
  }
  if (state.endTimeActive) {
    actions.push({
      type: "SACRIFICE",
      cardInstanceIds: player.hand.map(({ instanceId }) => instanceId)
    });
  } else {
    const cardInstanceIds = player.hand
      .filter((card) => isDiscardableDefinition(definitionFor(card)))
      .map(({ instanceId }) => instanceId);
    if (cardInstanceIds.length > 0) {
      actions.push({ type: "DISCARD", cardInstanceIds });
    }
  }
  if (canPray(state, playerId)) actions.push({ type: "PRAY" });
  return actions;
}

function privateSelf(state: MatchState, playerId: string): SelfPrivateView | null {
  const player = state.players[playerId];
  if (!player) return null;
  const pendingTrade =
    state.pendingAction?.kind === "TRADE_CONFIRMATION" &&
    state.pendingAction.actorId === playerId
      ? state.pendingAction
      : null;
  const offeredCard = pendingTrade
    ? state.players[pendingTrade.targetPlayerId]?.hand.find(
        ({ instanceId }) =>
          instanceId === pendingTrade.offeredCardInstanceId
      )
    : undefined;
  return {
    playerId,
    hand: player.hand.map(visibleOwnCard),
    learnedMiracles: player.learnedMiracles.map((miracle) => ({ ...miracle })),
    legalActions: legalActionsFor(state, playerId),
    tradeConfirmation:
      pendingTrade && offeredCard
        ? {
            tradeId: pendingTrade.tradeId,
            targetPlayerId: pendingTrade.targetPlayerId,
            offeredCard: { ...offeredCard },
            price: pendingTrade.price,
            canAfford: pendingTrade.canAfford
          }
        : null
  };
}

// A sale is public: every viewer sees the offered artifact on the field.
function pendingSaleProduct(state: MatchState): SaleProductView | null {
  const pending = state.pendingAction;
  if (
    pending?.kind !== "ATTACK" ||
    pending.deferredTargetedCardEffect?.kind !== "SELL"
  ) {
    return null;
  }
  const { productCardInstanceId } = pending.deferredTargetedCardEffect;
  const product = state.players[pending.actionOwnerId]?.hand.find(
    ({ instanceId }) => instanceId === productCardInstanceId
  );
  return product
    ? {
        cardInstanceId: product.instanceId,
        cardDefinitionId: visibleOwnCard(product).cardDefinitionId
      }
    : null;
}

// Everyone sees who a custom effect waits for, not what they could answer with.
function pendingCustomEffect(state: MatchState): CustomEffectQuestion | null {
  const deferred =
    state.pendingAction?.kind === "ATTACK"
      ? state.pendingAction.deferredTargetedCardEffect
      : null;
  if (deferred?.kind !== "CUSTOM_EFFECT") return null;
  const { kind: _kind, ...question } = deferred;
  return question;
}

// A buy offer is public: every viewer sees the offered artifact and its price.
function pendingTradeView(state: MatchState): PendingTradeView | null {
  const pending = state.pendingAction;
  if (state.phase !== "TRADE_CONFIRMATION" || pending?.kind !== "TRADE_CONFIRMATION") {
    return null;
  }
  const offered = state.players[pending.targetPlayerId]?.hand.find(
    ({ instanceId }) => instanceId === pending.offeredCardInstanceId
  );
  return offered
    ? {
        tradeId: pending.tradeId,
        actorId: pending.actorId,
        targetPlayerId: pending.targetPlayerId,
        offeredCardDefinitionId: offered.cardDefinitionId,
        price: pending.price
      }
    : null;
}

/** The same view for a client that keeps the custom cards of the match. */
export function omitCustomCards(view: GameViewState): GameViewState {
  if (!view.customCards) return view;
  const { customCards: _known, ...rest } = view;
  return { ...rest, customCardsOmitted: true };
}

export function projectGameView(
  state: MatchState,
  viewerPlayerId: string | null
): GameViewState {
  const pendingAttack =
    state.pendingAction?.kind === "ATTACK" ? state.pendingAction.attack : null;
  const customEffect = pendingCustomEffect(state);
  return {
    matchId: state.matchId,
    matchMode: state.mode,
    ...grantableCustomCards(state.deck),
    revision: state.revision,
    phase: state.phase,
    gfCount: state.gfCount,
    endTimeAt: state.endTimeThreshold,
    activePlayerId: state.activePlayerId,
    actingPlayerId: pendingAttack?.actorId ?? state.activePlayerId,
    targetPlayerIds: pendingAttack ? [pendingAttack.targetPlayerId] : [],
    pendingAttack: pendingAttack
      ? {
          attackId: pendingAttack.attackId,
          reactionId: pendingAttack.reactionId,
          reactionDepth: pendingAttack.reactionDepth,
          seriesId: pendingAttack.seriesId,
          attackNumber: pendingAttack.attackNumber,
          totalAttacks: pendingAttack.totalAttacks,
          targetIndex: pendingAttack.targetIndex,
          totalTargets: pendingAttack.totalTargets,
          attackKind: pendingAttack.attackKind,
          actorId: pendingAttack.actorId,
          targetPlayerId: pendingAttack.targetPlayerId,
          sourceCardDefinitionIds: [
            ...pendingAttack.sourceCardDefinitionIds
          ],
          element: pendingAttack.element,
          power: pendingAttack.power,
          hit: pendingAttack.hit,
          saleProduct: pendingSaleProduct(state),
          ...(customEffect ? { customEffect } : {})
        }
      : null,
    pendingTrade: pendingTradeView(state),
    players: Object.values(state.players)
      .sort((left, right) => left.seat - right.seat)
      .map((player) => publicPlayer(player, state.turnOrder.indexOf(player.playerId))),
    self: viewerPlayerId ? privateSelf(state, viewerPlayerId) : null,
    result: state.result ? structuredClone(state.result) : null,
    inputDeadlineAt: state.inputDeadlineAt
  };
}
