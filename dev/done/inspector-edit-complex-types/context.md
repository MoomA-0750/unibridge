# Inspectorで複合型のプロパティを編集できるようにする — context

ユーザーの申告（2026-08-02）:

> inspectorで情報を表示することはできても、編集ができないというのがあり、
> これを編集できるようにしてほしいです

一次情報源は Vault `Human/Projects/Unibridge.md`。
**このタスクは着手時にplan.md / tasks.md を書き起こすところから始める。**

## 現状（2026-08-02時点でコードを読んで確認した事実）

**編集の仕組み自体はPhase 2タスク3で入っていて動いている。**
編集できないのは**型で絞っているから**で、壊れているわけではない。

| 場所 | 何をしているか |
|---|---|
| `unity-editor/UnibridgeTools.cs:558` `IsEditableType()` | **Integer / Boolean / Float / String だけ** `editable = true` |
| 同 `:846` `ApplyEditToProperty()` | 書き戻しも同じ4種類だけ |
| 同 `:482`〜 `FormatValue()` | 表示は Vector2/3/4・Quaternion・Color・ObjectReference・Enum・LayerMask・Rect まで対応済み |
| `packages/frontend/app/components/HierarchyPanel.tsx:206` | `prop.editable` が false のプロパティは**ただの文字列として表示** |

つまり**読めるが直せない**のは次の型:

- **Vector3**（`m_LocalPosition` / `m_LocalScale`。位置・スケールが直せないのが一番痛い）
- **Quaternion**（`m_LocalRotation`。UIとしてはオイラー角で出す方が親切）
- **Color**・**Enum**・**LayerMask**・**ObjectReference**（マテリアルや参照の差し替え）
- Vector2 / Vector4 / Rect / ArraySize / Generic

この絞り込みは**Phase 2タスク3の時点で意図的に決めた申し送り**
（`dev/done/phase2-property-edit/context.md`「複合型は今回は読み取り専用のまま」）。
今回それを外す。

## 着手時に決めること

- **どの型からやるか。** 効きが大きいのは Vector3（Transform）→ Enum → Color の順。
  **ObjectReference は別物**（GUID/InstanceIDでの参照解決とアセット選択UIが要る）なので、
  同じタスクに混ぜるかは要判断
- Quaternion をオイラー角で見せる場合、**表示（`FormatValue`）と書き戻しの往復で
  値がずれないか**を実測で確認すること
- 複合型の入力UI（x/y/z を3つ並べるのか、1行のテキストか）

## 守ること（Phase 2から引き継いでいる方針）

- **1件でも失敗したら保存しない**（部分的な破損を作らない。EARS T3）
- **楽観的更新をしない。** 保存後にInspectorを取り直して実際の結果を見せる
- 表示中のツリー/Inspectorの由来シーン（`dumpedScenePath`）を使う。
  シーン選択ドロップダウンの現在値ではない（Phase 2タスク2の教訓）
- 編集が成功したら自動プレビューが撮り直す導線は既にある（`AutoPreviewContext`）

## 検証環境

- linux-host（Fedora Linux 44）。`~/Documents/git-cloned/sample-avatar-testproj`
- **アセットファイルは動かさない**（`.meta` 再生成でGUIDが変わる事故がある）
- 検証で書き換えたシーン/Prefabは sha256 一致で復元すること
