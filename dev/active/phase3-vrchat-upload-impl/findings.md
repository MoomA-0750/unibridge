# findings — タスク1（Unity側 `UploadAvatar`）／タスク2（backend）

タスク2の分は下half（「# findings — タスク2」以降）にある。

---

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

---

# findings — タスク2（backend — 起動経路とジョブ）

環境はタスク1と同じ（gco / Unity 2022.3.22f1 / `plum-avatar-testproj`）。
**Unity側C#は1文字も変えていない。** タスク1で確定したインターフェースにbackendを合わせた。

## 実測

| | 内容 | 結果 |
|---|---|---|
| B1 | `POST /api/upload/prepare`（`base 1.unity`） | `mode=create`。**28.2秒** |
| B2 | `POST /api/upload/prepare`（`base.unity`） | `mode=overwrite` / `Plum Base` ver7・2026-05-24 |
| B3 | `execute` を `agreed` 無し／`allowOverwrite` だけで | どちらも**400。Unityを起動しない** |
| B4 | `execute` を上書き対象に許可フラグ無しで | `overwrite_not_allowed`。**47.6秒**（GUIモード） |
| B5 | `execute` を新規で完走 | **成功**。142.9秒 / Unity正味76.7秒 |
| B6 | `deleteAvatarRecord` でB5のアバターを削除 | 成功。2.3秒 |
| B7 | タイムアウト90秒で `execute` をkill | **kill成功 → 採番済みレコードを自動削除** |

B5の内訳（`.vrca` は8,720,085バイト）:

```
Unity起動 約66秒 → 採番 0.9s → 同意 0.5s → ビルド 31.8s → アップロード 43.3s
```

**ビルドがタスク1の69.5秒から31.8秒に縮んだ**（同じシーン・同じ対象）。
タスク1で一度ビルドした後のライブラリが温まっているため。
起動が約66秒かかるのはGUIモード（Xvfb + `-force-glcore`）の分で、
prepareのbatchmode（約25秒）より明確に重い。

## 実装で分かったこと

### 1. Unityの進捗は標準出力に出ない。ログファイルを追いかけるしかない

`-logFile <path>` を付けたUnityは**標準出力に何も書かない**（実測で確認）。
既存の `runUnitySpawn` は stdout/stderr を拾っているだけなので、
`Debug.Log` の進捗行はジョブのログにもSSEにも一切乗らなかった。

→ `UnityJobOptions.streamUnityLog` を足し、ログファイルの末尾を300msごとに読んで
**`[Unibridge...]` で始まる行だけ**を `onLog` へ流す（`tailUnityLog`）。
Unityのログは数千行あるので全部は流せない。
日本語が read 境界で割れないよう `StringDecoder` を通している。

これで `progress upload 45 File Uploaded!` のような行が
`GET /api/jobs/:id/logs/stream` にそのまま出る（B5で確認）。

**罠**: 監視の開始時に前回のログファイルが残っていると、**前回の行を今回の進捗として
流してしまう**（B5で実際に、直前のB4の失敗ログがジョブのログの先頭に出た）。
Unityが `-logFile` を開き直すまでに数秒あるため。起動する側で先に消して直した。
採番の追跡（下記）も同じログを見ているので、これは実害のあるバグだった。

### 2. Unityの強制終了には `lsof` でpidを引く必要がある

`xvfb-run` 経由で起動したUnityは**自分で `setsid()` して独立したプロセスグループになる**
（daemon.ts に同じ記述があるが、使い捨ての起動でも同じだった）。実測:

```
node ─ xvfb-run(pid 298059, pgid 298048) ─┬─ Xvfb (同じpgid)
                                          └─ Unity(pid 298080, pgid 298080) ← 別グループ
```

`proc.kill()` も `kill(-pgid)` もUnity本体には届かない。
**`lsof -t <project>/Temp/UnityLockfile` がUnity本体のpidを返す**ので、これを使う。
`pgrep -f` / `pkill -f` は自分自身のコマンドラインにマッチする事故があるので使わない。

順序は daemon.ts と同じ: Unity本体へSIGTERM → 5秒待ってSIGKILL → `xvfb-run` 側も落とす
（逆にするとUnityが取り残される）。B7で**Xvfbも含めて残骸ゼロ**を確認した。

### 3. killされた場合、採番済みidは進捗ログからしか拾えない

結果JSONの `orphanRecordId` はUnityが結果を書けた場合にしか存在しない。
backendがkillすると結果JSONは**書かれない**（B7で確認）。

→ 進捗ログの `step record-created <id>` を実行中に拾っておき、
`step record-deleted` / `step uploaded` が来たら「後始末不要」に倒す。
**`step uploaded` を無視すると本物のアバターを消してしまう**ので、ここは必ず要る。

B7では kill 後に `avtr_eafba516-...` を自動で削除できた（`DeleteAvatarRecord` 2.1秒）。

### 4. killするとシーンに存在しないidが残る（backendでは直せない）

B7の後、`base 1.unity` に**削除済みの `blueprintId` が書き込まれたまま**になっていた。
採番と同時にUnityが `PipelineManager` へidを入れ、ビルドの途中でSDKがシーンを保存するため。
正常な失敗ならUnity側の `finally` がidを戻して保存し直すが、**killではそれが走らない**。

このままだと次の `prepare` が `remote_not_found` になる。
Unity側C#を触らずにbackendから直す手段が無いので、
**掃除の後にジョブのログで警告を出す**にとどめた（対処はユーザーがBlueprint IDを空にする）。

### 5. Unityの「正常な失敗」を例外にすると理由が読めなくなる

`not_agreed` や `overwrite_not_allowed` は exit 1 だが、理由は結果JSONにしか無い。
既存の `runUnitySpawn` は非0で必ず reject し、Unityログの抜粋を投げていた。

→ `tolerateNonZeroExit` を足し、終了コードを返すだけにした。
判断（ジョブを失敗させるか）は結果JSONを読んでからbackendがやる。

なお**結果JSONは起動する側でも先に消している**。Unity側も `Begin()` で消しているが、
それは `-executeMethod` に到達した後の話で、スクリプトのコンパイルエラーなどで
そこまで行かずに死ぬと前回の結果が残る。「ファイルが無い＝結果を書く前に死んだ」を
成立させるために両側で消す。

### 6. prepareもBullMQに載せた（tasks.mdの「結果JSONを返す」からの変更）

Unityは同一プロジェクトで2つ起動できない。prepareだけキューの外で起動すると、
自動プレビューの撮影ジョブと同時に走ってロックで失敗しうる。
`concurrency: 1` のキューに載せれば直列化はキューが保証する。

→ `POST /api/upload/{prepare,execute}` はジョブidを返し、結果は
`GET /api/upload/result/:phase` で読む。**`/api/hierarchy`・`/api/inspector` と同じ形**
（ジョブがJSONを書き、GETがそれを返す）。進捗は既存のSSEにそのまま乗る。

### 7. 複数プラットフォームのループ

`buildTargets: ["Win64", "Android"]` を受け、**1プラットフォーム＝1プロセス**で回す。
2周目以降は1周目の採番に対する上書きになるので、
`allowOverwrite` + `expectedBlueprintId` を**backendが自動で立てる**
（成功時にUnityがシーンへidを保存しているため）。ユーザーはそのアップロード自体を
承諾しているので、ここで確認を取り直すことはしない。
1周目が失敗したら残りは実行しない。

**Androidの実装・検証は今回やっていない。** 構造だけ用意してある。

### 8. 確認を経ていないリクエストはAPIでも弾く

Unity側で弾くのとは別に、zodで:

- `agreed: z.literal(true)` … `false` でも省略でも400
- `allowOverwrite` があるのに `expectedBlueprintId` が無ければ400（逆も）

B3で確認。**この場合Unityは起動しない**（33秒待たされない）。

## 残したもの・気になっていること

- **上書きアップロード（`UpdateAvatarBundle`）は今回も実動作未確認。**
  安全装置（B4）は確認したが、実際に上書きするには実アバターを使うことになる。
  検証用のアバターを1体作って残しておく運用が要る
- **Quest（Androidターゲット）は未実装・未検証**（`buildTargets` を通すだけ）
- **killされた場合にシーンへ残る `blueprintId`**（上記4）。警告を出すだけ
- アセットバンドルは `/tmp/DefaultCompany/plum-avatar/` に溜まり続ける（1回8.7MB）。
  掃除は入れていない。今回の検証で2件増えた
- `extractUnityLogExcerpt` の「原因らしき行」のパターンを
  `[UnibridgeTools]` から `[Unibridge*]` に広げた（結果JSONを書く前に死んだ場合の手がかり）。
  タスク4の「バリデーション失敗の直後の行を拾う」機構は**まだ入れていない**
- prepareは28.2秒かかる。常駐に載せられれば0.4秒だが、常駐のディスパッチが同期で
  asyncメソッドを扱えない（タスク1からの持ち越し）

## 後始末

- B5で作ったアバター `avtr_c479a54c-...` は **B6で削除済み**
- B7で採番された `avtr_eafba516-...` は **backendが自動で削除**（これが検証項目そのもの）
- `Assets/Scene/base 1.unity` は**セッション前の内容に戻した**（sha256一致を確認）。
  戻した後に `prepare` を再実行し、`mode=create` / `blueprintId` 空を確認している
- 実アバター `Plum Base` はB2で **ver 7 / 2026-05-24 のまま**であることを確認
