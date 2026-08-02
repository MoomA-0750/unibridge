# Inspectorで複合型のプロパティを編集できるようにする — plan

2026-08-02 着手。`context.md` の「着手時に決めること」をユーザーに確認して確定させた。

## 確定したスコープ（2026-08-02、ユーザーが選択）

**今回編集可能にする型:**

| 型 | 入力UI | 書き戻し |
|---|---|---|
| Vector2 / Vector3 / Vector4 | 軸ごとの number input を横に並べる | `vector2Value` / `vector3Value` / `vector4Value` |
| Quaternion | オイラー角3軸の number input | `Quaternion.Euler(x,y,z)`（+ `m_LocalEulerAnglesHint`） |
| Color | R/G/B/A の number input + 色見本 | `colorValue` |
| Enum | `<select>`（`enumDisplayNames`） | `enumValueIndex` + **読み戻し検証** |
| LayerMask | number input（生のビットマスク値） | `intValue` |

**今回やらないこと:**

- **ObjectReference**（マテリアル等の参照差し替え）。参照の解決（GUID/InstanceID）と
  アセット選択UIが要るので別タスクにする、とユーザーが決定
- Rect / ArraySize / Generic。アバター編集での必要性が低い
- 配列要素の追加・削除（構造的変更。Phase 2からのスコープ外方針を維持）

**入力UI:** 軸ごとに number input を並べる（ユーザーが選択）。1行テキストは
書式ミスで保存が落ちる余地があるため採用しない。

## 実装前に判明した設計上の問題（これはスコープに関係なく必ず直す）

**現在の `PropertyEntry.value` は表示用に丸めてある**（`PropertyToDisplayString()` が
Vector3を `F3`、Colorを `F2` で整形している）。これを編集の初期値として使うと、
**X軸だけ直したつもりでY・Zが丸め値で上書きされる**。Floatの単体プロパティも
同じ理由で既に `F3` に丸めて書き戻る潜在バグがある。

→ `PropertyEntry` に**表示用とは別のフル精度な編集用の値** `editValue` を足す。
`value`（人間が読む用）はそのまま据え置き、`editValue` だけを入力欄と
書き戻しのやり取りに使う。

丸めない浮動小数の文字列化は「往復できる最短表記」を使う:
`G1`→`G9` の順に試し、`float.Parse` で元の値に戻る最初のものを採る
（`G9` 決め打ちだと `0.3` が `0.300000012` と表示されて実用に耐えないため）。

## ワイヤ形式

`PropertyEdit.value` は今も `string` のまま。複合型はカンマ区切りで表す:

| 型 | 例 |
|---|---|
| Vector3 | `0,1.2,0` |
| Vector4 / Color | `1,0.5,0,1` |
| Quaternion | `0,90,0`（**オイラー角**。クォータニオンの4成分ではない） |
| Enum | `2`（`options` 配列の添字） |

JSONの構造を変えずに済み、backendのzodスキーマ（`value: z.string()`）も
`edits.json` 経由の受け渡しも無改修で通る。

## Quaternion（回転）の往復問題への対処

オイラー角 → クォータニオン → オイラー角は一意ではない
（`(0,0,270)` が `(0,0,-90)` 相当に化ける、ジンバルロック付近で軸が入れ替わる等）。
**表示のたびに `eulerAngles` から導出すると、Y軸だけ直したときにX・Zが勝手に動く。**

Unity本体のInspectorはこれを `Transform.m_LocalEulerAnglesHint`（ユーザーが
入力したオイラー角をそのまま保持する隠しフィールド）で解決している。同じ手を使う:

- **ダンプ時**: `m_LocalRotation` に対して兄弟の `m_LocalEulerAnglesHint` が存在し、
  かつ `Quaternion.Euler(hint)` が実際の回転と一致するなら、**hintの値を
  `editValue` に使う**（一致しない場合のみ `eulerAngles` から導出する）
- **書き戻し時**: `quaternionValue = Quaternion.Euler(x,y,z)` と同時に、
  `m_LocalEulerAnglesHint` があればそこにも `(x,y,z)` をそのまま書く

`m_LocalEulerAnglesHint` を持たないQuaternionプロパティ（Transform以外）は
`eulerAngles` 経由のみ。**この往復が実際にずれないかは実機で測る**（tasks.md 手順4）。

## Enumの書き戻しを「読み戻して検証」する理由

`[Flags]` 付きの列挙型では `enumValueIndex` の意味が変わる（添字ではなくなる）。
`SerializedProperty` から `[Flags]` かどうかを確実に判定するAPIは無く、
Rendererのような**ネイティブ実装のコンポーネントはリフレクションでも
フィールド型を引けない**（managed側に実体が無いため）。

そこで判定を諦め、**書いた直後に `enumValueIndex` を読み戻して要求した添字と
一致するか確認する**。一致しなければ例外を投げる。このプロジェクトの
「1件でも失敗したら保存しない」設計に乗るので、**判定を外した場合でも
壊れた値が保存されることはなく、失敗として画面に出る**。

## 変更するファイル

| ファイル | 変更内容 |
|---|---|
| `unity-editor/UnibridgeTools.cs` | `PropertyEntry` に `editValue` / `options` を追加。`PropertyToEditString()`・`FloatToRoundTrip()` を新設。`IsEditableType()` を拡張。`ApplyEditToProperty()` に複合型を追加（シーン版・Prefab版で共用済み） |
| `packages/frontend/lib/types.ts` | `PropertyEntry` に `editValue?` / `options?` |
| `packages/frontend/app/components/HierarchyPanel.tsx` | `PropertyInput` を型ごとに分岐（多軸 number / select / checkbox / text）。保存前のクライアント側バリデーション |
| `packages/frontend/app/ui.module.css` | 多軸入力の並び・色見本のスタイル |

**backend（`routes/jobs.ts`・`jobs/worker.ts`・`jobs/types.ts`）は無改修。**
`value` が文字列のままなので通る。型コメントだけ実態に合わせて直す。

## 守ること（Phase 2から引き継ぎ・再掲）

- **1件でも失敗したら保存しない。** 複合型のパース失敗も例外にして
  `SaveScene` / `SaveAsPrefabAsset` の前で止める
- **楽観的更新をしない。** 保存後に必ずInspectorを取り直して実際の値を出す
- `dumpedScenePath` / `dumpedPrefabPath` を使う（ドロップダウンの現在値ではない）
- **検証で書き換えたシーン/Prefabは sha256 一致で復元する**

## 受け入れ条件（EARS）

- **E1**: WHEN ユーザーがInspectorでVector2/3/4・Quaternion・Color・Enum・LayerMaskの
  プロパティを変更し保存を指示した時、THE システム SHALL Unity経由でシーン/Prefabに
  反映し保存する
- **E2**: THE システム SHALL 編集の初期値に**表示用に丸めた値ではなくフル精度の値**を使う
  （1軸だけ変更したとき、他の軸の値が変化しないこと）
- **E3**: WHEN ユーザーが回転（Quaternion）をオイラー角で編集した時、THE システム SHALL
  保存・再取得後に**入力した値をそのまま表示する**（往復で値が変わらない）
- **E4**: IF 編集値が数値として解釈できない、または列挙型の書き戻しが検証に失敗した場合、
  THEN THE システム SHALL 保存を中断し、**変更前の値を維持する**（部分的な破損を作らない）
- **E5**: THE システム SHALL ObjectReference・Rect・Generic を引き続き読み取り専用として扱う
