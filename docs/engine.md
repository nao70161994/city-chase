# City Chase エンジン仕様 (v0.2)

ルール([rules.md](rules.md))をコードにしたもの。UI・通信・AI はこのエンジンの上に載せる。
実装は `src/engine/` にある。この文書は実装と合わせて更新する。

## 1. 方針
- **ビルド不要の JavaScript(ES モジュール)**で書く。型は JSDoc コメントで補う。
  - Node.js がある環境(スマホの Linux など)でも、ない環境(ブラウザだけ)でも、同じファイルがそのまま動く。
  - 外部ライブラリには依存しない。
- 純粋なロジックとして書く。DOM・ネットワーク・時刻・`Math.random` を使わない。
- 状態は書き換えない。`apply(state, action)` が新しい状態を返す。
- 乱数は全てシード付きの生成器(`src/engine/rng.js`)を通す。同じシードと同じ行動列からは、必ず同じ結果になる。
- ブラウザ、サーバー(オンライン対戦)、シミュレーション(ボット同士の対戦)で同じコードを使う。

## 2. データ構造

### 2.1 マップ
```js
{
  seed: 123,
  nodes: [{ id: 0, x: 0.12, y: 0.34 }, ...],       // id は 0 始まりの連番
  edges: [{ a: 0, b: 5, mode: 'taxi' }, ...],      // 無向。a < b。mode は taxi / bus / metro
  busStops: [...],                                  // バス停のある駅
  metroStops: [...],                                // 地下鉄駅(必ずバス停でもある)
  starts: [...],                                    // 開始位置の候補
}
```
- 隣接リストと最短距離は `src/engine/graph.js` が作り、マップごとにキャッシュする。
- 距離は「全ての交通手段を使った場合の最少移動回数」。

### 2.2 設定(`DEFAULT_CONFIG`)
| 項目 | 既定 |
|---|---|
| `detectives` | 5 |
| `detectiveTickets` | taxi 10 / bus 8 / metro 4 |
| `fugitiveTickets` | taxi 4 / bus 3 / metro 3 |
| `blackTickets` | 5 |
| `doubleMoves` | 2 |
| `revealMoves` | 3, 8, 13, 18, 24 |
| `minStartDistance` | 3 |
| `maxRounds` | null(D 1体のチケット合計 = 22) |

### 2.3 ゲーム状態
```js
{
  map, config,
  round: 1,                               // 1 始まり
  phase: 'fugitive',                      // fugitive / fugitiveSecond / detectives / over
  startDistance: 3,                       // 開始時に実際に確保できた X と D の距離
  fugitive: {
    pos: 42,
    tickets: { taxi, bus, metro, black, double },
    log: [{ ticket: 'taxi', to: 17, revealed: false }, ...],   // 長さ = X の移動回数
  },
  detectives: [{ pos, tickets: { taxi, bus, metro }, movedThisRound }, ...],
  belief: [...],                          // D から見た X の居場所の候補(公開情報だけで計算)
  winner: null,                           // fugitive / detectives
  endReason: null,                        // captured / fugitiveStuck / detectivesStuck / survived
}
```
- `fugitiveSecond` は、ダブルムーブの2回目を待っている状態。

### 2.4 行動
```js
{ by: 'fugitive', to: 17, ticket: 'taxi', double: true }   // double は1回目にだけ付けられる
{ by: 'detective', index: 2, to: 30, ticket: 'bus' }
```
- X のチケットは taxi / bus / metro / black。
- D は、まだ動いていない者を好きな順に1体ずつ動かす。
- 合法手がない D は、エンジンが自動で「動かない」扱いにする(行動は不要)。

## 3. 主な関数(`src/engine/game.js`)
| 関数 | 役割 |
|---|---|
| `newGame(map, config, seed)` | 開始位置を決めて初期状態を作る |
| `createState(map, config, setup)` | 位置を指定して状態を作る(テスト用) |
| `legalActions(state)` | 現在の手番で選べる行動を全て返す |
| `apply(state, action)` | 行動を適用した次の状態を返す。不正な行動は例外 |
| `observe(state, role)` | その役割に見える情報だけを取り出す |
| `sideToMove(state)` | 手番の側を返す |
| `roundLimit(config)` | 最終ラウンドを返す |

## 4. 処理の流れ
1. `fugitive` フェーズ: X が移動する。
   - 使ったチケットを1枚減らし、ログに追加する。
   - 移動回数が `revealMoves` に含まれれば、そのログを公開にする。
   - 移動先に D が居れば、D の勝ち(`captured`)。
   - `double: true` なら `fugitiveSecond` へ。そうでなければ `detectives` へ。
2. `fugitiveSecond` フェーズ: 1 と同じ(`double` は付けられない)。
   - 合法手がなければ、D の勝ち(`fugitiveStuck`)。
3. `detectives` フェーズ: 未行動の D を1体ずつ動かす。
   - フェーズの開始時に、全ての D に合法手がなければ、X の勝ち(`detectivesStuck`)。
   - 使ったチケットを D から減らし、X に加える。
   - 移動先が X の位置なら、D の勝ち(`captured`)。
   - 未行動の D が残っていても、その全員に合法手がなければ、ラウンドを終える。
4. ラウンドの終わり:
   - 最終ラウンドなら、X の勝ち(`survived`)。
   - そうでなければ、ラウンドを進めて `fugitive` へ。X に合法手がなければ、D の勝ち(`fugitiveStuck`)。

### 合法手の定義
- X: 隣接駅 × 使えるチケット。その手段のチケット、または黒チケットを持っていること。D の居る駅も選べる(選ぶと捕まる)。
- D: 隣接駅 × その手段のチケット。他の D が居る駅は選べない。

## 5. 見える情報(observe)
| 情報 | X | D |
|---|---|---|
| マップ、設定、ラウンド、フェーズ | ○ | ○ |
| D の位置と残りチケット | ○ | ○ |
| X の残りチケット(黒・ダブルムーブを含む) | ○ | ○ |
| X のログのチケット種類 | ○ | ○ |
| 居場所の候補(`belief`) | ○ | ○ |
| X のログの移動先 | ○ | 公開分だけ |
| X の現在位置 | ○ | 公開直後だけ |

- X の残りチケットは、初期枚数とログから計算できるので公開情報として扱う。
- ゲーム終了後は、全てを公開する。
- オンライン対戦では、サーバーが `observe` の結果だけを各クライアントへ送る。完全な状態はサーバーの外に出さない。

## 6. 居場所の候補(belief)
D 側の画面表示と AI の両方で使う。公開情報だけから計算するので、状態に持たせて全員に見せる。
- 開始時: 開始位置の候補のうち、D が居らず、全ての D から `startDistance` 以上離れた駅。
- X が動くたび: 候補の各駅から、公開されたチケット種類で行ける駅へ広げる(黒は全手段)。D の居る駅は除く。
- D が動くたび: その D が入った駅を候補から除く。
- 公開時: 候補を公開された駅1つに絞る。

## 7. テスト
`tests/` にある。外部ライブラリを使わない小さな仕組み(`tests/harness.js`)で、Node.js とブラウザの両方で動く。
- `engine.test.js`: ルールの各条項(占有、通過、ダブルムーブ中の公開、終了条件など)。
- `mapgen.test.js`: マップ生成の再現性と構造の条件。
- `playout.test.js`: ボット同士の対局を多数回して、次の性質を確認する。
  - チケットの枚数が合う(D が使った分だけ X が増える)。
  - X の実際の位置は、常に `belief` に含まれる。
  - D 同士が同じ駅に居ない。
  - 最終ラウンドまでに必ず終わる。
  - 同じシードから同じ結果になる。

## 8. 構成
```
src/engine/   乱数、グラフ、ルール
src/mapgen/   マップ生成と検証
src/bots/     ボット(下の表)
src/sim/      ボット同士の対戦と集計
src/ui/       ゲーム画面(CPU 対戦)
tests/        テスト
dev/          ブラウザ用の開発ページ(テスト、シミュレーション)
tools/        Windows 用のローカルサーバー
index.html    ゲーム画面の入口
```

## 9. ボット(`src/bots/bots.js`)
ボットは `(view, actions, rng) => action` という関数。`view` は `observe` の結果で、ボットは非公開の情報を見ない。

| 名前 | 側 | 方法 |
|---|---|---|
| `random` | 両方 | 合法手からランダムに選ぶ |
| `evade` | X | 最も近い D から離れる |
| `hide` | X | D が次の手で届くか、D との距離、安全な出口の数、移動後の居場所の候補の数を点数にする |
| `search` | X | 有望な手ごとに数ラウンド先まで何度も対局を進め(`hide` 対 `chase`)、生き残る割合が高い手を選ぶ |
| `chase` | D | 居場所の候補への平均距離を縮める |
| `hunt` | D | `chase` に、候補全体を D で覆う評価、チケットの使い分け、立ち往生の回避を足したもの |
| `ambush` | D | X の位置を候補から何通りか仮定し、それぞれ数ラウンド先まで対局を進め(`hide` 対 `hunt`)、捕まえる割合が高い手を選ぶ |

- ゲーム画面の CPU の強さは、やさしい(`evade` / `chase`)、ふつう(`hide` / `hunt`)、つよい(`search` / `ambush`)に対応する。
- `search` と `ambush` は、相手が特定のボットだと仮定して先読みする。相手がその仮定と違う動きをすると、強さは下がる。
- 対戦成績は [map-generation.md](map-generation.md) §5 にある。

## 10. 画面との関係
- ゲーム画面は、`observe` が返す情報だけを描画する。刑事役の画面には、逃走者の非公開の位置を渡さない。
- PWA 化とオンライン対戦は、これから追加する。
