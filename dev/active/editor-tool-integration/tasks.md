# Tasks — プロジェクトに入っているエディタ拡張を unibridge から使う

決定事項は `plan.md`。着手前の事実は `context.md`。

## 0. 準備

- [x] ブランチを分ける（`feat/editor-tool-integration`）
- [x] インストール済みパッケージの入口（`[MenuItem]` / `[AddComponentMenu]`）を全部拾って分類する
- [x] 方針を「グローバルに効くものだけ。個別対応は拡張機能の口へ」に確定（`plan.md` 0章）
- [ ] 検証対象を `Assets` の外へコピーして控える
- [ ] Vault `Human/Projects/Unibridge.md` のマージ衝突マーカーを直す（context.md 4章）

## 1. 事前の実測（ここで前提が崩れたら設計をやり直す）

- [ ] `TypeCache.GetTypesDerivedFrom<Component>()` が batchmode で MAの40件を返すか
- [ ] `[AddComponentMenu]` のパスが実際に取れるか（付いていない拡張がどれくらいあるか）
- [ ] `TypeCache.GetMethodsWithAttribute<MenuItem>()` と `Menu.GetEnabled` が batchmode で効くか
- [ ] **NDMF の Manual bake が batchmode のメニュー実行で通るか**（`context.md` 3章の罠が再現するか）
      → 落ちるならL2の一部はGUIモード送りになり、応答が数十秒になる
- [ ] `EditorUtility.DisplayDialog` を出すメニュー項目が batchmode でどうなるか（返るのか固まるのか）

## 2. L1: コンポーネントの追加・削除（ツール個別のコード0行）

### Unity側（`unity-editor/UnibridgeTools.cs`）
- [ ] `ListComponentTypes` → `component-types.json`（型名・アセンブリ修飾名・メニューパス・パッケージ）
- [ ] `AddComponentToGameObject`（シーン）/ `AddComponentToPrefab`（Prefab）
- [ ] `RemoveComponentFromGameObject` / `RemoveComponentFromPrefab`（D5: 依存を先に調べる）
- [ ] 結果JSONに `newComponentIndex` を足す（D4）
- [ ] 常駐のディスパッチ表（`ResolveMethod`）に登録
- [ ] 検証用プロジェクトの `Assets/Editor/` へコピー

### backend
- [ ] `jobs/types.ts`: `structural-edit` に `op: "add-component" | "remove-component"`
- [ ] `jobs/worker.ts`: シーン／Prefabの分岐。実行前に結果JSONを消す
- [ ] `routes/jobs.ts`: zodスキーマ
- [ ] `GET /api/component-types`（カタログ）
- [ ] 履歴（`beginHistoryEntry` / `finishHistoryEntry`）に載せる（D6）

### frontend
- [ ] `lib/types.ts` / `lib/api.ts`
- [ ] Inspectorパネルに「Add Component」（メニューパスの木＋絞り込み）
- [ ] 各コンポーネント欄に「取り外す」（消せない理由を出す）
- [ ] 追加後: Inspectorを取り直し → `newComponentIndex` の欄を開く → `requestRecapture()`

### 検証（実アバターで）
- [ ] MA Merge Armature を足して `mergeTarget.referencePath` を設定できる
- [ ] MA Menu Installer / MA Menu Item を足して構成できる
- [ ] 付けた MA を取り外して、履歴から巻き戻せる

## 3. L2: メニュー項目の列挙と実行（ツール個別のコード0行）

- [ ] `ListMenuItems`（`TypeCache.GetMethodsWithAttribute<MenuItem>()` + `Menu.GetEnabled`）
- [ ] `RunMenuItem`（実行前に `Selection.activeGameObject` を立てる。D8）
- [ ] メニュー実行専用の短い上限と、「戻ってこなかった」の記録（D10）
- [ ] NDMF bake → 生成物を選択 → プレビュー撮影 の導線
- [ ] コマンドパレットの供給源として設計する（D11）

## 4. L3 / L4（別判断。ここでは着手しない）

- [ ] L3をやるかの判断材料を揃える（GUIモードの常駐が成立するか／ホストがLinuxか。D13）
- [ ] L4はL1・L2を実際に使って具体的な欠けが出てからにする（D14の方針）

## 5. 仕上げ

- [ ] `findings.md` に実測と踏んだ罠を書く（**作業の区切りごとに逐次**）
- [ ] Vault `Human/Projects/Unibridge.md` に節を足す
- [ ] `dev/active` → `dev/done` へ移し、参照を張り替える
