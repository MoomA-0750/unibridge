# findings — タスク1（Unity側 `UploadAvatar`）／タスク2（backend）／タスク3（同意UI）／タスク4（バリデーション失敗の可視化）

タスク2の分は「# findings — タスク2」以降、
タスク3の分は「# findings — タスク3」以降、
タスク4の分は「# findings — タスク4」以降にある。

---

# findings — タスク1（Unity側 `UploadAvatar`）

環境: linux-host（Fedora Linux 44）/ Unity 2022.3.22f1 /
`com.vrchat.base` 3.10.4 + `com.vrchat.avatars` 3.10.4 /
検証用プロジェクト `~/Documents/git-cloned/sample-avatar-testproj`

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

環境はタスク1と同じ（linux-host / Unity 2022.3.22f1 / `sample-avatar-testproj`）。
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
- アセットバンドルは `/tmp/DefaultCompany/sample-avatar/` に溜まり続ける（1回8.7MB）。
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

---

# findings — タスク3（著作権同意のUI導線）

環境はタスク1・2と同じ（linux-host / Unity 2022.3.22f1 / `sample-avatar-testproj`）。
frontendのみの実装で、**Unity側C#は1文字も変えていない**。
backendは1行だけ直した（下記§5。上書き時に公開範囲が勝手に変わるバグ）。

**ブラウザから同意を取って実アバターを1体作り、削除するところまで通した。**

## 実測（実ブラウザ、Claude in Chrome経由）

| | 内容 | 結果 |
|---|---|---|
| U1 | `Def.unity` で確認 → 新規作成ダイアログ | 同意文が全文出る。名前未入力なので押せない |
| U2 | `base.unity`（実アバター）で確認 | 「Plum Base」ver 7 → ver 8 / 2026-05-24 14:15:39 を表示。取りやめ |
| U3 | `base 1.unity` で新規アップロードを完走 | **成功**。ジョブ87.5秒 / 8.7MB / ver 2 |
| U4 | U3のアバターを削除 | 成功。2.3秒 |
| U5 | 下調べ中にUnityをkill | 「結果を返す前に終了」＋ログ抜粋＋再試行導線 |
| U6 | U5からの「下調べからやり直す」 | prepareが走り直して確認ダイアログが出る |

U3の内訳（ジョブ全体87.5秒。**タスク2のB5の142.9秒より速い**のは
GUIモードのUnity起動がキャッシュで温まっていたため）:

```
採番 0.9s → 同意 0.3s → ビルド 42.3s → アップロード 43.8s
```

## 実装で分かったこと・決めたこと

### 1. 同意ダイアログはパネルの中に置けない

dockviewのタブを切り替えると**パネルはアンマウントされる**
（`AutoPreviewProvider` が provider 階層に置かれているのと同じ理由）。
executeは約3分かかるので、パネル内に状態を置くと

- 同意を求めている最中に別タブを見ただけでダイアログが消える
- アップロードの進捗が失われる

→ 状態と実行は `app/context/UploadContext.tsx`（provider階層）、
ダイアログは `UploadDialogHost` が画面全体のモーダルとして出す。
パネルは「投入と表示」だけを持つ（自動プレビューと同じ分担）。

### 2. `agreed: true` を立てられる場所を1か所に絞った

決定事項「プログラムからの自動同意はしない」をコードの形で守るため:

- `agreed: true` を書くのは `UploadContext.agreeAndExecute` の1か所だけ
- `agreeAndExecute` は **`stage === "confirming"` のときしか動かない**
  （＝確認ダイアログが出ていて、ユーザーがそのボタンを押した場合だけ）
- ダイアログ側は同意チェックが入るまでボタンを `disabled` にする。
  上書きのときは**同意とは別のチェック**（対象の確認）も要求する

U1・U2で「チェックが揃うまで押せない」ことを実ブラウザで確認した。

### 3. 送る内容はprepareの時点で確定させる

確認ダイアログを開いたまま入力欄を触られると、**確認した内容と送る内容がずれる**。
アバター名などは `prepare()` の引数として受け取ってcontextに固定し、
ダイアログ表示中はパネルの入力欄をロックする。
executeに渡す `scenePath` / `targetId` も**prepareの結果JSONの値をそのまま使う**
（自動選択でも `targetId` は必ず埋まる仕様なので、確認したものと同じ対象になる）。

### 4. 新規作成の「名前が無い」はダイアログで止める

`missing_name` はUnityが返すが、それを待つと**3分待たされてから失敗する**。
mode=create かつ名前が空ならダイアログのボタンを無効にして理由を出す。
（U1で確認。この時点ではVRChat側に何も作られていない）

### 5. 【backend 1行修正】上書きで公開範囲が勝手にprivateへ変わる

`unity/upload.ts` の `writeUploadInfo` が `releaseStatus: info.releaseStatus ?? "private"`
としていた。Unity側は**空欄なら「新規はprivate / 上書きはリモートの現在値」**に
倒す作りなので、backendが `"private"` を埋めると
**公開中のアバターを上書きした瞬間に非公開へ変わる**。
`?? ""` にしてUnity側の判断に任せた（タスク2の作り直しではなく1行のバグ修正）。

UI側もこれに合わせ、上書きで未指定のときは
「変更しない（非公開 (private) のまま）」と**現在値つきで**出す。
なお今回の実装は公開範囲の入力欄を持たない（タスク5）ので、
**上書き時は常に「変更しない」**になる。

### 6. 同意文の参考訳は「文面が既知のときだけ」出す

同意文は法的な意味を持つので、訳を出すと訳の方を読んで同意されうる。
SDKが文面を変えたときに古い訳を見せるのが一番まずいので、
**原文が既知の文字列と完全一致したときだけ**参考訳を出し、
「同意の対象は上の原文です」と明記する実装にした。
一致しなければ原文だけが出る。

### 7. リモートの更新日時はローカル時刻とUTCを併記した

タスク1が `Kind` を明示して末尾Zを立ててくれているので、
`new Date(...).toLocaleString()` がそのまま正しい
（`2026-05-24T05:15:39.0000000Z` → `5/24/2026, 2:15:39 PM` ＝ JST）。
UTCも併記しているのは、上書き確認で日付を見誤らせないため。
7桁の小数秒はV8が問題なくパースする（確認済み）。

## 検証中に踏んだ環境の罠（実装の問題ではない）

- **バックグラウンドのタブはスクリーンショットに古い画面が写る。**
  Chromeが非表示タブの描画を止めるため、進捗バーもログも「止まっている」ように
  見えたが、`get_page_text`（DOM）では全部更新されていた。
  **SSEの進捗行は最初から届いていた**（`progress upload 45 File Uploaded!` まで）。
  ブラウザ自動化で「更新されていない」と判断する前にDOMを見ること
- `computer` の `zoom` を使ったらブラウザのウィンドウが 638x110 に縮んで戻らなくなった。
  タブを作り直して回避した

## 残したもの・気になっていること

- **上書きアップロードの実動作は今回も未確認。** 確認UI（U2）までは実アバターで
  確かめたが、押すと本物の `Plum Base` が ver 8 になるので取りやめている。
  検証するなら「テスト用アバターを1体作って残しておく」運用が要る
- **errorCodeの出し分けは20件中、実際に画面で出したのは「結果JSONが無い」経路だけ**
  （U5）。他は結果JSONの `errorCode` で分岐するだけの表示なので、
  文言とマッピングはコードレビューでしか確認していない。
  とくに `not_logged_in` の導線は**実際にログアウトして試してはいない**
  （試すとユーザーが2FAで入れ直す必要がある）
- 進捗バーは実測で「ビルド中は不定バー、送信中は0→100%」になることを
  DOM上で確認したが、**描画としては見ていない**（上記のタブ描画停止のため）
- アセットバンドルが `/tmp/DefaultCompany/sample-avatar/` にもう1件（8.7MB）増えた。
  掃除は入っていない（タスク2からの持ち越し）
- サムネイルは常に直近のプレビュー撮影の画像。差し替えUIはタスク5
- Quest（Android）はUIに出していない。`buildTargets` を送らないのでPC固定

## 後始末

- U3で作ったアバター `avtr_9bef3407-...` は **U4で削除済み**
- `Assets/Scene/base 1.unity` はU3で `blueprintId` が書き込まれたので、
  **セッション前の内容に戻した**（sha256一致を確認。`blueprintId` の記述0件）
- 実アバター `Plum Base` はU2の下調べで **ver 7 / 2026-05-24 のまま**であることを確認。
  上書きは実行していない
- Unityプロセス・ロックファイルの残骸なし

---

# findings — タスク3の追加検証（同日、ユーザーの許可を得て実施）

「未確認のまま残したこと」に挙げていた2件を潰した。

> やったほうが良ければ、全てのアバターはバックアップがあるので、
> どれを上書きしたかさえ分かれば全然上書きしていただいて構いません
> ログアウトしてテストした後教えていただければログインし直します

**どちらも実アバター `Plum Base` に触らず・再ログインもさせずに済んだ。**

## 1. `not_logged_in` を実際に踏ませた（U7）

SDKからログアウトする代わりに、**資格情報の保存先を退避した**:

```
~/.config/unity3d/DefaultCompany/sample-avatar/{prefs,Cookies}
```

（`companyName`/`productName` で決まるので `sample-avatar` と
`sample-avatar-testproj` はこの1か所を共有する。調査時点の記録どおり）

- 退避した状態で `prepare` → **`not_logged_in`**。専用の導線が出た
  （「ホストマシンでUnityを通常どおり（GUIで）起動し、VRChat SDK Control Panel …」）
- **戻したら再ログインなしで復帰した**（`loggedIn=True` / `example-user。` / `canPublishAvatars=True`）。
  資格情報はこのファイルが全てで、退避と復元で往復できる

**注意**: 資格情報が無い状態でUnityを走らせると、Unityが**新しい `prefs` と `Cookies` を
作る**。復元するときはそれらを消してから戻さないと、空の資格情報で上書きしてしまう
（今回はそうした。復元後のsha256が退避前と一致することを確認済み）。

→ ログアウトの検証は**ユーザーに2FAをやり直させずにできる**。今後も同じ手が使える。

## 2. 上書きアップロード（`UpdateAvatarBundle`）を実際に通した（U8〜U10）

**実アバターは使っていない。** 使い捨てのアバターを1体作り、それを上書きした。
経路は実アバターを上書きする場合とまったく同じ。

```
U8: 新規作成 → avtr_2136b766-... / ver 2 / 77.2秒
U9: 同じシーンから上書き        → ver 4 / 74.4秒（ビルド32.8s + 送信41.2s）
U10: 削除 → シーンを復元
```

上書き後に `prepare` で確認したリモートの状態:

| | |
|---|---|
| name | `unibridge 上書きテスト（削除予定）`（**変えていない**） |
| description | 同上（**保たれた**） |
| releaseStatus | `private`（**保たれた**） |
| version | 4 |

**名前・説明・公開範囲を空欄で送ると、リモートの現在値が保たれることを実測で確認した。**
タスク3で直したbackendの1行（`releaseStatus: info.releaseStatus ?? ""`）が
意図どおり働いている（埋めていたら public のアバターが private に落ちていた）。

### 【UIの誤りを1件発見・修正】上書きでバージョンは +1 ではなく **+2** 進む

確認ダイアログに「ver 2 → ver 3」と**予測**を出していたが、実際は **ver 4** になった。
Unity側の上書き経路が

```
（情報が変わっていれば）UpdateAvatarInfo
（サムネイルがあれば）  UpdateAvatarImage   ← バージョンが上がる
                        UpdateAvatarBundle  ← ここでも上がる
```

という順で、**サムネイルを送る限り必ず2回上がる**ため。
サムネイルは既定で常に送っている（プレビュー撮影の画像）ので、実質いつも +2。

→ 予測をやめて「**現在 ver N**（アップロードすると新しいバージョンになります）」に変更。
確認画面が嘘をつくのは「何が起きるかを見せてから同意させる」という
このタスクの目的そのものに反するため、数字を当てにいかない形にした。

あわせて、上書き時のサムネイルの文言を
「直近のプレビュー撮影の画像**に差し替わります**」に直した。
上書きでも必ず送るので**既存のサムネイルは置き換わる**が、
「使います」だと現状維持に読めてしまっていた。

## まだ残っていること

- `errorCode` 20件のうち画面で実際に出したのは `not_logged_in` と
  「結果JSONが無い」経路の2つ。残りは文言とマッピングのコードレビューのみ
- Quest（Android）は未実装・未検証
- アセットバンドルが `/tmp/DefaultCompany/sample-avatar/` にさらに2件（各8.3MB前後）増えた

## 後始末（追加分）

- U8で作ったアバター `avtr_2136b766-...` は **U10で削除済み**
- `Assets/Scene/base 1.unity` は再びsha256一致で復元（`blueprintId` の記述0件）
- 資格情報は退避前とsha256一致で復元。**ユーザーの再ログインは不要**
- 実アバター `Plum Base` は**このセッションで一度も上書きしていない**

---

# findings — タスク4（バリデーション失敗の可視化）

**理由がUIに出るところまで実測で通した。**
変更は backend 3ファイル（`unity/log.ts`・`unity/upload.ts`・`jobs/worker.ts`）と
frontend 3ファイル（`lib/types.ts`・`UploadErrorNotice.tsx`・`ui.module.css`）。
**Unity側C#は無変更**（結果JSONの仕様も変えていない）。

```
アップロードに失敗しました（build_failed）
Avatar validation failed
 ・This avatar is too short. The minimum is 20cm shoulder height.   ← 足したのはここ
アバターのビルドに失敗しました。VRChat SDKのバリデーションに引っかかっている場合は…
```

## 実測（linux-host実機・実ブラウザ、2026-08-01）

| | 内容 | 結果 |
|---|---|---|
| V1 | execute（1回目）でバリデーション失敗を再現 | `build_failed` / `Avatar validation failed`。66.8秒 |
| V2 | 実ログを見て抽出を修正 | 下記「同一視の判定が厳しすぎた」 |
| V3 | execute（2回目） | **ブラウザに理由が出た**。SSEログ・`failedReason` にも載った。66.9秒 |

失敗の作り方は**ファイルを一切動かしていない**。`base 1.unity` の PrefabInstance に
ルートTransformの `m_LocalScale` オーバーライド（0.01）を足しただけ。
Prefab退避で `.meta` が再生成されGUIDが変わった過去の事故を踏まないための措置で、
シーンは検証後にsha256一致で復元した。

`failedReason`（`GET /api/jobs/:id`）:

```
Win64: build_failed — Avatar validation failed: This avatar is too short. The minimum is 20cm shoulder height.
```

## 実装で分かったこと

### 1. 「マーカーの直後の行」は素直には取れない

調査の申し送りは「`Encountered the following validation issues during build:` の
**直後の行**を拾えばよい」だったが、**実ログはそうなっていなかった**。
Unityのログは Debug.Log 1件につきこの順で書かれる（GUIモード・batchmodeとも）:

```
Encountered the following validation issues during build:      ← マーカー
UnityEngine.StackTraceUtility:ExtractStackTrace () (at …)      ← 直後はスタックトレース
… （フレームが30行ほど続く）
(Filename: …/VRCSdkControlPanelAvatarBuilder.cs Line: 2964)

This avatar is too short. The minimum is 20cm shoulder height. ← 理由はここ
UnityEngine.StackTraceUtility:ExtractStackTrace () (at …)
```

そこでログを「1件のログ＝1エントリ（メッセージ＋スタックトレース＋`(Filename:`）」に
分解し、**マーカーと同じ呼び出し元から続けて出たエントリのメッセージ**を理由として拾う。
SDKが同じメソッド内の連続した `Debug.LogError` で出しているため
（`Debug.LogError(マーカー)` → `foreach(Errors) Debug.LogError(error)`）、
この条件なら**後続の無関係なログを巻き込まない**。実際 `[UnibridgeUpload] result …` の
直前で正しく止まっている。

### 2. 【1回目の実行で踏んだ】呼び出し元の同一視に行番号を含めてはいけない

最初の実装はフレームの文字列をそのまま比較していたため、**1回目の実機実行で
理由を1件も拾えなかった**。マーカーと理由は同じメソッドの**別の行**から出ている:

```
…/<<Build>g__AvatarValidation|1>d:MoveNext () (at …AvatarBuilder.cs:2964)   ← マーカー
…/<<Build>g__AvatarValidation|1>d:MoveNext () (at …AvatarBuilder.cs:2967)   ← 理由
```

末尾の `(at ファイル:行)` を外してから比較する形に直した。

**教訓**: 合成したログで先に通してしまい、それを根拠に進めたのが誤り。
合成した検体は自分の想定をそのまま写すので、想定が外れている箇所は
絶対に検出できない。**実ログを取ってから判定条件を決めるべきだった**
（Phase 2の「実機で確認したと書いてもその確認がどの範囲をカバーしていたかまで
残さないと後から誤った安心材料になる」と同じ穴）。

### 3. 拾った理由は「結果を読むとき」に足す

`readUploadResult()` が **`ok === false` のときだけ**ログから拾って
`logIssues` に足す。こうすると

- `GET /api/upload/result/:phase`（frontendが読む経路）
- `finishOutcome()`（ジョブのログとworkerの例外メッセージ）

の両方が同じ1か所を通るので、片方だけ理由が出ないという状態が作れない。
ログはフェーズごとに起動時に消されるので、前回の実行の理由を読むこともない。

`UploadResult` に `logIssues?: string[]` を足したが、これは
**Unity側が書かない欄**なので、型のコメントとtasks.mdの結果JSON仕様の両方に明記した。

### 4. `extractUnityLogExcerpt()` の既存の挙動は変えていない

- 理由が取れた場合は先頭に `--- VRChat SDKのバリデーションで見つかった問題 ---` を出す
- 理由が取れた場合は**末尾20行を出さない**（既存の「エラー行が取れたら末尾は出さない」
  と同じ理由。Unityの終了時統計で埋まる）
- 要約（`summary` → `Unity exited with code N: …`）は理由があればそちらを優先する。
  「Avatar validation failed」より「肩の高さが20cm未満」の方が原因そのもの
- マーカーが無いログでの出力は従来と1バイトも変わらない（成功時の実ログで確認）

### 5. バリデーション失敗でもビルドは最後まで走る（調査時の記録どおり）

```
progress build - Validating the Avatar
build error: Avatar validation failed      ← ここで失敗は確定している
progress build - Creating an Asset Bundle
…
progress build - Build Complete            ← それでも最後まで進む
```

`errorTask` が先に立つので結果としては失敗が返るが、**66秒は消費される**。
SDK側の作りなのでunibridgeでは短縮できない。

## 残したもの・気になっていること

- 拾えるのは**バリデーション失敗だけ**（マーカーは1件しか登録していない）。
  他に「例外に乗らない理由」が見つかったら `CONTEXT_MARKERS` に足す形で増やせる
- 理由が複数ある場合の表示は未実測（今回は1件しか出なかった）。
  20件で打ち切り、`<ul>` で並ぶだけなので破綻はしないはず
- `errorCode` 20件のうち画面で実際に出したのは `not_logged_in` /
  「結果JSONが無い」/ **`build_failed`** の3つになった

## 後始末

- 採番されたレコード（`avtr_15c47bb1-…` / `avtr_e64959d2-…`）は**2件ともUnityが削除済み**。
  結果JSONの `orphanRecordId` も空で、backendの掃除も走っていない
- `Assets/Scene/base 1.unity` はバックアップからsha256一致で復元
  （検証中にUnityがシーンを保存して1125行増えていたが、復元後は検証前の29行差分に戻った）
- 実アバターには触れていない
- アセットバンドルが `/tmp/DefaultCompany/sample-avatar/` にさらに2件増えた（各8MB前後）

---

# findings — タスク5（frontend アップロードパネル）

**frontendだけの変更。** Unity側C#・backendとも1文字も変えていない。
変更したのは `UploadPanel.tsx`（ほぼ全面）・`UploadContext.tsx`（3か所）・
`UploadAgreementDialog.tsx`（送る内容の表示を2行追加）・`UploadErrorNotice.tsx`（文言3件）・
`ui.module.css`。

足したもの:

- **対象GameObjectの選択**（`ambiguous_target` の候補＝`targetPath` /
  「シーンから探す」＝`targetId`）
- **説明・公開範囲・タグ**の入力
- **サムネイルの差し替え**（`info.thumbnailPath`。送る画像を実物で表示する）
- 上書き時に**リモートの現在値を出して明示操作で取り込む**導線
- 入力内容のlocalStorage保存（タブを切り替えるとパネルはアンマウントされるため）

## 設計判断: 上書きのとき入力欄の初期値をどうするか

**空欄のままにした。** 引き継ぎで名指しされていた設計判断で、選択肢は
「空欄（＝変更しない）」と「prepareが返した現在値を入れる」の2つ。

現在値を自動で入れると、**送る内容がprepare時点のスナップショットで固定される**。
prepareからexecuteまでは人の操作を挟むので数十秒〜数分空き、その間にVRChat側の
Webサイトで説明を直されていると、**触っていないつもりの欄が古い値で上書きされる**。
空欄なら Unity側が「上書きではリモートの現在値を引き継ぐ」に倒すので、
**触っていない欄は本当に触られない**。

そのかわり「現在の説明を少しだけ直したい」ができなくなるので、
パネルにリモートの現在値を**表示**して、「名前と説明を入力欄に取り込む」を
明示操作で置いた（`stage !== "confirming"` のときだけ出る＝ロック中は出ない）。
**公開範囲は取り込まない**（勝手に埋めない方針。変えたいときだけselectで選ばせる）。

このために `UploadContext.cancel()` が `prepared` を消すのをやめた。
`agreeAndExecute` は `stage === "confirming"` でしか動かないので、
残った `prepared` が勝手にアップロードに使われることはない。

## 実測（linux-host実機・実ブラウザ、2026-08-01）

| | 内容 | 結果 |
|---|---|---|
| W1 | アバター3体のシーンで下調べ | `ambiguous_target`。**候補3件が選択肢に出た** |
| W2 | 候補「Plum」（＝`targetPath`）を選んで下調べ | **成功**。`targetName=Plum` |
| W3 | 「シーンから探す」 | 3体を**階層パス付き**で検出（`Plum` / `Plum Copy` / `Group/Plum Nested`） |
| W4 | `Group/Plum Nested`（＝`targetId`）を選んで下調べ | **成功**。入れ子のアバターを正確に指せた |
| W5 | 候補「Plum Nested」（＝`targetPath`）を選んで下調べ | **`no_target`**（後述。仕様どおりで、UIの文言を直した） |
| W6 | タブを切り替えて戻る | 入力内容が保持される（localStorage） |
| W7 | 説明・タグ・指定サムネイル（4096×4096）で新規アップロード | **`upload_failed`**（後述。VRChat側が画像を受け取らない） |
| W8 | 同じ内容でサムネイルだけ512×512にして新規アップロード | 下記 |

検証用のシーン `Assets/Scene/upload-multi-test.unity` は
`base 1.unity` を読んでアバターを2体増やして**別名で保存**したもの
（使い捨てのEditorスクリプトを一時的に置いて生成し、スクリプトはすぐ消した）。
`base 1.unity` は触っていない（sha256一致で確認）。

## 実装で分かったこと・踏んだこと

### 1. 候補（`ambiguous_target`）は名前だけなので、入れ子のアバターは指せない

Unity側の `TryResolveTarget` は `-targetPath` を**シーンのルートからのパス**として
解決する（`parts[0]` がルートのGameObject名）。`ambiguous_target` が返す
`candidates` は `d.gameObject.name` の配列＝**名前だけ**なので、
ルート直下にないアバターは候補を選んでも `no_target` になる（W5で実測）。

そのため「シーンから探す」を足した。既存の `hierarchy-dump` を1回走らせて
`VRCAvatarDescriptor` を持つGameObjectを集め、**`id`（GlobalObjectId）** を
`-targetId` に渡す。階層パスも一緒に出せるので `Group/Plum Nested` のように
どれのことか分かる。常駐Unityが生きていれば1秒ほどで返る。

`no_target` の文言も直した（「シーンにアバターが無い」だけでなく
「指定した対象が解決できない」場合も来るため）。

### 2. 選択肢は「消えないように」持つ必要がある

候補は `failure.result.candidates` にぶら下がっている。やり直しで prepare が
走ると `failure` が消えるので、**選択中の候補が選択肢から消えて「自動」に見える**
（実際に踏んだ。送っている内容は正しかったが、画面が嘘をつく）。
一度選んだものを `picked` に取っておいて選択肢に混ぜる形にした。

### 3. 入力欄はパネルに置くと消える

dockviewのタブを切り替えるとパネルはアンマウントされる（タスク3で分かっていた
ことだが、入力欄が名前1つだった間は実害が小さかった）。
サムネイルを撮りにプレビューへ行って戻ると説明もタグも消えるので、
**localStorageに保存**した（キーは `unibridge.upload.form`。
自動プレビューのトグルと同じくプロジェクト跨ぎの単一キー）。

**保存と復元をどちらもeffectでやると、復元前の空のstateで上書き保存される**
（これも実際に踏んで、入力内容が消えた）。`update()`（＝ユーザー操作）を
通ったときだけ保存する形にして、復元の経路と交差しないようにした。

### 4. 【実測】サムネイルに大きすぎる画像を指定するとVRChatが受け取らない

4096×4096（3.0MB）のテクスチャを指定したら、**ビルドもアセットバンドルの送信も
成功したあと**、サムネイルの送信（progress 58→95）で `upload_failed` /
`Failed to upload file` になった（W7。ジョブ129.6秒）。
SDKの例外にはそれ以上の情報が無い。

- 採番したレコードはUnityの `finally` が削除済み（`step record-deleted`）。
  **VRChat側に空のアバターは残っていない**
- 512×512 に変えたら**同じ内容で成功した**（W8）。
  プレビュー撮影の1280×720も従来どおり通る

上限は公開されていないので、パネルでは `<img>` の `naturalWidth/Height` を読んで
**2048を超えたら注意を出す**だけにした（押す前に気づける。押してしまうと
3分待たされてから失敗する）。`upload_failed` の文言にもこの事例を書いた。

### 5. 【実測・重要】同じ画像を送り直すとVRChatが拒否する

W8で作ったアバターを、**同じサムネイル画像のまま**上書きしたら
`upload_failed` / **`This file was already uploaded`** で落ちた（W9）。
落ちたのは `progress upload 10 Checking existing records...`＝
`UpdateAvatarImage` の入口で、アセットバンドルは送る前。

Unity側は上書きのとき **情報 → サムネイル → バンドル** の順に送り、
**サムネイルは `thumbnailPath` が空でない限り必ず送る**。backendは
`thumbnailPath` が空だと直近のプレビュー撮影の画像で埋める（`defaultThumbnailPath()`）。
つまり**今の作りでは上書き時にサムネイルを送らない選択肢が無い**。

- タスク3のU9で上書きが通ったのは、**プレビュー撮影の画像が毎回変わる**ため
- 逆に**プロジェクト内の固定の画像を指定して2回上書きすると必ず失敗する**

当面はUIの文言で回避する（`upload_failed` に上の2件の実例を書いた）。
**「サムネイルを変更しない」を選べるようにするのが本筋**だが、
backendの `writeUploadInfo` が空欄を埋める挙動を変える必要があるので
今回はやらない（次のタスク候補）。

### 6. 【実測】失敗しても情報だけ反映されていることがある

W9の失敗後にprepareで読み直したら、**説明は書き換わっていた**
（`ver 2 → 3`、`UpdateAvatarInfo` が通った分だけバージョンも進む）。
サムネイルとアバター本体は元のまま。**部分適用が起きる**ので、
`upload_failed` の文言に「名前・説明・タグ・公開範囲だけは反映済みのことがある」と
書いた（握り潰さない方針）。

### 7. `releaseStatus` は最後まで空で通った

タスク3で直したbackendの1行（`?? ""`）が効いていることを、
実際に送られた `info.json` で毎回確認した:

```json
{ "name": "…", "description": "…", "tags": ["unibridge_test", "phase3"],
  "releaseStatus": "", "thumbnailPath": "…/Kemono_Ear.png" }
```

新規作成の結果は `private`（Unity側の既定）、上書きでは `private` のまま
（リモートの現在値を引き継いだ）。**パネルの既定「指定しない」から
勝手にprivateが入ることはない**。

## 実測（アップロード本番、linux-host実機・ユーザーの許可を得て実施）

| | 内容 | 結果 |
|---|---|---|
| W7 | 説明・タグ・**4096×4096のサムネイル**で新規作成 | **`upload_failed`**（画像を受け取ってもらえない）。129.6秒。レコードは自動削除 |
| W8 | 同じ内容で**サムネイルだけ512×512**にして新規作成 | **成功**。77.9秒（ビルド33.3秒 / 送信43.1秒）・8.7MB・ver 2 |
| W9 | prepareで読み直し | **名前・説明がVRChat側に入っている**ことを確認（＝入力欄の内容が届いている） |
| W10 | 「名前と説明を入力欄に取り込む」→ 説明を1文追記 → 上書き | **`upload_failed: This file was already uploaded`**（同じ画像の再送）。101.9秒 |
| W11 | もう一度prepareで読み直し | **説明だけ反映済み**（ver 3）。サムネイル・本体は元のまま |
| W12 | `deleteAvatarRecord` でテスト用アバターを削除 | 成功。2.8秒 |

**実アバター `Plum Base` には一切触れていない。**
W7〜W12はすべて使い捨てのアバター1体（`avtr_9a364da5-…`）に対する操作で、
最後に削除済み。

## 検証中に踏んだ環境の罠（実装の問題ではない）

- **バックグラウンドのタブはChromeに凍結されるので、SSEの受信ごと止まる。**
  ジョブは正常に完了しているのにパネルが「アップロード中…」のまま進まなくなった。
  同じジョブに**新しいEventSourceを張ると即座に `done` が返る**ので、
  backendではなくタブ側が止まっていたと分かる（`document.hidden === true`）。
  タスク3で「スクリーンショットに古い画面が写る」と記録した現象の延長で、
  **描画だけでなくイベント処理ごと止まる**。長時間のジョブを見張るときは
  タブに定期的に触ること
- `Page.captureScreenshot` が30秒でタイムアウトすることが引き続きある（再試行で通る）

## 残したもの・気になっていること

- **上書きで「サムネイルを変更しない」が選べない**（上の5）。
  backendが空欄を埋めるため。次のタスク候補
- タグがVRChat側にどう入ったかは**未確認**。結果JSONの `remote` にタグが無く、
  読み返す経路が今は無い（送っていることは `info.json` で確認済み）
- Quest（Android）は未実装・未検証のまま
- `errorCode` 20件のうち画面で実際に出したのは
  `not_logged_in` / `build_failed` / `ambiguous_target` / `no_target` /
  **`upload_failed`** /「結果JSONが無い」の6つになった

## 後始末

- テスト用アバター `avtr_9a364da5-…` は削除済み（W12）。
  W7で採番された `avtr_ee214cf1-…` はUnityの `finally` が削除済み
  （`step record-deleted`。結果JSONの `orphanRecordId` も空）
- 検証用シーン `Assets/Scene/upload-multi-test.unity`（と `.meta`）は削除
- 一時的に置いたEditorスクリプト（`TempMultiAvatarScene.cs`）も削除済み
- `Assets/Scene/base 1.unity` は**触っていない**（mtimeもサイズも検証前のまま）
- backendに置いた一時スクリプト `tmp-delete-avatar.ts` は削除済み
- ブラウザのlocalStorageに残った入力欄の下書きも消した
- アセットバンドルが `/tmp/DefaultCompany/sample-avatar/` にさらに3件増えた（各8.7MB前後）

---

# findings — タスク6（上書きで「サムネイルを変更しない」）

**タスク5のW10で実測した不具合の解消。** 変更したのは backend 3ファイル
（`unity/upload.ts` の `UploadInfo` と `writeUploadInfo`・`routes/upload.ts` のzod・
`jobs/types.ts` の型）と frontend 4ファイル（`lib/types.ts`・`UploadPanel.tsx`・
`UploadAgreementDialog.tsx`・`UploadErrorNotice.tsx` の文言）。
**Unity側C#は1文字も変えていない**（`thumbnailPath` が空なら画像を送らない作りが既にある）。

## 何が壊れていたか（再掲）

上書きは **情報 → サムネイル → バンドル** の順に送り、サムネイルは
`info.thumbnailPath` が空でない限り必ず送られる。backendの `writeUploadInfo` が
`info.thumbnailPath ?? defaultThumbnailPath()` で**空欄を直近のプレビュー画像で埋めていた**
ため、frontendからは「送らない」を表現できなかった。VRChatは同じ画像の再送を
`upload_failed` / `This file was already uploaded` で拒否し、しかも
`UpdateAvatarImage` で落ちるので**アバター本体が更新されない**（情報だけ反映される
部分適用になる）。

## 実装で決めたこと

### 1. 「指定が無い」と「送らない」は別物なので、専用のフラグにした

`thumbnailPath: ""` を「送らない」の意味に使うことはできない。空欄には
**「指定していないので既定値（プレビュー撮影の画像）で埋めてほしい」**という
既存の意味があり、新規作成はその既定値に頼っているため。
`keepThumbnail?: boolean` を足して、立っているときだけ `defaultThumbnailPath()` を
飛ばす形にした（`writeUploadInfo` の分岐1つ）。

frontend側も `thumbnailMode` に `"keep"` を足しただけで、
`thumbnailInput`（指定パス）は消さずに残す。「変更しない」と「画像ファイルを指定する」を
行き来しても入力が消えない。

### 2. 新規作成での事故はAPIでも弾いた

「変更しない」のまま新規作成に行くとUnity側が `missing_thumbnail` で止まるが、
**それが分かるのはGUIモードのUnityを起こしたあと＝3分後**。確認ダイアログで
`missingName` と同じ形で止めるのに加えて、`routes/upload.ts` のzodにも
`refine` を足した（`keepThumbnail` は `allowOverwrite` とセットでのみ通る）。

タスク2の「確認を経ていないリクエストはAPIでも弾く」の続き。
**上書きは必ず `allowOverwrite` を伴う**（無ければUnityが `overwrite_not_allowed` で
中止する）ので、この条件で正しい経路を塞ぐことはない。

### 3. 【実測】バージョンの進み方が「画像を送っていない」ことの証拠になる

タスク3のU9では上書き1回で **ver が+2進んだ**（`UpdateAvatarImage` と
`UpdateAvatarBundle` がそれぞれ上げるため。当時これをUIの誤りとして直した）。
今回の「変更しない」での上書きは **1回につき+1しか進まない**（ver 2 → 3 → 4）。
`UpdateAvatarImage` が呼ばれていないということで、
`info.json` の `"thumbnailPath": ""` と合わせて二重に確認できた。

### 4. `upload_failed` の文言を更新した

従来は「プレビューを撮り直すか別の画像にしてください」としか言えなかった
（backendが埋めてしまうので回避策が無かった）。今は
「画像を変えないまま上書きするなら『変更しない（上書きのみ）』を選べ」と言える。

## 実測（linux-host実機・実ブラウザ、2026-08-02）

| | 内容 | 結果 |
|---|---|---|
| K1 | `keepThumbnail` を `allowOverwrite` 無しでPOST | **400**。Unityを起動しない。既存の2つのrefineも無傷 |
| K2 | 名前入力済み・「変更しない」のまま**新規作成**で確認 | ダイアログが**先に止めた**。同意チェックを入れてもボタンは `disabled` のまま |
| K3 | サムネイルを固定画像（`heart.png` 512×512）にして新規作成 | **成功**。76.9秒・8.7MB・ver 2 |
| K4 | 「変更しない」で**1回目の上書き** | **成功**。63.2秒・ver 2 → 3。`info.json` は `"thumbnailPath": ""` |
| K5 | 同じまま**2回目の上書き** | **成功**。63.0秒・ver 3 → 4。**これが合格条件** |
| K6 | テスト用アバターを削除 | 成功。2.3秒 |

K5は**従来なら必ず `upload_failed: This file was already uploaded` で落ちていた経路**。
`releaseStatus` は3回とも空欄のまま送られたことを `info.json` で毎回確認した。

## 残したもの・気になっていること

- **「変更しない」は上書きでしか意味を持たないが、パネルの時点では
  新規/上書きが確定していない**（分かるのはprepareのあと）。選択肢は常に出しておいて、
  確認ダイアログとAPIで止める形にした。パネル側でグレーアウトするには
  prepare前に mode を知る必要があり、そのための追加のUnity起動は割に合わない
- リモートの現在のサムネイル画像（`remote.thumbnailImageUrl`）はパネルに出していない。
  「変更しない」を選んだときに現物を見せられると親切だが、VRChatのCDNへの
  外部リクエストになるので今回は文言だけにした
- タグがVRChat側にどう入ったかは**引き続き未確認**（結果JSONに `remote.tags` が無い）

## 後始末

- テスト用アバター `avtr_fec61376-…` は削除済み（K6）
- backendに置いた一時スクリプト `tmp-delete-avatar.ts` は削除済み
- ブラウザのlocalStorageに残った入力欄の下書きも消した
- **`Assets/Scene/base 1.unity` は「新規作成に使える状態」に戻したが、
  検証前とバイト単位で同一ではない。** K3の成功でUnityが書き込んだ
  `blueprintId`（4行）はYAMLから取り除いたので、blueprintIdは空＝新規作成に使える。
  ただしUnityは保存時にシーンを書き直しており、**VRChat SDKがビルド中に書いた
  `animationHashSet`（269エントリ）と、再計算された `m_IndirectSpecularColor`** が
  残っている。どちらもUnity/SDKが自分で書いたもので、手で消して復元する方が
  risky だと判断した（次のビルドで再生成される）。
  既存のblendshapeのオーバーライド7件は無傷
- アセットバンドルが `/tmp/DefaultCompany/sample-avatar/` にさらに3件増えた（各8.7MB前後）
