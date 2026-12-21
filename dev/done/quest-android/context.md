# Quest（Android）対応 — context

ユーザーの要望: **VRChatアバターをQuest（Android）向けにもアップロードできるようにする。**
アップロード連携で唯一残っている未実装項目（Vaultの表で「残っているのはQuest（Android）」）。

一次情報源は Vault `Human/Projects/Unibridge.md`。
**このタスクは着手時に plan.md / tasks.md を書き起こすところから始める。**

## 【実測済み】2026-08-02 に確認した事実（コードを読んで／実機を見て確認した）

### 0. 【最重要】backendとUnity側は**すでに全部通っている**。欠けているのはUIだけ

Quest対応は「タスク1〜2で構造だけ入れておく」という判断のもとに実装されており、
**その構造は本当に完成している**。コードを読んで確認した:

| 層 | 状態 |
|---|---|
| `unity/upload.ts` の `UPLOAD_BUILD_TARGETS` | `["Win64", "Android"]` **定義済み** |
| `runUploadExecute()` | `for (const buildTarget of options.buildTargets)` で**ループ済み**（1プロセス1プラットフォーム） |
| 結果・ログのファイル名 | `resultPathFor(phase, buildTarget)` で**ターゲット別に分かれている**（`execute-Android.json`） |
| `routes/upload.ts` の executeSchema | `buildTargets: z.array(buildTargetSchema)` **受付済み**。既定は `["Win64"]` |
| `GET /api/upload/result/:phase` | `?buildTarget=Android` を**すでに解釈する** |
| `jobs/types.ts` | `UploadBuildTargetName = "Win64" \| "Android"` |
| Unity `UnibridgeUpload.cs` | `SupportedTargets` に `BuildTarget.Android` を含み、`EditorUserBuildSettings.activeBuildTarget` を検証。ターゲットは**起動引数 `-buildTarget` で決まる** |
| frontend `lib/types.ts` | `UploadBuildTarget` / `buildTargets?` **定義済み** |

**欠けているもの:**

1. **`UploadPanel.tsx` が `buildTargets` を一切送っていない**（grepしてヒット0）。
   そのため常に既定の `["Win64"]` になる。**Questを選ぶUIが無い**のが実体
2. **2プラットフォームに上げたときの結果表示。** 結果はターゲット別に分かれるが、
   UIは1つ分しか読んでいない。両方の成否をどう見せるか決める必要がある
3. ~~**一度もAndroidで実行していない**（未検証）~~
   → 2026-08-02にLinuxで、2026-08-13にmacOSで実行した（`findings.md`）

### 1. linux-host の Android ビルドモジュールは**導入済み**

```
~/Unity/Hub/Editor/2022.3.22f1/Editor/Data/PlaybackEngines/
  AndroidPlayer  ← あり
  LinuxStandaloneSupport
  WindowsStandaloneSupport
```

### 2. 【検証の障害】検証用アバターは**そのままではQuestに上げられない**

`sample-avatar-testproj` のマテリアル13枚のうち、少なくとも
`Plum_Face` / `Plum_Body` / `Plum_Costume` は **lilToon** を使っている。
**VRChatのQuest（Android）は lilToon を受け付けない**（`VRChat/Mobile/*` 系のみ）。
そのまま上げるとバリデーションで弾かれる。

**ただし対処できる材料は揃っている:**

- Quest対応シェーダーはプロジェクトに**同梱済み**
  （`Packages/com.vrchat.base/Runtime/VRCSDK/Sample Assets/Shaders/Mobile/`）。
  `VRChat-Mobile-ToonLit` / `VRChat-Mobile-StandardLite` / `VRChat-Mobile-Diffuse` 等
- **マテリアルの差し替えは2026-08-02に実装済み**（`dev/done/inspector-edit-object-reference/`）。
  Quest用マテリアルを作れば、**ブラウザから差し替えられる**
  → この準備作業自体が、直前タスクで入れた機能の実地テストになる

**「弾かれること」の確認も価値がある**（エラー表示の経路が実際に働くか）。
成功例と失敗例の両方を見るのが素直。

### 3. ビルドターゲット切り替えのコスト → **2026-08-02 実測済み（`findings.md` 1章）**

**初回だけ +65.8秒、2回目以降は往復しても追加コストゼロ。**
下の「実アバターだと初回は数分〜十数分かかりうる」という見立ては、
少なくともこの検証用アバター（マテリアル6枚が実使用）では成立しなかった。
以下は着手前の記録として残す。



`packages/backend/src/config.ts` のコメントに
「Quest（Androidへ切り替えるとアセットが全再インポートされる）」と記録がある。
**実測値は無い。** PC版の実測は Vault にある（prepare 33秒 / execute 197.7秒、
上書き63秒前後）ので、**Androidの初回がどれだけかかるかを最初に測る**こと。
長い場合、UIの待ち表示・タイムアウト・「PCとQuestを続けて上げると倍以上かかる」
という体験の説明が必要になる。

## 着手時に決めること（planに書いてからユーザーに確認する）

- **UIでのプラットフォームの選ばせ方**: チェックボックス2つ（PC / Quest）か、
  「PCのみ / Questのみ / 両方」の選択か
- **両方に上げたときの結果表示**: 片方成功・片方失敗をどう見せるか
  （ジョブは1本。`runUploadExecute` は失敗したターゲットがあるとジョブごと失敗させる
  現在の作りなので、そこも含めて決める）
- **検証用のQuest対応マテリアルをどう用意するか**
  （新規に `.mat` を作る／既存を複製してシェーダーだけ変える。
  **アセットを新規作成する必要があるが、これはスコープ内と考えてよいか**要確認）
- 実アップロードを伴う検証をどこまでやるか（前回はユーザーの許可を得て
  使い捨てアバター1体で実施。実アバター `Plum Base` には触れていない）

## 絶対に守ること

- **実アップロードは必ずユーザーの許可を得てから。** 前回同様、使い捨てのアバターだけを
  対象にし、実アバターには触れない
- **1件でも失敗したら中途半端な状態を残さない**（Phase 2からの方針）
- **検証で書き換えるシーン/Prefab/マテリアルは、先に内容そのものを `Assets` の外へ
  コピーして控えること。** `git checkout` は「HEADに戻す」であって「検証前に戻す」ではない
- **常駐Unityが開いているシーンは、こちらが保存を指示していなくても
  ドメインリロード時に書き換わりうる**（2026-08-02に実測。BlendShapeタスクのfindings 7章）。
  セッションをまたぐ基準値は都度控え直す
- **UIを足したらスクリーンショットで「初期表示の視界に入っているか」を見ること**
- **新しい入力欄を足すときはEnterの扱いを検討すること**（`stopEnterPropagation`）
- **性能をrAFで測らないこと。** `document.visibilityState==='hidden'` のタブでは
  rAFが発火せず「フリーズしている」と誤読する（実際に一度誤読しかけた）

## 検証環境

- linux-host（Fedora Linux 44）。`~/Documents/git-cloned/sample-avatar-testproj`
- Unity 2022.3.22f1（Androidモジュール導入済み）
- **linux-hostのUnityライセンスは有効（Personal）**。`No ULF license found` は正常
- アップロードはGUIモード必須（`xvfb-run` 経由）。PC版で実績あり
