# Context

Phase 1タスク2: ファイルブラウザ（backend作り直し＋UI）。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 1 受け入れ条件（EARS記法）」の「共通・非機能」と「T2」が今回の合格基準。

## Phase 0の判定

`routes/files.ts` は**破棄して作り直す**判定（`dev/done/phase0-backend-verify/`参照）。
理由:
- `fs.readFileSync(target, "utf-8")` でファイル内容を読んでおり、バイナリ（PNG等）を
  読むとマジックバイトが破損する（実証済み）
- アップロード/ダウンロードが未実装
- `resolveSafe()` のパストラバーサル防御が破れている:
  `!resolved.startsWith(base)` は文字列前方一致でしかなく、
  `../<プロジェクト名>-evil/` のような**兄弟ディレクトリ**を通過させてしまう
  （`/foo/bar-evil`.startsWith(`/foo/bar`) === true になるため）。実証済み

## T2 受け入れ条件（EARS、Vaultより転記）

- WHEN ユーザーがディレクトリを開いた時、THE システム SHALL その配下のファイル・ディレクトリ一覧を表示する
- WHEN ユーザーがファイルをダウンロードした時、THE システム SHALL バイナリを破損させずに元のバイト列のまま返す
- WHEN ユーザーが数GB級のファイルをアップロードした時、THE システム SHALL チャンク分割で転送し、進捗を表示する
- IF アップロードが中断された場合、THEN THE システム SHALL 不完全なファイルを最終的な配置先に残さない
- IF 要求されたパスがプロジェクトルート外を指す場合、THEN THE backend SHALL 操作を拒否する

共通・非機能（再掲、今回も適用）:
- APIエラーはUIに表示する（握り潰さない）
- backendのエラー応答はHTTPステータス＋メッセージを含める
- 数万ファイル規模でも一覧・状態取得は数秒以内

## 使えるもの（タスク1で用意済み）

- `app/context/ProjectContext.tsx`: 選択中プロジェクトをdockviewパネルへ配るcontext
- `app/components/DockviewShell.tsx`: `FilesDockPanel`が現在プレースホルダー。ここを実装に差し替える
- `lib/api.ts`: `request<T>()`ヘルパー（JSON/プレーンテキスト両対応、エラーは必ず投げる）。
  ただしアップロード系（生バイナリ送信・進捗コールバック）には向かないので別ヘルパーを新設する
- backend: `requireCurrentProjectPath()` / `ProjectNotOpenError`（`projects/manager.ts`）で
  現在のプロジェクトルートを取得できる。他のrouterと同じパターン

## 環境

- backend: `pnpm dev:backend`（http://localhost:3001）
- frontend: `pnpm --filter frontend exec next dev --hostname 0.0.0.0`（http://localhost:3000）
- 検証用プロジェクト: `C:\Users\example-user\Documents\git-cloned\phase0-testproj`
- Bashツールのインライン引数で非ASCIIが壊れる。JSONペイロードはファイル経由で送ること
- Claude in Chrome拡張は接続済み（要`tabs_context_mcp`で確認）。実ブラウザでの動作確認を必ず行うこと
  （タスク1でdockviewの表示バグを実ブラウザ確認で発見した実績あり）
