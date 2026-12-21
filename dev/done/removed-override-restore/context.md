# Context — 隠しているものの一覧＋個別に戻す（着手前に分かっていること）

対象リポジトリ: unibridge / 作業機: linux-host / 起票 2026-08-06
一次情報源: Vault `Human/Projects/Unibridge.md` の「I: 隠しているものの一覧＋個別に戻す」

---

## 0. 何を作るのか（1行）

**Prefab由来のGameObjectを削除した結果できた `m_RemovedGameObjects` オーバーライドを
一覧し、1件だけ元に戻せるようにする。**

## 1. なぜ要るか

`dev/done/structural-edit/findings.md` 2章のとおり、Prefab由来の子を削除すると
実体は消えず「ここでは出さない」というオーバーライドが増えるだけになる。
**その結果、消したものはHierarchyのツリーに出てこない**（ツリーはシーン／Prefabの
現在の中身を歩いているだけなので、隠れているものは原理的に出ない）。

戻す手段は現在2つしかない:

| 手段 | 粒度 | 巻き込むもの |
|---|---|---|
| 履歴からの巻き戻し（T2） | **ファイル単位・時間単位** | その操作以降のそのファイルへの変更**すべて** |
| Gitパネル | ファイル単位・コミット単位 | 同上（さらに広い） |

T2で「これ以降のこのファイルへの◯件の変更が失われます」を画面に出したことで、
**1件だけ戻したいときに戻せない**穴が目に見える形になった。

## 2. 【DLLで確認済み】どのAPIが「戻す」なのか

Vaultの申し送りが「どれが戻すAPIなのか着手時に確認すること」としていた点。
`~/Unity/Hub/Editor/2022.3.22f1/Editor/Data/Managed/UnityEditor.xml`
（Unityが同梱しているXMLドキュメント）で確定した。

| API | 実際の意味 | 使う |
|---|---|---|
| `PrefabUtility.GetRemovedGameObjects(GameObject prefabInstance)` | そのPrefabインスタンスの削除オーバーライドの一覧（`List<RemovedGameObject>`） | ○ |
| `PrefabUtility.RevertRemovedGameObject(gameObjectInInstance, assetGameObject, InteractionMode)` | **"Adds this removed GameObject back on the Prefab instance."＝戻す** | ○ |
| `RemovedGameObject.Revert(InteractionMode)` | 同上（インスタンスメソッド版） | ○ どちらか |
| `PrefabUtility.ApplyRemovedGameObject(...)` | **"Removes the GameObject from the source Prefab Asset."＝Prefabアセット側から消す** | **× 絶対に呼ばない** |
| `PrefabUtility.RemoveRemovedGameObjectOverride` | 公開ドキュメントに無い（internal相当） | × |

**`Apply〜` はアセットを壊す方向の操作**で、名前が似ているだけで意味は正反対。
今回の実装では `Apply` 系には一切触れない。

`RemovedGameObject`（`UnityEditor.SceneManagement`）が持っているもの:

- `assetGameObject` … Prefabアセット側の実体（＝消えていないことの証拠）
- `parentOfRemovedGameObjectInInstance` … インスタンス側の親（一覧に「元の親」を出せる）

## 3. すでにあって作り直さないもの

- 削除（`structural-edit` / `op: delete-gameobject`）と `removalKind` の3分類
- 操作履歴と巻き戻し（`history/store.ts`・`GET /api/history`・`POST /api/history/:id/revert`）
- Hierarchy/Inspector・ジョブ＋SSE・`requestRecapture()`・`bumpHistory()`
- `hierarchy.json` は**フラット配列＋parentIndex**（JsonUtilityのネスト10段制限のため）。
  木の組み立ては `routes/hierarchy.ts`

## 4. 環境（確認済み 2026-08-06）

- Redis: podman `unibridge-redis` 稼働中 / backend :3001 / frontend :3000 稼働中
- 常駐Unityは落ちている（次のジョブで起動。初回25秒）
- 検証用プロジェクト `~/Documents/git-cloned/sample-avatar-testproj`
  - `Assets/Scene/base 1.unity`（12,040バイト）と
    `Assets/Amatousagi/Plum/Kaihen_prefab/Plum_kaihen.prefab`（10,769バイト）は
    **いま `m_RemovedGameObjects: []`**（前回の検証で復元済み）。
    今回の検証では自分で削除して作るところから始める
  - `Assets/Amatousagi/Plum/Plum.prefab`（164,583バイト）＝実体が残る側のPrefab

## 5. 落とし穴（過去に踏んだもの。繰り返さない）

- 結果JSONは**ジョブの実行前に消す**（前回の結果を今回のものとして読む事故）
- `z.discriminatedUnion` は同じ判別値を2つ持てない（`op` で内側をもう一段分けてある）
- 空文字を引数の値として渡すとWindowsの引数変換で消える（フラグごと省略する）
- 構造を変えたら**Unityにダンプし直させる**（`GET /api/hierarchy` は最後のJSONを読むだけ）
- 検証で書き換えるアセットは**内容を `Assets` の外へコピー**して控える
  （`git checkout` はHEADに戻すのであって検証前には戻さない）。
  **アセットファイルを退避しない**（`.meta` が再生成されGUIDが変わる）
- 実行中のジョブがあるときにbackendのコードを触らない（`tsx watch` の再起動でジョブが頭から再実行）
