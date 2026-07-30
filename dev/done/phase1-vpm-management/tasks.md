# Tasks

Vault `Human/Projects/Unibridge.md` の「T3: VPMパッケージ管理」の受け入れ条件を満たすことがゴール。

## backend
- [x] `vrcgetOutdated()`: `--format json`→`--json-format 1`に修正、型を実フィールド名
      （`package_name`/`installed_version`/`newer_version`）に修正
- [x] `vrcgetInstall()`: 位置引数を`[ID, VERSION]`の別引数に修正、`--yes`を追加
- [x] `vrcgetRemove()`: `--yes`を追加
- [x] `vrcgetUpdate()`: `upgrade --project <path> --yes`（全パッケージ更新）に修正
- [x] `vrcgetRepoUpdate()`: `repo update`（存在しない）→トップレベル`update`に修正
- [x] `routes/vpm.ts`の`/status`: `.catch(() => [])`を削除しエラーを伝播、
      フィールド名参照を修正
- [x] `vpm/manifest.ts`の`installPackage`/`findVpmCli`（未インストールの別CLI前提）を削除し、
      `routes/vpm.ts`のinstall/remove/update-allをvrc-get必須に簡素化
- [x] （追加で発見）`registry.ts`のALCOMローカルキャッシュ読み込みで`repo`ラッパーを外す修正
- [x] （追加で発見）`packages.vrchat.com`向けfetchにUser-Agentヘッダーを追加（403対策）
- [x] （追加で発見）`watcher.ts`の`ignored`をchokidar v4対応の関数マッチャーに書き換え
      （Task 1での「バックスラッシュのせい」という修正は実は効いていなかった）
- [x] （追加で発見）VPM書き込み操作中はウォッチャーを一時停止する
      （`withWatcherPaused()`、Windowsでの`Access is denied`対策）

## frontend
- [x] `lib/sse.ts`（POST/DELETEボディ付きSSEをfetch+ReadableStreamで手動パースする共通ヘルパー）
- [x] `VpmDockPanel`をプレースホルダーから実装に差し替え
      （一覧・displayName・更新可能バッジ・インストール/削除/更新ボタン・ログ表示）
- [x] エラー表示（`ErrorNotice`を再利用）

## 検証
- [x] curl: `vrc-get outdated --json-format 1`の実出力とAPIレスポンスの一致確認
- [x] curl: `/api/vpm/status`が実際に更新可能な2件を正しく返すことを確認
- [x] curl: install→remove のend-to-end（`com.anatawa12.gists`で実施、確実に削除して復旧済み）
- [x] 実ブラウザ（Claude in Chrome）で一覧・更新可能表示・「更新」ボタンの実クリックによる
      実際の更新（1.9.15→1.9.16）を確認
- [x] `tsc --noEmit` / `eslint .` 通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（Git操作）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（T3）

| 条件 | 状況 |
|---|---|
| インストール済みパッケージと現在バージョンを表示 | ✅ 実ブラウザ確認済み |
| 更新可能なパッケージを正しく表示 | ✅ 実際に2件→更新後1件になることまで確認 |
| displayNameを人間可読な名前で表示 | ✅ ALCOMキャッシュのrepoラッパー解除・User-Agent追加で解決 |
| インストール・削除・更新をvrc-get経由で実行し出力をリアルタイム表示 | ✅ SSEで確認済み |
| vrc-get失敗時に失敗の事実と出力を表示（空配列にフォールバックしない） | ✅ `.catch(() => [])`を削除、実際に一部レジストリ接続エラー時の
      生出力がそのまま表示されることを確認 |

### 次タスク（T4: Git操作）への申し送り

- `VpmPanel.tsx`のパターン（`DockviewShell.tsx`でのプレースホルダー差し替え、
  `lib/sse.ts`でのSSE消費）がそのまま踏襲できる
- Phase 0の判定通り、Git操作（`git/local.ts`）はほぼ流用可。軽微な修正点:
  `localBranches()`のremote判定バグ（`%(refname:short)`は既に`remotes/`を
  除去済みなのに`startsWith("remotes/")`を追加チェックしていて常にfalseになる）と、
  upstream未設定時のpush/pull（Vault T4のEARS参照）
- **重要**: 今回発見した「VPM操作中はウォッチャーを一時停止する」パターン
  （`withWatcherPaused()`）は、Git操作（特にcommit/pushでファイルを書き換える系）でも
  同様のWindows権限問題が起きる可能性がある。Git操作の実装時にも同じ現象が出ないか
  確認すること
- `packages.vrchat.com`向けのUser-Agent対策と同様、Gitea APIも将来的に
  User-Agent起因の問題が出る可能性はゼロではないが、Phase 0でGitea疎通は
  問題なく確認済みなので優先度は低い
