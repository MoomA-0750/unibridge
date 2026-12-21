# 検証項目と結果

実測ログは findings.md に残す。ここは項目と判定のみ。

| # | 項目 | 判定 | 一言 |
|---|---|---|---|
| S1 | blueprint id の意味論（実アバター上書きの回避） | **確定** | `PipelineManager.blueprintId` が空 = 新規作成。空でなければその id を上書き |
| S2 | `-batchmode` でSDKビルダーを取得できるか | **取得はできる／実用は不可** | `TryGetBuilder` は通るがビルドが完走しない（S4参照） |
| S3 | 認証（GUIログインの復元、2FA） | **できる** | unibridgeは認証情報を持たなくてよい |
| S4 | ビルド（アップロードなし）が完走するか | **できる。ただしGUIモード必須** | `.vrca` 8.1MB / 32.7秒 |
| S5 | バリデーション失敗の理由がUIまで届くか | **条件付きでできる** | 例外には乗らない。Unityログから拾う |
| S6 | テストアップロード（新規作成） | **できる** | 正味70.2秒で完走。`BuildAndUpload` は使えない |

## 総合判定: **条件付きでできる。実装に進んでよい。**

「できない」項目はゼロ。ただし当初の想定（常駐に生やす／batchmodeで回す）は
そのままでは成立せず、**専用のGUIモードUnityプロセスをspawnする**形になる。

## S1: blueprint id の意味論 — 確定（ソース読解 + 実測）

`VRCSdkControlPanelAvatarBuilder.ReserveAvatarId()`（`:3688`）が単一の分岐点:

```csharp
var firstTimeCreation = string.IsNullOrWhiteSpace(pM.blueprintId);
if (firstTimeCreation) {
    avatar = await VRCApi.CreateAvatarRecord(avatar, ...);   // 新規レコードを作る
    pM.blueprintId = avatar.ID;                              // 採番されたidを書き戻す
} else if (string.IsNullOrWhiteSpace(avatar.ID)) {
    avatar.ID = pM.blueprintId;                              // 既存idにフォールバック
}
```

**判定: `PipelineManager.blueprintId` が空なら必ず新規作成。空でなければその id の上書き。**
引数の `VRCAvatar.ID` ではなく **`PipelineManager` 側が決める**（`Upload()` の
`:3150` に `pM.blueprintId != avatar.ID` なら弾く整合性チェックもある）。

安全側の材料が3つある:
- `Upload()` の `:3115` で `remoteData.AuthorId != APIUser.CurrentUser?.id` なら
  `OwnershipException`。他人のアバターは弾かれる
- `:3139` 新規作成時はサムネイル必須。無ければ `UploadException`
- ビルドが失敗した場合、新規作成で採番した分は `VRCApi.DeleteAvatar` で巻き戻される（`:3680`）

**実測**（`DumpBlueprintIds`）:

| 対象 | blueprintId |
|---|---|
| `Assets/Scene/base.unity` の `Plum` | `avtr_00000000-0000-4000-8000-000000000000` ← **実アバター。触らない** |
| `Plum_kaihen.prefab` を空シーンに実体化 | `<EMPTY>` ← **これを使う** |

→ **段取り確定**: 検証は `Plum_kaihen.prefab` を新しい空シーンに実体化したものだけを対象にする。
`base.unity` は開かない。

## S2/S4: バッチモードの可否 — 【重要】`-batchmode` では完走しない

**`TryGetBuilder` 自体はbatchmodeでも通る。** ただしそのままではビルドが失敗する。
段階を追って3つの壁があった:

### 壁1: `window == null` でビルダーが取れない → 回避できる

`TryGetBuilder` は `VRCSdkControlPanel.window`（static）が null だと即失敗する。
だが `VRCSdkControlPanel` のコンストラクタが `window = this` を代入するため、
**`ScriptableObject.CreateInstance<VRCSdkControlPanel>()` を呼ぶだけで埋まる**。
batchmodeでの実測:

```
TryGetBuilder[no-window]           => False, builder=null
CreateInstance ok, VRCSdkControlPanel.window=non-null
TryGetBuilder[after-CreateInstance] => True, builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
```

`EditorWindow.GetWindow` もbatchmodeで例外なく通った（`window=non-null`）。

### 壁2: batchmodeでは `EditorStyles` が使えず、他社エディタ拡張が道連れで落ちる

batchmodeのビルドは**アセットバンドル生成まで到達せず** NDMF の
プリプロセス段階で中断した:

```
NullReferenceException
  at io.github.azukimochi.Utils..cctor ()
    in ./Packages/io.github.azukimochi.light-limit-changer/Editor/Utils.cs:13
Rethrow as TypeInitializationException
...
The VRCSDK build was aborted because the VRCSDKPreprocessAvatarCallback
'BuildFrameworkOptimizeHook' reported a failure.
```

`Utils.cs:13` は `new GUIStyle(EditorStyles.foldout)` を**静的フィールド初期化子**で
実行している。batchmodeでは `EditorStyles` が未初期化で NRE になり、
型初期化子が壊れた型は以後どのアクセスでも例外を投げるため、
Light Limit Changer の NDMF パスが全滅し、NDMF がビルドを中断する。

**これは VRChat SDK の制約ではなく、プロジェクトに入っている他社エディタ拡張の作りの問題。**
つまり **どのアセットが入っているかで詰み方が変わる**。unibridge は
ユーザーのプロジェクトを開く道具なので、**この手の拡張は普通に混ざる前提で設計するべき**。

回避を2通り試したがどちらも失敗:
- `EditorStyles.UpdateSkinCache()` を reflection で呼ぶ → `GUIUtility.s_SkinMode` が 0 のため no-op
- `s_SkinMode = 2` を立ててから呼ぶ → `ArgumentException: You can only call GUI functions from inside OnGUI`

→ **batchmodeで `EditorStyles` を正しく立てる方法は見つからなかった。**

### 壁3: バリデーションがOnGUI前提

`-batchmode` を外してGUIモード（Xvfb上）にすると壁2は消え、
アセットバンドル生成まで到達した（`Build Complete` イベントまで出た）。
しかし直後に失敗:

```
event: BuildProgress Build Complete
event: BuildError Object reference not set to an instance of an object
Build FAILED in 93.5s: VRC.SDKBase.Editor.BuilderException: Object reference not set to an instance of an object
```

原因は `CheckAvatarForValidationIssues()`（`:3888`）が
`_builder.ResetIssues()` → `OnGUIAvatarCheck(descriptor)` と、
**パネルのOnGUIが回っている前提の内部状態を触る**こと。
`CreateInstance` で `window` を埋めただけでは `OnEnable`/`Init`/`OnGUI` が走らず、
ここでNREになる。

→ **`ShowControlPanel()` を正規手順で呼び、OnGUIを何フレームか回してからビルドする**
ようにしたら通った（下記S4）。

### 壁4（副次）: 未保存シーンでGTKの保存ダイアログが開いてハングする

GUIモードの最初の試行は**10分でタイムアウト**した。スタックが
`EditorSceneManager::SaveSceneAsAnAssetWithSavePanel` → `RunGtkFileDialog` →
`gtk_dialog_run` で止まっていた。SDKのビルドが活動中シーンを保存しようとし、
シーンが untitled だったためファイル保存ダイアログが開いていた。

→ **ビルド前にシーンをファイルとして保存しておく必要がある。**
本実装では「ユーザーが開いているシーン」が対象なので通常は保存済みだが、
**未保存のまま投げるとブラウザ側からは無応答のまま固まる**ので、
シーンパスの有無を事前チェックする必要がある。

## S4: ビルド完走（GUIモード）— **できる**

条件:
- `-batchmode` を**付けない**（`xvfb-run` + `-force-glcore`）
- `ConfigManager.RemoteConfig.Init()` の完了を待つ
- `VRCSdkControlPanel.ShowControlPanel()` を呼び、OnGUIを120フレーム回す
- 対象シーンが保存済みであること

実測:

```
RemoteConfig.IsInitialized()=True
ShowControlPanel invoked
VRCSdkControlPanel.window=non-null
builder=VRC.SDK3A.Editor.VRCSdkControlPanelAvatarBuilder
event: BuildProgress Validating the Avatar
event: BuildProgress Creating an Asset Bundle
event: BuildProgress Building the Asset Bundle
event: BuildProgress Bundle Built
event: BuildProgress Processing Bundle
event: BuildProgress Build Complete
event: BuildSuccess /tmp/DefaultCompany/sample-avatar/ee3c8501-....vrca
event: BuildState Success
Build OK in 32.7s, bundlePath=/tmp/DefaultCompany/sample-avatar/ee3c8501-....vrca
bundle size=8111848 bytes
```

- **成果物**: `.vrca` 8,111,848 バイト（7.7MiB）
- **ビルド所要**: 32.7秒（Unity起動込みのプロセス全体は98.2秒）
- **ターゲット切り替えは不要だった**。`activeBuildTarget=StandaloneWindows64` が既定で、
  Linuxエディタから Windows 向けにそのまま焼けた。ドメインリロードも発生していない
- **Windows専用 `vrc_shader_compiler_plugin.dll` は障害にならなかった**
- **進捗イベントは期待どおり全部飛ぶ**。`OnSdkBuildProgress` の文字列
  （`Validating the Avatar` → `Creating an Asset Bundle` → … → `Build Complete`）は
  そのままSSEでブラウザに流せる粒度

補足: `SelectAvatar(target)` を呼んでも `SelectedAvatar` は null のままだったが、
`Build(target)` は引数の GameObject を使うのでビルドには影響しなかった。
