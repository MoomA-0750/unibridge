# Plan

## Unity側
`UnibridgeTools.cs`に`DumpGameObjectDetail`を追加。
`-targetId <GlobalObjectId文字列>`で対象を指定し、
`GlobalObjectId.GlobalObjectIdentifierToObjectSlow`で逆引きする。
各コンポーネントは`SerializedObject`+`SerializedProperty.NextVisible(false)`で
直下の可視プロパティのみを列挙し、型ごとに人間可読な文字列へ変換する
（Vector3→`(x, y, z)`、ObjectReference→参照先の名前、Enum→表示名、等）。
深いネスト（配列の中身等）へは再帰しない。

## backend
- `jobs/types.ts`に`inspector-dump`（`targetId`必須）を追加
- `jobs/worker.ts`に対応するcase追加
- `routes/inspector.ts`新設（`GET /api/inspector`）

## frontend
- `HierarchyPanel`の`TreeNode`にクリック選択を追加（同一パネル内、
  ツリーの下にInspectorセクションを表示。パネルをまたぐ状態共有を避けた）
- 選択時に`inspector-dump`ジョブを投入→SSEで完了待ち→`GET /api/inspector`取得→表示

## 検証
- curlで実際のVRCAvatarDescriptor等のプロパティが正しくダンプされることを確認
- 実ブラウザでGameObject選択→Inspector表示のend-to-endを確認
