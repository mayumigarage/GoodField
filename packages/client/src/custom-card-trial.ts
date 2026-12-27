import {
  CUSTOM_MIRACLE_ANSWERS,
  customCardKind
} from "../../shared/src/custom-card.ts";
import type {
  CustomCard,
  CustomCardKind,
  CustomMiracle,
  CustomWeapon
} from "../../shared/src/custom-card.ts";
import { STANDARD_DECK_PRESET } from "../../shared/src/deck-preset.ts";
import type {
  CommandResult,
  DomainEvent,
  GameCommand,
  MatchState,
  PlayerState
} from "../../shared/src/model.ts";
import { isCustomEffectOutcome, outcomeLines } from "./custom-effect-view.ts";

/**
 * Uses a card once in a fixed scene and tells what happened. The rules engine
 * of real matches plays a match of its own that is thrown away afterwards, so
 * nothing is sent or saved and no other match is touched.
 */

export type TrialEngine = Pick<
  typeof import("../../server/src/engine.ts"),
  "createMatch" | "handleCommand"
>;

/** Loaded only when a card is tried, since the engine is large. */
export async function loadTrialEngine(): Promise<TrialEngine> {
  return import("../../server/src/engine.ts");
}

export type TrialScene = { id: string; label: string };

const ME = "me";
const FOE = "foe";
const OTHER = "other";
const PLAYERS = [
  { playerId: ME, displayName: "あなた" },
  { playerId: FOE, displayName: "敵A" },
  { playerId: OTHER, displayName: "敵B" }
] as const;
const NOW = "2000-01-01T00:00:00.000Z";
const CARD_ID = "custom-trial";
/** Far more answers than three players can be asked for by one card. */
const MAX_ANSWERS = 50;
/** The damage that armor lets through in the scenes that hurt. */
const LEAKED_DAMAGE = 5;
const MAX_BLADE_POWER = 30;

type SceneSettings = TrialScene & {
  pinch: boolean;
  hurts: boolean;
  /** The enemy attacks with a miracle instead of a weapon. */
  miracle?: boolean;
};

const SCENES: readonly SceneSettings[] = [
  { id: "NORMAL", label: "全員がHP40", pinch: false, hurts: false },
  {
    id: "PINCH",
    label: "全員がHP10で風邪、終末の時",
    pinch: true,
    hurts: false
  }
];
const ARMOR_SCENES: readonly SceneSettings[] = SCENES.flatMap((scene) => [
  { ...scene, label: `${scene.label}・攻撃を防ぎきる` },
  {
    ...scene,
    id: `${scene.id}_HURT`,
    label: `${scene.label}・${LEAKED_DAMAGE}ダメージ受ける`,
    hurts: true
  }
]);

/** For cards that only answer attacks, whose defense value is nothing. */
const ANSWER_SCENES: readonly SceneSettings[] = SCENES.flatMap((scene) => [
  { ...scene, label: `${scene.label}・敵の武器で攻撃される` },
  {
    ...scene,
    id: `${scene.id}_MIRACLE`,
    label: `${scene.label}・敵の奇跡で攻撃される`,
    miracle: true
  }
]);

function sceneSettings(
  kind: CustomCardKind,
  card: CustomCard | null
): readonly SceneSettings[] {
  if (kind === "DEFENSE_MIRACLE") return ANSWER_SCENES;
  if (kind !== "ARMOR") return SCENES;
  if (card?.category !== "ARMOR") return ARMOR_SCENES;
  if (card.defense === 0) return ANSWER_SCENES;
  const answersMiracles = CUSTOM_MIRACLE_ANSWERS.some((answer) =>
    card.specials?.includes(answer)
  );
  return answersMiracles
    ? [...ARMOR_SCENES, ...ANSWER_SCENES.filter(({ miracle }) => miracle)]
    : ARMOR_SCENES;
}

export function trialScenes(
  kind: CustomCardKind,
  card: CustomCard | null = null
): readonly TrialScene[] {
  return sceneSettings(kind, card);
}

/** Whether the card is used when the enemy attacks. */
function defends(card: CustomCard): boolean {
  return card.category === "ARMOR" ||
    (card.category === "MIRACLE" && card.form === "DEFENSE");
}

function blade(id: string, attack: number, additive: boolean): CustomWeapon {
  return {
    cardDefinitionId: id,
    name: `試しの刃${additive ? "2" : "1"}`,
    category: "WEAPON",
    element: "PHYSICAL",
    price: 1,
    attack,
    additive,
    hitRate: 100,
    calamity: null,
    effects: [],
    imageId: null
  };
}

/** The cards with which the enemy attacks a player who tries a defense. */
function blades(
  card: CustomCard,
  { hurts, miracle }: SceneSettings
): Array<CustomWeapon | CustomMiracle> {
  if (!defends(card)) return [];
  const defense = card.category === "ARMOR" ? card.defense : 0;
  const power = defense === 0
    ? LEAKED_DAMAGE
    : defense + (hurts ? LEAKED_DAMAGE : 0);
  // Something to filter off.
  const element = card.specials?.includes("FILTER_ATTACK_ELEMENT")
    ? "FIRE"
    : "PHYSICAL";
  if (miracle) {
    return [{
      cardDefinitionId: "custom-blademiracle",
      name: "試しの奇跡",
      category: "MIRACLE",
      form: "ATTACK",
      element,
      mpCost: 2,
      attack: Math.min(power, MAX_BLADE_POWER),
      hitRate: 100,
      calamity: null,
      effects: [],
      imageId: null
    }];
  }
  return [
    {
      ...blade("custom-blade1", Math.min(power, MAX_BLADE_POWER), false),
      element
    },
    ...(power > MAX_BLADE_POWER
      ? [blade("custom-blade2", power - MAX_BLADE_POWER, true)]
      : [])
  ];
}

type Trial = { engine: TrialEngine; state: MatchState; events: DomainEvent[] };

type TrialCommand = Record<string, unknown> & {
  type: GameCommand["type"];
  actorId: string;
};

function send(trial: Trial, command: TrialCommand): CommandResult {
  const result = trial.engine.handleCommand(trial.state, {
    matchId: trial.state.matchId,
    commandId: `trial-${trial.state.revision}`,
    expectedRevision: trial.state.revision,
    occurredAt: NOW,
    ...command
  } as GameCommand);
  if (result.ok) {
    trial.state = result.state;
    trial.events.push(...result.events);
  }
  return result;
}

function openScene(
  engine: TrialEngine,
  card: CustomCard,
  settings: SceneSettings,
  attempt: number
): Trial {
  const tried: CustomCard = {
    ...card,
    cardDefinitionId: CARD_ID,
    // Any name, also one that still has to be corrected, can be tried.
    name: "試すカード",
    effects: card.effects ?? [],
    imageId: null
  };
  const { pinch } = settings;
  const weapons = blades(card, settings);
  const { state } = engine.createMatch({
    matchId: "trial",
    seed: `trial-${attempt}`,
    mode: "TRAINING",
    endTimeThreshold: null,
    now: NOW,
    players: [...PLAYERS],
    deck: {
      ...STANDARD_DECK_PRESET,
      schemaVersion: 3,
      presetId: "user-trial",
      customCards: [tried, ...weapons]
    }
  });
  const active = defends(card) ? FOE : ME;
  const hands: Record<string, string[]> = {
    [ME]: [
      CARD_ID,
      "bronze-club",
      "leather-cap",
      ...(pinch ? [] : ["silver-club", "bronze-club", "leather-cap"])
    ],
    [FOE]: [
      ...weapons.map(({ cardDefinitionId }) => cardDefinitionId),
      "bronze-club",
      "leather-cap",
      "silver-club"
    ],
    [OTHER]: ["bronze-club", "leather-cap", "silver-club"]
  };
  const players = Object.fromEntries(
    PLAYERS.map(({ playerId }): [string, PlayerState] => [playerId, {
      ...state.players[playerId]!,
      hp: pinch ? 10 : 40,
      // Enough for every miracle.
      mp: 30,
      money: 20,
      calamities: pinch ? { COLD: true } : {},
      guardian: playerId === FOE
        ? { guardianId: "trial-guardian", guardianName: "火星神" }
        : null,
      hand: (hands[playerId] ?? []).map((cardDefinitionId, index) => ({
        instanceId: `${playerId}-${index}`,
        cardDefinitionId,
        dreamDisguiseCardDefinitionId: null
      })),
      learnedMiracles: ["spring", "wind"].map((cardDefinitionId) => ({
        learnedMiracleId: `${playerId}-${cardDefinitionId}`,
        cardDefinitionId
      }))
    }])
  );
  const turnOrder = PLAYERS.map(({ playerId }) => playerId);
  return {
    engine,
    events: [],
    state: {
      ...state,
      players,
      turnOrder,
      turnCursor: turnOrder.indexOf(active),
      activePlayerId: active,
      ...(pinch ? { endTimeActive: true, gfCount: 100 } : {})
    }
  };
}

function useCard(trial: Trial, card: CustomCard): CommandResult {
  if (defends(card)) {
    const weapons = trial.state.players[FOE]!.hand.filter(
      ({ cardDefinitionId }) => cardDefinitionId.startsWith("custom-blade")
    );
    return send(trial, {
      type: "DECLARE_ACTION",
      actorId: FOE,
      cardInstanceIds: weapons.map(({ instanceId }) => instanceId),
      learnedMiracleIds: [],
      targetPlayerId: ME
    });
  }
  // A support miracle goes with a weapon, and a card that only cuts the cost
  // of miracles with a miracle.
  const support = card.category === "MIRACLE" && card.form === "SUPPORT";
  const cutter = card.category === "GOODS" &&
    card.specials?.includes("CUT_COST") === true;
  const use = (targetPlayerId: string): CommandResult => send(trial, {
    type: "DECLARE_ACTION",
    actorId: ME,
    cardInstanceIds: support ? [`${ME}-1`, `${ME}-0`] : [`${ME}-0`],
    learnedMiracleIds: cutter ? [`${ME}-spring`] : [],
    targetPlayerId
  });
  const attacks = support || card.category === "WEAPON" ||
    (card.category === "MIRACLE" && card.form === "ATTACK");
  if (attacks) return use(FOE);
  // The rules decide whether the card has to be aimed at an enemy.
  const onMyself = use(ME);
  return onMyself.ok ? onMyself : use(FOE);
}

/**
 * Nobody defends, except with the card that is tried. Returns the lines to add
 * to the result, or null when the scene cannot go on.
 */
function answerAll(trial: Trial, card: CustomCard): string[] | null {
  const notes: string[] = [];
  for (let answers = 0; answers < MAX_ANSWERS; answers += 1) {
    const { phase, pendingAction } = trial.state;
    if (phase !== "REACTION_SELECTION" || pendingAction?.kind !== "ATTACK") {
      return notes;
    }
    const { reactionId, targetPlayerId } = pendingAction.attack;
    const answer = (cards: string[]): boolean => send(trial, {
      type: "DECLARE_REACTION",
      actorId: targetPlayerId,
      reactionId,
      defenseCardInstanceIds: cards
    }).ok;
    if (answers === 0 && defends(card)) {
      if (answer([`${ME}-0`])) continue;
      notes.push("この攻撃には、このカードを使えない");
    }
    if (!answer([])) return null;
  }
  return null;
}

/** What happens afterwards belongs to the turn and not to the card. */
const TURN_END_TYPES: ReadonlySet<DomainEvent["type"]> = new Set([
  "POST_TURN_AUTOMATIC_EFFECTS_STARTED",
  "TURN_OPENED",
  "MATCH_ENDED"
]);

function nameOf(playerId: string): string {
  return PLAYERS.find((player) => player.playerId === playerId)?.displayName ??
    playerId;
}

function describe(events: readonly DomainEvent[], card: CustomCard): string[] {
  const lines: string[] = [];
  let outcomes: DomainEvent[] = [];
  const triggered = new Set<number>();
  /** The line of an effect that has not changed anything yet. */
  let openEffect: number | null = null;
  const flush = (): void => {
    const texts = outcomeLines(outcomes, { players: PLAYERS })
      .map(({ playerId, text }) => `${nameOf(playerId)}：${text}`);
    outcomes = [];
    if (texts.length > 0) openEffect = null;
    lines.push(...texts);
  };
  const closeEffect = (): void => {
    flush();
    if (openEffect === null) return;
    lines[openEffect] += "（変化なし）";
    openEffect = null;
  };
  let grantedByEffect = false;
  for (const event of events) {
    if (TURN_END_TYPES.has(event.type)) break;
    switch (event.type) {
      case "MP_SPENT":
        lines.push(`${nameOf(event.playerId)}：MP${event.amount}を払う`);
        break;
      case "HIT_ROLLED":
        closeEffect();
        if (!event.hit) lines.push("攻撃が外れた");
        break;
      case "DAMAGE_APPLIED":
        closeEffect();
        lines.push(`${nameOf(event.playerId)}：${event.amount}ダメージ`);
        break;
      case "CUSTOM_EFFECT_TRIGGERED":
        closeEffect();
        triggered.add(event.effectIndex);
        if (event.chanceSucceeded === false) {
          lines.push(`効果${event.effectIndex + 1}は確率で起きなかった`);
        } else {
          openEffect = lines.push(`効果${event.effectIndex + 1}が発動`) - 1;
        }
        break;
      case "GRANT_REQUESTED":
        grantedByEffect = event.obligation.reason === "CARD_EFFECT";
        break;
      case "CARD_GRANTED":
        if (grantedByEffect) {
          flush();
          openEffect = null;
          lines.push(`${nameOf(event.playerId)}：神器を1個授かった`);
        }
        break;
      case "ATTACK_ELEMENT_FILTERED":
        closeEffect();
        lines.push("攻撃の属性がこし取られた");
        break;
      case "ATTACK_STOPPED":
        closeEffect();
        lines.push(`${nameOf(event.playerId)}：攻撃を止めた`);
        break;
      case "ATTACK_REDIRECTED":
        closeEffect();
        lines.push(`${nameOf(event.actorId)}：${
          event.redirectType === "REFLECT" ? "はね返した" : "弾いた"
        }（次の相手は${nameOf(event.targetPlayerId)}）`);
        break;
      case "HAND_REDRAWN":
        closeEffect();
        lines.push(`${nameOf(event.playerId)}：神器一新`);
        break;
      case "PHENOMENON_SELECTED":
        closeEffect();
        lines.push("超常現象が起こった");
        break;
      case "PLAYER_ASCENDED":
        flush();
        openEffect = null;
        lines.push(`${nameOf(event.playerId)}：昇天した`);
        break;
      default:
        // The miracle that a card which only cuts the cost goes with.
        if (
          isCustomEffectOutcome(event, []) ||
          (event.type === "RESOURCE_CHANGED" && event.reason === "MIRACLE")
        ) outcomes.push(event);
    }
  }
  closeEffect();
  const missing = (card.effects ?? []).flatMap((_, index) =>
    triggered.has(index) ? [] : [`効果${index + 1}`]
  );
  if (missing.length > 0) {
    lines.push(
      `${missing.join("、")}は、この場面では「いつ」か条件に合わず起きなかった`
    );
  }
  return lines;
}

export type TrialResult =
  | { ok: true; lines: string[] }
  | { ok: false; message: string };

const FAILURE = "この場面では試せませんでした。";

/** `attempt` only changes the luck: the same number has the same result. */
export function runCardTrial(
  engine: TrialEngine,
  card: CustomCard,
  sceneId: string,
  attempt = 1
): TrialResult {
  const kind = customCardKind(card);
  const scenes = sceneSettings(kind, card);
  const scene = scenes.find(({ id }) => id === sceneId) ?? scenes[0]!;
  try {
    const trial = openScene(engine, card, scene, attempt);
    const notes = useCard(trial, card).ok ? answerAll(trial, card) : null;
    if (notes === null) return { ok: false, message: FAILURE };
    if (card.category === "GOODS" && card.specials?.includes("CUT_COST")) {
      notes.push("覚えている奇跡を、MPを払わずに起こした");
    }
    return { ok: true, lines: [...notes, ...describe(trial.events, card)] };
  } catch {
    // The rules refuse a broken card by throwing.
    return { ok: false, message: FAILURE };
  }
}
