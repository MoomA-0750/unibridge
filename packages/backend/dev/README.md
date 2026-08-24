# `dev/` — 実測用の使い捨てハーネス

`feat/editor-tool-integration` の作業中に書いた**実測スクリプト**を置いてある。
製品コードではない。**`pnpm check:tool-names` の走査対象外**なので、
ここにはツール名（`ModularAvatarMergeAnimator` 等）をそのまま書いてよい。

## 残す方針（2026-08-24に決定）

ブランチを畳むときも**消さない**。理由は3つ:

- `findings.md` の記述は、ほぼすべてここのどれかの出力が根拠になっている。
  消すと「なぜそう言えるのか」を再現する手段が無くなる
- 同じ経路をもう一度測りたくなる場面が実際にあった
  （L4を直したあと `l4-partial.mts` を再実行して、壊れていないことを確かめた）
- 1本あたり数十〜200行で、実行しなければ何のコストも無い

**新しく書くときも使い捨てのつもりで書いてよい**（きれいにしようとしない）。
ただし**冒頭に「何を確かめたいのか」を書く**こと。半年後に読むのは自分で、
そのとき効くのはコードではなく動機の方だった。

## 走らせ方

```sh
cd packages/backend
npx tsx dev/<名前>.mts
```

- **Redisが要るもの**は先に `redis-server --daemonize yes`。
  **`redis-server` を叩く場所に注意**——cwdに `dump.rdb` を吐くので、
  Vaultやリポジトリの中で起こさないこと（一度Vaultに置いてしまった）
- `routes/jobs.ts` を import するものはBullMQごと読むので、
  **Redisが居ないと2分間ハングする**。最後に `process.exit(0)` を置く
- Unityを起こすものは終わりに `stopUnityDaemon(...)` を呼ぶ。
  途中で落ちたときは常駐が残るので `pgrep -lf "Unity.app/Contents/MacOS/Unity"`
- 検証用プロジェクトは `plum-avatar-testproj`。
  **元から `.cs.meta` が4件untrackedにある**のが「きれいな状態」

## 一覧

### L4（レシピ）

| ファイル | 何を確かめるか | 要るもの |
|---|---|---|
| `l4-load.mts` | レシピの読み込みと4分類（`ok`/`unresolved`/`invalid`/`parse-error`） | — |
| `l4-routes.mts` | ルートと、ジョブ投入の入口が読めないレシピを断るか | — |
| `l4-review-fixes.mts` | 独立レビュー（F36）で直したぶんの再現。**本物の`tool-data`を触らず**一時ディレクトリを見せる | — |
| `l4-e2e.mts` | 本番と同じキュー経路でレシピを1本通す | Unity+Redis |
| `l4-revert.mts` | 3ステップのレシピが履歴**1件**で戻るか | Unity+Redis |
| `l4-partial.mts` | **途中で落ちたレシピ**（2種類）。部分適用が残ることと、それでも戻せること | Unity+Redis |

### L3（Unityの窓）

| ファイル | 何を確かめるか | 要るもの |
|---|---|---|
| `l3b-e2e.mts` | 窓の一覧と撮影。ルートを直接叩く | Unity |
| `l3b-e2e2.mts` | 撮った絵が単色になった原因の切り分け | Unity |
| `l3c-scroll.mts` / `l3c-rest.mts` | 入力種別（前半/後半）。`ScrollWheel`・`MouseMove` 等 | Unity |
| `l3d-a.mts` / `l3d-b.mts` | 本番の経路で押す（前半で撮る→後半で押す）。**常駐を跨ぐ** | Unity+Redis |
| `l3d-c.mts` | L3-eの順番どおりの通し | Unity |
| `l3d-cleanup.mts` | 上記の後始末（窓を閉じて常駐を止める） | Unity |

### F28-8（GUIモードが勝手に書き換える件）

| ファイル | 何を確かめるか | 要るもの |
|---|---|---|
| `gui-writes-route.mts` | ルートの配線だけ | — |
| `gui-writes-check.mts` | 控え→差分の振る舞い。**本物の関数をそのまま呼ぶ**（写経しない） | — |
| `f28-8-e2e.mts` | GUIで起こすと本当にプロジェクトが書き換わるか | Unity |
| `f28-8-window.mts` | 起動だけでは餌が書き換わらなかったので、その続き | Unity |

## やってはいけないこと

★**`puppeteer` を入れない。** 画面確認は **`puppeteer-core`** を
**既にあるChromeにCDPで繋いで**使う（L1でそうやった）。
`npx puppeteer` はChromiumを588MB落として**ディスクを使い切った**ことがある
（`findings.md` F37）。全ツールがENOSPCで止まり、自力復旧できなかった。
