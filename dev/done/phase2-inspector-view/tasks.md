# Tasks

Vault `Human/Projects/Unibridge.md` の「Phase 2 T2: Inspector表示」の受け入れ条件を満たすことがゴール。

## Unity側
- [x] `DumpGameObjectDetail`メソッドを追加
- [x] `SerializedProperty`の型ごとの人間可読な文字列変換（`PropertyToDisplayString`）

## backend
- [x] `jobs/types.ts`・`jobs/worker.ts`に`inspector-dump`ジョブを追加
- [x] `routes/jobs.ts`の投入スキーマに追加
- [x] `routes/inspector.ts`新設（`GET /api/inspector`）

## frontend
- [x] `HierarchyPanel`の`TreeNode`にクリック選択を追加
- [x] 選択したGameObjectのInspector表示（コンポーネント別プロパティ一覧）
- [x] 取得中・エラー時の表示

## 検証
- [x] curl: `Plum`（アバタールート、VRCAvatarDescriptor付き）のプロパティダンプを確認
      （View Position・Lip Sync・Expressions Menu等、複雑なVRCSDKコンポーネントも
      汎用的なSerializedProperty経由で正しくダンプされることを確認）
- [x] 実ブラウザでGameObject選択→Inspector表示のend-to-endを確認
      （"Body"のTransform・SkinnedMeshRendererプロパティが正しく表示されることを確認）
- [x] **バグ発見・修正**: シーン選択ドロップダウンの現在値と、実際に表示中の
      ツリーが由来するシーンが食い違うケース（ページ読み込み直後、ドロップダウンが
      一覧の先頭シーンにデフォルトされるが、キャッシュされたHierarchyは別シーン由来）
      でGameObjectが見つからずUnityジョブが失敗するバグを実機で発見。
      `dumpedScenePath`（実際にダンプされたシーン）を使うよう修正して解決
- [x] `tsc --noEmit` / `eslint .` 通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（プロパティ編集）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（Phase 2 T2）

| 条件 | 状況 |
|---|---|
| GameObject選択時、各コンポーネントのプロパティを人間可読な形式で表示 | ✅ 実ブラウザで確認済み |
| Transform（position/rotation/scale）を表示 | ✅ 確認済み |

### 次タスク（プロパティ編集）への申し送り

- 編集を実装する際は、`SerializedProperty`を書き込み用に取得し
  `serializedObject.ApplyModifiedProperties()`→シーン保存、という流れになる
- 型ごとの文字列→値への逆変換（今回のPropertyToDisplayStringの逆）が必要になる。
  数値・文字列・bool程度の単純な型に絞ってスコープを限定するのが良さそう
  （Vaultの受け入れ条件でも「構造的な変更はスコープ外」と明記済み）
- **シーン選択の食い違いバグと同じ考え方に注意**: 編集を保存する時も、
  「今表示しているInspectorがどのシーンのものか」を明示的に追跡し、
  保存先のシーンと食い違わないようにする必要がある
- `HierarchyPanel`は既に十分複雑になってきているので、編集フォームを
  追加する際はコンポーネントを分割することも検討する
