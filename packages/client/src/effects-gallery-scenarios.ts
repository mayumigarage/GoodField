// Dummy matches for the effect gallery: every scenario is a view plus the domain
// events that the real battle screen turns into animations and sounds.
import { CARD_DEFINITIONS_BY_ID } from "../../shared/src/cards.ts";
import type { Calamity, Element } from "../../shared/src/card-types.ts";
import type {
  AttackState,
  DomainEvent,
  MatchResult
} from "../../shared/src/model.ts";
import type {
  GameViewState,
  PlayerPublicView
} from "../../shared/src/protocol.ts";

export type EffectScenarioRun = {
  view: GameViewState;
  events: DomainEvent[];
};

export type EffectScenario = {
  id: string;
  group: string;
  label: string;
  build: (nowMs: number) => EffectScenarioRun;
};

type EventBody = DomainEvent extends infer Event
  ? Event extends DomainEvent
    ? Omit<Event, "eventSeq" | "revision" | "occurredAt" | "visibility">
    : never
  : never;

const SELF = "me";
const RIVAL = "rival";
const THIRD = "third";
const FOURTH = "fourth";

const CALAMITY_NAMES: Readonly<Record<Calamity, string>> = {
  COLD: "風邪",
  FEVER: "熱病",
  HELL_SICKNESS: "地獄病",
  HEAVEN_SICKNESS: "天国病",
  FOG: "霧",
  FLASH: "閃光",
  DREAM: "夢",
  DARK_CLOUD: "暗雲"
};

const ELEMENT_WEAPONS: readonly (readonly [Element, string, string])[] = [
  ["PHYSICAL", "無", "bronze-club"],
  ["FIRE", "火", "torch"],
  ["WATER", "水", "icicle"],
  ["WOOD", "木", "wooden-sword"],
  ["EARTH", "土", "sword-ware"],
  ["LIGHT", "光", "piece-of-brightness"],
  ["DARK", "闇", "pri-pri-pricker"]
];

function player(
  playerId: string,
  displayName: string,
  seatIndex: number
): PlayerPublicView {
  return {
    playerId,
    displayName,
    teamId: null,
    hp: 40,
    mp: 30,
    money: 50,
    alive: true,
    calamities: {},
    guardian: null,
    seatIndex,
    turnOrderIndex: seatIndex,
    controller: seatIndex === 0 ? "HUMAN" : "CPU",
    connectionState: "CONNECTED",
    handCount: 9,
    learnedMiracleCount: 0
  };
}

function baseView(): GameViewState {
  return {
    matchId: "effects-gallery",
    matchMode: "TRAINING",
    revision: 1,
    phase: "ACTION_RESOLUTION",
    gfCount: 12,
    endTimeAt: 75,
    activePlayerId: RIVAL,
    actingPlayerId: RIVAL,
    targetPlayerIds: [],
    pendingAttack: null,
    pendingTrade: null,
    players: [
      player(SELF, "あなた", 0),
      player(RIVAL, "ライバル", 1),
      player(THIRD, "三人目", 2),
      player(FOURTH, "四人目", 3)
    ],
    self: {
      playerId: SELF,
      hand: [
        "leather-cap",
        "bronze-club",
        "smile-dew",
        "sell",
        "fireball"
      ].map((cardDefinitionId, index) => ({
        instanceId: `hand-${index}`,
        cardDefinitionId,
        dreamDisguiseCardDefinitionId: null
      })),
      learnedMiracles: [],
      legalActions: [],
      tradeConfirmation: null
    },
    result: null,
    inputDeadlineAt: null
  };
}

function patchPlayer(
  view: GameViewState,
  playerId: string,
  patch: Partial<PlayerPublicView>
): GameViewState {
  return {
    ...view,
    players: view.players.map((candidate) =>
      candidate.playerId === playerId ? { ...candidate, ...patch } : candidate
    )
  };
}

function stamp(bodies: readonly EventBody[]): DomainEvent[] {
  return bodies.map(
    (body, index) =>
      ({
        ...body,
        eventSeq: index + 1,
        revision: 1,
        occurredAt: "2026-01-01T00:00:00.000Z",
        visibility: { scope: "PUBLIC" }
      }) as DomainEvent
  );
}

function scenario(
  group: string,
  id: string,
  label: string,
  bodies: readonly EventBody[],
  decorate: (view: GameViewState) => GameViewState = (view) => view
): EffectScenario {
  return {
    id,
    group,
    label,
    build: () => ({ view: decorate(baseView()), events: stamp(bodies) })
  };
}

type AttackOptions = {
  cards?: string[];
  element?: Element;
  power?: number;
  actorId?: string;
  targetId?: string;
  hitRate?: number;
};

function attackState(options: AttackOptions = {}): AttackState {
  return {
    attackId: "attack-1",
    reactionId: "reaction-1",
    reactionDepth: 0,
    seriesId: "series-1",
    attackNumber: 1,
    totalAttacks: 1,
    targetIndex: 0,
    totalTargets: 1,
    attackKind: "WEAPON",
    actorId: options.actorId ?? RIVAL,
    targetPlayerId: options.targetId ?? SELF,
    sourceCardInstanceIds: [],
    sourceLearnedMiracleIds: [],
    sourceCardDefinitionIds: options.cards ?? ["bronze-club"],
    element: options.element ?? "PHYSICAL",
    power: options.power ?? 10,
    hit: null
  };
}

function attackCreated(attack: AttackState, hitRate = 100): EventBody {
  return {
    type: "ATTACK_CREATED",
    attack,
    actionOwnerId: attack.actorId,
    targetPlayerIds: [attack.targetPlayerId],
    hitRate,
    attackerGrantCount: 1,
    completion: "FINISH_TURN"
  };
}

// Declaration up to the moment the attack is on the field.
function opening(options: AttackOptions = {}): EventBody[] {
  const attack = attackState(options);
  return [
    {
      type: "ACTION_DECLARED",
      playerId: attack.actorId,
      actionType: "DECLARE_ACTION",
      targetPlayerId: attack.targetPlayerId,
      actionCardDefinitionIds: attack.sourceCardDefinitionIds
    },
    attackCreated(attack, options.hitRate ?? 100)
  ];
}

function reaction(
  defense: string[] = [],
  playerId = SELF,
  reactionId = "reaction-1"
): EventBody[] {
  return [
    {
      type: "REACTION_REQUESTED",
      reactionId,
      attackId: "attack-1",
      playerId,
      inputDeadlineAt: null
    },
    {
      type: "REACTION_DECLARED",
      reactionId,
      playerId,
      defenseCardInstanceIds: defense.map((_, index) => `defense-${index}`),
      defenseLearnedMiracleIds: [],
      defenseCardDefinitionIds: defense,
      defensePower: defense.length * 4,
      defenseValues: defense.map(() => 4)
    }
  ];
}

function damage(amount: number, playerId = SELF): EventBody {
  return {
    type: "DAMAGE_APPLIED",
    attackId: "attack-1",
    playerId,
    amount,
    hpAfter: Math.max(0, 40 - amount)
  };
}

function resource(
  playerId: string,
  kind: "HP" | "MP" | "MONEY",
  delta: number,
  reason: Extract<DomainEvent, { type: "RESOURCE_CHANGED" }>["reason"]
): EventBody {
  return {
    type: "RESOURCE_CHANGED",
    playerId,
    resource: kind,
    delta,
    valueAfter: Math.max(0, 40 + delta),
    reason
  };
}

function calamity(kind: Calamity, playerId = SELF): EventBody {
  return { type: "CALAMITY_APPLIED", playerId, calamity: kind };
}

function withCalamity(kind: Calamity, playerId = SELF) {
  return (view: GameViewState): GameViewState =>
    patchPlayer(view, playerId, { calamities: { [kind]: true } });
}

function guardianNames(): [string, string][] {
  const byName = new Map<string, string>();
  for (const [id, definition] of CARD_DEFINITIONS_BY_ID) {
    const name = id.split("-")[3];
    if (definition.category === "GUARDIAN_ACTION" && name && !byName.has(name)) {
      byName.set(name, id);
    }
  }
  return [...byName];
}

function definitionIds(category: string): string[] {
  return [...CARD_DEFINITIONS_BY_ID]
    .filter(([, definition]) => definition.category === category)
    .map(([id]) => id);
}

function attackScenarios(): EffectScenario[] {
  const group = "攻撃と防御";
  const redirect = (redirectType: "REFLECT" | "BOUNCE"): EventBody[] => [
    ...opening(),
    ...reaction([redirectType === "REFLECT" ? "super-mirror" : "sky-boots"]),
    {
      type: "ATTACK_REDIRECTED",
      attackId: "attack-1",
      reactionId: "reaction-1",
      actorId: SELF,
      targetPlayerId: RIVAL,
      reactionDepth: 1,
      redirectType
    },
    ...reaction([], RIVAL, "reaction-2"),
    damage(10, RIVAL)
  ];
  return [
    scenario(group, "damage", "ダメージ（許す）", [
      ...opening(),
      ...reaction(),
      damage(10)
    ]),
    scenario(group, "safe", "無事（防ぎ切る）", [
      ...opening({ power: 4 }),
      ...reaction(["leather-cap"]),
      damage(0)
    ]),
    scenario(group, "stack", "神器の重ね出し（攻撃と防御）", [
      ...opening({
        cards: ["bronze-club", "silver-club", "gold-club", "punch"],
        power: 30
      }),
      ...reaction(["leather-cap", "sky-boots", "iron-gauntlet", "slate"]),
      damage(14)
    ]),
    scenario(group, "hit", "命中", [
      ...opening({ cards: ["spark-bag"], element: "FIRE", hitRate: 50 }),
      { type: "HIT_ROLLED", attackId: "attack-1", hit: true, hitRate: 50 },
      ...reaction(),
      damage(10)
    ]),
    scenario(group, "miss", "外れた", [
      ...opening({ cards: ["spark-bag"], element: "FIRE", hitRate: 50 }),
      { type: "HIT_ROLLED", attackId: "attack-1", hit: false, hitRate: 50 }
    ]),
    scenario(group, "reflect", "跳ね返した", redirect("REFLECT")),
    scenario(group, "bounce", "弾いた", redirect("BOUNCE")),
    scenario(group, "stopped", "止めた", [
      ...opening(),
      ...reaction(["wall"]),
      { type: "ATTACK_STOPPED", attackId: "attack-1", playerId: SELF }
    ]),
    scenario(group, "pestle", "あぶないキネ", [
      ...opening({
        cards: ["dangerous-pestle"],
        element: "LIGHT",
        power: 30
      }),
      ...reaction(),
      damage(30)
    ]),
    scenario(group, "mortar", "あぶないキネ × あぶないウス", [
      ...opening({
        cards: ["dangerous-pestle"],
        element: "LIGHT",
        power: 99
      }),
      ...reaction(),
      damage(99)
    ]),
    ...ELEMENT_WEAPONS.map(([element, name, card]) =>
      scenario(group, `element-${element}`, `${name}属性のダメージ`, [
        ...opening({ cards: [card], element }),
        ...reaction(),
        damage(element === "DARK" ? 40 : 10)
      ])
    ),
    scenario(group, "absorption", "吸収", [
      ...opening({ cards: ["absorption"], element: "LIGHT" }),
      ...reaction(),
      damage(10),
      resource(RIVAL, "HP", 10, "ABSORPTION")
    ]),
    scenario(group, "self-damage", "自傷ダメージ", [
      ...opening({ cards: ["saw-boom-boom"] }),
      ...reaction(),
      damage(10),
      resource(RIVAL, "HP", -3, "SELF_DAMAGE")
    ]),
    scenario(group, "counter", "反撃", [
      ...opening(),
      ...reaction(["venus-ring"]),
      damage(6),
      resource(RIVAL, "HP", -4, "COUNTER")
    ])
  ];
}

function calamityScenarios(): EffectScenario[] {
  const group = "災い";
  const kinds = Object.keys(CALAMITY_NAMES) as Calamity[];
  return [
    ...kinds.map((kind) =>
      scenario(
        group,
        `calamity-${kind}`,
        `${CALAMITY_NAMES[kind]}になった`,
        [...opening(), ...reaction(), damage(5), calamity(kind)],
        withCalamity(kind)
      )
    ),
    scenario(
      group,
      "calamity-direct",
      "攻撃以外で災いが付く",
      [calamity("FOG")],
      withCalamity("FOG")
    ),
    scenario(
      group,
      "penalty-dreaming-hat",
      "夢見る帽子（夢と神器一新）",
      [
        ...opening(),
        ...reaction(["dreaming-hat"]),
        damage(6),
        calamity("DREAM"),
        { type: "HAND_REDRAWN", playerId: SELF, cardCount: 5 }
      ],
      withCalamity("DREAM")
    ),
    scenario(
      group,
      "penalty-fever-mask",
      "防具使用ペナルティ（熱病）",
      [...opening(), ...reaction(["fever-mask"]), damage(4), calamity("FEVER")],
      withCalamity("FEVER")
    ),
    scenario(group, "disease-unchanged", "病気の判定：変化なし", [
      {
        type: "CALAMITY_WORSEN_CHECKED",
        playerId: SELF,
        disease: "COLD",
        worsened: false
      }
    ]),
    scenario(
      group,
      "disease-worsened",
      "病気が悪化（風邪 → 熱病）",
      [
        {
          type: "CALAMITY_WORSEN_CHECKED",
          playerId: SELF,
          disease: "COLD",
          worsened: true
        },
        { type: "CALAMITY_WORSENED", playerId: SELF, from: "COLD", to: "FEVER" },
        resource(SELF, "HP", -2, "CALAMITY")
      ],
      withCalamity("FEVER")
    ),
    scenario(
      group,
      "seizure",
      "天国病の発作",
      [
        {
          type: "CALAMITY_WORSENED",
          playerId: SELF,
          from: "HEAVEN_SICKNESS",
          to: null
        },
        resource(SELF, "HP", -40, "CALAMITY"),
        { type: "PLAYER_ASCENDED", playerId: SELF, reason: "HP_ZERO" }
      ],
      withCalamity("HEAVEN_SICKNESS")
    ),
    scenario(group, "calamity-removed", "災いの解除", [
      {
        type: "CALAMITIES_REMOVED",
        playerId: SELF,
        calamities: ["COLD", "FOG"]
      }
    ])
  ];
}

function resourceScenarios(): EffectScenario[] {
  const group = "回復と資源";
  const use = (card: string, change: EventBody): EventBody[] => [
    {
      type: "ACTION_DECLARED",
      playerId: RIVAL,
      actionType: "DECLARE_ACTION",
      targetPlayerId: RIVAL,
      actionCardDefinitionIds: [card]
    },
    change
  ];
  return [
    scenario(group, "heal-hp", "HP回復", use(
      "smile-dew",
      resource(RIVAL, "HP", 10, "CARD_EFFECT")
    )),
    scenario(group, "heal-mp", "MP回復", use(
      "smile-flower",
      resource(RIVAL, "MP", 10, "CARD_EFFECT")
    )),
    scenario(group, "gain-money", "所持金が増える", use(
      "treasure",
      resource(RIVAL, "MONEY", 10, "MIRACLE")
    )),
    scenario(group, "lose-hp", "HPが減る（対象指定なし）", [
      resource(SELF, "HP", -5, "CARD_EFFECT")
    ]),
    scenario(group, "no-change", "変化なし", [
      resource(SELF, "HP", 0, "CARD_EFFECT")
    ]),
    scenario(group, "exchange", "両替", [
      {
        type: "ACTION_DECLARED",
        playerId: RIVAL,
        actionType: "EXCHANGE_RESOURCES",
        targetPlayerId: null,
        actionCardDefinitionIds: ["exchange"]
      },
      {
        type: "RESOURCES_EXCHANGED",
        playerId: RIVAL,
        hpBefore: 40,
        mpBefore: 30,
        moneyBefore: 50,
        hpAfter: 60,
        mpAfter: 40,
        moneyAfter: 20
      }
    ])
  ];
}

function tradeScenarios(): EffectScenario[] {
  const group = "売買";
  const offer = (dreamRevealed: boolean): EventBody => ({
    type: "TRADE_OFFERED",
    tradeId: "trade-1",
    actorId: RIVAL,
    targetPlayerId: THIRD,
    offeredCardInstanceId: "goods-1",
    offeredCardDefinitionId: "gold-club",
    dreamRevealed,
    price: 20,
    canAfford: true,
    inputDeadlineAt: null
  });
  const buy: EventBody = {
    type: "ACTION_DECLARED",
    playerId: RIVAL,
    actionType: "DECLARE_BUY",
    targetPlayerId: THIRD,
    actionCardDefinitionIds: ["buy"]
  };
  const resolved = (
    resolution: "ACCEPTED" | "DECLINED" | "INSUFFICIENT_RESOURCES"
  ): EventBody => ({
    type: "TRADE_RESOLVED",
    tradeId: "trade-1",
    actorId: RIVAL,
    targetPlayerId: THIRD,
    offeredCardInstanceId: "goods-1",
    resolution
  });
  const payment = (
    payerPlayerId: string,
    recipientPlayerId: string
  ): EventBody => ({
    type: "TRADE_PAYMENT_COLLECTED",
    payerPlayerId,
    recipientPlayerId,
    price: 20,
    moneyPaid: 20,
    mpPaid: 0,
    hpPaid: 0,
    payerMoneyAfter: 30,
    payerMpAfter: 30,
    payerHpAfter: 40,
    recipientMoneyAfter: 70
  });
  const transfer = (fromPlayerId: string, toPlayerId: string): EventBody => ({
    type: "CARD_TRANSFERRED",
    fromPlayerId,
    toPlayerId,
    card: {
      instanceId: "goods-1",
      cardDefinitionId: "gold-club",
      dreamDisguiseCardDefinitionId: null
    }
  });
  return [
    scenario(group, "buy", "買う（成立）", [
      buy,
      offer(false),
      resolved("ACCEPTED"),
      payment(RIVAL, THIRD),
      transfer(THIRD, RIVAL)
    ]),
    scenario(group, "buy-declined", "買わない", [
      buy,
      offer(false),
      resolved("DECLINED")
    ]),
    scenario(group, "buy-poor", "貧乏", [
      buy,
      offer(false),
      resolved("INSUFFICIENT_RESOURCES")
    ]),
    scenario(group, "buy-dream", "夢が覚めた", [buy, offer(true)]),
    scenario(group, "sell", "売る", [
      {
        type: "ACTION_DECLARED",
        playerId: RIVAL,
        actionType: "SELL_CARD",
        targetPlayerId: THIRD,
        actionCardDefinitionIds: ["sell"],
        saleProductCardDefinitionId: "gold-club"
      },
      attackCreated(
        attackState({ cards: ["sell"], targetId: THIRD, power: 0 })
      ),
      ...reaction([], THIRD),
      payment(THIRD, RIVAL),
      transfer(RIVAL, THIRD)
    ])
  ];
}

function handScenarios(): EffectScenario[] {
  const group = "手札と行動";
  const act = (
    actionType: "PRAY" | "DISCARD" | "SACRIFICE",
    actionCardDefinitionIds: string[] = []
  ): EventBody => ({
    type: "ACTION_DECLARED",
    playerId: SELF,
    actionType,
    targetPlayerId: null,
    actionCardDefinitionIds
  });
  return [
    scenario(group, "pray-draw", "祈る → 伏せた神器が開く", [
      act("PRAY"),
      {
        type: "GRANT_REQUESTED",
        obligation: {
          obligationId: "grant-1",
          playerId: SELF,
          reason: "PRAY"
        }
      },
      {
        type: "CARD_GRANTED",
        obligationId: "grant-1",
        playerId: SELF,
        card: {
          instanceId: "hand-0",
          cardDefinitionId: "leather-cap",
          dreamDisguiseCardDefinitionId: null
        }
      }
    ]),
    scenario(group, "discard", "神器を捨てる", [
      act("DISCARD", ["bronze-club", "leather-cap"])
    ]),
    scenario(group, "sacrifice", "神器をささげる", [
      act("SACRIFICE", ["bronze-club", "leather-cap"])
    ]),
    scenario(group, "hand-limit", "手札が満杯", [
      {
        type: "HAND_LIMIT_DISCARD",
        playerId: SELF,
        cardInstanceId: "hand-0"
      }
    ]),
    scenario(group, "grant-cancelled", "授与の終了", [
      {
        type: "GRANT_CANCELLED",
        obligationId: "grant-1",
        playerId: SELF,
        reason: "PLAYER_ASCENDED"
      }
    ])
  ];
}

function guardianScenarios(): EffectScenario[] {
  const group = "守護神";
  const assigned = guardianNames().map(([name, actionId]) => {
    const guardian = { guardianId: "guardian-1", guardianName: name };
    const equip = (view: GameViewState) =>
      patchPlayer(view, SELF, { guardian });
    const element =
      CARD_DEFINITIONS_BY_ID.get(actionId)?.element ?? "PHYSICAL";
    return [
      scenario(
        group,
        `guardian-summon-${name}`,
        `${name}が宿る`,
        [{ type: "GUARDIAN_ASSIGNED", playerId: SELF, guardian }],
        equip
      ),
      scenario(
        group,
        `guardian-act-${name}`,
        `${name}の行動`,
        [
          { type: "GUARDIAN_CHECKED", playerId: SELF, acted: true },
          {
            type: "GUARDIAN_ACTION_SELECTED",
            playerId: SELF,
            guardianId: guardian.guardianId,
            actionCardDefinitionId: actionId,
            targetPlayerId: RIVAL
          },
          attackCreated(
            attackState({
              cards: [actionId],
              element,
              actorId: SELF,
              targetId: RIVAL
            })
          ),
          ...reaction([], RIVAL),
          damage(10, RIVAL)
        ],
        equip
      )
    ];
  }).flat();
  const venus = {
    guardianId: "guardian-1",
    guardianName: "金星神"
  };
  return [
    ...assigned,
    scenario(
      group,
      "guardian-theft",
      "守護神の罰金",
      [
        {
          type: "GUARDIAN_ACTION_SELECTED",
          playerId: SELF,
          guardianId: venus.guardianId,
          actionCardDefinitionId: "guardian-action-038-金星神-罰金",
          targetPlayerId: RIVAL
        },
        resource(RIVAL, "MONEY", -15, "GUARDIAN")
      ],
      (view) => patchPlayer(view, SELF, { guardian: venus })
    ),
    scenario(group, "guardian-departed", "守護神の離脱", [
      {
        type: "GUARDIAN_DEPARTED",
        playerId: SELF,
        guardianId: "guardian-1",
        reason: "HOST_HP_LOSS"
      }
    ])
  ];
}

function eventScenarios(): EffectScenario[] {
  const group = "悪魔・超常現象・御乱心";
  const demons = definitionIds("DEMON").map((id) =>
    scenario(group, `demon-${id}`, `悪魔出現：${id.split("-")[2] ?? id}`, [
      {
        type: "DEMON_APPEARED",
        obligationId: "grant-1",
        playerId: SELF,
        demonCardDefinitionId: id
      },
      resource(SELF, "HP", -5, "DEMON")
    ])
  );
  const phenomena = definitionIds("PHENOMENON").map((id) =>
    scenario(group, id, `超常現象：${id.split("-")[2] ?? id}`, [
      {
        type: "PHENOMENON_SELECTED",
        playerId: SELF,
        phenomenonCardDefinitionId: id
      }
    ])
  );
  return [
    ...demons,
    scenario(group, "demon-removed", "悪魔が神器を壊す", [
      {
        type: "DEMON_OBJECT_REMOVED",
        playerId: SELF,
        objectType: "CARD",
        objectId: "hand-0",
        cardDefinitionId: "leather-cap"
      }
    ]),
    scenario(group, "demon-theft", "イタズラマンの効果", [
      { type: "DEMON_THEFT_RESOLVED", playerId: SELF, removedCount: 3 }
    ]),
    ...phenomena,
    scenario(
      group,
      "money-collection",
      "全員円没収",
      [SELF, RIVAL, THIRD, FOURTH].map((playerId) =>
        resource(playerId, "MONEY", -10, "PHENOMENON")
      )
    ),
    scenario(group, "confusion", "御乱心", [
      {
        type: "CONFUSION_ACTIONS_STARTED",
        sourcePlayerId: SELF,
        sourceGrantCount: 1,
        actionSlots: [{ playerId: RIVAL, round: 1 }]
      },
      {
        type: "CONFUSION_ACTION_SELECTED",
        playerId: RIVAL,
        round: 1,
        actionType: "PRAY",
        sourceCardDefinitionId: null,
        targetPlayerId: null
      },
      { type: "CONFUSION_ACTION_COMPLETED", playerId: RIVAL, round: 1 }
    ])
  ];
}

function matchScenarios(): EffectScenario[] {
  const group = "進行と決着";
  const ended = (
    id: string,
    label: string,
    winnerId: string | null
  ): EffectScenario => {
    const result: MatchResult =
      winnerId === null
        ? { kind: "DRAW", winnerPlayerIds: [], winnerTeamId: null }
        : { kind: "WIN", winnerPlayerIds: [winnerId], winnerTeamId: null };
    return scenario(
      group,
      id,
      label,
      [{ type: "MATCH_ENDED", result }],
      (view) => ({
        ...view,
        phase: "MATCH_ENDED",
        activePlayerId: null,
        actingPlayerId: null,
        result
      })
    );
  };
  return [
    scenario(group, "match-start", "対戦開始", [
      { type: "MATCH_STARTED", turnOrder: [SELF, RIVAL, THIRD, FOURTH] }
    ]),
    scenario(group, "gf-count", "G.F. が進む", [
      { type: "GF_COUNT_CHANGED", gfCount: 12 }
    ]),
    {
      id: "input-timer",
      group,
      label: "入力の制限時間バー",
      build: (nowMs) => ({
        view: {
          ...baseView(),
          phase: "ACTION_SELECTION",
          activePlayerId: SELF,
          actingPlayerId: SELF,
          self: {
            ...baseView().self!,
            legalActions: [{ type: "PRAY" }]
          },
          inputDeadlineAt: new Date(nowMs + 50_000).toISOString()
        },
        events: []
      })
    },
    scenario(
      group,
      "revival",
      "復活",
      [
        ...opening({ power: 50 }),
        ...reaction(),
        damage(40),
        {
          type: "REVIVAL_RESOLVED",
          playerId: SELF,
          cardInstanceId: "hand-0",
          hpAfter: 10
        }
      ]
    ),
    scenario(group, "ascension", "昇天", [
      ...opening({ power: 50 }),
      ...reaction(),
      damage(40),
      { type: "PLAYER_ASCENDED", playerId: SELF, reason: "HP_ZERO" }
    ], (view) => patchPlayer(view, SELF, { alive: false, hp: 0 })),
    ...[true, false].map((hit) =>
      scenario(
        group,
        `ascension-bow-${hit ? "hit" : "miss"}`,
        `昇天弓（${hit ? "命中" : "外れ"}）`,
        [
          {
            type: "ASCENSION_BOW_TRIGGERED",
            playerId: SELF,
            targetPlayerId: RIVAL,
            cardInstanceId: "bow-1",
            hit
          },
          ...(hit ? [resource(RIVAL, "HP", -30, "COUNTER")] : []),
          { type: "PLAYER_ASCENDED", playerId: SELF, reason: "HP_ZERO" }
        ]
      )
    ),
    scenario(group, "surrender", "降参", [
      { type: "PLAYER_ASCENDED", playerId: RIVAL, reason: "SURRENDER" }
    ]),
    ended("result-win", "決着：あなたの勝利", SELF),
    ended("result-lose", "決着：相手の勝利", RIVAL),
    ended("result-draw", "決着：引き分け", null)
  ];
}

// Events with no picture of their own; the game only gives them a sound.
function silentScenarios(): EffectScenario[] {
  const group = "画面演出なし（音のみ）";
  return [
    scenario(group, "turn-opened", "自分の手番になった", [
      { type: "TURN_OPENED", playerId: SELF }
    ]),
    scenario(group, "miracle-learned", "奇跡を覚えた", [
      {
        type: "MIRACLE_LEARNED",
        playerId: SELF,
        cardInstanceId: "hand-4",
        miracle: { learnedMiracleId: "learned-1", cardDefinitionId: "fireball" }
      }
    ]),
    scenario(group, "artifact-removed", "神器が失われた", [
      {
        type: "ARTIFACT_REMOVED",
        playerId: SELF,
        cardInstanceId: "hand-0",
        cardDefinitionId: "leather-cap",
        reason: "CARD_EFFECT"
      }
    ]),
    scenario(group, "input-timeout", "時間切れ", [
      {
        type: "INPUT_TIMED_OUT",
        playerId: SELF,
        inputDeadlineAt: "2026-01-01T00:00:00.000Z"
      }
    ])
  ];
}

export function effectScenarios(): EffectScenario[] {
  return [
    ...attackScenarios(),
    ...calamityScenarios(),
    ...resourceScenarios(),
    ...tradeScenarios(),
    ...handScenarios(),
    ...guardianScenarios(),
    ...eventScenarios(),
    ...matchScenarios(),
    ...silentScenarios()
  ];
}
