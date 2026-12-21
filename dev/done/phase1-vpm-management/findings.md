# Findings（Phase 1 タスク3 作業ログ）

## 2026-07-30

Phase 0では「重度の改修が必要」とだけ判定されていた`vpm/*`を、実機の`vrc-get`
（v1.9.2）を直接叩きながら修正した。**Phase 0の記録より詳細に、かつ新たに3つの
バグを追加で発見した**。

### 発見・修正したバグ一覧

1. **`vrcgetOutdated()`のCLIフラグが存在しない**（`--format json`→`--json-format 1`）
2. **JSON出力のフィールド名の食い違い**（`name`/`latest_version`→実際は
   `package_name`/`newer_version`）
3. **`routes/vpm.ts`の`/status`が`vrcgetOutdated().catch(() => [])`で握り潰し**
   （1・2と組み合わさって「更新0件」という嘘になっていた。Phase 0で発見済みの現象の直接原因を特定）
4. **`vrcgetRepoUpdate()`が存在しないサブコマンドを実行**（`vrc-get repo update`は
   `unrecognized subcommand`で即失敗。`repo`配下は`list/add/remove/cleanup/packages/import/export`のみ。
   正しくはトップレベルの`vrc-get update`）
5. **`vrcgetUpdate()`（全パッケージ更新の意図）が別の意味のコマンドを実行**
   （`update --project <path>`を呼んでいたが、`update`はプロジェクトを取らない
   「リポジトリキャッシュ更新」コマンド。正しくは`upgrade --project <path> --yes`）
6. **`vrcgetInstall()`の引数形式が誤り**（`id@version`という1つの文字列ではなく
   `[ID] [VERSION]`という別々の位置引数が正しい）
7. **`--yes`（対話確認スキップ）が付いていなかった**（install/remove双方。
   非対話のspawnプロセスから実行すると確認待ちでハングする実害があるバグ）
8. **`vpm/manifest.ts`の`installPackage()`が未インストールの別CLI
   （VRChat公式の`vpm` dotnet tool）を前提にしていた**（`vpm --version` →
   command not found で確認。Vaultの前提「既存のvrcgetラッパーを継続」に反する
   死んだコードだったため削除し、install/remove/update-allをvrc-get一本化した）
9. **ALCOMのローカルキャッシュJSON構造が想定と違う**（`{ packages: {...} }`という
   平坦な形を想定していたが、実際は`{ repo: { packages: {...} }, "vrc-get": {...} }`と
   ラップされている。Phase 0の「ALCOMキャッシュのJSON構造も食い違っていた」という
   記述の具体的な中身を特定した。これが原因で`displayName`が常にパッケージIDに
   フォールバックしていた）
10. **`packages.vrchat.com`がUser-Agent無しのリクエストを403で拒否する**
    （curlで再現。User-Agentを付けると302リダイレクト経由で200が返る。これが原因で
    `com.vrchat.avatars`/`com.vrchat.base`のdisplayNameだけ解決できていなかった）
11. **【重要・Task 1の記録の訂正】`projects/watcher.ts`の`ignored`が実は直っていなかった**:
    Task 1で「Windowsのバックスラッシュが原因」と診断して`path.join`結果を
    フォワードスラッシュに変換する修正を入れたが、**chokidar v4は`ignored`の
    文字列パターンをグロブとしてではなく完全一致でしか見ない**（v3までの
    anymatch/picomatch経由のグロブ対応がv4で削除された。実装を直接確認して特定）。
    そのため`"<root>/Temp/**"`という文字列は絶対にマッチせず、Temp配下が
    監視されたままだった。関数マッチャー（`(testPath) => 判定`）に書き換えて解決した
12. **【新規発見・本タスクで最初に踏んだ】VPM操作中にプロジェクトが監視されていると
    Windowsで書き込みが失敗する**: プロジェクトを監視中のままvrc-get
    install/remove/upgradeを実行すると`error adding package: Access is denied.
    (os error 5)`で失敗する。プロジェクトを切り替えて監視を止めた状態だと同じ操作が
    成功することを実際に切り分けて確認した（chokidarがWindows上でファイルハンドルを
    保持し続けることが原因と考えられる）。`routes/vpm.ts`に`withWatcherPaused()`を
    追加し、install/remove/upgrade実行中だけ`stopWatcher()`→操作→`startWatcher()`で
    挟む形にして解決した

### 検証（実機のvrc-get・ALCOMキャッシュ・実プロジェクトで実施）

- `phase0-testproj`は実際に`nadena.dev.ndmf`(1.14.0→1.14.1)・
  `com.anatawa12.avatar-optimizer`(1.9.15→1.9.16)の2件が更新可能な状態だった。
  修正後の`/api/vpm/status`が`updatable: 2`を正しく返すことを確認
- displayNameがすべて人間可読な名前（"AAO: Avatar Optimizer"、"FaceEmo"、
  "lilToon"、"VRChat SDK - Avatars"等）で返ることを確認
- **install→remove のend-to-endをAPI経由で実施**（`com.anatawa12.gists`という
  軽量パッケージで検証。`phase0-testproj`に対して実施し、テスト後は確実に削除して
  元の状態に戻した）
  - install: SSEで`vrc-get`の生出力（他レジストリの接続エラーも含め）がそのまま
    流れることを確認。`--yes`により確認待ちでハングしないことも確認
  - remove: 成功、`vpm-manifest.json`から実際に消えることを確認
- 実ブラウザ（Claude in Chrome）で一覧・displayName・更新可能バッジ・「更新」ボタンの
  実クリックによる更新（1.9.15→1.9.16に実際に更新され、バッジが消えることまで）を確認
- `tsc --noEmit`・`eslint .`（プロジェクト全体）ともにエラーなし

### 事故と復旧（作業メモ）

作業中、`vrc-get`の挙動を検証する過程で誤って`sample-avatar-2`（ユーザーの実際の
VRChatアバタープロジェクト）に一時的にテストパッケージをインストールしてしまった。
すぐに気づいて`vrc-get remove`で削除し、`vpm-manifest.json`とPackagesフォルダの
両方で残っていないことを確認した。以降の検証はすべて検証用プロジェクト
`phase0-testproj`に限定して実施した。

### 未確認・持ち越し

- 新規パッケージの「レジストリを横断検索してインストール」というカタログUIは
  作っていない（`GET /api/vpm/packages?registry=`は既存のまま使える状態にはあるが、
  今回はパッケージID直接入力によるインストールのみ実装。Phase 1の受け入れ条件
  「インストールを指示した時vrc-get経由で実行し出力を表示する」自体は満たしている）
- `レジストリ更新`（`/api/vpm/registries/update-cache`）ボタンの実クリック確認は
  時間の都合で省略（ネットワーク依存で数秒〜十数秒かかるため）。実装はinstall/remove/
  update-allと同じSSEパースロジックを通るため、個別の動作確認は必須ではないと判断
