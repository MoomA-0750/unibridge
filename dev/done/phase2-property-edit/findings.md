# Findings（Phase 2 タスク3 作業ログ）

## 2026-07-30

### 「1件でも失敗したら全体を保存しない」設計の実証

編集は`foreach`ループで1件ずつ`SerializedProperty`に適用し、**すべて成功してから
最後にまとめて`SaveScene`を呼ぶ**構成にした。実際に「有効な編集1件＋
存在しないcomponentIndexを指す無効な編集1件」というバッチを送り、

- ジョブ自体が失敗する（`Unity exited with code 1`）
- 有効だった方の編集（`m_ReceiveShadows`）も保存されていない
  （再ダンプで元の値のままであることを確認）

ことを確認した。EARSの「保存が失敗した場合、失敗の事実を表示し変更前の値を
維持する（部分的な破損状態を作らない）」を実際の障害注入で検証できた。

### componentIndexの整合性

`DumpGameObjectDetail`は`go.GetComponents<Component>().Where(c => c != null)`で
null（missing script等）を除いた配列からダンプしている。`ApplyGameObjectEdit`側も
**全く同じ絞り込み**（`.Where(c => c != null)`）を適用してから`componentIndex`で
引くようにした。片方だけ絞り込みを忘れると、missing scriptが挟まっているGameObjectで
インデックスがずれて別のコンポーネントを編集してしまう事故になり得るため、
今回は徹底して合わせた（`phase0-testproj`の実データではmissing scriptは
発生しなかったため、このズレ自体は未実証。設計上のリスクとして記録しておく）。

### 実機・実ブラウザでの確認内容

- curl: `Body`の`SkinnedMeshRenderer.m_StaticShadowCaster`（Boolean）を
  False→True→Falseと編集し、都度再ダンプで反映を確認
- 実ブラウザ: `Body`の`Renderer Priority`（Integer）をcheckbox/number inputで
  0→5→0と編集し、「変更した1件を保存」→保存中表示→Unity実行（約25秒×2、
  保存＋確認の再ダンプ）→実際に5が反映されて表示されることを確認
- `tsc --noEmit`・`eslint .`ともにエラーなし

### 未確認・持ち越し

- Vector3等の複合型・ObjectReference・Enumの編集（今回は意図的にスコープ外とした）
- Prefabアセットに対する編集（Task 4のスコープ）
- missing script混在時のcomponentIndexズレ（設計上対処済みだが未実証）
