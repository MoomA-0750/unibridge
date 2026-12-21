# VRChatアバターアップロード連携 — 調査タスク context

Phase 3「仕上げ」の最後の項目。**成果物は実装ではなく調査**。
「できる／できない／条件付きでできる」を実測で確定させ、できるなら
次セッションが実装に入れる粒度のplanを残す。

- 実施環境: linux-host（Fedora Linux 44、hostname `linux-host`）
- 検証用プロジェクト: `~/Documents/git-cloned/sample-avatar-testproj`
- Unity: `~/Unity/Hub/Editor/2022.3.22f1/Editor/Unity`（xvfb-run経由、`-force-vulkan`）
- SDK: `com.vrchat.base` 3.10.4 / `com.vrchat.avatars` 3.10.4（`Packages/`にソース同梱）

## ユーザーの決定（着手前に確認、2026-07-31）

**検証範囲は (a) 実際にVRChatへテストアップロードして最後まで通す。**

ただし以下は本タスクの制約として動かさない:

- VRChatのパスワード・2FAコードをAIが入力しない。ログインが必要な操作は
  ユーザー本人が実行する（プロンプトに `! <コマンド>`）
- 認証情報をユーザーに無断で保存しない
- **実アバターを誤って上書きしない段取りを、手を動かす前に確定させる**

## 分かっていること（着手時点の調査で確定済み）

### 1. SDKには公式のビルドAPIがある。GUI依存を完全には外せない

`IVRCSdkAvatarBuilderApi`（`com.vrchat.avatars/Editor/VRCSDK/SDK3A/Public SDK API/`）に
必要なものが揃っている:

| メソッド | 用途 |
|---|---|
| `Task<string> Build(GameObject)` | ビルドのみ。**バンドルのパスを返す**（= 検証(b)相当の到達点） |
| `Task BuildAndUpload(GameObject, VRCAvatar, string thumbnailPath, CancellationToken)` | ビルド＋アップロード |
| `Task BuildAndUploadMultiPlatform(...)` | プラットフォームを自動で切り替えて連続ビルド＋アップロード |
| `Task BuildAndTest(GameObject)` | テストアバター（ローカル）としてビルド |

例外も型で分かれている: `BuilderException` / `BuildBlockedException` /
`ValidationException` / `OwnershipException` / `UploadException` /
`BundleExistsException`。**バリデーション失敗を型で判別できる**ので、
「弾かれた理由をUIまで届ける」要件には有利。

進捗は `IVRCSdkBuilderApi`（`com.vrchat.base/.../Public SDK API/`）のイベントで取れる:
`OnSdkBuildProgress` / `OnSdkBuildError` / `OnSdkUploadProgress`（`(string status, float percentage)`）
/ `OnSdkUploadError` ほか。`SdkBuildState` / `SdkUploadState` の状態enumもある。
**既存のSSEログ配信・進捗表示にそのまま流せる形をしている。**

**ただし入口に制約がある。** ビルダー実体の取得は
`VRCSdkControlPanel.TryGetBuilder<IVRCSdkAvatarBuilderApi>(out var builder)` だが、
実装（`ControlPanel/VRCSdkControlPanelBuilder.cs:495`）の先頭が:

```csharp
if (window == null)
{
    Debug.LogError("Cannot get builder, SDK window is not open");
    ...
}
```

`window` は `VRCSdkControlPanel`（EditorWindow）の `public static` フィールドで、
`OnEnable`（`VRCSdkControlPanel.cs:43`）で `window = this` が入る。
つまり**SDKコントロールパネルのEditorWindowを一度開く必要がある**。
`EditorWindow.GetWindow<VRCSdkControlPanel>()` を自前で呼べば `window` は埋まるはずだが、
**`-batchmode` でEditorWindowが生成できるかは未検証**。ここが最大の不確実性。

### 2. 認証はCookieベース。SDKが永続化まで持っている

`API/VRCApi.cs:72-90` が、リクエスト時に `ApiCredentials.GetAuthTokenCookie()` と
`ApiCredentials.GetTwoFactorAuthTokenCookie()` からCookieを組み立てている。

`ControlPanel/VRCSdkControlPanelAccount.cs` のログインフロー:
- `APIUser.Login(username, password, ...)` → 成功時
  `ApiCredentials.Set(user.username, username, "vrchat", c.Cookies["auth"], c.Cookies["twoFactorAuth"])`
- 2FAが要る場合は `APIUser.VerifyTwoFactorAuthCode(...)` を経由
- 起動時は `if (!APIUser.IsLoggedIn && ApiCredentials.Load())` で復元（`:108`）

**つまり「一度GUIでログインすれば `ApiCredentials.Load()` で復元できる」形になっている。**
これが成り立つなら、unibridge側は認証情報を一切持たなくて済む（＝最も安全な設計）。

保存先は未確定。`ApiCredentials` は `VRCCore-Editor.dll` 内（ソース非公開）。
候補は PlayerPrefs（Linuxでは `~/.config/unity3d/<Company>/<Product>/prefs`）。
**linux-hostには現時点でVRChatのログイン痕跡が無い**（`sample-avatar` の prefs には
`UnityGraphicsQuality` と `unity.cloud_userid` の2キーのみ）。
`Cookies/Library`（BestHTTPのCookieJar）は存在するが8バイトで実質空。

**要調査**: ログイン後にどのファイルが変わるか＝保存先の実測。および
**バッチモードのUnityからその認証が見えるか**（GUIで入れた資格情報を別プロセスが読めるか）。

### 3. 【重要】実アバターの上書き事故は「起きうる」状態にある

`sample-avatar-testproj` は実アバターのコピーなので、blueprint id が残っている:

| 場所 | blueprintId |
|---|---|
| `Assets/Scene/base.unity`（PrefabInstanceのオーバーライド） | **`avtr_00000000-0000-4000-8000-000000000000`** |
| `Assets/Amatousagi/Plum/Kaihen_prefab/Plum_kaihen.prefab` | 空文字（オーバーライドで打ち消し） |
| `Assets/Amatousagi/Plum/Plum.prefab` | 空 |

**シーン `base.unity` のアバターをそのままアップロードすると、
ユーザーの実アバターへの上書きになる。** テストアップロードは
blueprint idを空にした状態（＝新規作成）でしか行わない。
どの経路でidが決まるのか（`PipelineManager.blueprintId` / `VRCAvatar.ID`）を
手を動かす前に確定させる。

### 4. Unityのビルドモジュールは揃っている

`~/Unity/Hub/Editor/2022.3.22f1/Editor/Data/PlaybackEngines/` に
`WindowsStandaloneSupport` と `AndroidPlayer` の両方がある
（`modules.json` で `windows-mono: true` / `android: true`）。
**LinuxのUnityからWindows向け・Android向けのアセットバンドルを作れる前提は満たしている。**

未確認: 現在のactive build targetは何か（Linuxエディタの既定は
`StandaloneLinux64` のはずで、VRChatは受け付けない）。切り替えコスト（時間・
ドメインリロードの有無）が常駐方式との相性に直結する。

なお `com.vrchat.base/Editor/VRCSDK/ShaderCompilerPlugin/Plugins/` には
**Windows x86_64版の `vrc_shader_compiler_plugin.dll` しか入っていない**。
Linuxエディタでのビルドに影響するかは要確認。

### 5. 【重要】testprojと実プロジェクトはPlayerPrefsを共有している

両方とも `companyName: DefaultCompany` / `productName: sample-avatar` なので、
PlayerPrefsの保存先 `~/.config/unity3d/DefaultCompany/sample-avatar/` が**同一**。
`~/Documents/git-cloned/sample-avatar`（実プロジェクト）と
`~/Documents/git-cloned/sample-avatar-testproj` は別ディレクトリだが、
ここに保存されるものは共有される。

- 好都合な面: 実プロジェクトでログインすればtestprojからも見える（かもしれない）
- 危険な面: testprojでの操作が実プロジェクトの状態に影響しうる

### 6. unibridge側の受け皿は既にある

- Unity操作の常駐方式（`UnibridgeTools.StartDaemon` / `packages/backend/src/unity/daemon.ts`）。
  新しい処理は「常駐に生やすエンドポイント」として足せる
- ただし `runUnityJob({ requiresFreshDomain: true })` で**従来のspawn方式に回す道も用意済み**
  （`unity/process.ts`）。ドメインリロードを伴う処理はこちら
- ジョブキュー（BullMQ、concurrency=1）・SSEでのログ配信・進捗表示は流用できる
- Unity起動引数は現在 `-batchmode -force-vulkan`（`unity/process.ts:96`）、
  Linuxでは `xvfb-run -a` 経由

## 分かっていないこと（これが調査対象）

優先度順。上のものが倒れると下は意味を失う。

1. **`-batchmode` でSDKコントロールパネルのEditorWindowを開けるか。**
   開けなければ `TryGetBuilder` が通らず、公式ビルドAPI経路そのものが使えない。
   ダメな場合の代替: `-batchmode` を外してXvfb上でGUIモードのUnityを動かす
   （linux-hostはXvfb+Vulkanで実描画できることが確認済みなので可能性はある）
2. **GUIで入れた認証を、別プロセスのUnityから復元できるか。**
   `ApiCredentials.Load()` が通り `APIUser.IsLoggedIn` が真になるか
3. **ビルドがLinuxエディタで完走するか。** ターゲット切り替えの要否・所要時間・
   ドメインリロードの有無。Windows専用シェーダコンパイラプラグインの影響
4. **アップロードが完走するか。** blueprint id が空のとき本当に新規作成になるか
5. **バリデーション失敗の理由をリモートUIまで届けられるか。**
   `ValidationException` の中身の粒度
6. **常駐に載せるかspawnに回すか。** 3の結果で決まる

## やらないこと

- アップロード機能そのものの実装（調査結果を見てから別セッション）
- マテリアル差し替え・BlendShape検索UIなど、溜まっている実装候補

## 既知の落とし穴（このタスク中も守る）

- プロセスをpidで特定する時に `pkill -f` / `pgrep -f` を使わない
  （自分のコマンドラインにマッチして自分を殺す事故が起きている）。
  `ss -tlnp` や状態ファイルから引く
- Unityプロジェクトでアセットファイルを退避しない（`.meta` 再生成でGUIDが変わり
  Prefab Variantの参照が壊れる）
- `/tmp` はtmpfs・`/home` はbtrfsで別ファイルシステム。`rename` は必ず `EXDEV`
- バッチモードログの `No ULF license found` / `Pro License: NO` は**正常**
  （Personalライセンスは有効）
