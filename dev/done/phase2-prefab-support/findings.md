# Findings（Phase 2 タスク4 作業ログ）

## 2026-07-31

### GlobalObjectIdの代わりにヒエラルキーパスを採用した判断

`PrefabUtility.LoadPrefabContents`が返すルートは一時的な非保存シーンの
GameObjectであり、`GlobalObjectId.GetGlobalObjectIdSlow`の安定性が未検証だった。
Prefabは毎回のUnity起動でゼロから読み込み直すため（バッチモードでプロセスをまたいだ
状態保持はしない設計）、GlobalObjectIdのような「シーンをまたいでも安定した参照」は
そもそも不要で、**ヒエラルキーパス（ルートからの相対パス、ルート自身は""）**という
単純な方式で十分だった。既存の`BuildNode`にモード切り替え引数を1つ足すだけで
両対応でき、`DumpComponentProperties`・`ApplyEditToProperty`はGameObject/Component
単位の処理なので無改修で再利用できた。

### バグ発見: 空文字のコマンドライン引数がWindowsで消える

Prefabルート自身（`targetId = ""`）を選択すると、backendは
`-targetPath ""`（空文字を値として）Unityに渡していたが、実際に実行すると
Unity側の`GetArg("-targetPath")`が次の引数`-quit`を返してしまい、
「指定されたGameObjectが見つかりません: -quit」というエラーになった。

原因はNode.jsの`spawn`がWindows上でコマンドライン文字列を組み立てる際、
空文字列の引数が実質的な内容を持たないため、後続の`-quit`とうまく区別されず
消えてしまうことだと考えられる（Windowsのコマンドラインは配列ではなく1本の
文字列であり、空文字を正しくクォートして区別する処理に何らかの抜けがあった）。

**修正**: `targetId`が空文字の場合、`-targetPath`フラグ自体を渡さないようにした
（C#側は`GetArg("-targetPath") ?? ""`で未指定時に既に""にフォールバックする
実装だったため、フラグを省略するだけで正しく動作する）。この教訓は
「空文字をコマンドライン引数の値として渡すのは避け、フラグ自体を省略する」
という一般的な注意点として次回以降も意識すべき。

### 実機・実ブラウザでの確認内容

- curl: `Plum.prefab`の階層ダンプで、`Armature/Hips/Skirt_Root/...`という
  ヒエラルキーパスが正しく生成されることを確認
- curl: `Armature/Hips`の`m_ConstrainProportionsScale`（Boolean）を
  False→True→Falseと編集し、都度再ダンプで反映を確認
- 実ブラウザ: シーン/Prefab種別セレクタの切り替え、Prefabルート"Plum"自身の
  選択→Inspector表示（Transform・Animatorのプロパティ、編集可能な
  checkbox/text入力を含む）まで確認。上記のバグ発見・修正もこの過程で行った

### 未確認・持ち残し

- Prefabモードでの実際のプロパティ編集→保存の実ブラウザ操作（curlでは確認済みだが、
  Task 3の時のようなUIからの実クリック編集は今回は省略した。ロジック自体は
  Task 3と共通のコンポーネントを使っているため、curl確認で十分と判断）
- ネストしたPrefab（Prefab Variant、Prefab内Prefab）の扱いは未検証
