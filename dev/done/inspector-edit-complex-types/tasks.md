# tasks — Inspectorで複合型のプロパティを編集できるようにする

`plan.md` の順に進める。1セッション1タスク（このタスク全体で1セッション）。

## 1. Unity側: フル精度の編集用の値を出す

- [x] `FloatToRoundTrip(float)` を追加（`G1`→`G9` で最短の往復可能表記を選ぶ。
      **1周目は指数表記を弾く** — `G1` は `-10` を `-1E+01` にしてしまう）
- [x] `PropertyToEditString(SerializedProperty)` を追加
      （Vector2/3/4・Quaternion・Color はカンマ区切り、Enumは添字、その他は素の値）
- [x] `PropertyEntry` に `editValue`（フル精度）と `options`（Enumの選択肢）を追加
- [x] `m_LocalRotation` は `m_LocalEulerAnglesHint` を優先して使う（一致確認つき）。
      表示用と編集用で必ず同じ値になるよう `QuaternionToEuler()` に集約した
- [x] `m_LocalEulerAnglesHint` 自体はダンプから除外（回転編集で一緒に更新する内部情報）
- [x] `IsEditableType()` に Vector2/3/4・Quaternion・Color・Enum・LayerMask を追加

## 2. Unity側: 複合型の書き戻し

- [x] `ApplyEditToProperty()` に Vector2/3/4・Quaternion・Color・Enum・LayerMask を追加
- [x] Quaternionは `Quaternion.Euler` +（あれば）`m_LocalEulerAnglesHint` も更新
      （`prop.serializedObject.FindProperty` で兄弟を引けるため引数追加は不要だった）
- [x] Enumは書いた直後に `enumValueIndex` を読み戻して検証、不一致なら例外
- [x] パース失敗は例外にする（保存前に止まることを実機で確認）

## 3. frontend

- [x] `PropertyEntry` 型に `editValue?` / `options?` を追加
- [x] `PropertyInput` を型ごとに分岐:
      Boolean=checkbox / Integer・Float・LayerMask=number / String=text /
      Vector2/3/4・Quaternion=軸ごとのnumber / Color=RGBA number + 色見本 / Enum=select
- [x] 入力の初期値は `editValue ?? value`（丸めた `value` は使わない）
- [x] 1軸だけ変えたとき他の軸の値を保持する（保留値をパースして該当成分だけ差し替え）
- [x] 保存前にクライアント側で数値バリデーション。不正なら保存させずに理由を出す
      （文言は内部名ではなく画面上の表示名を使う）
- [x] CSS（軸ラベル付きの横並び・色見本）

## 4. 実機検証（linux-host・sample-avatar-testproj）

- [x] Transform の Local Position を1軸だけ変更 → 変更した軸だけが変わり
      他の軸のフル精度が保たれることを確認（E2）
- [x] Local Rotation のオイラー角往復を4ケース実測（E3）。
      `0,90,0` / `0,0,270` / `90,30,0` / `-45,400,10` すべて一致。
      **hintを持たないQuaternion（`lipSyncJawOpen`）は `-90`→`270` と表記が変わる**
      （同じ回転で累積しない。findings.md 参照）
- [x] Color / Enum / LayerMask / Vector2 を1バッチで編集 → 反映確認
- [x] VRCAvatarDescriptor（VRCSDKのコンポーネント）の ViewPosition・lipSync も確認
- [x] **障害注入**: 3ケースとも保存が中断し、同バッチの有効な編集も
      保存されていないことを確認（E4）
- [x] Prefab側でも同じ経路が通ることを確認（`ApplyPrefabGameObjectEdit`）
- [x] 実ブラウザで編集→保存→再取得と、保存前チェックの表示を確認
- [x] `tsc --noEmit` / `eslint .`
- [x] Prefabは sha256 一致で復元（`1f7378f0…`）
- [x] シーンを復元 — ただし**セッション前の未コミット差分まで巻き戻した**
      （findings.md 7. 参照。復旧不能）

## 5. 記録・片付け

- [x] `findings.md` に実測結果（特にQuaternionの往復）を書く
- [x] Vault `Human/Projects/Unibridge.md` を更新（完了メモ・次の候補）
- [x] `dev/active/inspector-edit-complex-types/` → `dev/done/` へ移動
- [x] コミット（ワーキングツリーをクリーンにする）
