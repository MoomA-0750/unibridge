# Plan — 隠しているものの一覧＋個別に戻す

対象リポジトリ: unibridge / 作業機: linux-host
一次情報源: Vault `Human/Projects/Unibridge.md`、着手前の事実は `context.md`

---

## 0. このセッションの結論（先に書く）

**「Prefabの削除オーバーライドの一覧」はHierarchyのダンプに相乗りさせ、
「1件だけ戻す」は構造的な変更の3つ目の `op` として足す。**

理由は3つ:

1. **一覧を出すのにUnityが要る**（`GetRemovedGameObjects` はエディタAPI）。
   専用のジョブを足すと「一覧を見るためだけにUnityを叩く」導線が増えるが、
   **Hierarchyのダンプはすでに毎回走っている**（更新・追加・削除・巻き戻しの後）。
   相乗りさせれば一覧は常にツリーと同じ瞬間の状態になり、ズレようがない
2. **戻す操作はファイルを書き換える**ので、ジョブを通す＝履歴に載る。
   `structural-edit` の3つ目の `op` にすれば、既存の入口・結果JSON・
   履歴の記録がそのまま効く（`resolveAssetPath` は `name` だけで判定しているので
   足すのは `buildDetail` の分岐1つ）
3. **戻すのは「削除の逆」ではなく「オーバーライドを取り消す」**。
   Unity本体の Revert Removed GameObject と同じ1回のAPI呼び出しで済み、
   実体はPrefabアセット側に無傷で残っている（削除のときにsha256で実証済み）

## 1. 【確認済み】どのAPIが「戻す」なのか

`context.md` 2章。**`RevertRemovedGameObject` が戻す側**で、
**`ApplyRemovedGameObject` はPrefabアセットから消す側**（正反対）。
今回 `Apply` 系には一切触れない。

## 2. 対象の範囲（画面にもそう書く）

| removalKind | 一覧に出るか | 戻し方 |
|---|---|---|
| `removed-override` | **○ 出る** | **今回の「1件だけ戻す」** |
| `plain`（実体が消えた） | × 出ない | 履歴パネルから巻き戻す |
| `added-override-removed`（追加の取り消し） | × 出ない | 同上 |

**「消したものは何でもここから戻せる」と読めるUIにしない。**
一覧の見出しと説明文で、出るのは「Prefabに実体が残っているのに、ここでは
出さないと指定してあるもの」だけだと明示する（文言はD5）。

## 3. 履歴からの巻き戻しとの言い分け（画面で分かること）

|  | 履歴パネル（T2） | 今回の一覧 |
|---|---|---|
| 単位 | **ファイル1本の時間を戻す** | **オーバーライド1件** |
| 巻き込むもの | その操作以降のそのファイルへの変更すべて | **無し** |
| 戻せる対象 | 記録が残っている操作すべて | Prefab由来を隠したものだけ |
| ボタン | 「この操作の直前に戻す」 | 「戻す」（1件） |
| 場所 | 履歴パネル | Hierarchyパネル（D1） |

**この違いを両方の画面に1行ずつ書く**（一覧側には「後の変更は巻き込みません」、
履歴側には触らない——履歴パネルの文言はT2で確定済みなので今回は変えない）。

## 4. 設計

### D-A. 一覧は `hierarchy.json` に相乗りさせる

`DumpHierarchy` / `DumpPrefabHierarchy` の末尾で、対象（シーン全体／
読み込んだPrefabの中身）のGameObjectを走査し、**Prefabインスタンスのルート**
ごとに `PrefabUtility.GetRemovedGameObjects(root)` を呼んで平らな配列に詰める。

```jsonc
// hierarchy.json（追加分。既存の nodes[] はそのまま）
"removedGameObjects": [
  {
    "instanceId": "GlobalObjectId_V1-2-…",  // Prefabインスタンスのルート（ツリーのidと同じ形式）
    "instanceName": "Plum",
    "assetId": "GlobalObjectId_V1-1-…",     // Prefabアセット側の実体のid＝戻すときの鍵
    "name": "Costume_Socks",
    "parentPath": "Plum/Costume",           // インスタンス側の元の親（ルートからの相対）
    "sourcePrefabPath": "Assets/…/Plum.prefab"
  }
]
```

- **鍵は `assetId`（アセット側実体のGlobalObjectId）にする。** 名前は重複しうるし、
  一覧の並び順（添字）は次のダンプで変わりうる。**指し間違いは「別のものが復活する」
  という取り返しのつかない事故になる**ので、一意で検証可能なものを使う
- `routes/hierarchy.ts` は木を組み立てるついでにこの配列をそのまま通す
  （**旧形式のダンプが残っていても落とさない**——`?? []` で吸収する）
- 走査は `PrefabUtility.IsAnyPrefabInstanceRoot` が真のGameObject全部。
  入れ子Prefabで重複して拾わないか（親の一覧に子の分まで出ないか）は
  **実測で確かめる**（X4）。重複したら `(instanceId, assetId)` で畳む

### D-B. 戻す操作は `op: "revert-removed-gameobject"`

```ts
// jobs/types.ts
{ name: "structural-edit", op: "revert-removed-gameobject",
  instanceId: string,   // Prefabインスタンスのルート（Prefabモードのルートは ""）
  assetId: string,      // 戻す対象（必須。空なら入口で400）
  scenePath?, prefabPath?, label? }
```

Unity側（`RevertRemovedGameObjectInScene` / `…InPrefab`）の手順:

1. インスタンスのルートを解決する（シーン: GlobalObjectId / Prefab: ヒエラルキーパス）
2. `GetRemovedGameObjects(root)` を**もう一度取り直し**、`assetId` が一致する
   エントリを探す。**無ければ失敗させる**（すでに戻されている／一覧が古い）。
   一覧の添字ではなく現物と突き合わせるので、**古い画面から押しても
   別のものが復活することはない**
3. `PrefabUtility.RevertRemovedGameObject(root, entry.assetGameObject, InteractionMode.AutomatedAction)`
4. 保存（シーン: `SaveScene` / Prefab: `SaveAsPrefabAsset`）
5. **戻ったGameObjectのidを結果として返す**（`GetCorrespondingObjectFromSource` が
   `entry.assetGameObject` と一致する子を探す）。追加のときと同じで、
   idは保存の**後**に取る
6. `structural-edit.json` に書く（`op` / `restoredName` / `newId` / `instanceId` /
   `sourcePrefabPath`）

### D-C. backendの変更点

| ファイル | 変更 |
|---|---|
| `jobs/types.ts` | `RevertRemovedGameObjectJobData` を足し `StructuralEditJobData` の union に加える |
| `routes/jobs.ts` | `structuralEditSchema` に3つ目の `op`（`z.discriminatedUnion("op", …)` の要素）。`assetId` が空なら400 |
| `jobs/worker.ts` | `structural-edit` の中の分岐に `revert-removed-gameobject` を足す（結果JSONの削除は既存のまま効く） |
| `history/store.ts` | `buildDetail` に `{ kind: "revert-removed-gameobject", … }`。`isRecorded` / `resolveAssetPath` は `name` で判定しているのでそのまま効く（**確認して findings に書く**） |

### D-D. frontendの変更点

| ファイル | 変更 |
|---|---|
| `lib/types.ts` | `HierarchyResponse.removedGameObjects`、`StructuralEditResult` の追加フィールド、`HistoryDetail` の新しい kind |
| `lib/api.ts` | `submitRevertRemovedGameObjectJob` |
| `components/HierarchyPanel.tsx` | 一覧セクション（D1）＋戻す処理（成功後にダンプし直し→`requestRecapture()`→`bumpHistory()`） |
| `components/HistoryPanel.tsx` | `describeDetail` に新しい kind の1行 |

### D-E. 戻したあと

追加・削除・巻き戻しと同じ:
**ダンプし直す → 一覧も作り直る → プレビューを撮り直す → 履歴を取り直させる**。
失敗しても履歴には残る（何も書いていないことの記録になる）。

## 5. 着手時に決めたこと（**2026-08-06 ユーザー確認済み**）

| # | 決めたこと | 内容 |
|---|---|---|
| D1 | **どこに出すか** | **Hierarchyパネルのツリーの下に常設のセクション**。**畳んだツリーに出てこないものを扱う**ので、選択に依存すると「消したものがあること」に気づけない |
| D2 | 一覧の各行 | **名前＋元の親＋実体のPrefabのパス**。同名のものがあっても見分けられ、Prefabのパスは「消えていない」ことの根拠にもなる |
| D3 | 戻したあとの選択 | **戻したものを選ぶ**（Inspectorが開く）。追加のときと同じ。**見つからなければ勝手に別のものを選ばず、そう表示する** |
| D4 | 対象 | **シーンとPrefabの両方**。削除が両方でできる以上、片方だけだと戻せない場所が残る |
| D5 | 確認の段数 | **1押しで実行**（既定のまま。ユーザーには確認していない）。削除と違って**足す方向**で、履歴にも残り、また消せる。2段階にすると「戻すのは怖いこと」という誤った印象になる |

## 6. 検証（linux-host実機）

控え: `~/backup-verify/removed-override-restore-2026-08-06/`（**内容をコピー**。
アセットファイル自体は退避しない）。対象は `base 1.unity` /
`Plum_kaihen.prefab` / `Plum.prefab` ほか、これまでと同じ7〜10本。

| # | 内容 | 合格条件 |
|---|---|---|
| X1 | シーンでPrefab由来の子を削除 → 一覧に出る | 名前・元の親・実体のPrefabパスが出る |
| X2 | **1件だけ戻す** | ツリーに復活。`m_RemovedGameObjects` が1件減る。`Plum.prefab` は無変更 |
| X3 | `plain` / `added-override-removed` で消したものは**一覧に出ない** | 出ない。画面に対象範囲が書いてある |
| X4 | Prefabモード（`Plum_kaihen`）で同じこと。入れ子の重複が出ないか | 出る・戻る・重複しない |
| X5 | **2件消して1件だけ戻す** | **もう1件は消えたまま**（＝後の変更を巻き込まない。履歴との違いの実証） |
| X6 | 一覧が古い状態で押す（すでに戻っている） | 失敗して理由が出る。**ファイル無変更** |
| X7 | 履歴に載るか・その巻き戻しができるか | `op` が記録され、履歴から巻き戻すと元（隠れた状態）に戻る |
| X8 | 戻したあとの取り直し | `structural-edit`→`hierarchy-dump`→`inspector-dump`→`screenshot` の順に積まれる |
| X9 | **初期表示の視界に入っているか**（418px幅のスクリーンショット） | 見える。初期表示のタブが変わっていない |
| X10 | 所要時間 | 実測して記録 |
| X11 | `tsc --noEmit`（backend/frontend）・`eslint .` | 既存の警告1件のみ |
| X12 | 控えからの復元 | 全ファイル sha256 一致 |

**VRChatへのアップロードはしない。実アバター `Plum Base` にも触れない。**

## 7. やらないこと（今回の範囲外）

- コンポーネントの削除オーバーライド（`GetRemovedComponents`）。同じ形で足せるが別タスク
- Prefabアセット側へ変更を適用する操作（`Apply〜`）。**アセットを書き換える方向は今回入れない**
- 一覧からの「Prefabアセットからも消す」導線（同上）
- 隠れているものをツリーの中の元の位置に薄く出すこと（ツリーの意味が変わるので別途）
