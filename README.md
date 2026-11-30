# City Chase

ランダムに生成される都市マップの上で、逃走者1人を複数の刑事が追う、非対称型の追跡ゲーム。
開発中。現在あるのは、ルールエンジン、マップ生成、単純なボット、ボット同士の対戦シミュレーション。ゲーム画面はまだない。

## 文書
- [docs/rules.md](docs/rules.md): ルール仕様
- [docs/engine.md](docs/engine.md): エンジン仕様
- [docs/map-generation.md](docs/map-generation.md): マップ生成仕様

## 開発の前提
- コードは、ビルド不要の JavaScript(ES モジュール)。外部ライブラリなし。`npm install` は不要。
- 同じファイルが、Node.js でもブラウザでも動く。
- ゲームのロジックでは `Math.random` を使わない(`src/engine/rng.js` を使う)。
- 改行コードは LF(`.gitattributes` で統一)。

## Node.js がある環境(Linux、Termux など)
```sh
npm test                      # テスト
npm run sim                   # ボット同士の対戦(5 マップ × 40 局)
node src/sim/cli.js 10 50 evade chase 199   # マップ数 局数 逃走者ボット 刑事ボット 駅数
```
Node.js 18 以降で動く。

ブラウザで開発ページを見る場合は、リポジトリの直下で静的サーバーを立てる。
```sh
python3 -m http.server 8765   # または npx serve など
```

## Node.js がない Windows
PowerShell だけで動く静的サーバーを使う。
```powershell
powershell -ExecutionPolicy Bypass -File tools/serve.ps1 -Port 8765
```
ブラウザで次を開く。
- テスト: http://localhost:8765/dev/tests.html
- 対戦シミュレーション: http://localhost:8765/dev/sim.html?maps=5&games=40&fugitive=evade&detective=chase&nodes=199

## 複数の環境で並行して開発するとき
- 作業の前に `git pull`、区切りごとに `git push` する。
- 同じファイルを両方で同時に編集しない。機能ごとにブランチを分けると安全。
- push の前に、どちらかの環境でテストを通す。

## 著作権について
ゲーム名、マップ、UI、素材、用語は独自のもの。既存のボードゲームのマップ・画像・ロゴ・説明書の文言は使わない。
