# GoodField 通信プロトコル

更新日: 2026-07-26

本書は `GAME_RULE_SPEC.md` と `GAME_UI_FLOW_SPEC.md` の通信要件を、現行実装で
使用するコマンド、イベント、再接続メッセージへ具体化する。

## 1. 基本原則

- コマンドはHTTP、イベントと再接続同期はWebSocket互換のJSONメッセージで扱う。
- 認証済みプレイヤーIDまたは観戦権限は接続処理で確定し、クライアントの
  `SYNC_MATCH`ペイロードから受け取らない。
- `revision`はコマンドの楽観的排他制御、`eventSeq`はイベント配信と再接続の
  カーソルに使用する。
- `eventSeq`は公開、プレイヤー限定、サーバー限定の全イベントを通じた単調増加値
  とする。クライアントに非公開のイベントがある場合、受信イベント列に欠番が
  あってよい。
- クライアントは各メッセージの`eventSeq`を最後に同期済みの値として保存する。
  受信した公開イベントの末尾値からカーソルを推測しない。

## 2. コマンド

コマンドは `POST /matches/{matchId}/commands` へ送る。共通項目は次のとおり。

```ts
type CommandBase = {
  matchId: string;
  commandId: string;
  actorId: string;
  expectedRevision: number;
};
```

- `actorId`は認証済みプレイヤーと一致しなければならない。
- 同じプレイヤーの同じ`commandId`と同じ内容の再送には、最初と同じ応答を返す。
  サーバーは保存する応答から自作カードの定義を除き、返すときに試合のデッキから戻す。
- 同じ`commandId`で内容が異なる場合は`DUPLICATE_COMMAND_CONFLICT`とする。
- `expectedRevision`が最新状態と異なる場合は適用せず、最新スナップショットを返す。
- 成功応答は最新の`eventSeq`と、呼び出したプレイヤー向けスナップショットを含む。
- 要求に`x-goodfield-custom-cards: known`を付けると、応答のスナップショットは`customCards`を
  省く(6章)。その試合の定義を持っているときだけ付ける。

## 3. 再接続要求

```ts
type MatchSyncRequest = {
  type: "SYNC_MATCH";
  matchId: string;
  lastEventSeq: number | null;
  keepsCustomCards?: boolean;
};
```

初回接続では`lastEventSeq = null`、再接続では最後に同期済みのグローバル
`eventSeq`を送る。負数、非整数、未知の追加フィールドは拒否する。
`keepsCustomCards`は、受け取った`customCards`をクライアントが持ち続けることを示す(6章)。

## 4. 差分同期

保持履歴が`lastEventSeq`から現在値まで連続している場合は、次を返す。

```ts
type RealtimeEventBatch = {
  type: "EVENT_BATCH";
  matchId: string;
  afterEventSeq: number;
  eventSeq: number;
  events: DomainEvent[];
  snapshot: GameViewState;
  serverTime?: string;
};
```

- `events`は接続者に公開可能なイベントだけを`eventSeq`昇順で含む。
- 非公開イベントだけで状態が進んだ場合、`events`が空でも`eventSeq`と
  `snapshot`は最新値へ進む。
- `serverTime`は送信時のサーバー時刻で、必ず付く。入力期限を表示するとき、端末の時計のずれを
  補正するために使う。
- `snapshot`を直ちに正本状態として採用し、`events`は演出キューへ順番に追加する。
- 同じまたは古い`eventSeq`のイベントを再受信しても、状態へ二重適用しない。

## 5. 完全同期

初回接続、履歴不足、またはクライアントのカーソルがサーバーより進んでいる場合は、
次を返す。

```ts
type RealtimeFullSnapshot = {
  type: "FULL_SNAPSHOT";
  matchId: string;
  eventSeq: number;
  reason:
    | "INITIAL_SYNC"
    | "EVENT_HISTORY_UNAVAILABLE"
    | "CLIENT_AHEAD";
  recentEvents: DomainEvent[];
  snapshot: GameViewState;
  serverTime?: string;
};
```

完全同期では古い演出を全件再生しない。サーバーは保持履歴から行動、防御、取引、
原子的なリソース変化、授与、復活、昇天、切断、試合終了に関する直近の重要イベント
だけを最大12件返す。現行のインメモリ履歴上限は1試合512イベントとする。

12件の先頭が自作カードの効果の結果の途中になるときは、その効果の始まり
(`CUSTOM_EFFECT_TRIGGERED`、または効果への応答を求める`ATTACK_CREATED`)までさかのぼり、
最大24件とする。24件に収まらない効果は、原因が分からない結果だけを見せないよう、残りの結果も
送らず、次の区切りから始める。区切りがなければ`recentEvents`は空になる。

## 6. 公開範囲

| `visibility.scope` | 配信先 |
|---|---|
| `PUBLIC` | 全参加プレイヤーと認可済み観戦者 |
| `PLAYER` | 指定された本人だけ |
| `SERVER` | 配信しない |

プレイヤー限定の授与、取引提示、強制除去内容は他プレイヤーと観戦者へ送らない。
夢状態のカードは本人向けイベントとスナップショットでも固定済みの偽カードとして
投影し、真カードIDと偽装フラグを送らない。夢見る帽子の「神器一新」は全員向けの
`HAND_REDRAWN`（`playerId`, `cardCount`）で通知し、除去・授与されたカードは本人向けイベントだけで送る
（偽装中のカードは除去時も偽カードIDのまま）。シード、PRNG状態、乱数監査ログ、
処理済みコマンド、内部保留キューはリアルタイムペイロードへ含めない。
防御要求の`defenseValueByCardInstanceId`も、偽装中のカードは偽カードの守備値を送る。

`GameViewState.customCards?: CustomCard[]`は、その試合で授与される自作カードの定義で、
形式は`CARD_SCHEMA.md`の8章に従う。全参加者と観戦者に同じ内容を送る公開情報であり、
誰が持っているかは含まない。自作カードがない試合では項目自体を省く。`cards`に入っていない
下書きは含めない。クライアントは`custom-`で始まるIDをこの一覧だけで解決し、別の試合の
定義を使わない。20件で、効果がなければ最大約4.6KB、効果つき(版3)なら最大約41KBになる。

定義は試合中に変わらないため、持ち続けると伝えたクライアントには繰り返し送らない。

- `keepsCustomCards: true`で同期した接続では、`SYNC_MATCH`への最初の応答と、すべての
  `FULL_SNAPSHOT`に定義を付け、その後の`EVENT_BATCH`では省く。再接続や取りこぼしの後も、
  新しい同期の最初の応答で必ず届く。
- 試合の作成、参加、復元、観戦のHTTP応答は常に定義を付ける。
- 省いたスナップショットは`customCards`の代わりに`customCardsOmitted: true`を持つ。
  自作カードがない試合では、どちらも付かない。
- クライアントは受信直後に、同じ`matchId`で受け取った定義を補ってから使う。定義を持って
  いなければ描画せず、同じ接続で`SYNC_MATCH`を送り直す。
- 指定がないクライアントには、これまでどおり毎回定義を送る。

## 7. 状態復元

- 操作中は最新`phase`、合法手、対象、防御要求、取引確認、入力期限を復元する。
- CPU代行中はプレイヤーの`controller = "CPU"`を正本とし、人間入力を復元しない。
- 観戦者は`self = null`のスナップショットを受け取る。
- 試合にエントリーしていないオンラインルームの参加者は、ホストか`allowSpectators`の部屋
  であれば、`GET /api/rooms/{roomId}/match`と同期接続で観戦者と同じ内容を受け取る。
  それ以外は`match`が`ROOM_STARTED`(HTTP 409)となるため、クライアントは要求せずに
  開始画面へ戻る。
- 試合終了後は`phase = "MATCH_ENDED"`と`result`を復元する。
- 接続が切れたクライアントの送信失敗は他の接続への配信を妨げない。

## 8. 試合の作成

修行(CPU戦)の試合は `POST /api/matches` で作成する。デッキは `deck` で指定する。

```ts
type DeckSelection =
  | { kind: "OFFICIAL"; presetId: string }
  | { kind: "CUSTOM"; preset: DeckPreset };
```

- `deck`は省略でき、省略時は`official-standard`とする。
- `endTimeThreshold`は`1`、`50`、`75`、`100`、`150`、`null`(終末なし)のどれかで、省略時は
  `null`とする。修行の画面は常に`75`を送る。
- 公式デッキは`official-standard`、`official-weapons`、`official-miracles`のIDだけを
  送る。カード内容は受け付けない。
- 自作デッキは内容全体を`preset`で送る。形式と規則は`CARD_SCHEMA.md`の3～4章に従う。
  `presetId`は`user-`で始まるものだけを受け付け、公式デッキを名乗る内容は拒否する。
- 未知の`kind`、未知のID、未定義の項目は`INVALID_REQUEST`(HTTP 400)とし、
  試合を作成しない。
- 自作カードを含むデッキは`preset`の`schemaVersion`を`2`とし、`customCards`を付ける。
- デッキを受け取る3つの要求(`POST /api/matches`、`POST /api/rooms`、
  `POST /api/rooms/{roomId}/deck`)の本文は64KBまでとする。最大のデッキ(版3、標準237件と
  効果つき自作20件、重み100)のルーム作成は約55.7KB、名前などをすべて`\u`形式で送っても
  約59.5KBに収まる。コマンドなど他の要求は16KBのままとする。上限を超えた要求はHTTP 413とする。

### オンラインルームのデッキ

| 要求 | 権限 | 内容 |
|---|---|---|
| `POST /api/rooms` | なし | `deck?: DeckSelection`。省略時は`official-standard` |
| `POST /api/rooms/{roomId}/deck` | ホスト、受付中(`OPEN`)だけ | 本文は`{ deck: DeckSelection }`。更新後の`room`を返す |
| `POST /api/rooms/{roomId}/ready` | 参加者、受付中(`OPEN`)だけ | 本文は`{ ready: boolean; deckContentKey?: string }` |
| `GET /api/rooms/{roomId}/deck` | ルームの参加者と観戦者 | カード一覧を含む`deck`を返す |

```ts
// 全員のルーム表示(room.deck)
type OnlineRoomDeckSummary = {
  presetId: string;
  name: string;
  description: string;
  contentKey: string;
};

// GET /api/rooms/{roomId}/deck
type OnlineRoomDeckDetails = OnlineRoomDeckSummary & {
  cards: { cardDefinitionId: string; weight: number }[];
  customCards?: CustomCard[]; // cardsにある自作カードの定義。なければ省く
};
```

- ルーム表示は定期的に取得されるため、カード一覧は含めない。`contentKey`は内容から
  計算した値で、手元の値と違うときだけ一覧を取り直す。
- 不正な`deck`は`INVALID_REQUEST`とし、ルームの作成や変更を行わない。
  ホスト以外の変更は`HOST_REQUIRED`、開始後の変更は`ROOM_STARTED`とする。
- 準備完了では、画面に表示しているデッキの`contentKey`を`deckContentKey`で送る。
  `ready`が`true`で、値がルームの現在のデッキと違うときは`DECK_CHANGED`(HTTP 409)とし、
  準備状態を変えない。見ていないデッキに同意することを防ぐためで、省略時は確認しない。
- ルームは作成時や変更時に受け取った内容のコピーを使う。ホストが手元のデッキを
  編集しても、もう一度選んで送るまでルームのデッキは変わらない。
- `requestId`の再送判定には要求のハッシュ値だけを保存し、デッキの内容は残さない。
- `POST /api/rooms/join`が合言葉のルームを新しく作る場合は`official-standard`で始まる。
- 招待制のルームでデッキが別の内容に変わると、ホスト以外の人間の`ready`を`false`に戻す。
  合言葉のルームには準備完了がないため、何もしない。
- デッキのない保存済みルームは`official-standard`として復元する。検証に失敗する
  デッキを含む保存データは、他の不正なルームデータと同じく拒否する。

### 自作カードの画像

| 要求 | 権限 | 内容 |
|---|---|---|
| `GET /api/rooms/{roomId}/images` | ルームの参加者と観戦者 | 下の`OnlineRoomImages`を返す |
| `PUT /api/rooms/{roomId}/images/{imageId}` | ホスト | 画像1枚。本文はJPEGそのもの、`Content-Type`は`image/jpeg` |
| `GET /api/rooms/{roomId}/images/{imageId}` | ルームの参加者と観戦者 | JPEGそのものを返す |

```ts
type OnlineRoomImages = {
  imageIds: string[];        // 今のデッキのカードにある画像
  missingImageIds: string[]; // そのうちサーバーにまだない画像
  mayUpload: boolean;        // 要求した人がホストで、画像を送れるか
};
```

- 画像の一覧はルーム表示に含めない。クライアントはデッキかホストが変わったとき、
  リアルタイム接続が開いたとき、画像のあるデッキでは30秒ごと(足りない間は1秒から
  30秒まで間を延ばしながら)に取得する。
- 送信には他の変更と同じく、同一Originとセッション、CSRFトークンが必要。今のデッキに
  ない`imageId`は受け付けない。デッキにあっても配られない(重み0の)カードの画像も対象外。
- 受け取りながら40KBを超えた時点で断る(HTTP 413)。`custom-image.ts`の検査に通らない画像や、
  `imageId`(SHA-256)と内容が違う画像は`IMAGE_INVALID`(HTTP 400、種類違いは415)とする。
  すでにある画像の再送は成功とし、何も変えない。
- 送信回数は、ルームとIPアドレスごとに10秒で30回まで。1デッキの20枚は続けて送れる。
- 1ルームの上限は、デッキの上限から20枚、800KBになる。サーバー全体の上限を超える画像は
  `IMAGE_STORAGE_FULL`(HTTP 507)とし、ルームと試合は共通の絵で続ける。
- 取得できない人への返事は、セッションがない場合、別のルームの場合、知らない画像の場合の
  どれも同じ`IMAGE_NOT_FOUND`(HTTP 404)とする。同じ画像が他のルームにあっても、
  そのルームのホストが送るまでは「ない」と答える。
- 返す画像は`image/jpeg`、`nosniff`、`Cache-Control: private, max-age=3600`、
  `Vary: Cookie`とする。
- 試合中と終了後も同じ要求を使う。修行(CPU戦)の画像はサーバーへ送らず、手元のものを使う。
