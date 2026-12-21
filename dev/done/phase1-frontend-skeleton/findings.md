# Findings（Phase 1 タスク1 作業ログ）

## 2026-07-27: 土台構築

### 導入したもの

| 項目 | 内容 |
|---|---|
| Next.js | **16.2.12**（App Router、Turbopack、TypeScript、ESLint、CSS Modules） |
| React | 19.2.4 |
| 配置 | `packages/frontend`。pnpm workspaceの3プロジェクト目 |
| 起動 | `pnpm dev`（backendとfrontendを`concurrently`で同時起動）。個別は `pnpm dev:backend` / `pnpm dev:frontend` |

**Next.js 16 は Middleware が Proxy にリネームされている**（機能は同じ）。
`packages/frontend/AGENTS.md` に「このNext.jsは学習データと異なる破壊的変更を含むので
`node_modules/next/dist/docs/` を読んでから書け」という警告がある。実際に読んで確認した。

### 設計判断: `/api/*` をNext.jsのrewritesでbackendへ中継する

`next.config.ts` で `/api/:path*` → `http://127.0.0.1:3001/api/:path*` にリライトしている。

**理由（これが今回いちばん重要な判断）**:
スマホから `http://unity-host.example.net:3000` を開いた場合、クライアントJSが
`localhost:3001` を叩くと**スマホ自身の3001番**を指してしまい繋がらない。
かといってbackendのURLを環境変数で持たせると、localhost・LAN・Tailscaleで
設定を切り替える必要が出てくる。

リライトにすればブラウザから見た通信先はNext.jsのオリジン1つだけになり、
1. **CORSの設定が一切不要**になる
2. クライアント側がbackendのURLを知らなくてよい

が成り立つ。frontendのコードは常に相対パス `/api/...` を叩けばよい。

副次的に、backend側のCORS設定（SvelteKit前提の5173/4173のまま放置されていた）は
「frontendを通さず直接叩くデバッグ時の保険」という位置づけに変わった。
localhost / LAN(プライベート IP) / Tailscale(192.0.2.10/10) / MagicDNS(*.ts.net) を
許可する関数形式に書き換えてある。**アクセス制御はTailscaleのネットワークレベルで行う方針
なので、ここでオリジンを絞ることはセキュリティ境界ではない**（コメントにも明記した）。

### スマホ実機アクセスのための設定

- `next dev --hostname 0.0.0.0` でないと外部から繋がらない
- Next.jsは**開発時にdev用アセットへのクロスオリジンリクエストを既定でブロックする**。
  `next.config.ts` の `allowedDevOrigins` に
  `windows-host.tailnet.example` / `198.51.100.11` / `192.0.2.5` を明示的に許可した
- `app/layout.tsx` に `viewport`（`width=device-width, initialScale=1`）を追加

windows-hostのMagicDNS名は **`windows-host.tailnet.example`**（tailnet: `unity-host.example.net`）。

### エラーを握り潰さない実装

Phase 0で `/api/vpm/status` が内部エラーを `.catch(() => [])` で潰して
「更新可能0件」という嘘を返していたため、受け入れ条件に
「IF backendのAPIがエラーを返した場合、THEN THE UI SHALL エラーの内容を表示する」を置いた。

`lib/api.ts` はこれに対応して:
- エラーは必ず `ApiError`（HTTPステータス＋本文）として**投げる**。既定値へのフォールバックはしない
- **backendがJSONを返さないケースに対応**している。Phase 0で確認した通り
  `routes/git.ts` の `onError` は詳細を落としてプレーンテキストの
  `Internal Server Error` を返すことがあるため、`text()` で受けてからJSONパースを試みる
- ステータスごとの補足（409→プロジェクト未選択、502→Gitea到達不可 等）を付けて原因切り分けを助ける
- backend自体に繋がらない場合は status 0 として区別する

### 動作確認できたこと

- `pnpm install` 後 `tsc --noEmit` が通る（exit 0）
- backend・frontend とも起動する（Next.js `Ready in 633ms`）
- **Next.jsのプロキシ経由でbackendに到達している**:
  `curl http://127.0.0.1:3000/api/projects` → 4プロジェクトのJSONが返る
  backendログにも `<-- GET /api/projects` `--> 200` が記録される
- SSR HTMLに期待通りの要素が出力される
  （`unibridge` / `プロジェクト未選択` / 4パネル / `先にプロジェクトを選択してください`×4 / `読み込み中`）
- backendが保持していた選択状態（`phase0-testproj`）が `GET /api/projects` の
  `currentId` として返ってきており、リロード後の復元が効く土台になっている

### 未確認（次にやること）

- **ブラウザでの見た目を確認できていない**。Claude in Chromeのスクリーンショットが
  `Error capturing screenshot: Frame with ID 0 is showing error page` で3回とも失敗した。
  ページ自体はHTTP 200を返しChromeからのリクエストもbackendログに届いているので、
  拡張機能のサイト権限（localhost/127.0.0.1）の問題の可能性が高い。**ユーザーによる目視確認が必要**
- クライアント側のfetchが実際に走ってプロジェクト一覧が描画されるか（SSR時点では「読み込み中」）
- プロジェクト選択・リロード後の復元の実挙動
- スマホ実機からのアクセス

---

## タイリングUIライブラリの調査結果（2026-07-27）

### 結論: **dockview** を採用。ただしスマホ幅ではタイリングせずタブ切替にフォールバックする

### 比較（調査時点の実績値）

| 項目 | dockview | react-mosaic | rc-dock | golden-layout | react-resizable-panels |
|---|---|---|---|---|---|
| 最新版 | 7.0.4 (2026-07-22) | 7.0.0 (2026-07-13) | 4.0.0-alpha.2 (2025-09-04、約1年alpha滞留) | 2.6.0 (2022-09-26、3.5年更新なし) | 4.12.2 (2026-07-12) |
| React 19 | 明示対応 | 明示対応 | 19の明記なし | 不明 | 明示対応 |
| メンテ | Star 3.3k / 直近push当日 | Star 4.8k / push 2週間前 | Snyk「Inactive」 | ほぼ停止 | Star 5.3k / open issue 3 |
| タブ・レイアウト保存 | ネイティブ（`toJSON`/`fromJSON`、フローティング、ポップアウト） | v7で対応（公開2週間で実績薄） | あり（メンテ停滞） | 実質サポート外 | **無し**（分割専用） |
| サイズ(gzip) | 約80.5KB、ランタイム依存0 | 約37.3KB＋依存11個 | 約60.9KB | 不明 | 約11KB、依存0 |
| ライセンス | MIT | Apache-2.0 | Apache-2.0 | MIT | MIT |

### モバイル対応についての重要な留保

**どのライブラリも「スマホ幅でドラッグ&ドロップして自由にタイル分割」は実用段階にない。**

dockviewは公式に "touch and mobile ready" を謳っているが、GitHub issueで裏を取ると:
- #268「パネルのリサイズのタッチ対応」→ **Closed**（対応済み）
- #696「パネルのドラッグのタッチ対応」→ **Open**（2024-08起票、約2年未解決）
- #930「モバイル全般対応」→ **Open**（2025-05起票）

つまり「リサイズは触れるが、ドラッグでの並べ替えはまだ」というのが実態。

### 採用する設計

- **スマホ幅**: 単一グループにすべてのパネルをタブとして追加する（＝タブ切替UI。ドラッグ不要）
- **タブレット/PC幅**: 複数グループのグリッドレイアウトを解禁

dockviewは「グループ＝タブコンテナ」が第一級概念なので、**同一ライブラリ・同一データモデルのまま**
ブレークポイントで `addPanel`/`addGroup` の呼び方を変えるだけで出し分けできる。
「自前実装を避ける」方針とも、受け入れ条件（スマホ幅で操作可能なレイアウト）とも整合する。

### 導入時の注意点

1. **`"use client"` は自前で用意する必要がある**。調査した5ライブラリいずれもパッケージ自体に
   ディレクティブを含まない（RSC以前からの設計のため）。薄いラッパーを自作する
2. **CSSの明示的import必須**: `dockview-react/dist/styles/dockview.css` とテーマクラス
   （`dockview-theme-dark`等）。忘れると見た目が完全に崩れる
3. **SSR対策**: dockviewは実ピクセルサイズ前提でレイアウト計算するため、
   `next/dynamic` の `ssr: false` でクライアント専用マウントするのが無難
4. Strict Modeの二重描画バグ（#866）は解決済み（2025-03-12）。Next.jsのdevは既定でStrict Mode
5. Next.js App Router向けの公式サンプルは見つからなかった（プレーンReactの例から読み替える）
6. `dockview-enterprise` は別パッケージの商用ライセンス。ただし
   レイアウト保存・フローティング・ポップアウトはいずれも公式docの "core" 配下にあり無料版に含まれる
   （有料/無料の境界を列挙した一次資料は404で未確認）

### 調査で確認できなかったこと（正直な記録）

- `dockview-enterprise` の有料限定機能の正確な一覧
- react-mosaic v7 のNext.js App Routerでの実運用報告
- 375px前後の実機スマホでのドラッグ&ドロップの体感UXを検証したレポート類
  （上記のモバイル評価は issue の状況と一般論からの判断）

---

## 2026-07-30: dockview組み込み・サーバー再起動

### 環境の状態確認

前回セッション終了時、backend/frontendのdev serverもDocker Desktop（Redis）も
プロセスごと落ちていた（Claude Codeプロセスの再起動に伴う既知の制約）。
以下の手順で復旧:

1. Docker Desktop起動（`Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"`）
2. `pnpm dev:backend` / `next dev --hostname 0.0.0.0` をバックグラウンドで再起動
3. `curl`で3000/3001到達性・`GET /api/projects`のレスポンス・永続化された選択状態
   （`phase0-testproj`）が再起動後も復元されることを確認

**Claude in Chrome拡張が接続されていないことが判明**（`tabs_context_mcp`が
「拡張が接続されていない」エラーを返した）。前回セッションで発生していた
スクリーンショット失敗3回の真因はこれだった可能性が高い（サイト権限の問題ではなかった）。
→ ブラウザでの目視確認は引き続きユーザー側で行う必要がある。

### dockview組み込み

`dockview-react@7.0.4` を導入し、CSS Gridによる暫定レイアウト（`page.tsx`の`.grid`/`.stack`）を
dockviewベースのタイリングUIに置き換えた。

**設計判断: パネルの状態はdockviewのparamsではなくReact Contextで配る**

dockviewはパネルに`params`を渡す仕組みを持つが、値が変わるたびに`panel.api.updateParameters()`を
呼んで同期させる必要があり、`current`（選択中プロジェクト）のような頻繁に変わる状態には向かない。
`dockview-react`はパネルをReact Portal経由でマウントしており、**Portalの境界を越えてもReact Contextは
伝播する**という性質を利用し、`app/context/ProjectContext.tsx`を新設して`<DockviewShell>`の外側
（`page.tsx`）から配る形にした。パネル側は`useProjectContext()`で読むだけでよく、dockviewの
imperative APIを状態同期のためだけに使わずに済む。

**設計判断: スマホ幅は最初から単一タブグループにする（ドラッグ操作を発生させない）**
（`DockviewShell.tsx`の`MOBILE_BREAKPOINT = 800`、既存のCSS Gridブレークポイントと合わせた）

前回の調査通り、dockviewはリサイズのタッチ対応はできているが、パネルの
ドラッグでの並べ替えは対応issueが未解決（#696, #930）。スマホ幅では
`buildLayout(api, isMobile: true)`で全パネルを1グループのタブとして追加し、
そもそもドラッグを必要としない導線にした。`window.resize`で境界を跨いだ時だけ
`api.clear()`してレイアウトを再構築する（跨がない限り再構築しないので、
リサイズのたびにパネルの中身が壊れることはない）。

**実装上の注意点（実際に踏んだ落とし穴）**

- dockviewは実ピクセル高さを前提にレイアウト計算する。`<DockviewShell>`を囲む
  `.dockviewContainer`まで`height`が伝播している必要があり、`body`の`min-height: 100%`を
  `height: 100dvh`（`100vh`をフォールバック併記）に、`.shell`の`min-height: 100%`を
  `height: 100%; min-height: 0;`に変更した。`min-height: 0`はflexの入れ子でheightが
  伝播しない既知の挙動を避けるため
- `next/dynamic(() => import(...), { ssr: false })`でクライアント専用マウントにした。
  SSR出力を`curl`で確認すると`Error: Bail out to client-side rendering: next/dynamic`という
  文字列がRSCペイロード中に含まれるが、これは`ssr:false`の内部実装（意図的なbailout）であり
  実際のエラーではない。SSR HTMLの`shell`/`header`/`brand`は問題なく出力されている
- `dockview-react/dist/styles/dockview.css`のimportとテーマクラス`dockview-theme-dark`の指定を忘れず
  （前回の事前調査どおり必須）

### 確認できたこと

- `tsc --noEmit`・`eslint`ともにエラーなし
- dev serverのcompileがエラーなく通る（Turbopack）
- backendログ: `phase0-testproj`（数万ファイル規模）選択時、初回`GET /api/projects`が3秒
  （chokidar watcherの初期スキャン込み）、以降は95ms。「数秒以内」の受け入れ条件は満たしている

### 未確認・持ち越し

- Tailscale経由でのスマホ実機からのアクセス確認（実機が必要）
- production buildでの`next build`実行は未実施（dev modeでの動作確認のみ）

---

## 2026-07-30(続き): 実ブラウザ確認で発覚したバグと修正

Claude in Chrome拡張が再接続できたため、`http://localhost:3000`を実際に開いて確認した。

### バグ: dockviewパネルが1枚も表示されない

初回アクセス時、ヘッダー（`unibridge` / `プロジェクト未選択`）は表示されるが、
その下のdockview領域が完全に空だった。コンソールにエラーは出ておらず、
`.dockviewContainer`のサイズも正しく（929×836px等）計算されていたため、
CSSの高さ伝播の問題ではなく「パネルが1つも追加されていない」ことが疑われた。

一時的に`onReady`にデバッグログを仕込んで再読み込みしたところ、**`onReady`が2回
発火しており、1回目は`panels=5`（正常にレイアウト構築）、2回目は`panels=0`
（構築がスキップされている）** ことが判明。

**原因**: React 19のStrict Mode（Next.js devは既定で有効）は開発時に
副作用を「マウント→アンマウント→再マウント」と二重実行する。この際
`DockviewReact`内部でも新しい`DockviewApi`インスタンスが作られ、`onReady`が
2回呼ばれる。`DockviewShell.tsx`側は「同じ幅区分なら再構築をスキップする」ための
`isMobileRef`を用意していたが、この判定が**apiインスタンスを区別していなかった**。
1回目の`onReady`でレイアウトを構築し`isMobileRef`に幅区分を記録 → その
DockviewApiは（Strict Modeのアンマウントで）即座に破棄される → 2回目の
`onReady`（実際にDOMに残る本物のインスタンス）では「同じ幅区分は構築済み」と
誤判定され、`buildLayout`が呼ばれないままになっていた。

**修正**: `applyLayoutForWidth`に`force`引数を追加し、`onReady`からは常に
`force=true`で呼ぶ（新しいapiインスタンスには必ず構築する）。リサイズ時の
呼び出し（`force=false`）だけが幅区分の変化をチェックしてスキップする。
（`packages/frontend/app/components/DockviewShell.tsx`、コミット`1059a4b`）

### 実ブラウザで確認できたこと(修正後)

- PC幅(1200px): プロジェクトパネルが左に固定、ファイル/VPM/Git/プレビューが
  右側で1グループのタブとして表示される（設計通り）
- スマホ幅(420px相当にリサイズ): 全5パネルが単一グループのタブにまとまる
  （設計通り。ドラッグ操作が発生しない導線になっている）
- プロジェクトの選択がクリックで機能し、ヘッダーの「選択中:」表示が更新される
- **リロード後の選択状態の復元が実ブラウザで確認できた**（`curl`ベースの確認だけ
  だった前回から前進）。ただし新しいプロジェクトに切り替えた直後のリロードでは
  backend側のwatcher起動コスト分（数秒）「読み込み中…」が続く点に注意
  （Phase 0で確認済みの既知の特性で、フロントエンド側のバグではない）
