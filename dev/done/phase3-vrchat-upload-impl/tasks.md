# Tasks

VRChatアバターアップロード連携の実装。**1セッション1タスク。**

## 1. Unity側 `UploadAvatar`（2026-08-01 完了）

- [x] `unity-editor/UnibridgeUpload.cs` を新規作成（`#if VRC_SDK_VRCSDK3` で囲う。理由はplan.md D1）
- [x] `-uploadPhase prepare` … 読み取りだけ。書き込みゼロ
- [x] `-uploadPhase execute` … 採番 → `Agree` → ビルド → アップロード
- [x] 1プロセス1プラットフォーム（`activeBuildTarget` を検査し、プロセス内で切り替えない）
- [x] 対象の解決（`-targetId` → `-targetPath` → 自動。複数あれば候補を返して中止）
- [x] 未保存シーンの検査（GTKの保存ダイアログでハングするのを防ぐ）
- [x] 資格情報の復元（`ApiCredentials.Load()` → `InitialFetchCurrentUser()`）
- [x] `ShowControlPanel()` → OnGUI 120フレーム → `TryGetBuilder`
- [x] 同意（`VRCCopyrightAgreement.Agree` をリフレクション。`-uploadAgreed` が無ければ中止）
- [x] 上書きの安全装置（`-uploadAllowOverwrite` + `-uploadExpectedBlueprintId` の一致を要求）
- [x] 失敗時に採番したレコードを消す（`finally`）
- [x] 成功時に `blueprintId` をシーンへ保存（保存しないと毎回新規作成になる）
- [x] 進捗を機械可読な形で `Debug.Log`（既存のSSE経路に乗る）
- [x] 結果JSON（backendとのインターフェース）
- [x] `DeleteAvatarRecord`（killされて残ったレコードの後始末用の入口）
- [x] linux-host実機で検証（下記）

### 検証結果（linux-host実機、2026-08-01）

| | 内容 | 結果 |
|---|---|---|
| T1 | `prepare`（`base 1.unity`、blueprintId空） | `mode=create`。33秒・batchmode |
| T2 | `execute` を `-uploadAgreed` 無しで | `not_agreed` で中止。**レコードは採番されない** |
| T3 | `execute` を上書き対象に許可フラグ無しで | `overwrite_not_allowed`。リモート名「Plum Base」を返す |
| T4 | `prepare` を `-scenePath` 無し（無題シーン） | `scene_unsaved`。**ハングしない** |
| T5 | `execute` を新規で完走（GUIモード） | **成功**。正味118秒 / プロセス全体197.7秒 |
| T6 | `DeleteAvatarRecord` でT5のアバターを削除 | 成功。2.2秒 |
| T7 | `prepare` で実アバターを再確認 | `Plum Base` ver 7 / 2026-05-24 のまま**無変更** |

## 2. backend — 起動経路とジョブ（2026-08-01 完了）

- [x] `unity/process.ts` の `UnityJobOptions` に `requiresGui?: boolean` を足す
      （`-batchmode` を外す / `-force-vulkan` ではなく `-force-glcore` /
      `xvfb-run -a -s "-screen 0 1920x1080x24"`）。**既存のプレビュー撮影は触っていない**
- [x] アップロードの前に `stopUnityDaemon()`（同じプロジェクトを別プロセスが開くため）
      … `runUnityJob` が `requiresFreshDomain`／`requiresGui` で行う
- [x] `POST /api/upload/prepare` … batchmodeで `-uploadPhase prepare`
- [x] `POST /api/upload/execute` … BullMQに載せてGUIモードで `-uploadPhase execute`
- [x] `GET /api/upload/result/:phase` … 結果JSONを返す
      （`/api/hierarchy`・`/api/inspector` と同じ「ジョブが書いたJSONをGETで読む」形）
- [x] 結果JSONの `orphanRecordId` が空でなければ `DeleteAvatarRecord` を投げる
- [x] タイムアウトでkillした場合も同様（Unity側の `finally` は走らないため）。
      結果JSONが無いので**進捗ログの `step record-created` から拾う**
- [x] Unityの強制終了（`lsof` でロックファイルからUnity本体のpidを引く）
- [x] プラットフォームのループはbackendが持つ。`buildTargets: ["Win64", "Android"]`
      （Androidの実装・検証は今回やらない。構造だけ）
- [x] linux-host実機で検証（下記）

### 追加した設定（`config.upload`）

| 環境変数 | 既定 | 用途 |
|---|---|---|
| `UPLOAD_PREPARE_TIMEOUT_MS` | 10分 | prepareのkillまで |
| `UPLOAD_EXECUTE_TIMEOUT_MS` | 30分 | executeのkillまで |
| `UPLOAD_DELETE_RECORD_TIMEOUT_MS` | 5分 | 残骸削除のkillまで |
| `UPLOAD_UNITY_TIMEOUT_MARGIN_MS` | 2分 | Unityの`-uploadTimeout`をkillより手前に置く幅 |

### 検証結果（linux-host実機、2026-08-01）

| | 内容 | 結果 |
|---|---|---|
| B1 | `POST /api/upload/prepare`（`base 1.unity`） | `mode=create`。28.2秒 |
| B2 | `POST /api/upload/prepare`（`base.unity`） | `mode=overwrite` / `Plum Base` ver7・2026-05-24（無変更） |
| B3 | `execute` を `agreed` 無し／`allowOverwrite`のみで | どちらも400（Unityを起動しない） |
| B4 | `execute` を上書き対象に許可フラグ無しで | `overwrite_not_allowed`でジョブ失敗。47.6秒・**GUIモード起動を確認** |
| B5 | `execute` を新規で完走 | **成功**。142.9秒（Unity正味76.7秒）。進捗ログがSSEに乗る |
| B6 | `deleteAvatarRecord` でB5のアバターを削除 | 成功。2.3秒 |
| B7 | タイムアウト90秒で `execute` をkill | **Unityを落とし、採番済みレコードを自動削除** |

## 3. 著作権同意のUI導線（2026-08-01 完了）

- [x] `lib/types.ts` に結果JSONの型（`UploadResult` 他）とリクエスト型を追加
- [x] `lib/api.ts` に `submitUploadPrepare` / `submitUploadExecute` / `fetchUploadResult`
- [x] `app/context/UploadContext.tsx` … prepare → 確認 → execute の状態機械。
      **`agreed: true` を立てるのは `agreeAndExecute` だけ**で、
      呼べるのは `stage === "confirming"`（＝ダイアログが出ている）ときに限る
- [x] providerはパネルの外（`ProjectWorkspace`）に置く。executeは約3分かかり、
      dockviewのタブを切り替えるとパネルはアンマウントされるため
- [x] `app/components/UploadAgreementDialog.tsx` … **同意文を全文表示**。
      チェックを入れるまでアップロードのボタンは押せない
- [x] 上書きのときはリモートのアバター名・ver・最終更新（ローカル時刻＋UTC）・
      公開範囲・Blueprint IDを出し、**同意とは別のチェック**で確認を取る
- [x] `execute` には prepare の結果の `scenePath` / `targetId` をそのまま渡す
      （確認したものと違うアバターを上げないため）。上書きなら
      `allowOverwrite` + `expectedBlueprintId` を自動で付ける
- [x] 送る内容（名前・説明・公開範囲・サムネイル）は **prepare の時点で確定**させ、
      ダイアログ表示中は入力欄をロックする
- [x] `app/components/UploadErrorNotice.tsx` … `errorCode` ごとの出し分け（20件）。
      `not_logged_in` は「ホストのUnityをGUIで開いてSDKでログインし直す」導線
- [x] 結果JSONが無い場合（Unityが結果を書く前に死んだ）の文言と再試行導線
- [x] 進捗表示（`progress <build|upload> <0-100|-> <status>` をパース。
      ビルドは百分率が無いので不定バー）
- [x] `app/components/UploadPanel.tsx` … **タスク5の器としての最小構成**
      （シーン選択・アバター名・確認ボタン・進捗・ログ・成功表示）
- [x] `DockviewShell` の `EDITOR_PANELS` に「アップロード」タブを追加
- [x] linux-host実機・実ブラウザで検証（下記）

### 検証結果（linux-host実機・実ブラウザ、2026-08-01）

| | 内容 | 結果 |
|---|---|---|
| U1 | `Def.unity` で確認 → 新規作成ダイアログ | 同意文が全文出る。**名前未入力なのでボタンは押せない**（同意チェックを入れても） |
| U2 | `base.unity`（実アバター）で確認 | 「Plum Base」ver 7 → ver 8 / 最終更新 2026-05-24 14:15:39（UTC付き）を表示。**チェック2つが揃うまで押せない**。取りやめて終了 |
| U3 | `base 1.unity` で新規アップロードを完走 | **成功**。ジョブ87.5秒（ビルド42.3秒 / 送信43.8秒）。8.7MB・ver 2 |
| U4 | U3のアバターを `DeleteAvatarRecord` で削除 | 成功。2.3秒 |
| U5 | 下調べ中にUnityをkill（結果JSONが無い経路） | 「Unityが結果を返す前に終了しました」＋Unityログ抜粋＋再試行ボタン |
| U6 | U5の「下調べからやり直す」 | prepareが走り直して確認ダイアログが出る |

### 追加検証（同日、ユーザーの許可を得て実施）

「未確認」として残していた2件を潰した。**実アバター `Plum Base` には触っていない**
（上書きは使い捨てのテスト用アバターを1体作ってそれを上書きした）。

| | 内容 | 結果 |
|---|---|---|
| U7 | 資格情報を退避して `not_logged_in` を実際に踏ませる | 専用の導線が出た。**戻したら再ログイン不要で復帰** |
| U8 | テスト用アバターを作る（新規） | 成功。ver 2 / 77.2秒 |
| U9 | U8を**上書き**（`UpdateAvatarBundle`。Phase 3で初） | **成功**。74.4秒。名前・説明・公開範囲はリモートの値が保たれた |
| U10 | U9のアバターを削除・シーンを復元 | 成功。2.2秒 |

**U9でダイアログの誤りを1件見つけて直した**: 「ver 2 → ver 3」と予測していたが
実際は **ver 4** になった。上書きでは `UpdateAvatarImage` と `UpdateAvatarBundle` が
それぞれバージョンを上げるため。予測をやめ「現在 ver N（アップロードすると
新しいバージョンになります）」に変更した。あわせて上書き時のサムネイルの文言を
「直近のプレビュー撮影の画像**に差し替わります**」に直した（実際に差し替わるため）。

## 4. バリデーション失敗の可視化（2026-08-01 完了）

- [x] `unity/log.ts` に `Encountered the following validation issues during build:` の
      **直後の行**を拾う機構（現在の行ごとの正規表現マッチだけでは足りない）
      → 「直後の行」は素直には取れなかった。Unityのログは Debug.Log 1件につき
      **メッセージ → スタックトレース → `(Filename: ...)`** の順に書かれるため、
      マーカーの直後の行はスタックトレースの1行目になる。ログを1件＝1エントリに
      分解し、**マーカーと同じメソッドから出たエントリ**のメッセージを拾う形にした
- [x] 拾った理由を結果に添える（`readUploadResult` が失敗時だけ `logIssues` を足す）
- [x] ジョブのログ（SSE）にも `[Upload] 理由: ...` として流す
- [x] ジョブの `failedReason` にも載せる（`build_failed — Avatar validation failed:
      This avatar is too short. ...`）
- [x] `UploadErrorNotice` が `logIssues` を箇条書きで出す

### 検証結果（linux-host実機・実ブラウザ、2026-08-01）

`base 1.unity` のアバターをシーン上でスケール0.01に落とし（**ファイルは動かさない**。
`.meta` 再生成の事故を避けるため、PrefabInstanceの `m_LocalScale` オーバーライドを
足しただけ）、肩の高さ20cm未満のエラー条件を作って実際にビルドを失敗させた。

| | 内容 | 結果 |
|---|---|---|
| V1 | execute（1回目） | `build_failed` を再現。**実ログの形が想定と違い理由を拾えなかった** |
| V2 | 実ログに対する抽出の修正 | マーカーと理由は同じメソッドの**別の行**（`:2964` / `:2967`）から出ていた |
| V3 | execute（2回目） | **ブラウザのエラー表示に理由が出た**。SSEログにも `[Upload] 理由: ...` |

- 両方とも採番したレコードはUnityの `finally` が削除済み（`step record-deleted`）。
  **VRChat側に残骸なし・実アバターには触れていない**
- ジョブ所要は各66.9秒（バリデーション失敗後もSDKはバンドルを作り終えるまで走る）
- シーンはsha256一致で復元済み

## 5. frontend — アップロードパネル（2026-08-01 完了）

**frontendだけの変更。** Unity側C#・backendとも無変更。

- [x] 対象GameObjectの選択（`UploadPanel`）
      - [x] `ambiguous_target` の `candidates`（**名前だけ**）を選択肢に出し、
            選ぶと prepare に `targetPath` を渡す
      - [x] 「シーンから探す」でHierarchyダンプを走らせ、
            `VRCAvatarDescriptor` を持つGameObjectを**階層パス付き**で並べる。
            選ぶと prepare に `targetId`（GlobalObjectId）を渡す。
            **入れ子のアバターは候補（名前）では指せない**のでこちらが要る
      - [x] 一度選んだ対象は一覧から消さない（候補は失敗にぶら下がっていて
            prepareし直すと消えるため。実行中に「自動」に見える問題を実際に踏んだ）
- [x] 説明（textarea）・公開範囲（select）・タグ（カンマ/空白区切り）の入力
      - [x] **公開範囲の既定は「指定しない」**。privateを既定にすると
            公開中のアバターを上書きした瞬間に非公開になる
- [x] サムネイルの差し替え（`info.thumbnailPath`）
      - [x] 既定は直近のプレビュー撮影の画像。**送る画像を実物で表示する**
      - [x] 「画像ファイルを指定する」はプロジェクト相対パス（`/`始まりは絶対パス）。
            frontendが `GET /api/scenes` の `projectPath` で絶対パスに直して渡す
      - [x] 撮影が1枚も無い場合は先に警告する（`missing_thumbnail` は
            新規作成で3分待たされた末に出るため）
- [x] 上書きのとき、prepareが返したリモートの現在値をパネルに出し、
      **「名前と説明を入力欄に取り込む」を明示操作**にする（下記の設計判断）
- [x] 入力内容をlocalStorageに保存する（dockviewのタブを切り替えると
      パネルはアンマウントされ、入力が消えるため）
- [x] `UploadAgreementDialog` の「送る内容」にタグとサムネイルの指定を追加
- [x] `UploadErrorNotice` の `ambiguous_target` の文言をパネルの導線に合わせた
- [x] linux-host実機・実ブラウザで検証（下記）

### 設計判断: 上書きのとき入力欄の初期値をどうするか

**空欄のままにした。** 空欄＝「変更しない」で、Unity側の
「上書きでは空欄はリモートの現在値を引き継ぐ」挙動をそのまま表に出す。

- prepareが返した現在値を**入力欄に自動で入れると**、送る内容がprepare時点の
  スナップショットで固定される。上書きの間にVRChat側で編集されていた場合、
  **触っていないつもりの欄が古い値で上書きされる**
- 現在値が見えないと編集できないので、パネルに現在値を**表示**し、
  「取り込む」ボタンで明示的に入力欄へ入れる形にした
- **公開範囲は取り込まない**（勝手に埋めない方針。変えるときだけ選ばせる）

### 検証結果（linux-host実機・実ブラウザ、2026-08-01）

対象の選択とパネルの挙動（VRChat側は何も変えていない）:

| | 内容 | 結果 |
|---|---|---|
| W1 | アバター3体のシーンで下調べ | `ambiguous_target`。候補3件が選択肢に出る |
| W2 | 候補「Plum」（＝`targetPath`）で下調べ | **成功** |
| W3 | 「シーンから探す」 | 3体を階層パス付きで検出（`Group/Plum Nested` を含む） |
| W4 | `Group/Plum Nested`（＝`targetId`）で下調べ | **成功**。入れ子でも正確に指せる |
| W5 | 候補「Plum Nested」（＝`targetPath`）で下調べ | **`no_target`**。候補は名前だけなので入れ子は解決できない（文言を修正） |
| W6 | タブを切り替えて戻る | 入力内容が保持される |

アップロード本番（**ユーザーの許可を得て実施**。使い捨てのアバター1体だけ）:

| | 内容 | 結果 |
|---|---|---|
| W7 | 説明・タグ・**4096×4096のサムネイル**で新規作成 | **`upload_failed`**。VRChatが画像を受け取らない。レコードは自動削除 |
| W8 | サムネイルだけ512×512にして新規作成 | **成功**。77.9秒・8.7MB・ver 2 |
| W9 | prepareで読み直し | 名前・説明がVRChat側に入っている＝**入力欄の内容が届いている** |
| W10 | 「取り込む」→説明を追記→上書き | **`upload_failed: This file was already uploaded`**（同じ画像の再送） |
| W11 | もう一度prepareで読み直し | **説明だけ反映済み**（ver 3）。部分適用が起きる |
| W12 | テスト用アバターを削除 | 成功。2.8秒 |

**実アバター `Plum Base` には触れていない。** 検証用に作った
`Assets/Scene/upload-multi-test.unity` と一時スクリプトは削除済み。

## 6. 上書きで「サムネイルを変更しない」を選べるようにする（2026-08-02 完了）

**タスク5の実測で見つかった不具合の解消。** ユーザーが次にやると決めた項目
（2026-08-02）。

### 何が起きているか

- 上書きは Unity側で **情報 → サムネイル → バンドル** の順に送る。
  サムネイルは `info.thumbnailPath` が空でない限り**必ず送られる**
- backendの `writeUploadInfo`（`unity/upload.ts`）が
  `info.thumbnailPath ?? defaultThumbnailPath()` で**空欄を直近のプレビュー画像で埋める**
  ため、frontendからは「送らない」を表現できない
- VRChatは**同じ画像の再送を拒否する**（`upload_failed` /
  `This file was already uploaded`）。しかも `UpdateAvatarImage` で落ちるので
  **アバター本体は更新されない**（情報だけ反映される部分適用になる）
- いま失敗していないのは「プレビュー撮影の画像が毎回変わるから」という偶然だけで、
  **プロジェクト内の固定画像を指定すると2回目の上書きで必ず失敗する**（W10で実測）

### やること

- [x] backend: `UploadInfo` に `keepThumbnail?: boolean` を足し、立っていたら
      `thumbnailPath` を**空のまま**渡す（`defaultThumbnailPath()` で埋めない）。
      `routes/upload.ts` のzodスキーマにも足す
- [x] frontend: サムネイルの選択肢に「変更しない（上書きのみ）」を足す
      （`thumbnailMode` に `"keep"` を追加）
- [x] **新規作成では選べない。** 選んだまま新規作成に行くと Unity側が
      `missing_thumbnail` で止まる（3分待たされる）ので、
      `UploadAgreementDialog` が `mode === "create"` のときに
      `missingName` と同じ形で先に止める
- [x] 確認ダイアログの「サムネイル」の行を「変更しません」に出し分ける
- [x] **APIでも弾く**（zodの`refine`。`keepThumbnail` は `allowOverwrite` とセットでのみ通る）。
      「確認を経ていないリクエストはAPIでも弾く」（タスク2の方針）に合わせた。
      上書きは必ず `allowOverwrite` を伴う（無いとUnityが `overwrite_not_allowed` で
      中止する）ので、正しい経路を塞ぐことはない
- [x] `UploadErrorNotice` の `upload_failed` の文言を更新（「画像を変えないなら
      変更しないを選べ」に。従来は「撮り直すか別の画像に」しか言えなかった）
- [x] linux-host実機で検証（下記）

**Unity側C#は変更不要**（`thumbnailPath` が空なら画像を送らない作りが既にある）。

### 検証結果（linux-host実機・実ブラウザ、2026-08-02）

**合格条件クリア。同じ状態のまま2回続けて上書きし、2回とも成功した。**
実アップロードはユーザーの許可を得て実施。使い捨てのアバター1体だけを使い、
**実アバター `Plum Base` には触れていない**。

| | 内容 | 結果 |
|---|---|---|
| K1 | `keepThumbnail` を `allowOverwrite` 無しで `POST /api/upload/execute` | **400**（Unityを起動しない）。既存の2つのrefineも無傷 |
| K2 | 名前を入れ「変更しない」のまま**新規作成**で下調べ→確認 | ダイアログが**先に止めた**。同意チェックを入れてもボタンは押せない。サムネイルの行は「変更しない（新規作成では選べません）」 |
| K3 | サムネイルを固定画像（`heart.png` 512×512）にして新規作成 | **成功**。76.9秒・8.7MB・ver 2。`info.json` の `thumbnailPath` はその画像 |
| K4 | 「変更しない」で**1回目の上書き** | **成功**。63.2秒・ver 2 → 3。`info.json` は `"thumbnailPath": ""` |
| K5 | 同じまま**2回目の上書き**（従来必ず失敗していた経路） | **成功**。63.0秒・ver 3 → 4 |
| K6 | `deleteAvatarRecord` でテスト用アバターを削除 | 成功。2.3秒 |

**バージョンが1回につき+1しか進まないことが、画像を本当に送っていない証拠になる**
（タスク3のU9では `UpdateAvatarImage` と `UpdateAvatarBundle` が別々に上げるため+2進んだ）。
`releaseStatus` は3回とも空欄のまま送られたことを `info.json` で確認済み。

---

---

# 【重要】Unity側 ⇄ backend のインターフェース（タスク1で確定）

タスク2はこれに合わせて書く。**変えるならタスク1のC#と同時に変えること。**

## 配置

`unity-editor/UnibridgeUpload.cs` を対象プロジェクトの `Assets/Editor/` に置く
（`UnibridgeTools.cs` と同じ扱い）。VRChat SDKが無いプロジェクトでは
`#if VRC_SDK_VRCSDK3` の外側のスタブが「SDKが無い」と言って exit 1 する。

## 起動（prepare）— **batchmodeでよい**

ビルダーもGUIも使わないので、既存の `runUnityJob({ requiresFreshDomain: true })` の
経路（`-batchmode -force-vulkan`）にそのまま載る。実測33秒。

```
Unity -batchmode -force-vulkan -projectPath <proj>
      -executeMethod UnibridgeUpload.UploadAvatar
      -uploadPhase prepare
      -scenePath "Assets/Scene/base.unity"        # 省略時は現在開いているシーン
      [-targetId <GlobalObjectId>]                # 省略時は -targetPath → 自動選択
      [-targetPath Root/Child]
      -uploadResultPath <出力JSON>                 # 省略時 $UNIBRIDGE_SCREENSHOT_DIR/upload-result.json
      [-uploadTimeout 300]                        # 秒。既定900
      -logFile <ログ>
```

## 起動（execute）— **GUIモード必須**

```
xvfb-run -a -s "-screen 0 1920x1080x24" \
Unity -force-glcore -projectPath <proj> -buildTarget Win64
      -executeMethod UnibridgeUpload.UploadAvatar
      -uploadPhase execute
      -scenePath "Assets/Scene/base.unity" [-targetId <GlobalObjectId>]
      -uploadInfoPath <アバター情報JSON>
      -uploadAgreed 1                             # ブラウザで同意済みの証。無ければ中止
      [-uploadAllowOverwrite 1 -uploadExpectedBlueprintId avtr_xxx]   # 上書き時は両方必須
      -uploadResultPath <出力JSON> [-uploadTimeout 900] -logFile <ログ>
```

- **`-quit` を付けないこと。** 完了時にUnityが自分で `EditorApplication.Exit` する
- **`-batchmode` を付けないこと。** SDKのバリデーションがOnGUI前提で、
  batchmodeだとアセットバンドルを作り終えてからNREになる
- **`-force-vulkan` にしないこと。** GUIモードではXvfbがDRI3非対応で起動しない
- `-buildTarget` はUnityの標準引数（`Win64` / `Android`）。
  **プロセス内では切り替えない**（切り替えるとドメインリロードでasync継続が消える）

## 起動（残骸の掃除）— batchmodeでよい

```
Unity -batchmode -force-vulkan -projectPath <proj>
      -executeMethod UnibridgeUpload.DeleteAvatarRecord
      -uploadAvatarId avtr_xxx [-uploadResultPath <出力JSON>] -logFile <ログ>
```

## `-uploadInfoPath` に渡すJSON

日本語や改行を含む説明文をコマンドライン引数に載せずに済むよう、
既存の `-editsPath` と同じくファイルで渡す。

```json
{
  "name": "アバター名",
  "description": "説明",
  "tags": [],
  "releaseStatus": "private",
  "thumbnailPath": "/home/.../unibridge/screenshots/latest.png"
}
```

- 新規作成では `name` と `thumbnailPath` が必須
- 上書きでは空欄はリモートの現在値を引き継ぐ。`thumbnailPath` を渡した場合だけ差し替わる
- **サムネイルは既存のプレビュー撮影のPNG（1280×720）がそのまま通る**（加工不要）

## 結果JSON

**成功・失敗にかかわらず必ず1つ書かれる**（起動時に古いファイルを消すので、
前回の結果を読むことはない）。**ファイルが無い＝結果を書く前にプロセスが死んだ**。
終了コードは成功 0 / 失敗 1。

```jsonc
{
  "phase": "prepare",              // "prepare" | "execute" | "delete-record"
  "ok": true,
  "errorCode": "",                 // 失敗時のみ。下の一覧
  "error": "",                     // 日本語のメッセージ。そのままUIに出せる

  "scenePath": "Assets/Scene/base.unity",
  "targetId": "GlobalObjectId_V1-2-...",   // 自動選択でも必ず埋まる。executeにそのまま渡せる
  "targetName": "Plum",
  "candidates": [],                // ambiguous_target のときだけ候補名が入る

  "buildTarget": "StandaloneWindows64",
  "platform": "standalonewindows",

  "loggedIn": true,
  "userDisplayName": "example-user。",
  "canPublishAvatars": true,

  "mode": "overwrite",             // "create" | "overwrite"
  "blueprintId": "avtr_bb2ca...",  // createのprepareでは空。executeでは採番したid
  "agreementText": "By clicking OK, I certify that ...",   // 全文をブラウザに出す
  "remote": {                      // mode=="overwrite" のときだけ意味を持つ
    "id": "avtr_bb2ca...", "name": "Plum Base", "description": "Plum Base",
    "releaseStatus": "private", "version": 7,
    "updatedAt": "2026-05-24T05:15:39.0000000Z",   // UTC。末尾Zを付けてある
    "thumbnailImageUrl": "https://...", "authorId": "usr_...", "authorName": "example-user。",
    "ownedByCurrentUser": true
  },

  "uploaded": false,               // execute成功時 true
  "avatarUrl": "", "version": 0, "bundleBytes": 0,
  "blueprintIdSaved": false,       // 新規作成でidをシーンに保存したか
  "orphanRecordId": "",            // 空でなければbackendが DeleteAvatarRecord で消すこと

  "recordMs": 0, "agreeMs": 0, "buildMs": 0, "uploadMs": 0, "totalMs": 3606
}
```

**`remote` はJsonUtilityの都合で常にオブジェクトとして出る**（nullにならない）。
`mode === "overwrite"` のときだけ読むこと。

### errorCode の一覧

| code | 意味 | UIの出し方 |
|---|---|---|
| `unsupported_build_target` | `activeBuildTarget` がVRChat向けでない | 不具合。起動引数を直す |
| `scene_not_found` | シーンを開けない | |
| `scene_unsaved` | 未保存。進めるとハングする | 「シーンを保存してください」 |
| `no_target` | アバターが見つからない | |
| `ambiguous_target` | 候補が複数 | `candidates` から選ばせる |
| `no_descriptor` / `no_pipeline_manager` | 対象がアバターではない | |
| `not_logged_in` | 資格情報を復元できない | **「UnityのGUIでログインし直してください」の導線** |
| `cannot_publish` | 公開権限が無いアカウント | |
| `remote_not_found` | blueprintIdのアバターが存在しない | |
| `not_owner` | 他人のアバター | 上書きさせない |
| `overwrite_not_allowed` | 上書きだが許可フラグが無い | 確認ダイアログを出して再送 |
| `blueprint_mismatch` | 確認画面のidと実物が食い違う | 確認をやり直す |
| `not_agreed` | 同意フラグが無い | 同意文を出して再送 |
| `missing_name` / `missing_thumbnail` | 新規作成の必須項目が無い | |
| `builder_unavailable` | SDKのビルダーを取れない | |
| `agreement_failed` | `Agree()` が失敗 | |
| `build_failed` | ビルド失敗（バリデーション含む） | **理由はUnityログから拾う（タスク4）** |
| `upload_failed` | アップロード失敗 | |
| `timeout` | Unity側の自前タイムアウト | `orphanRecordId` の掃除が要る |
| `internal_error` | 想定外 | |

## 進捗ログ（SSEでブラウザへ流す行）

```
[UnibridgeUpload] progress build - Building the Asset Bundle
[UnibridgeUpload] progress upload 45 File Uploaded!
[UnibridgeUpload] step record-created avtr_xxx
[UnibridgeUpload] step agreed avtr_xxx
[UnibridgeUpload] step built /tmp/.../xxx.vrca (8731744 bytes)
[UnibridgeUpload] step uploaded avtr_xxx version=2
[UnibridgeUpload] step record-deleted avtr_xxx
[UnibridgeUpload] result <結果JSONのパス>
[UnibridgeUpload] done exitCode=0
```

`progress <build|upload> <0-100|-> <status>` の3フィールド固定。
ビルドは百分率を持たないので `-`。アップロードは0〜100の整数
（アセットバンドルで0→50、サムネイルで50→100に割り振られる）。

## タスク2で気をつけること

- **prepareとexecuteでUnityを2回起こす**（prepare 33秒 + execute 198秒）。
  prepareを常駐Unityに載せられれば0.4秒になるが、常駐のディスパッチが同期で
  asyncメソッドを扱えないため、**今回は見送っている**
- `blueprintId` は**成功時にシーンへ保存される**。保存でシーンのYAMLが
  大きく書き換わる（Unityの行折り返し。既知の事象）ので、gitパネルの差分が膨らむ
- アセットバンドルは `/tmp/DefaultCompany/<productName>/*.vrca` に残る（8MB前後）。
  掃除はしていない。気になるなら後で消す仕組みを足す
- バンドルサイズの上限チェック（SDKの `CheckIfAssetBundleFileTooLarge`）は入れていない。
  上限超過はアップロードのエラーとして返る
