# City Chase

ランダムに生成される都市マップの上で、逃走者1人を複数の刑事が追う、非対称型の追跡ゲーム。
開発中。現在あるのは、ルールエンジン、マップ生成、ボット、ボット同士の対戦シミュレーション、CPU と対戦できるゲーム画面(PWA)。オンライン対戦はまだない。

## 遊び方
公開版: https://nao70161994.github.io/city-chase/ (GitHub Pages。`main` ブランチの内容がそのまま公開される)
- スマホでは、ブラウザのメニューから「ホーム画面に追加」するとアプリとして使える。
- 一度開けば、オフラインでも遊べる。オンラインのときは、常に最新版を読み込む。

手元で動かす場合は、静的サーバーを立てて(下記)、ブラウザでリポジトリの直下(`index.html`)を開く。
- 役割(逃走者 / 刑事)、マップの大きさ、シード値を選んで始める。
- 移動先の駅をタップする。チケットが複数使える場合は、下のパネルで選ぶ。
- 刑事役では、刑事のコマをタップすると動かす刑事を切り替えられる。紫の印は、逃走者が居る可能性のある駅。
- マップはドラッグで移動、ピンチやホイールで拡大・縮小できる。
- URL で直接始めることもできる: `?role=detectives&nodes=120&seed=42`

## 文書
- [docs/rules.md](docs/rules.md): ルール仕様
- [docs/engine.md](docs/engine.md): エンジン仕様
- [docs/map-generation.md](docs/map-generation.md): マップ生成仕様
- [docs/ai.md](docs/ai.md): AI 学習の設計(盤面の数値化は `src/ai/encode.js`、学習データの書き出しは `src/ai/dataset.js`)
- [docs/online.md](docs/online.md): オンライン対戦の設計(サーバー側の部屋のロジックは `src/online/room.js`。サーバー本体 `server/` は下書きで、未デプロイ)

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
npm run export                # 学習データを data/ に書き出す(20 マップ × 10 局)
node src/ai/cli.js 50 20 199 1              # マップ数 局数 駅数 シード
```
学習データは、ブラウザの `dev/export.html` でも作れる。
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
- ゲーム: http://localhost:8765/
- テスト: http://localhost:8765/dev/tests.html
- 対戦シミュレーション: http://localhost:8765/dev/sim.html?maps=5&games=40&fugitive=evade&detective=chase&nodes=199

## PWA のファイル
- `manifest.webmanifest`: アプリ名、アイコン、表示方法。
- `sw.js`: オフライン用のサービスワーカー。ゲームに必要なファイルを増やしたら、`FILES` に追加して `VERSION` を上げる。
- `icons/`: アイコン。`tools/make-icons.ps1`(Windows)で作り直せる。

## 複数の環境で並行して開発するとき
- 作業の前に `git pull`、区切りごとに `git push` する。
- 同じファイルを両方で同時に編集しない。機能ごとにブランチを分けると安全。
- push の前に、どちらかの環境でテストを通す。

## 著作権について
ゲーム名、マップ、UI、素材、用語は独自のもの。既存のボードゲームのマップ・画像・ロゴ・説明書の文言は使わない。
