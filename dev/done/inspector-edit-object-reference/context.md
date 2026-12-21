# Inspectorで参照（ObjectReference）を編集できるようにする — context

ユーザーの要望: **マテリアルの差し替え**。
`dev/done/inspector-edit-complex-types/` で複合型の編集を入れたとき、
**ObjectReference だけ明示的に次へ回した**（参照の解決とアセット選択UIが要るため。
2026-08-02、着手前にユーザーが選択）。今回それをやる。

一次情報源は Vault `Human/Projects/Unibridge.md`。
**このタスクは着手時に plan.md / tasks.md を書き起こすところから始める。**

## 前提（すでに動いていること。調べ直さない）

- 編集・保存の仕組み一式（`ApplyGameObjectEdit` / `ApplyPrefabGameObjectEdit`、
  ジョブ+SSE、保存後の再取得）→ `dev/done/phase2-property-edit/`
- 複合型の編集（Vector2/3/4・Quaternion・Color・Enum・LayerMask）と
  **フル精度の `editValue`**・**保存バーを下端に貼り付ける形** →
  `dev/done/inspector-edit-complex-types/`（**findings.md は必ず読むこと**）
- `IsEditableType()` が編集可能な型の一覧。ここに `ObjectReference` を足す
- ObjectReference の表示は既に対応済み（参照先の名前、無ければ `(None)`）

## 【実測済み】2026-08-02 に測った事実（推測ではない）

`Body`（SkinnedMeshRenderer、`sample-avatar-testproj` の `base 1.unity`）で
一時的な調査コードを入れて計測した。**調査コードはコミットしていない。**

### 1. 参照先の型は `SerializedProperty.type` から取れる。値がnullでも取れる

| プロパティ | `prop.type` |
|---|---|
| `m_Materials.Array.data[0]` | `PPtr<Material>` |
| `m_Mesh` | `PPtr<Mesh>` |
| `m_RootBone` / `m_ProbeAnchor` | `PPtr<Transform>` |
| `m_LightProbeVolumeOverride`（**値はnull**） | `PPtr<GameObject>` |
| `m_LightmapParameters`（**値はnull**） | `PPtr<LightmapParameters>` |

**`(None)` の欄でも型が分かる**のが重要。リフレクションでフィールド型を引く方法は
ネイティブ実装のコンポーネントで使えない（複合型タスクのEnumで確認済み）が、
`prop.type` は効く。`PPtr<...>` の中身を取り出せば選択UIの絞り込みに使える。

### 2. 参照には**性質の違う2種類**があり、識別方法が別

**(a) アセットへの参照**（マテリアル・メッシュ）… GUIDが引ける

| プロパティ | assetPath | GUID:localId | mainAssetか |
|---|---|---|---|
| `m_Materials[0]` | `Assets/Amatousagi/Plum/Material/Plum_Face.mat` | `4582fca6…:2100000` | **True** |
| `m_Materials[1]` | `Assets/Amatousagi/Plum/Material/Plum_Face_Effect.mat` | `beeffc9e…:2100000` | **True** |
| `m_Mesh` | `Assets/Amatousagi/Plum/FBX/Plum.fbx` | `b7eee6f2…:2959467708922500008` | **False（サブアセット）** |

**GUIDだけでは足りない。** メッシュはFBXの中のサブアセットなので、
`GUID:localFileId` の組で指す必要がある
（`AssetDatabase.TryGetGUIDAndLocalFileIdentifier` で両方取れる）。
書き戻しは `AssetDatabase.LoadAllAssetRepresentationsAtPath` などで
localId 一致のオブジェクトを引く形になる。

**(b) シーン内オブジェクトへの参照**（ボーン・アンカー）… **GUIDが引けない**

`m_RootBone` → `Hips`、`m_ProbeAnchor` → `Chest`。どちらも
`AssetDatabase.GetAssetPath` は空、GUIDも引けない（アセットではないため）。
識別には別の方式が要る（`GlobalObjectId`、またはPrefab側で使っている
ヒエラルキーパス）。

→ **(a) と (b) は選択UIも識別方式も別物。** マテリアル差し替えが目的なので
**(a) から入るのが素直**。(b) を同じタスクに入れるかは着手時に判断してユーザーに確認する。

### 3. マテリアルは**配列要素**にある

`m_Materials.Array.data[0]` という形。つまり**配列要素の編集経路が必要**で、
トップレベルのプロパティだけ対応しても目的を果たさない。
`ExpandArrayElements()` と `DumpComponentProperties()` は
**PropertyEntry を別々に組み立てている**ので、片方だけ直すと配列要素に
情報が付かない（この調査で実際に踏んだ。1回目の計測はマテリアルが全部空だった）。

なお**配列要素の追加・削除はスコープ外**（Phase 2からの方針。差し替えのみ）。

## 着手時に決めること（planに書いてから実装する）

- **シーン内オブジェクトへの参照(b)を今回に含めるか**（ユーザーに確認すること）
- **選択肢をどう出すか。** プロジェクト内の全マテリアルを一覧するAPIが要る
  （`GET /api/prefabs` が `AssetDatabase.FindAssets` ではなくFSスキャンで
  実装されている点は参考になる。`t:Material` で引くならUnity経由になる）。
  数百件あるとドロップダウンでは辛いので、絞り込みの要否も決める
- **`(None)` にできるようにするか**（参照を外す操作）
- サブアセット（FBX内のメッシュ・マテリアル）を選択肢に出すか

## 守ること（Phase 2から引き継いでいる方針）

- **1件でも失敗したら保存しない**（部分的な破損を作らない。EARS T3）。
  参照が解決できなかった場合も例外にして保存前に止める
- **楽観的更新をしない。** 保存後にInspectorを取り直して実際の結果を見せる
- 表示中のツリー/Inspectorの由来（`dumpedScenePath` / `dumpedPrefabPath`）を使う
- **UIを足したらスクリーンショットで「初期表示の視界に入っているか」を見る。**
  複合型タスクで、保存ボタンが約936px下にあって到達できないまま
  「実ブラウザで確認済み」と報告する事故を起こしている
  （要素検索でボタンを掴んでいたため気付けなかった）

## 検証環境

- linux-host（Fedora Linux 44）。`~/Documents/git-cloned/sample-avatar-testproj`
- 検証対象の例: `base 1.unity` の `Plum/Body`（SkinnedMeshRenderer、
  マテリアル2枚 `Plum_Face` / `Plum_Face_Effect`）
- **アセットファイルは動かさない**（`.meta` 再生成でGUIDが変わる事故がある）
- **検証で書き換えるシーン/Prefabは、先に内容そのものを `Assets` の外へコピーして
  控えること。** `git checkout` は「HEADに戻す」であって「検証前に戻す」ではない
  （複合型タスクで、セッション前からあった未コミット差分を消して復旧不能にした）
