# Findings（隠しているコンポーネントの一覧＋個別に戻す）

## 2026-08-06

検証環境: linux-host / `~/Documents/git-cloned/sample-avatar-testproj`
控え: `~/backup-verify/prefab-name-override-2026-08-06/`（`baseline-sha256.txt`、10ファイル）
前提: `dev/done/removed-override-restore/`（GameObject版。今回はその対称）

決定は `plan.md` 3章。ユーザーが選んだのは**戻すだけ（削除は入れない）/
GameObjectの一覧と同じセクション**。

---

## 1. APIはGameObject版と完全に対称だった

| API | ドキュメント（`UnityEditor.xml`） | 判定 |
|---|---|---|
| `GetRemovedComponents(prefabInstance)` | 削除されたコンポーネントの一覧 | 一覧に使う |
| `RevertRemovedComponent(instanceGameObject, assetComponent, mode)` | "Adds this removed component back on the Prefab instance." | **戻す** |
| `ApplyRemovedComponent(...)` | **"Removes the component from the Prefab Asset"** | **× 触らない** |

`RemovedComponent` は `assetComponent` と `containingInstanceGameObject` を持つので、
**「どのGameObjectから消えているか」まで一覧に出せる**。

## 2. GameObject版との唯一の設計差は「戻す先がツリーに居る」こと

| | GameObject | コンポーネント |
|---|---|---|
| 消えているもの | ツリーのノードごと | Inspectorに並ぶはずのコンポーネントだけ |
| 居場所 | **ツリーに無い** | **GameObjectはツリーに居る** |
| 戻したあとに選ぶ先 | 戻ったもの自身 | **それが付いたGameObject**（Inspectorに戻ってくる） |

どちらも結果の `newId` として返るので、frontendの処理は**1つの関数で兼ねられた**
（`restoreRemoved(row)`）。一覧も同じ列に並べ、行に種別（GameObject／コンポーネント）を出す。

## 3. 【スコープ】いまのunibridgeはこのオーバーライドを作れない

コンポーネントの削除は未実装なので、`m_RemovedComponents` が増えるのは
**Unity本体で消したとき**だけ。ユーザーの判断で**戻す側だけ**を入れた
（削除を後で入れても、この一覧はそのまま効く）。

そのため**検証データは自分で作る必要があった**。使い捨ての
`Assets/Editor/UnibridgeFixture.cs` を検証用プロジェクトに置き、
常駐Unityを落としてから `-executeMethod` で `DestroyImmediate` させて作った
（**検証後に削除済み**。unibridge本体には1行も入っていない）。
YAMLの手編集は選ばなかった——`Plum.prefab` は入れ子Prefabで、消したい
コンポーネントの参照が stripped なエントリになっており、手で書くと間違えるため。

## 4. 実測値

| 操作 | ジョブ全体 | Unity側 |
|---|---|---|
| 隠していたコンポーネントを戻す（シーン） | **0.53秒** | 517ms |
| 同（Prefab） | **0.13秒** | 120ms |

GameObject版（0.43〜0.46秒 / 0.11秒）とほぼ同じ。

## 5. 検証で確認した項目

| # | 内容 | 結果 |
|---|---|---|
| C1 | Unity本体で消したコンポーネントが一覧に出る | 型名・ついていたGameObject（`Plum/Costume_Shoes`）・実体のPrefabが出る |
| C2 | 1件だけ戻す（シーン） | Inspectorに `SkinnedMeshRenderer` が復活。**シーンのsha256がbaselineに完全復帰** |
| C3 | 1件だけ戻す（Prefab、`Plum_kaihen` の `Costume_Dress`） | 同上（`newId` はヒエラルキーパス `Costume_Dress`） |
| C4 | 一覧が古い状態で押す | 失敗して理由が出る。**ファイル無変更**・結果JSONは404 |
| C5 | 履歴に載る | `revert-removed-component` として記録。控えもあり巻き戻せる |
| C6 | GameObjectとコンポーネントが同じセクションに並ぶ | **スクリーンショットで確認**（403px幅。種別バッジ付き・初期表示の視界に入る） |
| C7 | 戻したあとの選択 | **付いていたGameObjectが選ばれ**、Inspectorに戻ったコンポーネントが出る（実ブラウザ） |
| C8 | `tsc --noEmit`（backend/frontend）・`eslint .` | 既存の警告1件のみ |
| C9 | 控えからの復元 | **10ファイルとも sha256 一致**。使い捨てスクリプトも削除済み |

**VRChatへのアップロードは一切していない。実アバター `Plum Base` にも触れていない。**

## 6. 今回やらなかったこと（申し送り）

- **コンポーネントの削除**（＝このオーバーライドを作る側）。入れるなら
  `RequireComponent` の依存・`Transform` は消せない、といった判定が新たに要る
- コンポーネントの**追加**オーバーライド（`m_AddedComponents`）を消す導線
- `Apply〜` 系（Prefabアセット側を書き換える方向）は引き続き入れない
