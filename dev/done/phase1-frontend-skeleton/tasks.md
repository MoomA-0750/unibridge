# Tasks

Vault `Human/Projects/Unibridge.md` の「T1: frontend土台＋プロジェクト選択」の受け入れ条件を満たすことがゴール。

## 準備・調査
- [x] タイリングUIライブラリを決める（dockviewが第一候補。react-mosaic / golden-layout等と比較し、
      スマホ幅での挙動とReact 19 / Next.js App Router対応を確認する）
      → dockview 7.0.4採用。詳細はfindings.md参照
- [x] Next.jsのバージョンとルーティング方式を決める（App Router想定） → 16.2.12 / App Router
- [x] backendとの通信方式を決める（素のfetch + SWR/TanStack Query等。SSEを使う箇所があるため
      `current/watch`との相性も見ておく） → 素のfetch（`lib/api.ts`）。SSE利用はタスク2以降に持ち越し

## 実装
- [x] `packages/frontend` にNext.jsプロジェクトを作成し、pnpm workspaceに組み込む
- [x] ルートの`package.json`にfrontendの起動スクリプトを追加（backendと同時起動できると楽。
      ルートに`concurrently`が入っている）
- [x] backendのCORS許可originをNext.js向けに変更する（`packages/backend/src/index.ts`）
      - localhost:3000 に加え、**Tailscale経由のアクセス元も許可する**必要がある
- [x] プロジェクト一覧の取得・表示（名前・最終更新日時・git有無・リモートURL）
- [x] プロジェクトの選択（`PUT /api/projects/current`）と選択状態の表示
- [x] リロード後に選択状態が復元されることの確認（backend側で永続化済み）
      → curlでの確認のみ。実ブラウザでの確認は未実施（下記「検証」参照）
- [x] 未選択時の導線（選択を促す表示、他パネルの操作不可化）
- [x] APIエラーをUIに表示する仕組み（握り潰さない。Phase 0の教訓）
- [x] タイリングUIの土台に載せ替える（パネルを並べられる最小構成）
      → dockview導入。ProjectContextで状態共有、PC幅は複数グループ・スマホ幅は単一タブグループ
- [x] スマホ画面幅でのレイアウト調整 → 800px境界でレイアウト再構築（`DockviewShell.tsx`）

## 検証
- [x] PCのブラウザで受け入れ条件を1つずつ確認する
      → Claude in Chrome拡張が再接続でき実施。dockviewパネル未表示のバグを発見・修正
      （詳細はfindings.md参照）。project一覧表示・選択・リロード後の復元・
      タブ切替すべて実ブラウザで確認済み
- [x] Next.js dev serverを外部からアクセス可能にする（`--hostname 0.0.0.0`等）
- [x] **Tailscale経由でスマホの実機ブラウザから接続し、操作できることを確認する**
      → 2026-07-30、ユーザーが実機（Pixel 3実機、adb接続）で`http://198.51.100.11:3000`
      （Tailscale IP）へアクセスし、スクリーンショットで確認。プロジェクト選択・
      ファイルブラウザともにスマホ幅の単一タブグループUIで正常動作。
      Claude側でも同じ端末へ`adb shell screencap`で接続し同一画面を独立に確認した
- [x] 数万ファイル規模のプロジェクト（`phase0-testproj`）で一覧・選択が数秒以内に完了することを確認
      → backendログで確認: 初回`GET /api/projects`（watcher起動込み）3秒、以降95ms

## 任意（気になれば本タスクで直してよい小さい修正）
- [x] `projects/watcher.ts` の`ignored`パターンをフォワードスラッシュに正規化する
      （Windowsで効いておらず、Unity実行のたびにEBUSYエラーが出る。`current/watch`のSSEを使うなら影響あり）
      → 修正済み。`path.join`の結果を`.replace(/\\/g, "/")`する`toGlob`ヘルパーを追加
      **【2026-07-30タスク3にて訂正】この修正は実は効いていなかった。原因は
      バックスラッシュではなく、chokidar v4が`ignored`の文字列パターンを
      グロブとしてではなく完全一致でしか見ないこと（v3までのグロブ対応が
      v4で削除された）。タスク3でEBUSYが再発しているのを実機で確認し、
      関数マッチャーに書き換えて正しく修正した。詳細は
      `dev/done/phase1-vpm-management/findings.md`参照**

## まとめ

### 受け入れ条件の充足状況（Vault「Phase 1 受け入れ条件」T1＋共通・非機能）

| 条件 | 状況 |
|---|---|
| ホーム画面でPROJECTS_ROOT配下の一覧表示 | ✅ 実ブラウザ確認済み |
| 各プロジェクトに名前・最終更新日時・git有無・リモートURL表示 | ✅ 実ブラウザ確認済み |
| 選択状態の永続化・次回アクセス時の復元 | ✅ 実ブラウザ確認済み（backend再起動後も復元。ただし新規選択直後のリロードはwatcher起動分で数秒「読み込み中」になる） |
| 未選択時はUIが選択を促し他パネルを操作不可にする | ✅ 実装・確認済み |
| 複数パネルをタイリング配置でき、配置を変更できる | ⚠️ 土台（dockview）は導入・PC幅での複数グループ配置とスマホ幅でのタブ集約は確認済み。**ドラッグでの配置変更自体はdockview標準機能で理論上動くはずだが、明示的な操作確認はしていない**（Phase 2で自由レイアウトを作り込む前提のため今回は土台のみ） |
| スマホ幅で操作可能なレイアウト | ✅ 実ブラウザ確認済み（420px相当で単一タブグループに変わる） |
| Tailscale経由でスマホ・タブレット・PCから操作できる | ⚠️ **未確認**。CORS・`allowedDevOrigins`の設定は完了しているが実機での接続確認は未実施（要ユーザー確認、下記「次に必要な操作」） |
| APIエラーをUIに表示する（握り潰さない） | ✅ `ErrorNotice`実装済み。実際のエラー（存在しないプロジェクトへの切替等）は未注入だが、実装はPhase 0の教訓に沿っている |
| backendのエラー応答にHTTPステータス+メッセージ | ✅ 既存backend実装＋`lib/api.ts`のプレーンテキスト応答対応 |
| 数万ファイル規模で一覧・選択が数秒以内 | ✅ backendログで確認（初回3秒／以降95ms） |

### 次タスク（T2: ファイルブラウザ）への申し送り

- `app/context/ProjectContext.tsx`のパターンをそのまま使える。`DockviewShell.tsx`の
  `FilesDockPanel`（現在はプレースホルダー）を実装に差し替える形になる
- `routes/files.ts`はPhase 0の判定通り**破棄して作り直し**が前提（バイナリ破損・
  パストラバーサル・アップロード未実装）。T2の受け入れ条件はVault参照
- `projects/watcher.ts`のパス正規化を本タスクで修正済みなので、`current/watch`の
  SSEをT2以降で使う場合はこの既知バグを気にしなくてよい
- 大容量ファイル（数百MB〜数GB）のチャンクアップロードが要件。`lib/api.ts`の
  `request()`は現状JSON/テキスト応答前提の作りなので、アップロード系は
  別ヘルパーとして素直に新設した方がよい（既存を無理に共通化しない）

### 次に必要な操作（ユーザー側）

- Tailscale経由でのスマホ実機からの動作確認（`http://unity-host.example.net:3000`）。
  backend/frontendは起動済み・`allowedDevOrigins`も設定済みなので、実機でアクセスして
  操作できるかを見てもらうだけでよい

### Vault反映
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する（ステータス行・Phase 1タスク表を更新）
