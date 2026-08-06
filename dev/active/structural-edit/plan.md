# Plan — 構造的な変更（GameObject／コンポーネントの追加・削除）

対象リポジトリ: unibridge / 作業機: gco
一次情報源: Vault `Human/Projects/Unibridge.md`、着手前の事実は `context.md`

---

## 0. このセッションの結論（先に書く）

**最初の縦切りは「選択中のGameObjectの配下にPrefabを追加する」1点にする。**
そして**構造変更は「1ジョブ1操作」**にし、値の編集（`apply-edit`）のバッチには混ぜない。

この2つが、context.md 2章が名指ししている
「操作そのものが識別子を変える」「1件でも失敗したら全体を保存しないをバッチでどう成立させるか」
への答えになっている（理由は3章）。

---

## 1. いまの識別の仕組みと、構造変更が壊すもの（コードで確認済み）

| モード | id | 実装 |
|---|---|---|
| シーン | `GlobalObjectId`（`GetGlobalObjectIdSlow`） | `FlattenNode` の `id`、`ApplyGameObjectEdit` が `GlobalObjectIdentifierToObjectSlow` で解決 |
| Prefab | **ヒエラルキーパス**（ルートは`""`） | `FlattenNode(root, -1, nodes, "")`、`ApplyPrefabGameObjectEdit` が `root.transform.Find(targetPath)` で解決 |

構造変更が実際に壊すのは、漠然と「全部」ではなく**次の3つに限られる**:

1. **これから作るオブジェクトは、操作前には指せない。**
   追加を「対象を指定して値を書く」という既存の形（`targetId` + `propertyPath`）で
   表現できない唯一の理由がこれ。**操作の結果として新しいidを返す**必要がある
2. **Prefabモードのパスは名前ベースなので、同名の兄弟ができた瞬間に曖昧になる**
   （`Transform.Find` は先頭を返す）。追加は同名の兄弟を作りうる
3. **ブラウザが表示しているツリーは、操作の直後に古くなる。**
   追加した子を含まないツリーに対して次の操作を組み立てると、指しているものがずれる

逆に、**シーンのGlobalObjectIdは追加・削除・親の変更で他のオブジェクトの値が変わらない**
（localFileIdはオブジェクトごとに固定）。壊れるのは削除された当人だけ。
つまり「構造変更＝識別子が総崩れ」ではなく、**上の3点を潰せば足りる**。

---

## 2. 設計

### D1. 構造変更は「1ジョブ1操作」（値編集のバッチに混ぜない）

新しいジョブ種別 `structural-edit` を足す。1リクエスト＝1操作。
既存の `apply-edit`（値の編集、複数件バッチ）は**一切変更しない**。

**なぜ**: 「1件でも失敗したら全体を保存しない」を、複数の構造変更が混ざったバッチで
成立させようとすると、各操作が「どの時点のツリーに対する指定なのか」を持ち回る必要があり
（1件目の追加でパスが変わった後、2件目のパスはどちらの世界の話なのか）、
値の編集とは複雑さの桁が違う。**1操作なら「成功して保存」か「何も書かずに失敗」の
2択にしかならず、既存の方針がそのまま自明に成り立つ。**

キューは同時実行数1なので、複数操作を続けて投げても直列に実行される。
ユーザーから見た「まとめて複数追加」は将来やるとしても、
**まず1操作の往復（0.5秒前後の見込み）が実用に耐えるかを実測してから決める**。

### D2. 追加したGameObjectは「操作の結果として返す」

Unity側が保存まで済ませてから、結果JSON（`structural-edit.json`）に新しいidを書く。

```jsonc
{ "ok": true, "op": "add-prefab",
  "newId": "GlobalObjectId_V1-2-...",   // Prefabモードでは "Plum/Costume (1)"
  "newName": "Costume (1)", "parentId": "...", "prefabPath": "Assets/.../Costume.prefab" }
```

frontendは成功後に**必ずHierarchyを取り直し**、その `newId` のノードを選択してInspectorを開く
（楽観的更新をしない、というPhase 2からの方針をそのまま守る形になる）。

- **実測で確かめること**: シーンでは**保存前のオブジェクトのlocalFileIdは未確定**なので、
  `保存 → GetGlobalObjectIdSlow` の順にする。**保存後に取ったidが、次回のダンプに
  出てくるidと文字列として一致するか**を実データで確認する（ここが一致しないと
  「追加はできたが選択できない」になる）
- **再ダンプ後にそのidが見つからなかった場合は、黙って別のものを選ばない。**
  「追加は成功したが選択できなかった」と出す（画面が嘘をつかないこと）

### D3. 追加時に名前を一意化する

`GameObjectUtility.EnsureUniqueNameForSibling()` を呼び、同名の兄弟がいれば
`Costume (1)` のようにする（Unity本体が複製時にやっているのと同じ）。
**Prefabモードのパス識別が壊れないための必須条件**で、シーンモードも揃える。
→ ユーザー確認事項（Q3）

### D4. シーンとPrefabの両方を対象にする

既存が常に対で実装されている（`DumpHierarchy`/`DumpPrefabHierarchy`、
`ApplyGameObjectEdit`/`ApplyPrefabGameObjectEdit`）のと同じ形にする。

**Prefabに追加した場合、入れ子のPrefabインスタンスとして保存されることをYAMLで確認する。**
剥がれてただのGameObject群になっていたら「衣装を着せる」として使い物にならないため、
これは受け入れ条件に入れる（`Plum-edit-base.prefab` が実際に入れ子Prefabを持つ構成なので
比較対象がある）。
→ ユーザー確認事項（Q2）

### D5. 追加できるPrefabは `GET /api/prefabs` が返すもの

既存API（`.prefab` をFSスキャン。検証用プロジェクトでは7件）をそのまま使う。
選択UIは**参照編集（マテリアル差し替え）で作った「絞り込み欄つきドロップダウン」を流用**する。

- FBXのモデルPrefab（`.fbx` を直接置く）は**今回は対象外**（`GET /api/prefabs` が返さない）
- **自己参照を弾く**: Prefabモードで、編集中のPrefab自身やそれをベースに持つVariantを
  自分の中に入れると循環参照になる。Unity側で保存前に拒否して理由を返す

### D6. UIの入り口は「選択中のGameObjectの配下に追加」ボタン

Hierarchyで選択したGameObjectのInspectorセクションの**先頭**に置く。

**右クリックメニューにしない**のは、このアプリの主要な利用端末がスマホ・タブレットで
右クリックが無いため（Tailscale経由でスマホから使うのが目的そのもの）。
初期表示の視界に入っているかはスクリーンショットで確認する。

シーンのルート直下（親なし）への追加は**今回入れない**（選択中のGameObjectの配下のみ）。
Prefabモードはルート自身を選べば直下に入る。

### D7. 追加が成功したら自動プレビューを撮り直す

値の保存（`saveEdits`）と同じく `requestRecapture()` を呼ぶ。衣装を着せた見た目がそのまま出る。

---

## 3. 今回やらないこと（次のタスク候補）

- **GameObjectの削除**（Q1で「追加のみ」を選んだ場合）
- **コンポーネントの追加・削除**（型の選択UIが別問題として要る）
- GameObjectの移動・並べ替え・複製・空のGameObjectの新規作成
- 複数の構造変更を1回にまとめて投げること
- 取り消し（Undo）。戻したいときはGitパネルを使う
- シーンのルート直下への追加

---

## 4. 受け入れ条件（EARS）

- WHEN ユーザーがHierarchyでGameObjectを選び、Prefabを指定して「配下に追加」を指示した時、
  THE システム SHALL そのPrefabのインスタンスを選択したGameObjectの子として追加し、
  シーン／Prefabアセットを保存する
- WHEN 追加が成功した時、THE システム SHALL Hierarchyを取り直し、
  **追加されたGameObjectを選択してInspectorを表示する**
- IF 追加が失敗した場合、THEN THE システム SHALL 理由を表示し、
  **シーン／Prefabを保存しない**（追加前の状態を保つ）
- IF 再ダンプしたHierarchyに追加したGameObjectが見つからなかった場合、THEN
  THE UI SHALL 別のものを選択せず、選択できなかったことを表示する
- THE システム SHALL 構造的な変更を1ジョブ1操作として扱い、
  プロパティ値の編集バッチと混在させない
- WHEN Prefabアセットに対して追加した時、THE システム SHALL
  **入れ子のPrefabインスタンスとして**保存する（実体を展開しない）
- IF 追加先に同名の兄弟が既にある場合、THEN THE システム SHALL
  一意な名前に変更して追加する（ヒエラルキーパスでの識別が壊れないため）
- IF 編集中のPrefab自身（またはそれをベースに持つVariant）を追加しようとした場合、THEN
  THE システム SHALL 保存前に拒否し、理由を表示する
- THE UI SHALL 追加の入り口を**初期表示の視界に入る位置**に置く

---

## 5. 実装タスク（このセッションの手順）

1. **検証対象の控えを取る**（`Assets` の外へ**コピー**。`git checkout` では戻らない）。
   シーン・Prefabのsha256とノード数を基準値として控え直す（セッションをまたぐと変わりうる）
2. **Unity側**: `AddPrefabInstance`（シーン）/ `AddPrefabInstanceToPrefab`（Prefab）を
   `UnibridgeTools.cs` に追加。常駐のディスパッチ表（`ResolveMethod`）にも登録。
   検証用プロジェクトの `Assets/Editor/` へコピー
3. **backend**: ジョブ種別 `structural-edit` を `jobs/types.ts`・`worker.ts`・
   `routes/jobs.ts` のzodスキーマに追加し、`GET /api/structural-edit/result` を新設
   （`routes/inspector.ts` と同じ形）
4. **frontend**: 追加UI（Prefab選択＋絞り込み、追加ボタン、進捗、成功後の再ダンプと選択）
5. **実機検証**（6章）
6. 控えから復元（sha256一致で確認）→ `tsc --noEmit` / `eslint` → findings.md → コミット

**backendのコードは実行中のジョブが無いことを確認してから触る**
（`tsx watch` の再起動でBullMQがジョブを頭から再実行し、Unityが孤児になる）。

---

## 6. 検証計画

| # | 内容 | 期待 |
|---|---|---|
| S1 | シーンで、選択したGameObjectの配下にPrefabを追加 | 成功。保存され、再ダンプで子として出る |
| S2 | 返ってきた `newId` が再ダンプのidと一致するか | 一致。Inspectorが開く |
| S3 | 同名の兄弟がある状態で追加 | 一意な名前になり、パスが曖昧にならない |
| S4 | Prefabアセットに追加 | 成功。**YAMLで `PrefabInstance` として入っていることを確認** |
| S5 | 編集中のPrefab自身を追加（自己参照） | 保存前に拒否。**ファイルが無変更**（sha256で確認） |
| S6 | 存在しないPrefabパスを指定 | 失敗。ファイル無変更 |
| S7 | 追加後の自動プレビュー | 撮り直され、見た目に反映される |
| S8 | 追加ボタンが**初期表示の視界に入っている**か | スクリーンショットで確認 |
| S9 | 所要時間の実測 | 常駐が生きていれば1秒前後の見込み |
| S10 | 控えからの復元 | sha256一致 |

**性能はrAFで測らない**（hiddenタブでは発火しない）。
**SSEが届かない時はタブの可視性より先に `Accept-Encoding` を疑う。**

---

## 7. ユーザーが決めたこと（2026-08-06、着手前に確認）

| | 決定 |
|---|---|
| Q1 縦切りの範囲 | **Prefabの追加のみ**。削除・コンポーネント・移動は次回 |
| Q2 対象 | **シーンとPrefabの両方** |
| Q3 同名の兄弟 | **一意な名前に変える**（`EnsureUniqueNameForSibling`） |
| Q4 検証対象 | **`base 1.unity` と `Plum_kaihen.prefab`**（追加するPrefabは `FaceEmoPrefab.prefab`）。実アバター `Plum Base` とVRChatへのアップロードには一切触れない |

控え: `~/backup-verify/structural-edit-2026-08-06/`（`baseline-sha256.txt` に基準値）。
**検証用プロジェクトにはセッション前からの未コミット差分がある**（`base 1.unity` を含む）ので、
`git checkout` では戻せない。復元は必ずこの控えからコピーで行う。
