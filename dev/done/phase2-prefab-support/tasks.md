# Tasks

Vault `Human/Projects/Unibridge.md` の「Phase 2 T4: Prefab対応」の受け入れ条件を満たすことがゴール。

## Unity側
- [x] `BuildNode`をヒエラルキーパス方式にも対応させる
- [x] `DumpPrefabHierarchy`・`DumpPrefabGameObjectDetail`・`ApplyPrefabGameObjectEdit`を実装

## backend
- [x] `GET /api/prefabs`新設
- [x] 既存の3ジョブに`prefabPath`分岐を追加

## frontend
- [x] `HierarchyPanel`にシーン/Prefab種別セレクタを追加
- [x] `dumpedPrefabPath`の追跡

## 検証
- [x] curl: Prefabの階層ダンプ（Plum.prefab、Armature/Hipsボーン階層を含む）を確認
- [x] curl: Prefab内GameObjectのInspector取得・プロパティ編集→保存→再ダンプでの
      反映確認（`m_ConstrainProportionsScale`をFalse→True→Falseで確認、テスト後に復元）
- [x] **バグ発見・修正**: Prefabルート自身（`targetId=""`）を選択すると
      `-targetPath`に空文字を渡すことになり、Windows上でコマンドライン引数の
      変換時に消えてしまい、次の引数（`-quit`）を誤って値として読んでしまうバグを
      実ブラウザで発見。空文字の場合はフラグごと省略するよう修正
- [x] 実ブラウザでシーン/Prefab切り替え、Prefabルートの選択→Inspector表示までを確認
- [x] `tsc --noEmit` / `eslint .` 通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（タイリング仕上げ、Phase 2最終）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（Phase 2 T4）

| 条件 | 状況 |
|---|---|
| Prefabアセットに対してもHierarchy/Inspector表示・プロパティ編集ができる | ✅ curl・実ブラウザで確認済み（階層ダンプ・Inspector表示・編集保存すべて） |

### 次タスク（タイリング仕上げ）への申し送り

- Phase 1タスク1で「パネルのドラッグでの配置変更は理論上動くはずだが明示的な
  操作確認はしていない」という積み残しがあった。今回が実際にドラッグで
  確認する最初の機会になる
- `HierarchyPanel`は現状かなり大きくなっている（シーン/Prefab切り替え・ツリー・
  Inspector・編集フォームがすべて1コンポーネント）。タイリング仕上げの際に
  余裕があればコンポーネント分割を検討してもよい（必須ではない）
