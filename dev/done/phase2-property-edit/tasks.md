# Tasks

Vault `Human/Projects/Unibridge.md` の「Phase 2 T3: プロパティ編集」の受け入れ条件を満たすことがゴール。

## Unity側
- [x] `PropertyEntry`に`path`・`type`・`editable`を追加
- [x] `ApplyGameObjectEdit`メソッドを追加（1件でも失敗したら保存しない設計）

## backend
- [x] `jobs/types.ts`・`jobs/worker.ts`に`apply-edit`ジョブを追加
      （編集内容は一時JSONファイル経由でUnityへ渡す）
- [x] `routes/jobs.ts`の投入スキーマに追加

## frontend
- [x] `HierarchyPanel`のInspectorに編集可能なプロパティの入力コントロールを追加
- [x] 保存ボタン・保存中表示・保存成功後の再取得

## 検証
- [x] curl: Boolean（`m_StaticShadowCaster`）を編集→保存→再ダンプで反映確認
- [x] curl: 一部無効な編集を含むバッチを送信し、**全体が失敗して何も保存されない**
      ことを確認（有効だった方の編集（`m_ReceiveShadows`）も変更されていないことまで確認）
- [x] 実ブラウザでcheckbox（Boolean）・number input（Integer, Renderer Priority）の
      編集→保存→Unity経由での再取得表示までのend-to-endを確認
- [x] テストで変更した値はすべて元に戻して`phase0-testproj`をクリーンな状態に復元
- [x] `tsc --noEmit` / `eslint .` 通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（Prefab対応）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（Phase 2 T3）

| 条件 | 状況 |
|---|---|
| プロパティ値を変更し保存を指示するとUnity経由でシーンに反映・保存される | ✅ curl・実ブラウザで確認済み |
| 保存失敗時は失敗の事実を表示し変更前の値を維持する（部分的破損を作らない） | ✅ 無効な編集を含むバッチで実証済み。全体が失敗し、有効な方の編集も保存されなかった |
| 構造的な変更（GameObject/コンポーネントの追加削除）はスコープ外 | ✅ Integer/Boolean/Float/Stringのプロパティ値編集のみに限定 |

### 次タスク（Prefab対応）への申し送り

- `TryLoadScene`・`DumpHierarchy`・`DumpGameObjectDetail`・`ApplyGameObjectEdit`は
  いずれも`EditorSceneManager`ベースでシーンを前提にしている。Prefab対応では
  `PrefabUtility.LoadPrefabContents`/`SaveAsPrefabAsset`等、別のAPI系統を使う必要がある
- GlobalObjectIdはPrefabアセット内のGameObjectに対しても機能するはずだが未検証。
  Prefabモードで開いた場合の挙動を実機で確認すること
- `HierarchyPanel`のシーン選択ドロップダウンは「シーンのみ」を対象にしている
  （`GET /api/scenes`）。Prefabアセット一覧を取得する仕組みが別途必要になる
