# Tasks

Phase 3「複数OS完全対応の仕上げ」タスク2。タスク1（`dev/done/phase3-multi-os/`、
windows-host上の静的コード監査＋修正）が「憶測で直さず実機で確認すべき」として残した項目を、
linux-host（Fedora Linux 44）実機で確認する。

## linux-host環境構築

- [x] Unity Editor 2022.3.22f1 の存在確認（既に導入済み・windows-hostと同一バージョン）
- [x] `xvfb-run`/`Xvfb` の存在確認（既に導入済み）
- [x] pnpm 導入（`corepack`同梱なし → `npm install -g --prefix ~/.local pnpm`、sudo不要）
- [x] `pnpm install`（依存関係の解決）
- [x] vrc-get 1.9.2 導入（cargo未導入のためGitHub Releasesのmusl静的ビルドを`~/.local/bin`へ）
- [x] Redis 起動（**dockerが無くpodmanのみ**のため`podman run`で直接起動）
- [x] `packages/backend/.env` 作成（Linuxパス）
- [x] 検証用プロジェクト `~/Documents/git-cloned/gco-testproj` 作成
      （`-createProject` + `UnibridgeTools.cs` + アバター階層を模したテストシーン）

## タスク1が残した「実機検証待ち」項目

- [x] **`-force-vulkan` + `xvfb-run` が実際に動くか**
      → ✅ **動く。修正不要**。virtio-gpu Venus 経由でホストのIntel UHD 630が
        Vulkanデバイスとして見えており、ソフトウェア実装ではなくハードウェアを選択。
        `-nographics`への切り替えもlavapipe追加導入も不要
- [x] **ALCOM/VCC設定ファイルの実際のパス**
      → ✅ `~/.local/share/VRChatCreatorCompanion/settings.json`。
        `findAlcomSettingsPath()`の第1候補と完全一致。**タスク1の推測は正しく、修正不要**
- [x] **`vrc-get`のインストール・PATH解決が機能するか**
      → ✅ PATH分岐（①）で解決。**修正不要**
- [x] ファイルシステムの大文字小文字区別による問題（タスク1で優先度低と判断）
      → 検証範囲では実害なし（Unity生成ファイル名は小文字のため）

## 追加で確認したこと

- [x] **EXDEV修正が linux-host で実際に必要か** → ✅ `/tmp`=tmpfs / `/home`=btrfs で別FS。
      修正が無ければ全チャンクアップロードが失敗していた。タスク1の修正は必須だった
- [x] backend + Redis を Linux で起動し、実APIを end-to-end で確認
      （projects / scenes / jobs / hierarchy / vpm）
- [x] スクリーンショットが実際に描画されること（黒画面でないこと）を画像で目視確認
- [x] 自動フレーミング（Phase 1タスク5）が Linux でも機能することを確認
- [x] Windows固有の「ウォッチャーロック」が Linux では起きないことを確認（EBUSY等0件）
- [x] 真っ黒に描画される現象の切り分け → Linux固有ではなく素のプロジェクト由来と特定

## 実アバタープロジェクトでの再検証（セッション後半）

ユーザーが linux-host に `sample-avatar` をクローンしたため、windows-host と同じ流儀で
コピー＋`git init`し直した `sample-avatar-testproj` を作成して検証をやり直した。

- [x] `.git`を除外してコピー → `git init` → 初回コミット（7069ファイル）
- [x] `UnibridgeTools.cs` を `Assets/Editor/` に配置
- [x] **実アバターの描画に成功**（lilToon・テクスチャ・衣装すべて正常）
      → 「実アバターでの描画検証は未実施」の積み残しを解消
- [x] **Unity冷起動を実測: 271秒（約4分31秒）**
      → Phase 0の「初回約5分」とほぼ一致。**Phase 0以来の積み残しを解消**
- [x] 温起動（Library温存）も25秒以内を確認 → Phase 0の「約25秒」と一致
- [x] VPM: 実manifestに対し installed 11 / updatable 1 を正しく検出
- [x] VPM: `sync-alcom`実行で displayName が解決されることを確認
      （IDのままだったのはコード不具合ではなくレジストリ未登録が原因と判明）
- [x] Git: status（変更ファイル検出）・branches（remote判定）とも正常
- [x] Inspector: VRCAvatarDescriptor（40プロパティ）等を正しくダンプ
- [x] Hierarchy: **深さ11以上が静かに切り捨てられる既存バグを発見**（下記）

### 受け入れ条件の充足状況

| 条件 | 状況 |
|---|---|
| タスク1が挙げた実機検証待ち項目をすべて実機で確認する | ✅ 3項目すべて確認、いずれも修正不要と判明 |
| 動かない項目は憶測で直さず実機の結果を見てから対処する | ✅ 動かない項目は無かったため対処自体が不要 |
| linux-host上でのUnity/vrc-get環境構築 | ✅ 完了（Unityは既存、vrc-get/pnpm/Redisを新規導入） |

**このタスクによるコード変更は無い**（検証の結果、タスク1の修正がすべて妥当と確認されたため）。

## 持ち越し・申し送り

- **【最有力の次タスク候補】Hierarchyダンプが深さ11以上で静かに切り捨てられる**。
  `JsonUtility`のネスト深さ10段制限が原因（`UnibridgeTools.cs:306`）。
  VRChatアバターの髪・耳・指ボーンは普通に深さ11を超えるため実害が大きい。
  **多OS対応とは無関係な既存バグ**（Phase 2タスク1から存在）であり、
  1セッション1タスクの方針に従って今回は修正していない。詳細は`findings.md`の8節
- **`pnpm docker:up`がlinux-hostで動かない**（dockerが無くpodmanのみ）。多OS対応として
  `package.json`のスクリプトをpodman対応にするかは要判断。今回はスコープ外として未対応
- **frontend（Next.js）のlinux-hostでの起動・ブラウザ操作確認は未実施**（backendのAPIレベルまで）
- **Unity冷起動中のUI体験は未検証**。所要時間そのものは実測できた（4分31秒）が、
  その間ブラウザUIがどう見えるかはfrontend未起動のため確認していない
- linux-hostのUnityはライセンス未アクティベート。バッチモードの動作には支障ないが、
  ログに`No ULF license found`が出るのは正常なので誤診断しないこと
- 検証のためlinux-hostのALCOM設定に`bd_`(https://vpm.nadena.dev/vpm.json)を1件追加し、
  さらに`sync-alcom`でunibridge側のユーザーレジストリにも取り込んだ状態のまま
- linux-hostの検証用プロジェクトは`sample-avatar-testproj`（実アバター）と
  `gco-testproj`（素のプロジェクト、対照用）の2つ。前者を主に使うこと
