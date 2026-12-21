# Phase 3: 複数OS完全対応の仕上げ

## 背景・制約

Phase 3の3項目（自動プレビューモード再検討／複数OS完全対応／VRChatアバターアップロード連携）のうち、
ユーザーが最優先に選んだのが「複数OS完全対応の仕上げ」。対象は linux-host（Fedora Linux 44）。

**重要な制約**: このセッションは windows-host（Windows）上で動いており、linux-host 上でコードを実際に実行して
検証することはできない。そのため今回は:
1. 静的コードレビューで Windows 固有の前提を洗い出す
2. 修正できるもの（コードだけで直せる/どちらのOSでも安全に動く）はその場で直す
3. 実機検証が必要な項目は明確にリストアップし、次にlinux-host上で動くセッションに引き継ぐ

という進め方を取る。

## 監査結果

### 修正済み

1. **`packages/backend/src/unity/process.ts`**: Linux での Xvfb 起動が `xvfb-run` に
   `-a`（`--auto-servernum`）を付けていなかった。無いとディスプレイ番号99固定になり、
   前回のUnityジョブが異常終了してロックが残っていた場合に起動自体が失敗しうる。
   `-a` を追加して空いている番号を自動選択させるよう修正。

2. **`packages/backend/src/routes/files.ts`**（チャンクアップロードの完了処理）:
   `fs.renameSync(tempPath, finalPath)` がファイルシステムをまたぐ場合 `EXDEV` で
   失敗する。`config.uploadsTempDir`（既定: OS一時ディレクトリ）と `PROJECTS_ROOT`
   が別マウントになりやすい Linux で特に起きやすい（Windowsでも別ドライブ構成なら
   同様に起きる）。`EXDEV` をcatchして `copyFileSync` + `unlinkSync` にフォールバック
   するよう修正。

3. **`packages/backend/src/vpm/registry.ts`**（`findAlcomSettingsPath`）:
   ALCOM/VCC設定ファイルの探索パスが Windows の `AppData/Local`・`AppData/Roaming`
   決め打ちだった。`os.platform()` で分岐し、Linux では
   `$XDG_DATA_HOME`（既定 `~/.local/share`）・`$XDG_CONFIG_HOME`（既定 `~/.config`）
   配下の `VRChatCreatorCompanion/settings.json` を候補に追加。
   **未検証**: linux-host実機でALCOMの実際の設定ファイルパスを確認できていない
   （.NETの`SpecialFolder.LocalApplicationData`のLinux解決先からの推測）。
   見つからなくても `syncAlcomRepos()` は単に0件を返すだけで、ユーザーレジストリの
   手動追加にフォールバックできるため fail-safe ではある。

4. **`packages/backend/.env.example`**: `UNITY_EDITOR_PATH` のLinux例が
   `/usr/bin/unity-editor`（Unity Hub経由インストールでは実在しないパス）だったのを
   `~/Unity/Hub/Editor/<version>/Editor/Unity` 形式の例に修正（コメントのみ、実害はない）。

### 実機検証が必要（linux-host上での次セッションに引き継ぎ）

- **`-force-vulkan` + `xvfb-run` の組み合わせが linux-host で実際に動くか**。Xvfb はGPUを
  提供しないヘッドレスXサーバーなので、Vulkanの初期化にはMesaのソフトウェア実装
  （lavapipe）等が必要。linux-hostにその環境が無ければ Unity起動自体が失敗する可能性がある。
  対処法の候補（要実測して判断）: `-force-vulkan`を外す／`-nographics`を使う／
  lavapipeをインストールする、など。
- **ALCOM/VCC設定ファイルの実際のパス**（上記3番）。
- **`vrc-get`のインストール方法・PATH解決**が linux-host で実際に機能するか
  （`findVrcget()`は`vrc-get`/`vrc-get.exe`をPATHで試した後 `~/.cargo/bin/vrc-get`に
  フォールバックする実装で、コード上はLinuxでも動くはずだが未検証）。
- **Unity Editor自体のlinux-hostへのインストール**（Hub経由か手動か、バージョン一致）。
- ファイルシステムの大文字小文字区別の違い（Linuxは区別する）によって、
  Windows開発時に見えなかった `.unity`/`.prefab` 等の拡張子大文字小文字ミスマッチが
  露見する可能性（現状コードは`.toLowerCase()`や`endsWith(".unity")`等
  小文字決め打ちの箇所があるが、Unityが生成するファイル名は常に小文字なので
  実害は低いと判断・優先度低）。

## 除外したもの（既にOS非依存と確認済み）

- `packages/backend/src/projects/watcher.ts` の `isInIgnoredDir`: 純粋な文字列/
  パス操作で、`path.relative`+`replace(/\\/g,"/")`によりOS非依存。
- `packages/backend/src/git/local.ts`: すべて`execFile`（shell経由でない）＋
  gitコマンド自体の出力パースのみで、OS依存箇所なし。
- `packages/backend/src/vpm/vrcget.ts`: `vrc-get`/`vrc-get.exe`の両方を試す実装で
  既にクロスプラットフォーム対応済み。
- `packages/frontend/**`: ブラウザ内で動くコードのため、サーバーOSに依存する
  処理は無い（grep確認済み、該当なし）。
- `docker-compose.yml`: OS依存のパスやバインドマウント無し。
- ルートの`package.json`のnpmスクリプト: すべてクロスプラットフォームな
  pnpm/concurrentlyコマンドのみ。
