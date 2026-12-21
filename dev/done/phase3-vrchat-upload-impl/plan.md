# タスク1: Unity側 `UploadAvatar` — plan

調査で書いた実装plan（`dev/done/phase3-vrchat-upload/plan.md` Part 2「タスク1」）を、
実際に書ける粒度まで具体化したもの。**調査の結論と決定3点は動かさない。**

## 設計判断（このセッションで決めたこと）

### D1. `UnibridgeTools.cs` に足さず、新規ファイル `unity-editor/UnibridgeUpload.cs` を作る

`UnibridgeTools.cs` は**VRCSDKの型に一切依存しない**設計になっている
（ファイル内のコメント: 「VRCSDKの型に直接依存すると、SDK未導入プロジェクトでの
コンパイルが壊れるため」）。アップロードはSDKの型に正面から依存する必要があり
（`Task<string> Build`・ジェネリックな `TryGetBuilder<T>`・`EventHandler<(string, float)>` の
購読を全部リフレクションで書くのは非現実的）、同居させると
**SDKの無いプロジェクトで `Assembly-CSharp-Editor` ごとコンパイルが落ち、
unibridgeの機能が全部死ぬ。**

→ 別ファイルにして `#if VRC_SDK_VRCSDK3` で囲う。`#else` 側には
「VRChat SDKが入っていない」と言って終わるスタブを置く（`-executeMethod` の
メソッド解決が失敗して意味不明な落ち方をするのを避けるため）。
`VRC_SDK_VRCSDK3` はSDKが `ProjectSettings.asset` に入れる define
（testprojの Standalone / Android の両方で確認済み）。

クラス名 `UnibridgeUpload`、入口は `UnibridgeUpload.UploadAvatar` と
`UnibridgeUpload.DeleteAvatarRecord`。

### D2. レコードの採番を prepare ではなく **execute** でやる

調査planのフローは prepare（1回目のUnity起動）で `CreateAvatarRecord` して
idを採番し、確認画面を挟んでから execute（2回目）でビルド〜アップロードだった。
これだと**「確認画面を閉じただけ」で空レコードが残り**、TTL付きの掃除機構が要る
（調査で実際に2件残した罠そのもの）。

同意文（`VRCCopyrightAgreement.AgreementText`）は**定数でidに依存しない**。
ユーザーが同意するのは「自分がこの内容をアップロードする権利を持っていること」で、
id採番の前後で意味は変わらない。よって:

| phase | やること | 書き込み |
|---|---|---|
| `prepare` | 対象の解決・シーン保存済み検査・ログイン確認・`blueprintId` 判定・上書き先のリモート情報取得・同意文の取り出し | **ゼロ**（読み取りのみ） |
| `execute` | 採番 → `Agree(id)` → ビルド → アップロード → `blueprintId` をシーンに保存 | あり |

これで空レコードが残るのは「executeの最中にプロセスが死んだ場合」だけになり、
**TTL掃除の仕組みが不要になる**。その残骸のために `DeleteAvatarRecord` の入口を別に用意する
（backendがタイムアウトでkillした後に叩ける。batchmodeで動く軽い処理）。

### D3. prepare はGUIモードも要らない

prepare はビルダーもコントロールパネルも触らない（シーンを開いて `PipelineManager` を読み、
`ApiCredentials.Load()` → `InitialFetchCurrentUser()` → `VRCApi.GetAvatar` するだけ）。
調査でこの3つは**すべてbatchmodeで通っている**（findings §2・§7）。
GUIモード（Xvfb + `-force-glcore`）が必須なのは**ビルドを走らせる execute だけ**。

→ backendは prepare を既存の batchmode spawn 経路（`requiresFreshDomain: true`）に
そのまま載せられる。GUIモードの分岐は execute にだけ要る。

### D4. 1プロセス1プラットフォーム（決定3の構造をここで固定する）

- ターゲットは起動引数 `-buildTarget <X>` で指定。**プロセス内では切り替えない**
- `EditorUserBuildSettings.activeBuildTarget` が VRChat の受け付けるもの
  （`StandaloneWindows64` / `Android`）でなければ `unsupported_build_target` で中止。
  **Linux向けのバンドルを上げてしまわないための歯止め**（Linuxエディタなので現実的な事故）
- 結果JSONに `buildTarget` と `platform` を必ず入れ、backendがプラットフォームごとの
  ループを回せるようにする

### D5. 新規作成に成功したら `blueprintId` をシーンに保存する

保存しないと次回も新規作成になり、**アップロードのたびにアバターが増える。**
SDKのGUIも同じことをしている（`Undo.RecordObject(pM, "Assigning a new ID")` →
`pM.blueprintId = avatar.ID`、シーンはユーザーが保存）。

- 採番直後に `pM.blueprintId` へ入れる（ビルドがidを焼き込むので**ビルド前**である必要がある）
- **アップロードまで成功したら**シーンを保存する
- 失敗したら `DeleteAvatar(id)` → `pM.blueprintId = ""` に戻す。
  ビルド中にSDKがシーンを保存してしまっている可能性があるので、
  **戻した後にもう一度保存する**（idだけ書き込まれた状態を残さない）

### D6. 対象の指定はGlobalObjectId優先。Prefab直アップロードは今回入れない

- `-targetId`（GlobalObjectId、既存のHierarchyパネルが持っている形）を第一
- `-targetPath`（シーンルートからの相対パス）を代替
- 省略時はシーン内の `VRCAvatarDescriptor` が1つだけならそれを使い、
  0個なら `no_target`、複数なら `ambiguous_target`（候補を列挙して返す）

Prefabを直接アップロードする経路は**今回入れない**。一時シーンを `Assets/` 配下に
作って保存する必要があり（`EditorSceneManager.SaveScene` は Assets 配下しか受けない）、
ユーザーのプロジェクトに `.meta` 付きのゴミを残すため。
シーンに置いて保存する運用にする（実プロジェクトの `base.unity` がまさにその形）。

## 処理の順序（execute）

```
 0. 結果JSONの古い残骸を消す（backendが前回の結果を読んでしまわないように）
 1. タイムアウトを EditorApplication.update に仕掛ける（既定900秒）
 2. activeBuildTarget を検査（StandaloneWindows64 / Android 以外は中止）
 3. シーンを開く（-scenePath / 自動検出）
 4. 対象GameObjectを解決（-targetId → -targetPath → 自動）
 5. VRCAvatarDescriptor と PipelineManager の存在を確認
 6. 【罠3】シーンが保存済みか検査。path が空 or isDirty なら中止
      （未保存だとSDKがGTKの保存ダイアログを開いて無応答になる）
 7. RemoteConfig.Init() → IsInitialized() になるまで待つ
 8. ApiCredentials.Load() → APIUser.InitialFetchCurrentUser()
      失敗 → not_logged_in / canPublishAvatars が false → cannot_publish
 9. blueprintId を判定
      空でない → 上書き。-uploadAllowOverwrite と -uploadExpectedBlueprintId の一致を要求。
                 GetAvatar でリモートを引き、AuthorId が自分でなければ not_owner
      空       → 新規。-uploadInfoPath の name と thumbnail が必須
10. -uploadAgreed が無ければ not_agreed で中止（ここまでは何も書いていない）
11. 【罠4】ShowControlPanel() → OnGUIを120フレーム回す → TryGetBuilder
      （CreateInstance で window を埋めるだけだと、バンドルを作り終えてからNREになる）
12. 新規なら CreateAvatarRecord → pM.blueprintId に代入
13. VRCCopyrightAgreement.Agree(id)（internal。リフレクション）
14. builder.Build(target) → .vrca のパス
15. 新規: CreateNewAvatar(id, avatar, bundle, thumbnail, onProgress)
    上書き: 情報が変わっていれば UpdateAvatarInfo → サムネイルがあれば UpdateAvatarImage
            → UpdateAvatarBundle
16. 成功: シーンを保存（D5）→ 結果JSON → EditorApplication.Exit(0)
    失敗: 12で採番していたら DeleteAvatar(id) → blueprintId を戻して保存
          → 結果JSON（errorCode付き）→ EditorApplication.Exit(1)
```

`prepare` は 2〜9 だけを実行して結果JSONを書いて終わる。

## 進捗のログ形式

`Debug.Log` に流せば既存のSSE経路でブラウザまで届く。frontendがパースできるよう
**機械可読な行**を決める:

```
[UnibridgeUpload] progress build - Building the Asset Bundle
[UnibridgeUpload] progress upload 27 Uploading File (52%)...
[UnibridgeUpload] step record-created avtr_xxxx
[UnibridgeUpload] result <結果JSONのパス>
```

`progress <build|upload> <0-100|-> <status>` の3フィールド固定。

## 検証（linux-host実機）

1. `prepare` を batchmode で叩き、**新規（blueprintId空）** の判定と同意文が返ること
2. `prepare` を実アバターのシーン（`base.unity`）で叩き、
   **上書き判定＋リモートのアバター名・ver・最終更新**が返ること（読み取りだけなので安全）
3. `execute` を **`-uploadAgreed` 無し**で叩き、`not_agreed` で中止すること
   （＝この時点でレコードが採番されていないこと）
4. `execute` を上書き対象に **`-uploadAllowOverwrite` 無し**で叩き、中止すること
5. `execute` を新規で完走させ、アバターが作られ、`blueprintId` がシーンに保存されること
   → **確認したら作ったアバターは削除する**（`DeleteAvatarRecord` の検証も兼ねる）
6. 未保存シーンで `execute` を叩き、**ハングせずに** `scene_unsaved` で落ちること

5は実際にVRChatへ上げるので、**実行前にユーザーに確認を取る**。
