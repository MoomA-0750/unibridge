# Plan — 隠しているコンポーネントの一覧＋個別に戻す

対象リポジトリ: unibridge / 作業機: linux-host
前提: `dev/done/removed-override-restore/`（GameObject版。今回はその対称）

---

## 0. 結論（先に書く）

**GameObject版とまったく同じ形で足せる。** APIも対称、一覧の相乗り先も同じ、
戻す操作も `structural-edit` の4つ目の `op` で済む。

## 1. 【確認済み】APIは対称（UnityEditor.xml）

| API | ドキュメント | 判定 |
|---|---|---|
| `GetRemovedComponents(prefabInstance)` | 削除されたコンポーネントの一覧 | 一覧に使う |
| `RevertRemovedComponent(instanceGameObject, assetComponent, mode)` | "Adds this removed component back on the Prefab instance." | **戻す。これを使う** |
| `ApplyRemovedComponent(...)` | **"Removes the component from the Prefab Asset"** | **× 触らない** |

`RemovedComponent` は `assetComponent` と `containingInstanceGameObject` を持つ
（＝「どのGameObjectから消えたか」まで一覧に出せる）。

## 2. 【重要】いまのunibridgeはこのオーバーライドを**作れない**

コンポーネントの削除は未実装なので、`m_RemovedComponents` が増えるのは
**Unity本体で消したとき**だけ。検証用プロジェクトにも現在1件も無い（実測）。

- 戻す側だけ作ると、**効くのはUnityで消したものに対してだけ**になる
- 検証データは自分で作る必要がある（検証用プロジェクト側に使い捨ての
  Editorスクリプトを置いて `DestroyImmediate` させ、検証後に消す）

## 3. 着手時に決めたこと（**2026-08-06 ユーザー確認済み**）

| # | 決めたこと | 内容 |
|---|---|---|
| C1 | スコープ | **戻すだけ**（コンポーネントの削除は入れない）。削除を後で入れてもこの一覧はそのまま効く |
| C2 | 一覧の置き場所 | **GameObjectの一覧と同じセクション**。行に種別（GameObject／コンポーネント）を出して区別する |

## 4. 設計（実装済み。結果は `findings.md`）

- Unity側: `CollectRemovedComponents()` をダンプに相乗り（GameObject版と同じ場所）
- `op: "revert-removed-component"`（`instanceId` + `assetId` + 対象GameObject）
- 履歴・再ダンプ・プレビュー撮り直しはGameObject版と同じ経路
