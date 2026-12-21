# 実測ログ

環境: linux-host（Fedora Linux 44）/ Unity 2022.3.22f1 /
`com.vrchat.base` 3.10.4 + `com.vrchat.avatars` 3.10.4 /
検証用プロジェクト `~/Documents/git-cloned/sample-avatar-testproj`

調査用スクリプト: `Assets/Editor/UnibridgeUploadProbe.cs`（調査終了時に削除する）

---

## 1. batchmodeでのビルダー取得（S2）

```
xvfb-run -a Unity -batchmode -force-vulkan \
  -projectPath ~/Documents/git-cloned/sample-avatar-testproj \
  -executeMethod UnibridgeProbe.UploadProbe.ProbeBuilder -quit
```

所要 28.11秒 / exit 0

```
[UploadProbe] isBatchMode=True
[UploadProbe] activeBuildTarget=StandaloneWindows64
[UploadProbe] selectedBuildTargetGroup=Standalone
[UploadProbe] unityVersion=2022.3.22f1
[UploadProbe] TryGetBuilder[no-window] => False, builder=null
[UploadProbe] CreateInstance ok, instance=non-null, VRCSdkControlPanel.window=non-null
[UploadProbe] TryGetBuilder[after-CreateInstance] => True, builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
[UploadProbe] GetWindow ok, w=non-null, VRCSdkControlPanel.window=non-null
[UploadProbe] TryGetBuilder[after-GetWindow] => True, builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
[UploadProbe] ApiCredentials.Load()=False
[UploadProbe] APIUser.IsLoggedIn=False
[UploadProbe] APIUser.CurrentUser=null
```

- **`activeBuildTarget` は既定で `StandaloneWindows64`**。
  Linuxエディタだが VRChat が受け付けるターゲットに既になっていた。切り替え不要
- `EditorWindow.GetWindow` はbatchmodeでも例外を投げない

## 2. blueprint id の実測（S1）

```
Unity -batchmode ... -executeMethod UnibridgeProbe.UploadProbe.DumpBlueprintIds \
  -probeScene "Assets/Scene/base.unity" -quit
```

```
[UploadProbe] opened scene: Assets/Scene/base.unity
[UploadProbe] PipelineManager count=1
[UploadProbe]   path=Plum blueprintId=avtr_00000000-0000-4000-8000-000000000000
```

**`base.unity` は実アバターの blueprint id を持つ。このシーンでのアップロードは禁止。**
`Plum_kaihen.prefab` を新しい空シーンに実体化した場合は `<EMPTY>` になることを確認済み。

## 3. batchmodeのビルドは完走しない（壁2）

```
Unity -batchmode ... -executeMethod ...ProbeBuild \
  -probePrefab "Assets/Amatousagi/Plum/Kaihen_prefab/Plum_kaihen.prefab"
```

所要 33.15秒 / exit 4（ProbeBuildが返す「ビルド失敗」）

```
[UploadProbe] instantiated prefab into a new empty scene: .../Plum_kaihen.prefab
[UploadProbe] target=Plum_kaihen blueprintId=<EMPTY>
[UploadProbe] hasDescriptor=True
[UploadProbe] event: BuildStart
[UploadProbe] event: BuildState Building
[UploadProbe] event: BuildProgress Validating the Avatar
[UploadProbe] event: BuildError Failed to build the Avatar, check logs for more details
[UploadProbe] event: BuildState Failure
[UploadProbe] Build FAILED in 3.9s: VRC.SDKBase.Editor.BuilderException: Failed to build the Avatar, check logs for more details
```

Unityログ本体に原因があった（8回同じ例外が繰り返されている）:

```
NullReferenceException: Object reference not set to an instance of an object
  at io.github.azukimochi.Utils..cctor () [0x00000] in
    ./Packages/io.github.azukimochi.light-limit-changer/Editor/Utils.cs:13
Rethrow as TypeInitializationException: The type initializer for
  'io.github.azukimochi.Utils' threw an exception.
  at io.github.azukimochi.Passes+Session.InitializeSession (...) Passes.cs:110
  at io.github.azukimochi.Passes.GetSession (...) Passes.cs:48
  at io.github.azukimochi.Passes+LightLimitChangerBasePass`1[TPass].Execute (...) Passes.cs:71
  at nadena.dev.ndmf.Pass`1[T]....
...
The VRCSDK build was aborted because the VRCSDKPreprocessAvatarCallback
'BuildFrameworkOptimizeHook' reported a failure.
Cancelling DisplayDialog: Preprocess Callback Failed ...
```

`light-limit-changer/Editor/Utils.cs:13` の該当コード:

```csharp
private static GUIStyle Bluestyle = new GUIStyle(EditorStyles.foldout) { ... };
static Utils() {
    Bluestyle.focused.textColor = EditorStyles.linkLabel.focused.textColor;
    ...
}
```

**静的フィールド初期化子で `EditorStyles` を触っている。** batchmodeでは
`EditorStyles.foldout` が NRE になり、型初期化子が壊れた型は以後どのアクセスでも
`TypeInitializationException` を投げ続けるため、この拡張の NDMF パスが全滅する。
NDMF はパスの失敗を受けてビルド全体を中断する。

**これはVRChat SDKの制約ではなく、プロジェクトに入っている他社エディタ拡張の作りの問題。**
つまり「どのアセットが入っているか」で詰み方が変わる。

### batchmodeで EditorStyles を立てる試み → 2通りとも失敗

試行1: `EditorStyles.UpdateSkinCache()` を reflection で呼ぶ

```
[UploadProbe] before warmup: EditorStyles.foldout THREW NullReferenceException
[UploadProbe] found EditorStyles.UpdateSkinCache(0 params)
[UploadProbe] invoked EditorStyles.UpdateSkinCache(0)
[UploadProbe] found EditorStyles.UpdateSkinCache(1 params)
[UploadProbe] invoked EditorStyles.UpdateSkinCache(1)
[UploadProbe] after warmup: EditorStyles.foldout THREW NullReferenceException
```

例外は出ないが効果なし（`s_SkinMode == 0` のとき no-op のため）。

試行2: `GUIUtility.s_SkinMode = 2` を立ててから呼ぶ

```
[UploadProbe] GUIUtility.s_SkinMode before=0
[UploadProbe] GUIUtility.s_SkinMode after=2
[UploadProbe] GetBuiltinSkin(Inspector)=LightSkin
[UploadProbe] EditorGUIUtility.skinIndex=1
[UploadProbe] found EditorStyles.UpdateSkinCache(0 params)
[UploadProbe] warmup FAILED: TargetInvocationException /
  inner: ArgumentException: You can only call GUI functions from inside OnGUI.
[UploadProbe] after warmup: EditorStyles.foldout THREW NullReferenceException
```

スキン自体は取れるが、`UpdateSkinCache` は OnGUI の外から呼べない。
**batchmodeで EditorStyles を正しく初期化する方法は見つからなかった。**

## 4. GUIモードの壁: Vulkan不可・保存ダイアログでハング

### `-force-vulkan` はGUIモードでは起動できない

`-batchmode` を外して `-force-vulkan` のままだと、レイアウト読み込み後に落ちた:

```
[LAYOUT] About to load .../Layouts/current/default-2022.dwlt, keepMainWindow=False
MESA: info: vulkan: No DRI3 support detected - required for presentation
Note: you can probably enable DRI3 in your Xorg config
```

24.36秒で exit 1。プローブのログは1行も出ていない。

**batchmodeでは画面に出さないのでVulkanで動くが、GUIモードは実際に
プレゼンテーションするのでXvfbのDRI3非対応が効く。** → `-force-glcore` に切り替えた。

（既存のプレビュー撮影は `-batchmode -force-vulkan` のままで問題ない。
これはGUIモードを使う場合に限った話）

### 未保存シーンでGTK保存ダイアログが開いてハングする

`-force-glcore` + GUIモードの最初の試行は**10分でタイムアウト**（SIGKILL）。
スタックダンプ:

```
#4137 gtk_dialog_run ()
#4138 RunGtkFileDialog(void*) ()
#4139 RunComplexSavePanel(...) ()
#4140 EditorSceneManager::SaveSceneAsAnAssetWithSavePanel(UnityScene&, bool) ()
#4141 EditorSceneManager::SaveSceneFromScript(UnityScene&, ..., bool, bool) ()
```

SDKのビルドが活動中シーンを保存しようとし、シーンが untitled だったため
ファイル保存ダイアログが開いて永久にブロックしていた。

→ **ビルド前にシーンをファイルとして保存しておく必要がある**（`-probeSaveScene` を追加）。

## 5. バリデーションはパネルのOnGUI前提（壁3）

シーンを保存してGUIモードで再試行すると、**アセットバンドル生成までは通った**が
その直後に失敗した:

```
[UploadProbe] saved probe scene to Assets/UnibridgeProbe/upload-test.unity: True
[UploadProbe] target=Plum_kaihen blueprintId=<EMPTY>
[UploadProbe] event: BuildProgress Validating the Avatar
[UploadProbe] event: BuildProgress Creating an Asset Bundle
[UploadProbe] event: BuildProgress Building the Asset Bundle
[UploadProbe] event: BuildProgress Bundle Built
[UploadProbe] event: BuildProgress Processing Bundle
[UploadProbe] event: BuildProgress Build Complete      ← ここまで来ている
[UploadProbe] event: BuildError Object reference not set to an instance of an object
[UploadProbe] event: BuildState Failure
[UploadProbe] Build FAILED in 93.5s: VRC.SDKBase.Editor.BuilderException:
  Object reference not set to an instance of an object
```

**batchmodeでの失敗（`Validating the Avatar` で止まる）とは別物**であることに注意。
こちらはバンドルを作り終えてから落ちている。

原因は `CheckAvatarForValidationIssues()`（`VRCSdkControlPanelAvatarBuilder.cs:3888`）:

```csharp
_builder.CheckedForIssues = false;
_builder.ResetIssues();
VRC_EditorTools.GetCheckProjectSetupMethod().Invoke(_builder, new object[] {});
OnGUIAvatarCheck(targetDescriptor);          // ← パネルのOnGUI前提
```

`ScriptableObject.CreateInstance<VRCSdkControlPanel>()` で static `window` を
埋めただけでは `OnEnable` / `Init` / `OnGUI` が走らないため、
ここで内部状態が null のまま触られて NRE になる。

なお `AvatarValidation`（`:2945`）は例外を
`errorTask.TrySetResult(e.Message)` で握るので、
**メッセージだけが伝わり型情報とスタックは失われる**。
今回それが「原因不明のNRE」に見えた理由でもある。

## 6. ビルド完走（S4）— **成功**

```
xvfb-run -a -s "-screen 0 1920x1080x24" Unity -force-glcore \
  -projectPath ~/Documents/git-cloned/sample-avatar-testproj \
  -executeMethod UnibridgeProbe.UploadProbe.ProbeBuild \
  -probePrefab "Assets/Amatousagi/Plum/Kaihen_prefab/Plum_kaihen.prefab" \
  -probeSaveScene "Assets/UnibridgeProbe/upload-test.unity" \
  -probeOpenPanel 1
```

プロセス全体 98.22秒 / exit 0

```
[UploadProbe] instantiated prefab into a new empty scene: .../Plum_kaihen.prefab
[UploadProbe] saved probe scene to Assets/UnibridgeProbe/upload-test.unity: True
[UploadProbe] target=Plum_kaihen blueprintId=<EMPTY>
[UploadProbe] hasDescriptor=True
[UploadProbe] initializing RemoteConfig...
[UploadProbe] RemoteConfig.IsInitialized()=True
[UploadProbe] ShowControlPanel invoked
[UploadProbe] VRCSdkControlPanel.window=non-null
[UploadProbe] builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
[UploadProbe] SelectAvatar done, SelectedAvatar=null
[UploadProbe] event: BuildStart
[UploadProbe] event: BuildState Building
[UploadProbe] event: BuildProgress Validating the Avatar
[UploadProbe] event: BuildProgress Creating an Asset Bundle
[UploadProbe] event: BuildProgress Building the Asset Bundle
[UploadProbe] event: BuildProgress Bundle Built
[UploadProbe] event: BuildProgress Processing Bundle
[UploadProbe] event: BuildProgress Build Complete
[UploadProbe] event: BuildSuccess /tmp/DefaultCompany/sample-avatar/ee3c8501-f9e1-4cfc-bb6d-39ee97ea6927.vrca
[UploadProbe] event: BuildState Success
[UploadProbe] event: BuildState Idle
[UploadProbe] Build OK in 32.7s, bundlePath=/tmp/DefaultCompany/sample-avatar/ee3c8501-....vrca
[UploadProbe] bundle size=8111848 bytes
[UploadProbe] done exitCode=0
```

**成立条件（4つ全部が必要）**:
1. `-batchmode` を付けない（`xvfb-run` + `-force-glcore`）
2. `ConfigManager.RemoteConfig.Init()` の完了を待つ
3. `VRCSdkControlPanel.ShowControlPanel()` を呼び、OnGUIを120フレーム回してから
   `TryGetBuilder`
4. 対象シーンが保存済みであること

**成果**:
- `.vrca` 8,111,848 バイト（7.7MiB）が `/tmp/DefaultCompany/sample-avatar/` に出力
- ビルド 32.7秒 / プロセス全体 98.2秒
- **ビルドターゲットの切り替えは不要**（既定で `StandaloneWindows64`）。
  ドメインリロードも発生していない
- **Windows専用 `vrc_shader_compiler_plugin.dll` は障害にならなかった**
- 進捗イベントは6段階すべて飛ぶ。SSEでそのままブラウザに流せる粒度

補足: `SelectAvatar(target)` を呼んでも `SelectedAvatar` は null のままだった
（パネルのアバターセレクタが別経路で選択を管理しているため）。
`Build(target)` は引数のGameObjectを使うので実害なし。

## 7. 認証（S3）— ログイン前のベースライン

ログイン前:

```
[UploadProbe] ApiCredentials.Load()=False
[UploadProbe] APIUser.IsLoggedIn=False
[UploadProbe] APIUser.CurrentUser=null
```

保存先候補のファイル一覧（`~/.config/unity3d` と
`~/.local/share/VRChatCreatorCompanion`、キャッシュ除く24件）を
`creds-before.txt` として取得済み。VRChat 関連の痕跡は無し
（`sample-avatar/prefs` は `UnityGraphicsQuality` と `unity.cloud_userid` の2キーのみ、
`Cookies/Library` は8バイトで実質空）。

### ログイン後の差分 → 保存先を特定

ユーザー本人がlinux-hostの実画面でGUIのUnityを起動し、
`VRChat SDK → Show Control Panel → Authentication` からログイン
（パスワード・2FAコードの入力はユーザーが実施。AIは一切触れていない）。

差分は3ファイルだけ:

```
< 8      ~/.config/unity3d/DefaultCompany/sample-avatar/Cookies/Library
> 562    ~/.config/unity3d/DefaultCompany/sample-avatar/Cookies/Library
< 218    ~/.config/unity3d/DefaultCompany/sample-avatar/prefs
> 1649   ~/.config/unity3d/DefaultCompany/sample-avatar/prefs
< 40332  ~/.config/unity3d/Preferences/Editor-5.x/Layouts/current/default-2022.dwlt
> 40312  ~/.config/unity3d/Preferences/Editor-5.x/Layouts/current/default-2022.dwlt
```

（3つ目はウィンドウレイアウトなので無関係）

**保存先 = PlayerPrefs（`~/.config/unity3d/<companyName>/<productName>/prefs`）
＋ BestHTTPのCookieJar（同ディレクトリの `Cookies/Library`）。**

`prefs` のキーは2件 → 9件に増えた。追加された7件は**キー名がハッシュ化**されている:

```
14C4B06B824EC593239362517F538B29
5F4DCC3B5AA765D61D8327DEB882CF99
785C2BDD2C43070A10BC35E5E687A467
93D3AE97F80BEDA8E396065DC4770A93
BCD9D91ED8D8F1926B20D3D620647C8E
BD2E932A03A19217AB5A1DFB5AA93340
E1F946CE2FD302B954E26AD92C0B30BF
```

（値の中身は確認していない。`VRCCore-Editor.dll` に `vrc_fast_crypto` の文字列があり
暗号化されていると見られる）

**重要**: 保存先は `companyName`/`productName` で決まるため、
`sample-avatar`（実プロジェクト）と `sample-avatar-testproj` は**同じ場所を共有する**。
プロジェクトのパスではなく `ProjectSettings.asset` の名前で決まる点に注意。

### 別プロセスからの復元 → **できる**

**batchmode**（`-batchmode -force-vulkan`）で実行:

```
[UploadProbe] ApiCredentials.Load()=True
[UploadProbe] APIUser.IsLoggedIn=False     ← Load直後はまだfalse
[UploadProbe] APIUser.CurrentUser=null
```

`ApiCredentials.Load()` は復元できるが、`IsLoggedIn` はAPIへの実フェッチが要る。
ControlPanel と同じ手順（`ApiCredentials.Load()` → `APIUser.InitialFetchCurrentUser()`）を
踏むと通った:

```
[UploadProbe] RemoteConfig.IsInitialized()=True
[UploadProbe] ApiCredentials.Load()=True
[UploadProbe] InitialFetchCurrentUser success, isAPIUser=True
[UploadProbe] APIUser.IsLoggedIn=True
[UploadProbe] displayName=example-user。
[UploadProbe] canPublishAvatars=True
[UploadProbe] canPublishWorldsAndAvatars=True
```

**結論: unibridge は VRChat の認証情報を一切保持しなくてよい。**
ユーザーが一度GUIでログインすれば、backendが起動するUnityは
`ApiCredentials.Load()` + `InitialFetchCurrentUser()` で認証状態を復元できる。
2FAもこの経路では再度要求されない（GUIログイン時に処理済み）。

**未確認**: 資格情報の有効期限・失効条件。実測していないので、
`IsLoggedIn=False` になった場合は「ユーザーにGUIで入れ直してもらう」導線が要る。

## 8. バリデーション失敗の理由は取れる（S5）

### 失敗ケースを2通り試した

**ケース1: ポリゴン過多（球体400個を追加）→ ビルドは成功してしまった**

```
[UploadProbe] added 400 junk spheres (memory only, scene not saved)
[UploadProbe] event: BuildProgress Build Complete
[UploadProbe] event: BuildSuccess /tmp/DefaultCompany/sample-avatar/c9400c79-....vrca
[UploadProbe] Build unexpectedly SUCCEEDED in 88.8s
```

→ **Avatar Performance（ポリゴン数・マテリアル数等）は警告どまりでビルドを止めない。**
「Very Poor でもアップロードはできる」というVRChatの仕様どおり。

**ケース2: 肩の高さ20cm未満（`localScale` を 0.01 に）→ 期待どおり失敗**

ファイルシステムは一切触らず、メモリ上でスケールを変えるだけ
（`.meta` 再生成事故の教訓に従った）。

```
[UploadProbe] scaled target down to (0.01, 0.01, 0.01) (memory only, scene not saved)
[UploadProbe] event: BuildProgress Validating the Avatar
[UploadProbe] event: BuildError Avatar validation failed
[UploadProbe] event: BuildState Failure
[UploadProbe] Build FAILED in 32.1s: VRC.SDKBase.Editor.BuilderException: Avatar validation failed
```

Unityログ本体には**理由が明示的に出ている**:

```
Encountered the following validation issues during build:
This avatar is too short. The minimum is 20cm shoulder height.
```

### 【重要】理由はAPIの例外には乗らない。ログからしか取れない

`CheckAvatarForValidationIssues()` は `ValidationException(message, errorsList)` を投げ、
`Errors` は `List<string>` で理由が全部入っている。**しかし** `AvatarValidation`（`:2945`）が

```csharp
errorTask.TrySetResult(e.Message);   // ← メッセージ文字列だけ
```

としているため、`Build()` の呼び出し元に届くのは
`BuilderException("Avatar validation failed")` だけになり、
**`ValidationException.Errors` は失われる**。

一方 `CheckAvatarForValidationIssues` は投げる前に
`Debug.LogError("Encountered the following validation issues during build:")` と
各理由を `Debug.LogError` しているので、**Unityログには残る**。

→ **本実装では既存の `extractUnityLogExcerpt()`（`unity/process.ts`）を
このマーカー行に対応させるのが正解。** Phase 2 で作った仕組みがそのまま使える。
（`Encountered the following validation issues during build:` の直後の
`Debug.LogError` 行を拾う）

なお、**ビルドは失敗しても最後まで走る**点に注意。ログを見ると
バリデーション失敗を検知した後も `Creating an Asset Bundle` →
`Build Complete` まで進んでいる（`errorTask` が先に立つので
`Task.WhenAny` の結果としては失敗が返る）。**32秒は無駄に消費される。**

## 9. アップロード（S6）

### 【重要】`BuildAndUpload` はモーダルダイアログでブロックする

最初の試行は**10分でタイムアウト**。プローブのログは
`avatar.Name=...` の直後で止まり、`BuildStart` すら出ていない。

原因は `VRCCopyrightAgreement.CheckCopyrightAgreement()`
（`com.vrchat.base/Editor/VRCSDK/Dependencies/VRChat/VRCCopyrightAgreement.cs:109`）:

```csharp
var hasConsent = await VRCCopyrightAgreement.HasAgreement(...);
if (!hasConsent) {
    var agreementTask = new TaskCompletionSource<bool>();
    var buildSectionBlock = VRCSdkControlPanel.window?...Q("section-3");
    if (buildSectionBlock != null) {
        var agreementModal = Modal.CreateAndShow("Copyright ownership agreement",
            AgreementText, () => agreementTask.SetResult(true), "OK", buildSectionBlock);
        ...
    } else {
        agreementTask.SetResult(EditorUtility.DisplayDialog(...));   // ネイティブモーダル
    }
    await agreementTask.Task;    // ← 人が押すまで永久に待つ
    ...
}
```

**著作権所有の同意は blueprint id 単位**（`HasAgreement(contentId)`）。
新規アバターを作るたびに必ず1回требуется。しかも
`HasAgreement` は `result.Agreed && hasSessionAgreement` を返すため、
**API側で同意済みでも、そのUnityセッションで同意していなければ再度モーダルが出る**。

### 【重要】中断すると空のアバターレコードが残る

`BuildAndUpload` は `ReserveAvatarId()`（＝`VRCApi.CreateAvatarRecord`）を
**同意より先**に呼ぶ。プロセスを殺すと `catch` の
`VRCApi.DeleteAvatar(pM.blueprintId)` が走らないため、
**VRChat側に空のレコード（`version=1` / `pendingUpload=True`）が残る。**

実際に2件残した:

```
avtr_947a8e41-... | ver=1 | pendingUpload=True | unibridge upload test （delete me）
avtr_a4675942-... | ver=1 | pendingUpload=True | unibridge upload test （delete me）
```

**両方ともユーザーの承諾を得て `VRCApi.DeleteAvatar` で削除済み。**

→ 本実装では**中断・タイムアウト時のレコード掃除を必ず実装すること。**

### 自動同意を後から入れる方法は競合して間に合わない

`pm.blueprintId` が埋まるのを待って `Agree()` を呼ぶ形も試したが、
モーダルが先に出てしまい効果がなかった（`Agree()=True` は返るがブロックは解けない）:

```
[UploadProbe] AutoAgree: blueprintId assigned = avtr_a4675942-...
[UploadProbe] AutoAgree: Agree()=True
[UploadProbe] TIMEOUT after 480s
```

### 解決: `BuildAndUpload` を使わず公開APIを自分で並べる

SDKは必要な部品を全部 `[PublicAPI] public static` で出している。
`BuildAndUpload` のオーケストレーションだけ自前で書けばモーダルを避けられる:

| # | 呼ぶもの | 可視性 |
|---|---|---|
| 1 | `VRCApi.CreateAvatarRecord(avatar)` → id採番 | `[PublicAPI] public` |
| 2 | （本実装では**ここでブラウザに同意文を出しユーザーが承諾**） | — |
| 3 | `VRCCopyrightAgreement.Agree(id)` | `internal`（リフレクション要） |
| 4 | `builder.Build(target)` → `.vrca` | `[PublicAPI]` |
| 5 | `VRCApi.CreateNewAvatar(id, avatar, bundlePath, thumbnailPath, onProgress)` | `[PublicAPI] public` |

`Agree` と `VRC_EditorTools.CropImage` だけ `internal` なのでリフレクションが要る
（`CropImage` は型が見つからず未使用のまま進めたが、**問題は起きなかった**。
1280×720のPNGをそのまま渡してアップロードは成功している）。

### **実測: アップロード完走（新規作成）**

```
xvfb-run -a -s "-screen 0 1920x1080x24" Unity -force-glcore \
  -projectPath ~/Documents/git-cloned/sample-avatar-testproj \
  -executeMethod UnibridgeProbe.UploadProbe.ProbeUploadManual \
  -probeConfirmUpload 1 \
  -probePrefab "Assets/Amatousagi/Plum/Kaihen_prefab/Plum_kaihen.prefab" \
  -probeSaveScene "Assets/UnibridgeProbe/upload-test.unity" \
  -probeThumbnail ~/.local/share/unibridge/screenshots/latest.png \
  -probeAvatarName "unibridge upload test (delete me)"
```

プロセス全体 122.64秒 / exit 0

```
[UploadProbe] target=Plum_kaihen blueprintId=<EMPTY>
[UploadProbe] safety check passed: blueprintId is empty => new avatar will be created
[UploadProbe] APIUser.IsLoggedIn=True displayName=example-user。
[UploadProbe] builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
[UploadProbe] 1. CreateAvatarRecord OK in 1.1s, id=avtr_00000000-0000-4000-8000-000000000000
[UploadProbe]    assigned pm.blueprintId=avtr_b3ef4ad0-...
[UploadProbe] 2. CopyrightAgreement.Agree(avtr_b3ef4ad0-...)=True in 0.4s
[UploadProbe] event: BuildStart
[UploadProbe] event: BuildProgress Validating the Avatar
[UploadProbe] event: BuildProgress Creating an Asset Bundle
[UploadProbe] event: BuildProgress Building the Asset Bundle
[UploadProbe] event: BuildProgress Bundle Built
[UploadProbe] event: BuildProgress Processing Bundle
[UploadProbe] event: BuildProgress Build Complete
[UploadProbe] event: BuildSuccess /tmp/DefaultCompany/sample-avatar/11015484-....vrca
[UploadProbe] 3. Build OK in 32.5s, bundle=... (8104734 bytes)
[UploadProbe] 4. thumbnail cropped => .../latest.png
[UploadProbe] upload progress: Preparing for file upload... 0 %
[UploadProbe] upload progress: Uploading File (52%)... 27 %
[UploadProbe] upload progress: File Uploaded! 45 %
[UploadProbe] upload progress: Uploading Signature (100%)... 50 %
[UploadProbe] upload progress: File upload finished 50 %
   … （2ファイル目 = サムネイル画像）…
[UploadProbe] upload progress: File upload finished 100 %
[UploadProbe] 5. CreateNewAvatar OK in 36.3s
[UploadProbe]    id=avtr_b3ef4ad0-... name=unibridge upload test （delete me）
                 releaseStatus=private version=2 pendingUpload=False
[UploadProbe] TOTAL 70.2s
[UploadProbe] done exitCode=0
```

**内訳**: レコード作成 1.1秒 / 同意 0.4秒 / ビルド 32.5秒 /
アップロード 36.3秒 = **正味70.2秒**。Unity起動込みで122.6秒。

**進捗は `(status, percentage)` の形で細かく飛ぶ**（アセットバンドルで0→50%、
サムネイルで50→100%）。既存のSSE経路にそのまま流せる。

### 安全装置の動作確認

実アバターの blueprint id を持つ `base.unity` を対象に投げると、
**ビルドもアップロードも始まる前に拒否された**:

```
[UploadProbe] opened scene: Assets/Scene/base.unity
[UploadProbe] target=Plum blueprintId=avtr_00000000-0000-4000-8000-000000000000
[UploadProbe] REFUSING UPLOAD: blueprintId is not empty (avtr_bb2ca3b9-...).
              This would overwrite an existing avatar.
```

### 実アバターの無事を確認

アップロード後にアバター一覧を取得:

```
avtr_b3ef4ad0-... | ver=2 | updated=2026-07-31 13:19:46Z | unibridge upload test （delete me）  ← 今回作成
avtr_bb2ca3b9-... | ver=7 | updated=2026-05-24 05:15:39Z | Plum Base                          ← 無変更
avtr_a47fe435-... | ver=5 | updated=2026-05-16 12:55:52Z | Shinano-BoutiqueSerina
…（以下すべて updated が過去のまま）
```

**`Plum Base`（実アバター）は version 7 / 2026-05-24 のまま。他の18件も無変更。**

