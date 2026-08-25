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
| `l4-menu-index.mts` | メニューを跨いだ添字を断るか（`tool_adapter_index_untrusted`） | Unity+Redis |
| `l4-observations.mts` | **消えたAssets・消えたシーンルート**を拾うか（F44-1） | Unity+Redis+プローブ |
| `l4-playmode.mts` | **Play Modeに入ったら止まるか**（F44-3）。`UNITY_DAEMON_MODE=gui` でも測れる | Unity+Redis+プローブ |
| `l5-strict-schema.mts` | **知らないキーを断るか**（`.strict()`。F46）。在るレシピが壊れていないことも見る | — |
| `l4-observe-wide.mts` | **観測窓を広げた件**（F48）。入れ子の生成物と `Assets` の外を拾うか | Unity+Redis+プローブ |

> プローブが要る3本は `dev/done/editor-tool-integration/probe/UnibridgeProbeL4.cs` を
> 検証プロジェクトの `Assets/Editor/` に置いてから走らせる（メニュー項目を10個足す）。
> `l4-observe-wide.mts` は**F48を入れた `UnibridgeMenus.cs`** も要る（`unity-editor/` からコピー）。
> **測り終わったら消して `.cs.meta` 4件の状態に戻すこと。**
> `l4-playmode.mts` は Play Modeに入るので**常駐が応答しなくなる**が、
> 凍結監視が自分で立て直すので放っておいてよい（F44-4）。
> `ProjectSettings/` に差分が残るので `git status` で確かめて戻す（F44-5）。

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

### 画面確認（`browser/`。L4のパネルをブラウザで押す）

`node packages/backend/dev/browser/<名前>.mjs`。**別プロファイルで立てたChromeに
CDPで繋ぐ**ので、先にブラウザとバックエンドとフロントを上げておく（手順は
`browser/lib.mjs` の冒頭）。★**`puppeteer` は入れない**（F37）。
`puppeteer-core` も**リポジトリの依存には入れていない**ので、
使い捨てのディレクトリへ入れて `NODE_PATH` で見せる。

| ファイル | 何を確かめるか |
|---|---|
| `lib.mjs` | 繋ぎ方・撮り方・文字で要素を探す下請け |
| `01-open.mjs` | アプリが開くか。ヘッダのボタン |
| `04-recipe-panel.mjs` | レシピのパネルを出して**4つの状態**を見る（対象を選ぶ前） |
| `05-measure.mjs` | **行がパネルからはみ出していないか**（F38-1の測り方） |
| `07-run.mjs` | 2段階の実行ボタン → 成功したときの結果 |
| `08-run-failing.mjs` | **途中で落ちるレシピ**。部分適用の表示と失敗理由 |
| `09-badges.mjs` | 蓄積した警告のバッジが並んだときの幅 |
| `10-unsaved.mjs` | 未保存の編集があるときに断るか |
| `11-unreadable.mjs` | 置き場が読めないとき（`chmod 000`） |
| `17-verify.mjs` / `18-verify-run.mjs` / `19-final.mjs` | F38を直したあとの確認 |
| `22-cleanup-revert.mjs` | **後始末**（履歴から巻き戻して検証用プロジェクトを元に戻す） |
| `30-sse-cut.mjs` / `31-sse-cut-recipe.mjs` | ★**SSEをCDPで遮断**して、走っているジョブが「失敗」として出ないか（F39） |

**遮断中は `elementHandle.click()` が固まる**（`Runtime.callFunctionOn timed out`）。
`page.evaluate` の中で `el.click()` を呼ぶこと（`30`・`31` はそうしてある）。

**レシピは本物の `~/.unibridge/tool-data` を使わない。**
`UNIBRIDGE_TOOL_DATA_DIR` に一時ディレクトリを見せて、
配布レシピの控えとわざと壊した5本を置いて確かめた（F38）。
