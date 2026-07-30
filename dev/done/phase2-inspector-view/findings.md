# Findings（Phase 2 タスク2 作業ログ）

## 2026-07-30

### SerializedProperty経由の汎用プロパティダンプは実機で問題なく機能した

`VRCAvatarDescriptor`のような複雑なVRCSDKコンポーネントに対しても、
VRCSDKの型に一切依存せず（`Component`・`SerializedObject`という汎用APIのみで）
プロパティを正しくダンプできることを確認した。実際に取得できた例:
View Position・Lip Sync設定・Expressions Menu参照・Base Animation Layers
（`[5 件]`という配列サイズ表示）等、非常に詳細な情報が問題なく取れている。

### バグ発見: シーン選択ドロップダウンと実際のダンプ元シーンの食い違い

`HierarchyPanel`で「Body」を選択したところ、Unityが
`[UnibridgeTools] 指定されたGameObjectが見つかりません`で失敗した。
Unityログを見ると`シーンを開きます: Assets/Scene/base 1.unity`となっており、
実際に表示していたHierarchyツリーは`base.unity`由来だった
（ページ上部に「シーン: Assets/Scene/base.unity」と表示されている）。

**原因**: `selectNode()`が`submitInspectorDumpJob(node.id, selectedScene)`のように
「シーン選択ドロップダウンの現在値」を渡していたが、これはユーザーが
まだ「更新」を押していない場合、一覧の先頭シーン（アルファベット順で
`base 1`）にデフォルトされているだけで、実際に表示中のツリーがどのシーンから
ダンプされたかとは無関係だった。GlobalObjectIdは特定のシーンに紐づくため、
違うシーンを開いた状態でIDを引こうとすると当然見つからない。

**修正**: ドロップダウンの現在値ではなく、`dumpedScenePath`
（`GET /api/hierarchy`が返す、実際にダンプされたシーンのパス）を使うよう変更。
これで「今表示しているツリーと同じシーン」が常に使われるようになり、
選択したGameObjectが確実に見つかるようになった。

この教訓は次タスク（プロパティ編集・保存）にも直接関わる: 保存時も
「今のInspectorがどのシーンのものか」を明示的に追跡する必要がある。

### 実機・実ブラウザでの確認内容

- curl: アバタールート"Plum"の`VRCAvatarDescriptor`・`Animator`・`Transform`の
  プロパティが正しくダンプされることを確認
- 実ブラウザ: Hierarchyツリーで"Body"をクリック→選択ハイライト→
  「取得中…」表示→Unity実行（約25秒）→Transform・SkinnedMeshRendererの
  プロパティテーブルが表示されることを確認（バグ修正後）
- `tsc --noEmit`・`eslint .`ともにエラーなし

### 未確認・持ち越し

- 配列・ネストした構造体の中身の表示（今回は`NextVisible(false)`で
  直下のみに留めた。`[15 件]`のような件数表示のみ）
- Prefabアセットに対するInspector表示（Task 4のスコープ）
