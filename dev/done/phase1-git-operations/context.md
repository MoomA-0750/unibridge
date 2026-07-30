# Context

Phase 1タスク4: Git操作（backend軽微修正＋UI）。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 1 受け入れ条件（EARS記法）」の「共通・非機能」と「T4」が今回の合格基準。

## Phase 0の判定

`git/local.ts`は**そのまま流用（軽微な改修）**判定。既知バグ2件:
- `localBranches()`: `%(refname:short)`は既に`remotes/`を除去済みなのに
  `name.startsWith("remotes/")`を追加チェックしていて常にfalseになる
- upstream未設定時、`git pull origin`がブランチ未指定で失敗する（実測済み）

日本語ファイル名・コミットメッセージは`-c core.quotepath=false`により
Windows(ACP=932)でも正しく往復することがPhase 0で確認済み。

## 使えるもの（タスク1〜3で用意済み）

- `app/context/ProjectContext.tsx` / `DockviewShell.tsx`のパネル差し替えパターン
- `lib/api.ts`の`request<T>()`（git操作はSSE不要、単純なJSON応答）
- タスク3で発見した「VPM操作(vrc-get)中はウォッチャーを一時停止しないと
  Windowsで書き込みが失敗する」現象がGit操作でも起きないか確認すること
