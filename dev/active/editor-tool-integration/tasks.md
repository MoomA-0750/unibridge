# Tasks — プロジェクトに入っているエディタ拡張を unibridge から使う

決定事項は `plan.md`。着手前の事実は `context.md`（**6章がレビューで判明した欠け**）。

## 0. 準備

- [x] ブランチを分ける（`feat/editor-tool-integration`）
- [x] インストール済みパッケージの入口（`[MenuItem]` / `[AddComponentMenu]`）を全部拾って分類する
- [x] 方針を「グローバルに効くものだけ。個別対応は拡張機能の口へ」に確定
- [x] 独立した3体のサブエージェントにプランをレビューさせ、指摘を `context.md` 6章に反映
- [x] 検証対象を `Assets` の外へコピーして控える（`backup-before-probe/`。git HEADも記録）
- [x] Vault `Human/Projects/Unibridge.md` のマージ衝突マーカーを直す（`context.md` 4章）
- [x] 実測用プローブを書く（`probe/UnibridgeProbe.cs`。S1〜S14）

## 1. 事前の実測（ここで前提が崩れたら設計をやり直す）

**最優先。この2つの答えが出るまでL2の実装に入らない:**

- [ ] **NDMF Manual bake を実行した直後に `DumpHierarchy` を1回叩き、bake結果が残るか消えるか**
      （`plan.md` D26。今回いちばん重要な実測）
- [x] メニュー実行中に別接続から `/ping` が返るか（D19）
      → **ソースだけで確定。`findings.md` F1**。受け口は1スレッドで `HandleDaemonClient` を
      ループ内直呼び、しかも `ReceiveTimeout` 無し。黙った接続1本で常駐が永久に固まり、
      backendの3秒pingが外れて**動作中のUnityをSIGKILLする**

### L1 のための実測
- [ ] `TypeCache.GetTypesDerivedFrom<Component>()` が batchmode で MA の件数を返すか
- [ ] `[AddComponentMenu("")]` の型が列挙に出るか、属性値が空文字として取れるか（実測17件ある）
- [ ] Editorアセンブリ定義のComponentをシーンに付けて保存し、再オープンで何が起きるか
- [ ] `GameObject.AddComponent` / `ObjectFactory.AddComponent` / `Undo.AddComponent` の
      どれが `Reset()` を呼ぶか。そのとき MA の `IsResetFromInspector()` が何を返すか（6章A-3）
- [ ] `[RequireComponent]` に守られたコンポーネントへの `DestroyImmediate` の戻り
      （無言で何もしない疑い）
- [ ] Prefabインスタンス由来のコンポーネントを `DestroyImmediate` すると
      removed-override になるのか、拒否されるのか（D25）
- [ ] Prefab**アセット**への追加/削除が、開いているシーンのインスタンス側の
      `GetComponents` 順に与える影響（6章C-3）
- [ ] `Type.GetType("FullName, AssemblyName")` がバージョン抜きで解決できるか。
      MonoScript の GUID から型を引けるか（D3'）

### L2 のための実測
- [x] メニューのパスを静的に読み出せるか → **不可。`findings.md` F2**。
      インストール済み133個のうち**45%が非リテラル**（MAは68%）。使いたい
      `Tools/NDM Framework/Manual bake avatar` がまさに const 参照。実行時列挙が唯一の手段
- [ ] `TypeCache.GetMethodsWithAttribute<MenuItem>()` が
      **UnityEditor本体のメニューを何件返すか**（アセンブリフィルタの要否）
- [ ] `MenuItem.validate == true` を判別できるか（フィールドがpublicか）（D27）
- [ ] Unityのメニューパス照合は**大文字小文字を区別するか**
      （MAの validate が孤立しているかが決まる）
- [ ] `Menu.GetEnabled` の**偽になるべきケース**（Selection空でのNDMF bake）が
      実際に false を返すか。**真になるケースと対で測る**（片側だけだと壊れても気づけない）
- [ ] `Menu.GetChecked("Tools/NDM Framework/Apply on Build")` が正しい状態を返すか（D29）
- [ ] `ExecuteMenuItem` を `CONTEXT/…` に対して呼んだときの戻り値（D28）
- [ ] `ShowModal` / `ShowModalUtility` / `DisplayDialog` が batchmode で
      **返るのか固まるのか。返る場合どのボタンが押されたことになるのか**
      （返る方が危険。破壊的操作の確認が無人で自動承認される）
- [ ] Prefabモード（`LoadPrefabContents` のプレビューシーン）で
      `Selection.activeGameObject` を立てられるか、立てて意味があるか

## 2. L0: 置き場・歯止め・地固め

- [ ] **`unity_license_unbound` エラーコードを足す**（`findings.md` F0）。Unityのログの
      `Legacy MachineBinding validation failed` / `No valid Unity Editor license found` を拾い、
      「ライセンスのマシン紐付けが外れた」と名指しで返す。放置すると2週間おきに
      機能不具合と見分けのつかない形で常駐が上がらなくなる
- [ ] `~/.unibridge/tool-data/` を作る（D17）
- [ ] 既知ツール名の文字列リテラル検査スクリプト + CIに追加（D18）
- [ ] `DaemonAcceptLoop`: クライアントごとにaccept を分ける **＋ `ReceiveTimeout` を設定する**（D19、F1）
- [ ] `/status`: 実行中のmethodと経過秒を返す（D19）
- [ ] ジョブに `idempotent` を足し、falseはリトライ経路から外す（D20）
- [ ] backendの上限をUnity側より長くする（D20）
- [ ] `readToolsStamp` を全スクリプトの内容ハッシュにする（D21。**分割の前提条件**）
- [ ] `PersistedState` に `mode: "batch" | "gui"` を足す（D22）
- [ ] `Selection` は `try/finally` で設定・復元、跨いで持ち越さないを規約化（D22）
- [ ] メソッド表に Play Mode を抜ける手段を足す（D22）
- [ ] `UnibridgeCatalog.cs` / `UnibridgeMenus.cs` へ分割（D21の後）

## 3. L1: コンポーネントと、値を入れるための2つの汎用機能

### Unity側
- [ ] `ListComponentTypes` → **平坦なリスト**（D1）。除外の理由も型ごとに残す（D23）
- [ ] `AddComponentToGameObject` / `RemoveComponentFromGameObject`（**まずシーンのみ**）
- [ ] 型IDは MonoScript GUID 優先、`"FullName, AssemblyName"` を第二に（D3'）
- [ ] `newComponentIndex` は `Array.IndexOf(実体)`。nullは明示的に失敗（D4'）
- [ ] **`componentIndex` を指すリクエストの型照合**（D24。`ApplyGameObjectEdit` にも入れる）
- [ ] 削除: Unityの判定に任せ、**コードとパラメータ**を返す。消えたことを確認する（D5'）
- [ ] removed-override の扱いを既存のrevert経路に接続（D25）
- [ ] **配列要素の追加・削除**（D15）
- [ ] **シーン内オブジェクト参照の編集 + `(None)` にする**（D16）
- [ ] ディスパッチ表（`ResolveDaemonMethod`）に登録
- [ ] 検証用プロジェクトの `Assets/Editor/` へコピー

### backend
- [ ] `structural-edit` に `op: "add-component" | "remove-component"`
- [ ] `worker.ts` の if/else 連鎖を `op → {sceneMethod, prefabMethod, argsOf}` の表に置き換える
- [ ] `routes/jobs.ts` の zod スキーマ
- [ ] `GET /api/component-types`
- [ ] `api-errors.ts` に `stale_view` 系と `component_required_by` を足す
- [ ] 履歴に載せる（D6）

### frontend
- [ ] 型とAPI（**新規の型は `packages/shared` に置く**。既存937行の移行は不要）
- [ ] Inspectorに「Add Component」（**平坦なリスト＋検索**）
- [ ] 各コンポーネント欄に「取り外す」（消せない理由を訳して出す）
- [ ] 配列欄の「+」「−」
- [ ] シーン内参照欄のHierarchyツリーからの選択と `(None)`
- [ ] 追加後: Inspectorを取り直し → `newComponentIndex` を開く → `requestRecapture()`

### 検証（実アバターで）
- [ ] MA Merge Armature を足して設定できる
- [ ] **MA Object Toggle を足して、リストに要素を1件入れて、参照を設定できる**
      （＝「服のON/OFFトグルを作る」がL1で到達できたかの判定）
- [ ] 付けたMAを取り外して、履歴から巻き戻せる
- [ ] `Reset()` が走らなかった場合の埋め合わせをL4のレシピで書けるか（6章A-3）

## 4. L2: メニュー項目（D26が解けてから）

- [ ] `ListMenuItems`（D27の除外込み）
- [ ] `RunMenuItem`: **引数の形で `ExecuteMenuItem` と `MethodInfo` 直呼びを分岐**（D8'）
- [ ] 実行前後のファイル差分の実測と結果への同梱（D26）
- [ ] `ExecuteMenuItem` の戻り値を結果に載せる（D28）
- [ ] `Menu.GetChecked` によるトグル表示（D29）
- [ ] `{path, mode} → outcome` の記録（D10'）
- [ ] ドメインリロード中断の記録（D30）
- [ ] NDMF bake → 生成物を選択 → プレビュー撮影 の導線

## 5. L3 / L4

- [ ] L3の判断材料を揃える（`plan.md` 5章の未検証5点）
- [ ] L4: `schemaVersion` / 3分類のエラー報告 / `writes` 申告（`plan.md` 5章）

## 6. 仕上げ

- [ ] `findings.md` に実測と踏んだ罠を書く（**作業の区切りごとに逐次**）
- [ ] Vault `Human/Projects/Unibridge.md` に節を足す
- [ ] `dev/active` → `dev/done` へ移し、参照を張り替える
