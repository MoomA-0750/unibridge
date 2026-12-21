# VRChatアバターアップロード連携（実装）— context

Phase 3「仕上げ」最後の項目の**実装**。調査は完了済み（`dev/done/phase3-vrchat-upload/`）。
**同じことを調べ直さない。** 一次情報源は Vault `Human/Projects/Unibridge.md` の
「Phase 3: 仕上げ」→「VRChatアバターアップロード連携の調査、完了」の節。

- 実施環境: linux-host（Fedora Linux 44、hostname `linux-host`）
- 検証用プロジェクト: `~/Documents/git-cloned/sample-avatar-testproj`
- Unity: `~/Unity/Hub/Editor/2022.3.22f1/Editor/Unity`
- SDK: `com.vrchat.base` 3.10.4 / `com.vrchat.avatars` 3.10.4（`Packages/`にソース同梱）

## タスク分割（1セッション1タスク）

| # | 内容 | 状態 |
|---|---|---|
| 1 | **Unity側 `UploadAvatar`** | 完了（2026-08-01） |
| 2 | backend — GUIモード起動経路とジョブ（prepare/execute） | 完了（2026-08-01） |
| 3 | 著作権同意のUI導線 | 完了（2026-08-01） |
| 4 | バリデーション失敗の可視化（`extractUnityLogExcerpt`） | 完了（2026-08-01） |
| 5 | frontend — アップロードパネル | 完了（2026-08-01） |

**タスク1〜5はすべて完了。** 残っているのはQuest（Android）と、
タスク5で見つかった「上書きでサムネイルを変更しない選択肢」（tasks.md末尾）。

タスク1の設計がタスク2の形を決めるので、**Unity側とbackendの間のインターフェース
（引数と戻り値のJSON）は本セッションで確定して `tasks.md` に書き残す。**

## 決定済みの設計判断（ユーザーが2026-07-31に決定。確認し直さない）

1. **著作権同意** → ブラウザに同意文を出してユーザーに押させる。プログラムの無断同意はしない
2. **上書きアップロード** → 許す。ただしリモートのアバター名・ver・最終更新を出して確認を取る。
   APIレベルでは明示的な許可フラグ＋対象idの明示を要求する
3. **Quest対応** → 設計だけ今やる。実装・検証は後回し。
   **`UploadAvatar` は1プラットフォーム分だけ処理し、プロセス内でターゲットを切り替えない**

## 絶対に守る制約（調査で確定）

- `-batchmode` では動かない。**GUIモード**（`xvfb-run -a -s "-screen 0 1920x1080x24"` +
  `-force-glcore`）が要る。`-force-vulkan` はGUIモードでは起動しない（XvfbがDRI3非対応）。
  **既存のプレビュー撮影（`-batchmode -force-vulkan`）は触らない**
- 常駐Unity（`StartDaemon`）は使わない。独立した `-executeMethod` の入口にする。
  起動前に `stopUnityDaemon()`（同じプロジェクトを別プロセスが開くため）
- **`-quit` を付けない。** async の継続は `EditorApplication.update` で回る。
  完了時に自分で `EditorApplication.Exit(code)` する。自前のタイムアウトも同じく
- `IVRCSdkAvatarBuilderApi.BuildAndUpload` / `BuildAndUploadMultiPlatform` は使わない
  （前者はモーダルで人を待つ・後者はドメインリロードでasync継続が消える）
- ビルダー取得は `ShowControlPanel()` を正規手順で。
  `RemoteConfig.Init()` 完了待ち → `ShowControlPanel()` → OnGUIを120フレーム → `TryGetBuilder`
- 対象シーンが保存済みか必ず先に検査（未保存だとGTKの保存ダイアログで固まる）
- 中断・失敗時に空のアバターレコードを残さない（`finally` で `VRCApi.DeleteAvatar(id)`）
- `blueprintId` が空でなければリモート情報を返し、**明示的な上書き許可が無ければ中止**

## 有利な材料

- 認証はunibridgeが何も持たなくてよい（`ApiCredentials.Load()` →
  `APIUser.InitialFetchCurrentUser()` で復元。2FA再要求なし。linux-hostはログイン済み）
- サムネイルは既存のプレビュー撮影のPNG（1280×720）がそのまま通る
- 進捗は `(status, percentage)` で細かく飛ぶ。`Debug.Log` → 既存のSSE経路
- ジョブキュー（BullMQ、concurrency=1）・SSE・進捗表示は既存のものを流用

## 実測済みの数字

新規作成・private で正味70.2秒（Unity起動込み122.6秒）:
レコード作成1.1s → 同意0.4s → ビルド32.5s → アップロード36.3s。`.vrca` は8.1MB。
ビルドターゲットの切り替えは不要（Linuxエディタでも既定が `StandaloneWindows64`）。

## 本セッションでやらないこと

- backend・frontend の実装（タスク2以降）
- Quest（Androidターゲット）の実装と検証。**構造だけは今回守る**
- 上書きアップロードの実動作確認（実装は入れるが、検証はbackendが揃ってから）
- マテリアル差し替え・BlendShape検索UIなど、溜まっている実装候補

## 既知の落とし穴（このタスク中も守る）

- `pkill -f` / `pgrep -f` を使わない（自分のコマンドラインにマッチして自分を殺す）
- Unityプロジェクトでアセットファイルを退避しない（`.meta` 再生成でGUIDが変わる）
- `/tmp` はtmpfs・`/home` はbtrfsで別ファイルシステム。`rename` は必ず `EXDEV`
- `No ULF license found` / `Pro License: NO` は正常（Personalライセンスは有効）
- VRChatのアバター一覧は `releaseStatus=all` を付けないとpublicしか返らない
- Avatar Performance（ポリゴン数等）は警告どまりでビルドを止めない
