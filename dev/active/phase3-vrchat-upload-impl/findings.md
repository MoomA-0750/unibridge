# findings — タスク1（Unity側 `UploadAvatar`）

環境: gco（Fedora Linux 44）/ Unity 2022.3.22f1 /
`com.vrchat.base` 3.10.4 + `com.vrchat.avatars` 3.10.4 /
検証用プロジェクト `~/Documents/git-cloned/plum-avatar-testproj`

**調査（`dev/done/phase3-vrchat-upload/`）で分かっていた罠は8件とも実装で効いた。**
書き直しは発生せず、**実装は初回の実行で意図どおり動いた**（prepare・execute とも）。

## 実測

| | 内容 | 結果 |
|---|---|---|
| T1 | `prepare`（`base 1.unity`、blueprintId空） | `mode=create`。**33.0秒**・batchmode |
| T2 | `execute` を `-uploadAgreed` 無しで | `not_agreed` で中止。**レコードは採番されない** |
| T3 | `execute` を上書き対象に許可フラグ無しで | `overwrite_not_allowed`。「Plum Base」を返す |
| T4 | `prepare` を `-scenePath` 無し（無題シーン） | `scene_unsaved`。**ハングしない**（0.007秒） |
| T5 | `execute` を新規で完走（GUIモード） | **成功**。正味118.0秒 / プロセス全体197.7秒 |
| T6 | `DeleteAvatarRecord` でT5のアバターを削除 | 成功。2.2秒 |
| T7 | `prepare` で実アバターを再確認 | `Plum Base` ver 7 / 2026-05-24 のまま**無変更** |

T5の内訳（`.vrca` は8,731,744バイト）:

```
レコード作成 0.9s → 同意 0.5s → ビルド 69.5s → アップロード 46.9s = 正味 118.0s
```

調査時（正味70.2秒 / ビルド32.5秒）より**ビルドが2倍かかっている**。
対象が違うため（調査は `Plum_kaihen.prefab`、今回はシーン `base 1.unity` 上の
`Plum.prefab` インスタンス）。**見積もりは「Unity起動込みで3分前後」に改めるべき。**

## 実装で分かったこと

### 1. `prepare` は batchmode で足りる（調査planからの変更）

調査planはprepareもUnityを起動して `CreateAvatarRecord` する前提だったが、
prepareはビルダーもコントロールパネルも触らない（シーンを開いて `PipelineManager` を読み、
`ApiCredentials.Load()` → `InitialFetchCurrentUser()` → `VRCApi.GetAvatar` するだけ）。
**GUIモードが要るのはビルドを走らせる execute だけ**で、prepareは
既存の batchmode spawn 経路にそのまま載る（実測33秒）。

### 2. 採番を execute に移したことで、TTL付きの掃除機構が要らなくなった

調査planは prepare で採番していたが、それだと**確認画面を閉じただけで空レコードが残る**。
同意文（`VRCCopyrightAgreement.AgreementText`）は**定数でidに依存しない**ため、
id採番の前にユーザーの承諾を取っても意味は変わらない。
そこで「prepareは読み取りだけ・executeで採番→同意→ビルド→アップロード」に変えた。

- T2で確認: `-uploadAgreed` 無しの `execute` は**何も採番せずに**中止する
- 空レコードが残りうるのは「executeの最中にプロセスが死んだ場合」だけになった。
  その分は `DeleteAvatarRecord` の入口（T6で動作確認済み）でbackendが後始末する

### 3. `blueprintId` はシーンに保存しないといけない（見落としやすい）

SDKのGUIは `pM.blueprintId = avatar.ID` を代入するだけで、保存はユーザーがやる。
ヘッドレスで同じことをすると**保存されず、次のアップロードでまた新規作成になり、
アバターが増え続ける**。アップロードが成功した後に `EditorSceneManager.SaveScene` する。

T5後の `Assets/Scene/base 1.unity` に
`propertyPath: blueprintId / value: avtr_12803a73-...` が入ったことを確認した
（PrefabInstanceのオーバーライドとして書かれる）。

**保存するとシーンのYAMLが大きく書き換わる**（448行 → 1528行）。
Unityの行折り返しの都合で、既知の「Prefabを1プロパティ編集すると差分が巨大化する」
現象と同じもの。unibridge側では直せない。

### 4. リモートの更新日時が9時間ずれる

`VRCAvatar.UpdatedAt` は SDK のデシリアライザ（`VRCApi.DateTimeNoneHandler`）が
`DateTime.Parse(value)` しているだけで、**`Kind` が `Unspecified` になる**。
そのままJSONに出すとブラウザ側でローカル時刻と解釈され、JSTだと9時間ずれる。
`DateTime.SpecifyKind(..., Utc)` を付けてから `ToString("o")` で末尾Zを立てて渡す。

「いつ更新されたアバターを上書きしようとしているのか」の表示は
上書き確認UIの肝なので、ここは合わせておく必要がある。

（当初 `ToUniversalTime()` を書いていて、逆に9時間引かれた値が出た。
`Kind=Unspecified` に対する `ToUniversalTime()` は「ローカル時刻とみなして変換」する）

### 5. `UnibridgeTools.cs` には足せない

`UnibridgeTools.cs` は**VRCSDKの型に一切依存しない**設計で、SDKの無いプロジェクトでも
コンパイルが通ることが前提になっている（Phase 0からの方針）。
アップロードはSDKの型に正面から依存するため、同居させると**SDK未導入のプロジェクトで
`Assembly-CSharp-Editor` ごと落ち、unibridgeの機能が全部死ぬ。**

→ `UnibridgeUpload.cs` を別ファイルにして `#if VRC_SDK_VRCSDK3` で囲った。
`#else` 側には理由を出して exit 1 するスタブを置いてある
（`-executeMethod` のメソッド解決が失敗するより、backendにとって扱いやすい）。

`VRC_SDK_VRCSDK3` はSDKが `ProjectSettings.asset` に入れるdefineで、
testprojでは Standalone / Android / iPhone に入っている。

### 6. `Agree` と `ShowControlPanel` はどちらも `internal`

- `VRCCopyrightAgreement.Agree(string)` → `internal`（`InternalsVisibleTo` は
  `VRC.SDK3A.Editor` / `VRC.SDK3.Editor` だけ）
- `VRCSdkControlPanel.ShowControlPanel()` → `internal`

どちらもリフレクションで呼んでいる。`VRCApi` 側（`CreateAvatarRecord` /
`CreateNewAvatar` / `UpdateAvatarBundle` / `GetAvatar` / `DeleteAvatar`）は
`[PublicAPI] public` なのでそのまま呼べる。

`VRC_EditorTools.CropImage` は使っていない（調査どおり、1280×720のPNGが無加工で通った）。

### 7. 進捗の割り振り

`CreateNewAvatar` は**アセットバンドルで0→50%、サムネイルで50→100%**に割り振る
（`VRCApi.cs` が `percentage * 0.5f` / `0.5f + percentage * 0.5f` している）。
1ファイル内でも `Preparing 0% → Processing 5% → Checking 10% → Starting 15% →
（本体）15〜90% → Signature 95〜99% → 100%` と細かく飛ぶので、
プログレスバーの見た目としては十分な粒度。

## 残したもの・気になっていること

- **上書きアップロード（`UpdateAvatarBundle`）は実動作未確認。**
  安全装置（`overwrite_not_allowed` / `blueprint_mismatch` / `not_owner`）と
  リモート情報の取得までは確認済み。実アバターを使わずに検証するには、
  一度テスト用アバターを作って残しておく必要がある（タスク2以降で）
- **Quest（Androidターゲット）は未検証。** 構造（1プロセス1プラットフォーム）だけ守ってある
- **アセットバンドルが `/tmp/DefaultCompany/<productName>/*.vrca` に溜まる**（1回8MB前後）。
  掃除は入れていない
- バンドルサイズ上限の事前チェック（SDKの `CheckIfAssetBundleFileTooLarge`）は入れていない。
  超過はアップロードのエラーとして返る
- `scene.isDirty` の分岐は現状到達しない（必ずシーンを開き直すため）。保険として残してある
- prepareを常駐Unityに載せれば33秒が0.4秒になるが、常駐のディスパッチが同期で
  asyncメソッドを扱えないため見送った

## 後始末

- T5で作ったアバター `avtr_12803a73-...` は **T6で削除済み**
- `Assets/Scene/base 1.unity` はT5で `blueprintId` が書き込まれたので、
  **セッション前の内容に戻した**（アバターがもう存在しないため）
- 実アバター `Plum Base` はT7で **ver 7 / 2026-05-24 のまま**であることを確認
- `Assets/Editor/UnibridgeUpload.cs` はtestprojに配置したまま残してある
  （`UnibridgeTools.cs` と同じ扱い。タスク2でそのまま使う）
