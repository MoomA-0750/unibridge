# Tasks — プロジェクトに入っているエディタ拡張を unibridge から使う

決定事項は `plan.md`。着手前の事実は `context.md`。

## 0. 準備

- [x] ブランチを分ける（`feat/editor-tool-integration`）
- [x] インストール済みパッケージの入口（`[MenuItem]` / `[AddComponentMenu]`）を全部拾って分類する
- [ ] Q1〜Q4 をユーザーに確認する（`plan.md` 5章）
- [ ] 検証対象を `Assets` の外へコピーして控える
- [ ] Vault `Human/Projects/Unibridge.md` のマージ衝突マーカーを直す（context.md 4章）

## 1. 事前の実測（ここで前提が崩れたら設計をやり直す）

- [ ] **常駐（batchmode）の Unity から MA/NDMF の型が見えるか**を確かめる
      （`Type.GetType("nadena.dev.ndmf.AvatarProcessor, nadena.dev.ndmf.editor")`）
- [ ] `TypeCache.GetTypesDerivedFrom<Component>()` が batchmode で MAの40件を返すか
- [ ] `[AddComponentMenu]` のパスが実際に取れるか（付いていない拡張がどれくらいあるか）
- [ ] **NDMF `ManualProcessAvatar` が batchmode で通るか**（`context.md` 3章の罠が再現するか）
      → 落ちるなら D8 は GUIモード送りになり、応答が数十秒になる

## 2. 種類A: コンポーネントの追加・削除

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

## 3. 種類B: 公開APIの一発実行

- [ ] `ToolAction` の表と `ListToolActions` / `RunToolAction`（D7）
- [ ] NDMF Manual bake（`CanProcessObject` で先に検証する）
- [ ] MA Setup Outfit（`ValidateSetupOutfit` 相当を先に通し、エラーウィンドウの経路に入らない）
- [ ] bake → 生成物を選択 → プレビュー撮影 の導線（D8）
- [ ] 入っていないツールはカタログに出ないことを確認する

## 4. 種類C: メニュー項目（Q2次第。既定は後回し）

- [ ] `ListMenuItems` / `ExecuteMenuItem`（専用の短い上限つき）
- [ ] コマンドパレットの供給源として設計する（D10）

## 5. 仕上げ

- [ ] `findings.md` に実測と踏んだ罠を書く（**作業の区切りごとに逐次**）
- [ ] Vault `Human/Projects/Unibridge.md` に節を足す
- [ ] `dev/active` → `dev/done` へ移し、参照を張り替える
