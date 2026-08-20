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

- [x] **NDMF Manual bake を実行した直後に `DumpHierarchy` を1回叩き、bake結果が残るか消えるか**
      → **消える。`findings.md` F3**。bake自体は batchmode で1.7秒で通り `Plum(Clone)` が
      ルートに出るが、`scene.isDirty` は `False` のままで、次のリクエストの
      `TryLoadScene` の無条件 `OpenScene` が**ログも警告も無しに消す**。
      ディスクの `Assets/ZZZ_GeneratedAssets` だけが孤児として残る
- [x] メニュー実行中に別接続から `/ping` が返るか（D19）
      → **ソースだけで確定。`findings.md` F1**。受け口は1スレッドで `HandleDaemonClient` を
      ループ内直呼び、しかも `ReceiveTimeout` 無し。黙った接続1本で常駐が永久に固まり、
      backendの3秒pingが外れて**動作中のUnityをSIGKILLする**

### L1 のための実測
- [x] `TypeCache.GetTypesDerivedFrom<Component>()` が batchmode で MA の件数を返すか
      → **返す。MA 42件、全体449件（abstract/generic除く）0ms**（F12）
- [~] `[AddComponentMenu("")]` の属性値が空文字として取れるか → **取れる。41件**（F12）。
      「メニューに出ない」ことの裏取りはまだ
- [ ] Editorアセンブリ定義のComponentをシーンに付けて保存し、再オープンで何が起きるか
- [x] `GameObject.AddComponent` / `ObjectFactory.AddComponent` / `Undo.AddComponent` の
      どれが `Reset()` を呼ぶか → **3つとも同じで、MAの初期化は走らない。F7**。
      `deleteAttachedAnimator` / `matchAvatarWriteDefaults` が `false` のまま載る
- [x] `[RequireComponent]` に守られたコンポーネントへの `DestroyImmediate` の戻り
      → **例外も戻り値も無く、エラーログを出して残る。F8**。
      ついでに **`RequireComponent` を2つ以上持つ型が24件**あり、単数形の
      `GetCustomAttribute<T>()` は `AmbiguousMatchException` を投げる
- [x] Prefabインスタンス由来のコンポーネントを `DestroyImmediate` すると
      → **removed-override になる（0→1）。`RevertRemovedComponent` で戻せる。F9**
- [x] Prefab**アセット**への追加/削除が、開いているシーンのインスタンス側の
      `GetComponents` 順に与える影響 → **即座にずれる。F9**。`componentIndex` は当てにならない
- [x] `Type.GetType("FullName, AssemblyName")` / MonoScript GUID
      → **FullNameは449/449、GUIDは209/449。D3'は逆にする。F6**。
      単純名の衝突も3組7件あり（`AvatarActivator` がMA/AAO/NDMFで同名）

### L2 のための実測
- [x] メニューのパスを静的に読み出せるか → **不可。`findings.md` F2**。
      インストール済み133個のうち**45%が非リテラル**（MAは68%）。使いたい
      `Tools/NDM Framework/Manual bake avatar` がまさに const 参照。実行時列挙が唯一の手段
- [x] `TypeCache.GetMethodsWithAttribute<MenuItem>()` の内訳
      → **421属性 / `UnityEditor.CoreModule` が146。フィルタ必須。F12**
- [x] `MenuItem.validate == true` を判別できるか → **publicフィールド。82件。F12**
- [x] メニューパス照合は大文字小文字を区別するか → **区別する。F5**。
      その結果 **MAのトップレベルbakeの validate が実際に孤立している**
      （`Manual bake avatar` と `Manual Bake Avatar`）
- [x] `Menu.GetEnabled` を対で測る → **選択なし=False / アバター選択=True**。正しく効く
- [x] `Menu.GetChecked` が正しい状態を返すか → **batchmodeでは1手ずれる。F11**。
      NDMFが `delayCall` 経由で `SetChecked` しており、batchmodeでは自動で回らない
- [x] `ExecuteMenuItem` の戻り値 → **成功を意味しない。F4**。`CONTEXT/` は対象が無くても
      `True`、bakeは例外3件出ても `True`。`CONTEXT/` 89件はL2から丸ごと除外する
- [x] `DisplayDialog` が batchmode で返るのか固まるのか
      → **即座に返り、すべて否定側（False / 1）。安全側に倒れる。F13**。
      恐れていた「無人で自動承認」は起きない。裏返しに「黙って何もせず成功扱い」になる
- [ ] `ShowModal` / `ShowModalUtility` と、**GUIモード**でのモーダル（L3の判断材料）
- [x] Prefabモードで `Selection` を立てられるか → **立つ。`Menu.GetEnabled` も効く。F10**

## 2. L0: 置き場・歯止め・地固め

**実装済みは全て実機のUnityで動かして確認した（`findings.md` F14）。**

- [x] **`unity_license_unbound` エラーコードを足す**（F0）。エディタのログに加えて
      ライセンスクライアントのログから `MachineBinding: ... != ...` の内訳も拾い、
      「Unity Hubを一度開けば直る」まで言い切る。`CodedError` なので再試行もしない
- [x] `~/.unibridge/tool-data/` を作る（D17）。配布元は リポジトリの `tool-data/`。
      **既にあるファイルは上書きしない**（ユーザーが直したものを更新で消さない）
- [x] 既知ツール名の文字列リテラル検査スクリプト（D18。`pnpm check:tool-names`）。
      **検査語は `tool-data/known-tools.json` から読む**（スクリプト自身がツール名を
      持たない）。コメント行は見ない（F14-6）。わざと違反を書いて検出を確認済み
- [x] `DaemonAcceptLoop`: クライアントごとにacceptを分ける ＋ ソケットに2秒の
      タイムアウト（D19、F1）。**黙った接続を開いたまま ping が3msで返ることを確認**（F14-2）
- [x] `/status`: 実行中のmethod・経過ms・キュー深度・Play Mode を返す（D19）。
      **メインスレッドを経由しない。**1秒の処理中に3msで返ることを確認（F14-3）
- [x] ジョブに `idempotent` を足し、falseはリトライ経路から外す（D20）。
      読み取り専用の7メソッドにだけ `true` を付けた
- [x] backendの上限をUnity側より長くする（D20）。5分 → **11分**（Unity側は10分）
- [x] `readToolsStamp` を `EDITOR_SCRIPTS` 全部の内容ハッシュにする（D21。F14-5）
- [x] `PersistedState` に `mode: "batch" | "gui"` を足す（D22）。
      引き継ぎ時にモードが違えば使わない。`mode` の無い旧い状態ファイルは `"batch"` 扱い
- [x] メソッド表に Play Mode を抜ける手段を足す（D22。`ExitPlayMode`）。
      `/status` の `playMode` で入ってしまったことに気づける
- [ ] `Selection` は `try/finally` で設定・復元、跨いで持ち越さないを規約化（D22）
      → **L2でSelectionを使い始める時に入れる**（現状のコードは `Selection` を一切使っていない）
- [ ] `UnibridgeCatalog.cs` / `UnibridgeMenus.cs` へ分割（D21は済んだので着手可能）
- [ ] CIに `pnpm check` を載せる → **このリポジトリにはまだCIが無い**。
      CIを作る時に一緒に入れる（今は `pnpm check` として手元で回せる）

## 3. L1: コンポーネントと、値を入れるための2つの汎用機能

### Unity側
- [ ] `ListComponentTypes` → **平坦なリスト**（D1）。除外の理由も型ごとに残す（D23）
- [ ] `AddComponentToGameObject` / `RemoveComponentFromGameObject`（**まずシーンのみ**）
- [ ] 型IDは **`"FullName, AssemblyName"` 優先、MonoScript GUID を補助**に（D3'を反転。F6）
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

## 4. L2: メニュー項目（D26は解けた → F3）

- [x] **`TryLoadScene` に「同じパスが既に開いていれば開き直さない」を入れた（F3）**
      `isDirty` は当てにならないので**パス一致だけ**で判定する。呼び出し9箇所すべてに効く
      （以前は歯止めが `RenderPreviewFrame` の1箇所にしか無かった）。
      副産物として2回目以降が **729ms → 6ms** になった（F14-1）
- [ ] メニュー実行は**実行〜観測〜後始末を1リクエストで完結**させる（F3）
- [ ] 結果に**増えたシーンのルート名**と**`Assets`直下の差分**を同梱する（F3）
- [ ] 実行中のログ（`[Exception]` / `[Error]`）を捕まえて結果に添える（F4。戻り値は当てにならない）
- [ ] `ListMenuItems`: `CONTEXT/`(89) と `internal:`(14) と `UnityEditor.CoreModule`(146) を除外（F4/F12）
- [ ] **validateの対が無い項目を区別して見せる**（F5。`GetEnabled=True` でも安全とは限らない）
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
