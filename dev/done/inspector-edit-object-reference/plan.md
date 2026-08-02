# Plan — Inspectorで参照（ObjectReference）を編集できるようにする

目的: **マテリアルの差し替え**をブラウザからできるようにする。
`context.md` の実測結果を前提にしている（測り直さない）。

## 1. スコープ（着手時に決めた／ユーザーに確認する項目）

| # | 論点 | 決定（案） | 理由 |
|---|---|---|---|
| D1 | (b) シーン内オブジェクトへの参照（ボーン・アンカー）を含めるか | **含めない**（今回は(a)アセット参照のみ） | 識別方式（GlobalObjectId／ヒエラルキーパス）も選択UI（Hierarchyツリーから選ぶ）も別物。マテリアル差し替えは(a)だけで達成できる |
| D2 | 選択肢の出し方 | **Inspectorのダンプに同梱する**（別APIを叩かない）。Unity側で `AssetDatabase.FindAssets("t:<型名>")` を、**その GameObject に実際に出てきた参照型についてだけ**実行する | 型での絞り込みとサブアセットの列挙は `AssetDatabase` でしかできない（FSスキャンでは無理）。同梱ならドロップダウンを開いた瞬間に選択肢が揃い、SSEジョブを1本増やさずに済む |
| D3 | 選択肢が多いときの絞り込み | **常に絞り込み用のテキスト入力を出す**（件数によらず一貫した操作にする） | 件数で出し分けると、同じ画面でも型によって操作が変わる |
| D4 | `(None)` にできるようにするか | **しない**（参照を外す操作は今回入れない） | ユーザーが選択しなかった。現在値がnullの場合の**表示**は従来どおり `(None)`。ただしそれを**選べる選択肢としては出さない**（選択中の状態としてのみ出し、選択不可にする） |
| D5 | サブアセット（FBX内のメッシュ・マテリアル）を出すか | **出す** | 識別子が `GUID:localFileId` なので追加コストがほぼ無い。メッシュ差し替えは出さないと成立しない（実測でメッシュはFBXのサブアセット） |

**2026-08-02、着手時にユーザーが選択**: D1=含めない / D2=ダンプに同梱 /
D3=常に絞り込み欄 / D4=**(None)は入れない** / D5=サブアセットも出す。

**スコープ外（据え置き）**: 配列要素の追加・削除、シーン内オブジェクト参照の編集、
参照を外す操作（`(None)` への変更）、Rect / ArraySize / Generic の編集。

## 2. 参照の表し方

`editValue` / 編集値ともに **`GUID:localFileId`** の文字列。
現在値がnullのときの `editValue` は空文字（**表示専用**。D4により空文字を
編集値として送ることはない）。

- GUIDだけでは足りない（FBX内のメッシュはサブアセット。実測済み）
- 書き戻しは GUID → assetPath → `LoadAllAssetsAtPath` +
  `LoadAllAssetRepresentationsAtPath` から localFileId 一致のものを引く

## 3. Unity側（`unity-editor/UnibridgeTools.cs`）

### 3.1 `PropertyEntry` に2つ足す

| フィールド | 内容 |
|---|---|
| `objectType` | 参照先の型名。`prop.type` の `PPtr<Material>` から `Material` を取り出す（`$` 付きのマネージド型は剥がす）。ObjectReference以外では空文字 |
| （既存の `options` は流用しない） | Enum用と意味が違うため、選択肢は**コンポーネント単位ではなくダンプ全体で1つ**の辞書に持つ（同じ型が何度出ても1回しか列挙しない） |

`GameObjectDetail` に `AssetCandidateGroup[] assetCandidates` を追加する
（`{ typeName, entries[], truncated }`。`entries` は `{ ref, label, assetPath, isSubAsset }`）。

### 3.2 編集可能かの判定を「型enumだけ」から「プロパティを見る」に変える

`IsEditableType(SerializedPropertyType)` → `IsEditableProperty(SerializedProperty)`。
ObjectReference は次を**すべて**満たすときだけ編集可能にする:

1. `prop.type` から参照先の `System.Type` が解決できる
2. その型が **`Component` でも `GameObject` でもない**（＝アセット型）
   → ボーン・アンカーのようなシーン内参照は自動的に読み取り専用のまま残る（D1）
3. 現在値が非nullの場合、**`GUID:localFileId` が実際に引ける**
   → 引けないものを「編集可能」に見せない（ドロップダウンが `(None)` に見えて
     しまい、触っていないのに参照を外す事故を防ぐ）

### 3.3 `ExpandArrayElements()` と `DumpComponentProperties()` の**両方**を直す

`PropertyEntry` を別々に組み立てているため（context.md の警告どおり）。
マテリアルは `m_Materials.Array.data[0]` なので、配列要素側を直さないと目的を果たさない。

### 3.4 `ApplyEditToProperty` に `case "ObjectReference"`

- `GUID:localFileId` → 解決して代入。**解決できなければ例外**（保存前に止まる）
- 空文字は**受け付けない**（例外）。D4で参照を外す操作をスコープ外にしたため、
  空文字が届くのは想定外の経路。黙って参照を消すより落とす
- 代入後に**読み戻して検証**する（Enumで確立したパターン）。
  意図したオブジェクトが入っていなければ例外。型不一致でUnityが黙って
  nullにするケースをここで捕まえる

### 3.5 選択肢の列挙

`AssetDatabase.FindAssets("t:" + typeName)` → 各パスについて
`LoadAllAssetsAtPath` / `LoadAllAssetRepresentationsAtPath` を見て、
**目的の型に代入可能なオブジェクトだけ**を候補にする。
上限（`AssetCandidateCap = 500`／型）を超えたら `truncated` を立てて
**件数を明示する**（静かに切り捨てない。`ArrayExpandCap` と同じ方針）。

ラベル: メインアセットは `Plum_Face`（`Assets/…/Plum_Face.mat`）、
サブアセットは `Plum.fbx › Body` の形。

## 4. backend

**変更なしで済む見込み。**

- 選択肢はInspectorのダンプJSONに同梱されるので、新しいルートもジョブ種別も要らない
- `PropertyEdit.type` は `"ObjectReference"` がそのまま通る（backendは中身を解釈せず素通し）
- `jobs/types.ts` のコメント（対応する型の列挙）だけ更新する

## 5. frontend

- `lib/types.ts`: `PropertyEntry.objectType`、`InspectorResponse.assetCandidates` を追加
- `PropertyInput` に ObjectReference の分岐:
  - **絞り込みテキスト入力 + `<select>`**（値は `GUID:localFileId`）。絞り込み欄は常に出す（D3）
  - 現在値が候補一覧に無い場合でも**現在値を選択肢として必ず出す**
    （選択肢の打ち切りやスキャン漏れで、開いた瞬間に別の値へ化けるのを防ぐ）。
    現在値がnullのときは `(None)` を**選択不可の選択肢**として出す（D4）
  - 絞り込みで現在値が候補から消えても、現在値の行だけは残す（同上の理由）
- `validateEdits`: ObjectReferenceは数値検証の対象外。
  空文字は送らせない（D4。万一空になっていたら保存前に止めて理由を出す）

## 6. 検証

**先に控える（絶対）**: `Assets/Scene/base 1.unity` と検証に使うPrefabの
**内容そのもの**を `Assets` の外（`~/backup-verify/`）へ**コピー**する。
`git checkout` は使わない（HEADに戻すのであって検証前に戻すのではない）。

| # | 内容 | 合格条件 |
|---|---|---|
| V1 | `Plum/Body` のダンプ | `m_Materials.Array.data[0]` に `objectType=Material`・`editable=true`・`editValue=<guid>:2100000` が付く |
| V2 | 同上、`m_RootBone`（`PPtr<Transform>`） | `editable=false` のまま（D1どおり） |
| V3 | curl: マテリアル0番を `Plum_Face` → `Plum_Body` に差し替え | 再ダンプで表示名が変わる。`.unity` のYAMLでもGUIDが変わっている |
| V4 | curl: 障害注入（存在しないGUID・型違いのアセットを1バッチに混ぜる） | **全件保存されない**。理由が画面に出る文言で返る |
| V5 | curl: 空文字を送る | **拒否される**（D4。参照が黙って外れない） |
| V6 | curl: メッシュ（サブアセット）の差し替え | `GUID:localFileId` で解決できる |
| V7 | curl: Prefab側（`ApplyPrefabGameObjectEdit`） | 同じ経路が通る |
| V8 | **実ブラウザ**: `Plum/Body` を選び、マテリアルを差し替えて保存 | 再取得後の表示が変わる |
| V9 | **実ブラウザ・スクリーンショット**: 初期表示の視界にドロップダウンが入っているか | 要素検索ではなく**画面を見て**判断する（複合型タスクの事故の再発防止） |
| V10 | Inspectorダンプの所要時間 | 候補列挙を足す前後で比較。**大きく落ちるようなら D2 を別ジョブ方式へ切り替える** |
| V11 | `tsc --noEmit` / `eslint .` | 既存の警告以外なし |

検証後、控えたシーン/Prefabをコピーから戻して sha256 一致を確認する。

## 7. リスク

- **候補列挙でInspectorダンプが遅くなる**（V10で測る。閾値を超えるなら
  「ドロップダウンを開いたときに別ジョブで取る」方式へ退避する）
- **型名の解決**が曖昧なケース（同名クラスが複数アセンブリにある）。
  解決できなければ `editable=false` に倒す（読めるのに保存で必ず落ちる、を作らない）
- `LoadAllAssetsAtPath` はシーンに対して例外を投げる。候補列挙では
  `.unity` を除外する
