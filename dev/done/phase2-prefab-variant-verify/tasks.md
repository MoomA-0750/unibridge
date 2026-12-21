# Tasks

Phase 2タスク4の積み残し「Prefab Variant・入れ子Prefabは未検証」を、
実アバター`sample-avatar-testproj`で検証する。

## 受け入れ条件（EARS記法）

- WHEN Prefab VariantをHierarchy表示した時、THE システム SHALL ベースPrefab由来の
  GameObjectとVariant独自の変更を反映した階層を表示する
- WHEN 入れ子Prefabインスタンスを含むPrefabを表示した時、THE システム SHALL
  入れ子インスタンス内部のGameObjectも階層に含める
- WHEN Variant上でオーバーライドされたプロパティをInspector表示した時、
  THE システム SHALL ベース側の値ではなくVariantで有効な値を表示する
- WHEN 入れ子/Variant上のGameObjectのプロパティを編集・保存した時、
  THE システム SHALL その変更を対象のPrefabアセットに正しく反映する
- IF 編集がベースPrefabを意図せず書き換える等の副作用を持つ場合、
  THEN THE 検証 SHALL それを検出して記録する

## 調査

- [x] `PrefabUtility`で全Prefabの種別・ベース・入れ子インスタンスを分類
      → `Assets/`配下6件中5件がVariant、3段のVariantチェーンと
        Variant+入れ子の複合ケースが存在することを確認（context.md参照）
- [x] タスク4が使った`Plum.prefab`自体がVariantだったことを確認

## 検証: 読み取り

- [x] 3段Variantチェーンの末端`Plum_kaihen_kisekae.prefab`の階層ダンプ → 206ノード
- [x] Variant+入れ子の複合ケース`Plum-edit-base.prefab`の階層ダンプ → 277ノード
- [x] 入れ子インスタンス内部のGameObjectが階層に含まれるか
      → **含まれる。入れ子の入れ子まで展開される**
- [x] Regular+入れ子の`FaceEmoPrefab.prefab`の階層ダンプ → 6ノード
- [x] ヒエラルキーパス方式のidが入れ子でも衝突せず一意か → **全ダンプでid重複0件**
- [x] Variantチェーンの各段で階層の差分が正しく出るか
      → kisekaeでApron_Ribbon系65ノードが消える差分を確認

## 検証: Inspector・編集

- [x] 入れ子インスタンス内部のGameObjectのInspector取得
      → Variant→入れ子→入れ子の3段越しでModular Avatarコンポーネントまで取得成功
- [x] Variantでオーバーライドされた値が正しく読めるか → **対照実験で実証**
- [x] 入れ子/Variant上でのプロパティ編集→保存→再ダンプでの反映確認
      → `m_ReceiveShadows`がVariantの新規オーバーライドとして正しく記録された
- [x] **編集がベースPrefabに波及していないこと**の確認
      → **Plum_kaihen=False / Plum(ベース)=True / kisekae(下流)=False**。
        ファイル上も`Plum_kaihen.prefab`のみ変更、`Plum.prefab`は無変更
- [x] テストで変更した値は必ず元に戻す → `git checkout`で復元、差分無しを確認

## まとめ

- [x] 結果を`findings.md`に記録
- [x] 使い捨ての調査スクリプト`PrefabSurvey.cs`を削除して検証用プロジェクトを片付ける
- [x] Vault側に反映

### 受け入れ条件の充足状況

| 条件 | 状況 |
|---|---|
| Variantの階層をベース由来＋独自変更を反映して表示 | ✅ 3段チェーンで構造差分を確認 |
| 入れ子インスタンス内部のGameObjectも階層に含める | ✅ 入れ子の入れ子まで確認 |
| Variantで有効な値を表示（ベース値ではなく） | ✅ 対照実験で実証 |
| 編集を対象のPrefabに正しく反映 | ✅ 新規オーバーライドとして記録 |
| 副作用（ベース汚染等）を検出して記録 | ✅ 汚染が起きないことを確認 |

**このタスクによるコード変更は無い**（検証の結果、既存実装が正しいと確認されたため）。

## 持ち越し・申し送り（次タスク候補）

1. **配列プロパティ（マテリアル・BlendShapeWeight）が要素数しか表示されない**。
   Variantのオーバーライドはほぼ全部が配列要素なので、
   **「このVariantが何を変えているか」がUIから分からない**。
   アバター改変ではマテリアル差し替えが作業の中心なので優先度が高い
2. **Prefab編集でgit差分が巨大化する**（1プロパティで53挿入/97削除）。
   Unityの保存時の行折り返し変更が原因でunibridge側では直せないが、
   Git操作機能を持つ以上、知らずに使うと事故になる
3. **ジョブ失敗時にUnityのログ本文がAPIに出ない**。`failedReason`は
   「Unity exited with code 1」のみで、原因は`unity.log`にしかない。
   Phase 1のEARSを満たせておらず、リモート操作という目的に反する
