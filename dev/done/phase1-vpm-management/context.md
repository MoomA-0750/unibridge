# Context

Phase 1タスク3: VPMパッケージ管理（backend修正＋UI）。

一次情報源はこのリポジトリではなくObsidian Vault側 `Human/Projects/Unibridge.md`。
「Phase 1 受け入れ条件（EARS記法）」の「共通・非機能」と「T3」が今回の合格基準。

## Phase 0の判定

`vpm/*` は**改修して流用（重度）**判定（`dev/done/phase0-backend-verify/`参照）。
`/api/vpm/status`が「更新可能0件」という嘘を返していた（実際は2件）。

## 今回のセッションで実機のvrc-get CLIを直接叩いて確認した事実

`vrc-get --help`系を実際に実行して確認（Phase 0の記録より詳細）:

- `vrcgetOutdated()`（`packages/backend/src/vpm/vrcget.ts`）が`--format json`という
  **存在しないフラグ**を渡している。正しくは`--json-format <N>`（例: `--json-format 1`）
- 実際のJSON出力のフィールド名は`package_name` / `installed_version` / `newer_version`。
  コード側の型・`routes/vpm.ts`の`/status`は`name` / `latest_version`という
  **存在しないフィールド名**でアクセスしている（`undefined`になり静かに壊れる）
- `routes/vpm.ts`の`/status`で`vrcgetOutdated(projectPath).catch(() => [])`と
  握り潰している。これが「0件」という嘘の直接原因
- **新たに発見したバグ**: `vrcgetRepoUpdate()`が`["repo", "update"]`を実行しているが、
  `vrc-get repo`のサブコマンドは`list/add/remove/cleanup/packages/import/export`のみで
  `update`は存在しない（`error: unrecognized subcommand 'update'`で即失敗）。
  レジストリキャッシュ更新の正しいコマンドは**トップレベルの`vrc-get update`**（引数なし）
- **新たに発見したバグ**: `vrcgetUpdate()`（全パッケージ更新の意図）が
  上記のトップレベル`update`（実際は「リポジトリキャッシュの更新」であり`--project`を
  受け付けない）を`--project`付きで呼んでいる。全パッケージ更新の正しいコマンドは
  `vrc-get upgrade --project <path> --yes`（NAME省略で全パッケージ対象）
- `vrcgetInstall()`が`${packageId}@${version}`という1つの文字列を渡しているが、
  実際のCLIは`install [ID] [VERSION]`という**別々の位置引数**
- `vrcgetInstall()`/`vrcgetRemove()`が`--yes`（確認スキップ）を渡していない。
  vrc-getはデフォルトで対話確認を求めるため、**非対話のspawnプロセスからは
  確認待ちでハングする**実害があるバグ（未実行のまま埋もれていた）
- `vpm/manifest.ts`の`installPackage()`は`vpm` CLI（VRChatの公式dotnet tool、
  `vrchat.vpm.cli`）を前提にしているが、**このマシンには未インストール**
  （`vpm --version` → command not found）。Vaultの前提条件は
  「既存のvrcgetラッパーを継続」であり、この別CLIパスは現状常に失敗する死んだコード

## 方針

- インストール・削除・更新はvrc-get一本化する（`vpm/manifest.ts`の`installPackage`/
  `findVpmCli`は削除し、`routes/vpm.ts`のフォールバック分岐も簡素化する）
- ステータス取得（`/status`）はvrc-get優先＋HTTPフォールバック（`resolvePackageStatuses`）の
  既存の二段構え設計を維持する（読み取り専用なので害がない）

## 使えるもの（タスク1・2で用意済み）

- `app/context/ProjectContext.tsx` / `DockviewShell.tsx`の`VpmDockPanel`置き換えパターン
- `lib/api.ts`の`request<T>()`（JSON用）。ただしVPMのinstall/remove/update-allは
  **POSTでSSEを返す**設計であり、ブラウザ標準の`EventSource`はPOSTに対応していないため
  新しいヘルパー（`lib/sse.ts`、`fetch`のReadableStreamを手動パースする）が必要

## 環境

- vrc-get 1.9.2（`vrc-get --version`で確認可能）
- 検証用プロジェクト: `phase0-testproj`。今回の実測で`nadena.dev.ndmf`（1.14.0→1.14.1）と
  `com.anatawa12.avatar-optimizer`（1.9.15→1.9.16）の2件が実際に更新可能
- Bashツールのインライン引数で非ASCIIが壊れる。JSONペイロードはファイル経由で送ること
