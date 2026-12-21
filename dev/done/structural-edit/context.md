# 構造的な変更（GameObject／コンポーネントの追加・削除）— context

ユーザーの要望: **ブラウザから「衣装を着せる」等の実際の改変作業ができるようにする。**
Phase 2から**意図的にスコープ外**にしてきた唯一の領域で、
アップロード連携が完結したいま、ブラウザだけで改変を完結させるために残っている最大の穴。

一次情報源は Vault `Human/Projects/Unibridge.md`。
**このタスクは着手時に plan.md / tasks.md を書き起こすところから始める。**

## 1. いま何ができて、何ができないか（コードを読んで確認済み・2026-08-03）

| できること | 実装 |
|---|---|
| GameObject階層の表示（シーン／Prefab） | `DumpHierarchy` |
| コンポーネントのプロパティ表示 | `DumpGameObjectDetail` |
| 値の編集（単純型・複合型・Enum・参照） | `ApplyGameObjectEdit` |
| BlendShapeの検索・絞り込み | frontend |
| PC / Quest へのアップロード | `UnibridgeUpload.cs` |

**できないこと: GameObjectやコンポーネントを増やす・減らす・動かす。**
`ApplyGameObjectEdit` は `componentIndex` + `propertyPath` で
**既存の `SerializedProperty` に値を書く**だけの作り。

## 2. 【最重要】これまでの編集と決定的に違う点

これまでの編集は**対象が必ず存在した**（`GlobalObjectId` かヒエラルキーパスで指せる）。
構造的な変更は**操作そのものが識別子を変える**:

- シーンでは `GlobalObjectId`、Prefabでは**ヒエラルキーパス**を使い分けている
  （Phase 2 タスク4の判断）。**追加・削除・移動はパスを壊す**
- 「1件でも失敗したら全体を保存しない」（Phase 2からの方針）を、
  **複数の構造変更が混ざったバッチ**でどう成立させるか決める必要がある

**ここが今回の設計の核心。** 値の編集の延長で考えると必ず破綻する。

## 3. 着手時に決めること（planに書いてからユーザーに確認する）

- **最初の縦切りをどこまで絞るか。** 推奨は「**Prefabをアバターの配下に追加する**」1点
  （`PrefabUtility.InstantiatePrefab` + 親の指定）。削除・コンポーネントの追加削除・
  並べ替えは次に回す
- **追加したGameObjectをどう指すか**（追加直後にInspectorを開けるようにするか）
- **どのPrefabを追加できるようにするか**（`GET /api/prefabs` は既にある）
- **UIの入り口**（Hierarchyの右クリック相当か、専用のボタンか）
- 実アバターを触るのか、使い捨てのシーンでやるのか

## 4. 絶対に守ること

- **検証で書き換えるシーン/Prefab/マテリアルは、先に内容そのものを `Assets` の外へ
  コピーして控えること。** `git checkout` は「HEADに戻す」であって「検証前に戻す」ではない
- **アセットファイルを退避しないこと**（`.meta` が再生成されGUIDが変わる事故）
- **実行中のジョブがあるときにbackendのコードを触らないこと。**
  `tsx watch` が再起動してBullMQがジョブを頭から再実行し、Unityが孤児として残る
  （2026-08-03に実際にやらかした）
- **常駐Unityが開いているシーンは、こちらが保存を指示していなくても
  ドメインリロード時に書き換わりうる。** セッションをまたぐ基準値は都度控え直す
- **UIを足したらスクリーンショットで「初期表示の視界に入っているか」を見ること**
- **性能をrAFで測らないこと**（`visibilityState==='hidden'` のタブでは発火しない）

## 5. 直前のセッション（Quest対応）からの申し送り

- **SSEが無言で切れる根本原因は未解明。** `followJob` に保険のポーリングを入れて
  症状（パネルが固まる・ログが途中で切れる）は消してあるが、
  **なぜブラウザ側の接続だけが止まるのかは分かっていない**。curlでは再現しない。
  詳細は `dev/done/quest-android/findings.md` 8章
- **UIの細かい使い勝手の指摘は、ユーザーが実際に使ってまとめて出す方針**（2026-08-03決定）。
  先回りで直さない。ただし**「画面が嘘をつく」類は別扱い**で、気づいたらその場で直す
- 進捗表示がパネルの一番下にあり初期表示では見えない件は、上の方針で後回し
- `sample-avatar-testproj` に **Quest対応マテリアル6枚を残してある**
  （`Assets/Amatousagi/Plum/Material/Quest/`）。再びQuestに上げたくなったら
  `findings.md` 5章のGUID対応表で `Plum.fbx.meta` の再マップを貼り直せばよい

## 6. 検証環境

- linux-host（Fedora Linux 44、hostname: linux-host）
- Redis: podmanコンテナ `unibridge-redis`（`podman start unibridge-redis`）
- backend: `pnpm dev:backend`（:3001） frontend: `pnpm dev:frontend`（:3000）
- 検証用プロジェクト: `~/Documents/git-cloned/sample-avatar-testproj`
- Unity: `~/Unity/Hub/Editor/2022.3.22f1/Editor/Unity`（Androidモジュール導入済み）
- **`unity-editor/*.cs` を変えたら検証用プロジェクトの `Assets/Editor/` にコピーすること**
