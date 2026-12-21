# Findings（Phase 3「複数OS完全対応の仕上げ」作業ログ）

## 2026-07-31

### 監査の進め方

windows-host（Windows）上のセッションではlinux-host（Fedora Linux 44）実機での動作検証ができないため、
「実行して確認する」といういつもの方針が使えない。代わりに:

1. `grep`でWindows固有パターン（`win32`、`AppData`、`C:\\`、`.exe`決め打ちなど）を横断検索
2. ヒットした各ファイルを読み、実際に問題になりうるかを判断
3. コードだけで直せる／どちらのOSでも安全に動く形にできるものはその場で修正
4. 実機がないと判断できないもの（バイナリの実在パス、GPU/Xvfbの組み合わせの可否など）は
   推測で直さず、明示的に「要検証」としてリストに残す

という順序で進めた。

### 見つけた問題と対応

**1. Xvfb起動に`-a`が無い（`unity/process.ts`）**

Linuxでのみ`xvfb-run <UnityPath> <args>`という形でUnityをラップしている。
`xvfb-run`はデフォルトでディスプレイ番号99固定になる（`-a`/`--auto-servernum`を
付けない限り）。Unityジョブが異常終了してXのロックファイルが残ったり、他プロセスが
同じ番号を使っていたりすると、次回起動が「Server is already active for display 99」で
即座に失敗しうる。`-a`を付けて空き番号を自動選択させるよう修正。
**この修正はlinux-host実機で実際にXvfbが起動できるかまでは保証しない**（後述の
`-force-vulkan`の懸念とは別問題）。

**2. チャンクアップロード完了時の`renameSync`がクロスFSで失敗しうる（`routes/files.ts`）**

アップロードは`config.uploadsTempDir`（既定: OS一時ディレクトリ配下）に書き込んでから
最終配置先（`PROJECTS_ROOT`配下）へ`fs.renameSync`で移動する設計。renameは同一
ファイルシステム内でしか使えず、跨ぐ場合は`EXDEV`エラーになる。Windowsでは
一時ディレクトリとプロジェクトディレクトリが同じドライブに収まることが多く
気づかれにくいが、Linuxでは`/tmp`が別マウント（tmpfs等）であることが多く、
実際に踏む可能性が高い。`EXDEV`を検出して`copyFileSync`+`unlinkSync`に
フォールバックするよう修正（Windows側の挙動は変えていない＝リグレッションなし）。

**3. ALCOM/VCC設定ファイル探索がWindows専用パス決め打ち（`vpm/registry.ts`）**

`findAlcomSettingsPath()`が`AppData/Local`・`AppData/Roaming`のみを候補にしていた。
ALCOMは.NET（Avalonia）製で、`Environment.SpecialFolder.LocalApplicationData`は
Linuxでは`$XDG_DATA_HOME`（既定`~/.local/share`）に解決されるはずという類推で、
Linux向け候補（`~/.local/share`・`~/.config`配下）を追加した。
**未検証**: linux-host実機で実際のALCOM設定ファイルパスを確認できていない。ただし
見つからない場合の失敗モードは「ユーザーレジストリの自動同期が0件になるだけ」で、
手動でのレジストリURL追加という既存の代替手段があるため、fail-safeな設計にはなっている。

**4. `.env.example`のLinux例パスが非現実的**

`UNITY_EDITOR_PATH`のLinux例が`/usr/bin/unity-editor`だったが、Unity Hub経由の
インストールでは実在しないパス（実際は`~/Unity/Hub/Editor/<version>/Editor/Unity`）。
コメントのみの修正で実害はないが、linux-host実機セットアップ時の手間を減らすため修正した。

### 既にOS非依存だった箇所（念のため確認したが変更不要）

- `projects/watcher.ts`の`isInIgnoredDir`: 純粋な文字列パス比較で
  `path.relative`+`replace(/\\/g,"/")`のみ使用、OS依存なし
- `git/local.ts`: 全操作`execFile`経由（シェル無し）＋gitコマンド自体の出力パースのみ
- `vpm/vrcget.ts`: `vrc-get`/`vrc-get.exe`の両方を試す実装で既にクロスプラットフォーム対応
- `unity-editor/UnibridgeTools.cs`: `Path.Combine`を一貫使用、backslash決め打ち箇所なし
  （唯一のbackslash処理は`scenePath`文字列を`/`に正規化する箇所で、これはWindows/Linux
  どちらでも安全な処理）
- `packages/frontend/**`: ブラウザ内実行のためサーバーOS依存処理は存在しない（grep確認）
- `docker-compose.yml`・ルート`package.json`: OS依存パスやコマンドなし

### 実施しなかったこと・意図的に見送ったもの

- `-force-vulkan`をlinux-host向けに外す・条件分岐する、という変更は**行っていない**。
  Xvfb環境でVulkanが実際に動くかどうかは実機でしか判断できず、憶測で「動かないはず」と
  決めつけて変更すると、逆に元々動いていたケースを壊しかねない。実機検証の結果を見てから
  対応を決めるべき項目として`context.md`に残した
- Unity Editor本体・`vrc-get`のlinux-hostへのインストール作業自体は環境構築であり、
  コードの多OS対応とは別スコープなので行っていない
