# 調査の順序（実施済み）と、次セッションの実装plan

---

# Part 1: 調査の順序（実施済み・記録）

原則: **倒れると後続が意味を失う不確実性から潰す。** 危険な操作（実アップロード）は
安全策が確定してから最後に行う。ユーザーの手を借りる操作（ログイン）は、
必要性が確定してから1回だけ依頼する。

検証用のC#は `unity-editor/UnibridgeTools.cs` を汚さず、
調査専用のスクリプトを testproj の `Assets/Editor/UnibridgeUploadProbe.cs` に置いた。

| | 内容 | 結果 |
|---|---|---|
| S1 | blueprint id の意味論を確定（手を動かす前） | 確定 |
| S2 | `-batchmode` でSDKビルダーを取得できるか | 取得可・実用不可 |
| S3 | 認証の実測（ユーザーにGUIログインを依頼） | 復元できる |
| S4 | ビルド（アップロードなし）を通す | 通った（GUIモード） |
| S5 | バリデーション失敗を意図的に起こす | 理由はログから取れる |
| S6 | テストアップロード | 完走 |
| S7 | まとめ・後始末 | 実施 |

実際の順序は S1 → S2 → S4（S2が倒れたのでGUIモードへ）→ S3 → S5 → S6 となった。
S4を先に通したのは、**ビルドが通らなければ認証を確かめる意味がない**ため。

---

# Part 2: 次セッションの実装plan

## 結論

**条件付きでできる。** ただし当初の想定（常駐Unityにエンドポイントを生やす）は
**成立しない**。以下の形になる。

| 当初の想定 | 実際 |
|---|---|
| 常駐Unityに投げる | ✗ 専用プロセスをspawnする |
| `-batchmode` で動かす | ✗ GUIモード（Xvfb + `-force-glcore`）が必要 |
| `IVRCSdkAvatarBuilderApi.BuildAndUpload` を呼ぶ | ✗ モーダルでブロックする。部品を自分で並べる |
| 認証情報をbackendに保存する | ✓ **不要**。ユーザーが一度GUIでログインすれば復元できる |
| 進捗をSSEで流す | ✓ そのまま使える |
| ジョブキュー（concurrency=1）に載せる | ✓ そのまま使える |

## タスク分割（1セッション1タスク）

### タスク1: Unity側 — アップロード実行メソッドを作る

`unity-editor/UnibridgeTools.cs` に `UploadAvatar` を追加する。
**常駐（`StartDaemon`）とは別の、`-executeMethod` で叩く独立した入口**にする。

**【決定3を受けた制約】このメソッドは「1プラットフォーム分」だけを処理する。**
ビルドターゲットは起動引数 `-buildTarget <X>` で指定し、**プロセス内では切り替えない**
（切り替えるとドメインリロードでasync継続が消える）。
`BuildAndUploadMultiPlatform` は使わない。複数プラットフォームのループはbackendが持つ。

処理は調査で通った順序をそのまま実装する:

```
1. シーン/Prefabを開く（引数で指定）
2. 【安全装置】PipelineManager.blueprintId を検査
     - 空       → 新規作成モード
     - 空でない → 「上書きになる」ことを呼び出し元に返し、
                  明示的な上書き許可フラグが無ければ中止
3. シーンが保存済みか検査（未保存ならGTKダイアログでハングする。必ず先に弾く）
4. ApiCredentials.Load() → APIUser.InitialFetchCurrentUser()
     - 失敗したら「VRChatにログインしてください」を返して中止
     - canPublishAvatars が false でも中止
5. ConfigManager.RemoteConfig.Init() の完了を待つ
6. VRCSdkControlPanel.ShowControlPanel() → OnGUIを120フレーム回す
     → TryGetBuilder<IVRCSdkAvatarBuilderApi>
7. 新規の場合: VRCApi.CreateAvatarRecord(avatar) で id を採番し
     PipelineManager.blueprintId に入れる
8. VRCCopyrightAgreement.Agree(id)  ※同意の取得はタスク3を参照
9. builder.Build(target) → .vrca のパス
10. 新規: VRCApi.CreateNewAvatar(id, avatar, bundle, thumbnail, onProgress)
    更新: VRCApi.UpdateAvatarBundle(id, avatar, bundle, onProgress)
          （+ 必要なら UpdateAvatarInfo / UpdateAvatarImage）
11. 【重要】7で採番だけして10に到達しなかった場合、
    finally で VRCApi.DeleteAvatar(id) して空レコードを残さない
```

進捗は `OnSdkBuildProgress` / `OnSdkUploadProgress` を `Debug.Log` に流す。
backendは既存のログ経路で拾える。

**注意点（調査で踏んだ罠）**:
- `-quit` を付けない。async の継続は `EditorApplication.update` で回るので、
  `-quit` があると完了前に落ちる。**完了時に自分で `EditorApplication.Exit(code)` する**
- タイムアウトを自前で持つ（`EditorApplication.update` でカウント）。
  何かがモーダルを出したら永久に止まるため
- `VRCCopyrightAgreement.Agree` と `VRC_EditorTools.CropImage` は `internal`。
  リフレクションで呼ぶ（`Type.GetType("VRC.SDKBase.VRCCopyrightAgreement, VRC.SDKBase.Editor")`）。
  なお CropImage は無くてもアップロードは成功した（1280×720のPNGをそのまま受け付けた）

### タスク2: backend — 起動経路とジョブ

`packages/backend/src/unity/process.ts` に**GUIモード起動**の分岐を足す。
現在の `runUnityJob` は `-batchmode -force-vulkan` 固定なので、
`UnityJobOptions` に `requiresGui?: boolean` を追加する:

```
requiresFreshDomain: true 相当（常駐は使わない）
かつ
  -batchmode を付けない
  -force-vulkan ではなく -force-glcore
  xvfb-run -a -s "-screen 0 1920x1080x24"
```

**`-force-vulkan` のままGUIモードにすると起動しない**（Xvfb が DRI3 非対応）。
既存のプレビュー撮影（batchmode）は `-force-vulkan` のままでよい。**そこは触らない。**

- **アップロード前に `stopUnityDaemon()` する。** 別プロセスが同じプロジェクトを
  開くのでロックが衝突する
- BullMQ（concurrency=1）にジョブとして載せる。所要はUnity起動込みで**約2分**
- 既存のSSEでログを流す。`upload progress: … NN %` の行を
  frontendがパースしてプログレスバーにできる

### タスク3: 著作権同意のUI導線 — 【設計判断が要る】

**`VRCCopyrightAgreement` の同意は blueprint id 単位で、新規アバターごとに必ず1回要る。**
SDKのGUIではモーダルで同意文を出して人が「OK」を押す。

調査ではユーザーの許可を得てプログラムから同意したが、
**本実装で無断に同意するのは筋が悪い**（著作権所有の申告であり、法的な意味を持つ）。

推奨する形:
1. アップロード開始時、backendが**まずレコード作成だけ**行って id を採番する
2. 同意文（`VRCCopyrightAgreement.AgreementText`）をブラウザに出す
3. ユーザーが承諾したら backend が `Agree(id)` を呼び、ビルド〜アップロードへ進む
4. 承諾しなければ `DeleteAvatar(id)` して中止

ただしこれは**Unityプロセスを2回起動する**か、**Unity側に待ち受けを作る**ことになる。
簡易案として「アップロード画面で先に同意チェックを入れさせ、
その状態でジョブを投げる」形もありうる。**着手前にユーザーに確認すること。**

なお `HasAgreement` は `API側の同意 && そのUnityセッションでの同意` を要求するので、
**プロセスを起動するたびに毎回 `Agree` を呼ぶ必要がある**（API側だけでは足りない）。

### タスク4: バリデーション失敗の可視化

`packages/backend/src/unity/log.ts` の `ERROR_PATTERNS` に、
バリデーション理由を拾うパターンを追加する:

```
Encountered the following validation issues during build:
This avatar is too short. The minimum is 20cm shoulder height.   ← これを拾いたい
```

マーカー行の**直後の行**を拾う必要があるため、
現在の「行ごとの正規表現マッチ」だけでは足りない。
`extractUnityLogExcerpt()` に「マーカー行から N 行を文脈として拾う」機構を足す。

理由が `ValidationException.Errors` としてAPIに乗らないのはSDK側の作り
（`AvatarValidation` が `e.Message` しか `errorTask` に入れない）なので、
**ログから拾うのが唯一の道**。

### タスク5: frontend — アップロードパネル

- 対象の選択（シーン上のアバター / Prefab）
- **blueprint id の表示**。「新規作成になる」のか「〈アバター名〉を上書きする」のかを
  押す前に必ず出す。上書きの場合は確認を挟む
- 名前・説明・公開範囲（private/public）の入力
- サムネイル: 既存のプレビュー撮影（`~/.local/share/unibridge/screenshots/latest.png`）を
  そのまま使える。**別途の画像生成は不要**
- 進捗バー（SSEの `upload progress: … NN %` から）
- 失敗時にバリデーション理由を表示

## 見積もり

| タスク | 規模 |
|---|---|
| 1. Unity側 `UploadAvatar` | 中（調査スクリプトがほぼそのまま骨格になる） |
| 2. backend 起動経路とジョブ | 小（`process.ts` の引数分岐 + ルート1本） |
| 3. 同意のUI導線 | 中（方針決定済み。prepare/execute の2段構え） |
| 4. バリデーション可視化 | 小 |
| 5. frontend パネル | 中 |

## 実装前に決めるべきこと → **3点ともユーザーが決定済み（2026-07-31）**

### 1. 著作権同意 → **ブラウザに同意文を出してユーザーに押させる**

> 技術的に突破が可能であったのなら、あとはフロントエンドの問題で、
> どうユーザーに同意をさせ、それに基づいていつ同意する旨を送信するかの問題だと認識しました。
> 無断は筋が悪いという話に同意で、提案通りブラウザに同意文を出す形が良いと思います。

**プログラムからの自動同意はしない。** 実装は下記「同意の入れ方」を参照。

### 2. 上書きアップロード → **許す。ただしアップロード前に確認を出す**

> これは普通にUnityエディタを使用して作業する時も同様に起こる問題で、
> アップロード前に「このアバターを上書きしようとしてるけど大丈夫？」みたいな確認が
> あると親切に思います。一切許さないと言うことになると、
> アバターの上書きは日常茶飯事なので困ります。

新規作成のみに絞る案は**却下**。`blueprintId` が空でない場合は
`VRCApi.GetAvatar(id)` で**リモートのアバター名・更新日時・バージョンを引いて表示**し、
「〈アバター名〉(ver N, 最終更新 …) を上書きします」と出して確認を取る。

調査用プローブが持っていた「blueprintIdが空でなければ問答無用で中止」という
安全装置は**調査用の措置**であり、本実装ではこの確認UIに置き換わる。
ただし**確認を経ていないリクエストは受け付けない**こと（APIレベルで
`allowOverwrite: true` + 対象idの明示を要求する）。

### 3. Quest対応 → **設計だけ今やる。実装・検証は後回し**

> 可能であればやりたいので、後回しにすることで重くなるのであれば早めに、
> 後回しでも重くなることがなければ後回しでいいです

**判定: 設計を今やれば後回しでも重くならない。ただし「今やらないと重くなる」点が1つある。**

プラットフォーム切り替えは**ドメインリロードを伴い、Unityプロセス内の
async継続が消える**。したがって:

- ✗ **1つのUnityプロセスで全プラットフォームを回す構造にすると、
  後からQuestを足す時に作り直しになる**（`BuildAndUploadMultiPlatform` がこの形）
- ✓ **プラットフォームのループをbackendが持ち、Unityは1プラットフォーム分を
  1プロセスで処理する**形にしておけば、Quest追加は**ループを1周増やすだけ**

→ **タスク1・2は最初から後者の形で作る。** 具体的には:
- Unity側 `UploadAvatar` は「1プラットフォーム分」だけを処理する。
  ターゲットは起動引数 `-buildTarget Android` で指定し、**プロセス内では切り替えない**
- backendが「id採番 → 同意 → PC分 → (将来) Quest分」の順序を持つ
- `BuildAndUploadMultiPlatform` は**使わない**

この作り分けの追加コストは今ならほぼゼロ。

**ただし実行時コストは設計では消せない**: ターゲットを切り替えると
そのプラットフォーム向けにアセットが全再インポートされる（テクスチャ再圧縮）。
実アバターだと初回は数分〜十数分かかりうる。**Quest対応は「PC版より明確に遅い機能」**
として扱う（進捗表示とタイムアウトの設定に効く）。実測は実装時に行う。

## 決定を受けた設計の補足

### 同意の入れ方（決定1・3を両立させる形）

`HasAgreement` は「API側の同意 **かつ** そのUnityセッションでの同意」を要求するため、
**Unityプロセスを起動するたびに `Agree(id)` を呼ぶ必要がある**。
プラットフォームごとにプロセスを分けるなら、各プロセスで呼ぶことになる。

これを「無断同意」にしないために、**ユーザーの承諾を1回取り、
その承諾に基づいてbackendが各プロセスで `Agree` を呼ぶ**形にする:

```
[1] ブラウザ: 「アップロード」を押す
      ↓ POST /upload/prepare  { target, name, description, releaseStatus }
[2] backend: Unityを起動して blueprintId を確認
      - 空       → VRCApi.CreateAvatarRecord で id を採番
      - 空でない → VRCApi.GetAvatar(id) でリモートの情報を取得
    Unityは id と同意文（VRCCopyrightAgreement.AgreementText）を返して終了
      ↓
[3] ブラウザ: 確認画面を出す
      - 新規なら「新しいアバターとして作成します」
      - 上書きなら「〈名前〉(ver N, 最終更新 …) を上書きします」
      - 著作権所有の同意文を全文表示し、チェックを入れさせる
      ↓ POST /upload/execute  { jobId, agreed: true, allowOverwrite: … }
[4] backend: ジョブを投入。Unityを起動し、プロセス内で
    Agree(id) → Build → CreateNewAvatar / UpdateAvatarBundle
    （将来: プラットフォームごとに [4] を繰り返す）
```

**[2]で採番だけして[4]に来なかった場合、レコードを掃除する**こと
（ユーザーが確認画面を閉じた・タイムアウトした場合）。調査で空レコードを2件残した
実例があるので、TTL付きで `DeleteAvatar` する仕組みを入れる。

なお[2]と[4]でUnityを2回起動するのは重い（各約40〜90秒）。
**[2]をUnity無しで済ませられるかは実装時に検討する余地がある**
（`blueprintId` はPrefab/シーンのYAMLから読めるし、`VRCApi.GetAvatar` は
HTTPリクエストなのでbackendから直接叩ける。ただし認証Cookieの取り出しが要る）。

### タスク5（frontend）への追加要件

- 上書き時の確認ダイアログ。**リモートのアバター名・ver・最終更新を必ず出す**
- 著作権所有の同意文の全文表示とチェックボックス
- （将来）プラットフォーム選択（PC / PC+Quest）

## 未検証のまま残ったこと

- **資格情報の有効期限・失効条件**。`IsLoggedIn=False` になった場合の再ログイン導線が要る
- **Androidターゲット（Quest）でのビルド**。`AndroidPlayer` モジュールは入っているが未検証
- **上書きアップロード（`UpdateAvatarBundle`）の実動作**。今回は新規作成のみ確認
- **他のプロジェクトでの再現性**。今回の batchmode の詰みは
  `light-limit-changer` が原因だったので、**プロジェクトによって症状が変わる**。
  ただしGUIモードなら影響を受けないので、GUIモード前提なら問題にならない
