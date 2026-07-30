# Findings（Phase 2 タスク1 作業ログ）

## 2026-07-30

Phase 2着手。ユーザーに実装方式を確認し、「Unity側で情報を出力する方式」を採用
（自前YAMLパーサーは将来の選択肢として保留）。

### 技術的な確認事項

- `JsonUtility.ToJson`は、`[Serializable]`クラスのネストした配列
  （`GameObjectNode[] children`を再帰的に持つ木構造）を問題なくシリアライズできた。
  Unity公式ドキュメントには「ネストしたコレクションの制限」の記載があるが、
  今回のような「配列の中に同じ型の配列を持つクラスがネストする」再帰構造は
  実機で問題なく動作することを確認した
- `GlobalObjectId.GetGlobalObjectIdSlow(go)`はEditor拡張向けの安定したオブジェクト
  参照方式で、シーンファイルのGUID＋ローカルIDを組み合わせた文字列を返す
  （例: `GlobalObjectId_V1-2-<sceneGuid>-<fileId>-<prefabId>`）。Task 2・3で
  「どのGameObjectを選択・編集するか」を指定するキーとして使える

### 実機での確認内容

`phase0-testproj`の`base.unity`で実際にダンプを実行し、以下を確認:
- ルートに`Main Camera`・`Directional Light`・`nadena.dev.ndmf__Activator`・
  アバター本体`Plum`（`VRCAvatarDescriptor`・`PipelineManager`付き）が正しく列挙される
- `Plum`配下の`Armature`→`Hips`→`Skirt_Root`/`Spine`/`Tail`/`UpperLeg.L`/`UpperLeg.R`
  というボーン階層が正しくネストして出力される
- 衣装パーツ（`Costume_*`）や非アクティブなオプションパーツ（`Bra`・`Hair_Base`）が
  `active:false`として正しく区別される

### 設計判断: 専用トリガーエンドポイントを作らなかった

Phase 1のプレビュー撮影と同じく、ダンプの起動は既存の汎用`POST /api/jobs`
（`{name:"hierarchy-dump", scenePath}`）に相乗りさせ、`GET /api/hierarchy`は
「最後にダンプした結果を返すだけ」の薄いエンドポイントにした。これにより
`routes/jobs.ts`のSSEログストリーミングをそのまま使い回せる。

### 実ブラウザでの確認内容

- マウント時に既存の`hierarchy.json`があれば、Unityを起動せず即座にツリー表示する
  ことを確認（Unity起動を待たせない設計が機能している）
- 展開/折りたたみ（`Hips`をクリックして`Skirt_Root`等の子ノードが表示される）を確認
- 非アクティブなGameObjectが斜体グレーで視覚的に区別されることを確認

### 未確認・持ち越し

- 実際に「更新」ボタンを押してUnityを再起動するフルフローの実ブラウザ確認は、
  Phase 1のPreviewPanelで同一パターンを既に確認済みのため今回は省略した
  （curlでのジョブ実行そのものは確認済み）
- Prefabアセットに対するダンプは未対応（Task 4のスコープ）
