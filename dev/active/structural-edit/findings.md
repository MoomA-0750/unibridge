# Findings（構造的な変更＝Prefabの追加 作業ログ）

## 2026-08-06

検証環境: gco / `~/Documents/git-cloned/plum-avatar-testproj`
控え: `~/backup-verify/structural-edit-2026-08-06/`（`baseline-sha256.txt`）

着手時の決定は `plan.md` 7章。ユーザーが選んだのは
**Prefabの追加のみ / シーンとPrefabの両方 / 名前は一意化する /
`base 1.unity` と `Plum_kaihen.prefab` で検証**。

---

## 1. 【設計の核心】識別子が壊れるのは3か所だけだった

context.md 2章が「操作そのものが識別子を変える」としていた点を、
実装前にコードで詰めたところ、**壊れるのは次の3つに限られる**と分かった。

1. **これから作るものは操作前には指せない**（既存の `targetId` + `propertyPath` の形で
   表現できない唯一の理由）
2. **Prefabモードのパスは名前ベースなので、同名の兄弟ができた瞬間に曖昧になる**
   （`Transform.Find` は先頭しか返さない）
3. **ブラウザが表示しているツリーは操作の直後に古くなる**

逆に、**シーンの `GlobalObjectId` は追加・削除・親の変更で他のオブジェクトの値が
変わらない**（localFileIdはオブジェクトごとに固定）。
「構造変更＝識別子が総崩れ」ではなかった。

対処はそれぞれ:

| 壊れるもの | 対処 |
|---|---|
| これから作るもの | **操作の結果として新しいidを返す**（`structural-edit.json`） |
| 同名の兄弟 | `GameObjectUtility.EnsureUniqueNameForSibling` で必ず一意化 |
| 古いツリー | 成功後に**Unityにダンプし直させてから**選択する |

## 2. 【設計】構造変更は「1ジョブ1操作」にした

「1件でも失敗したら全体を保存しない」を複数の構造変更が混ざったバッチで
成立させるには、各操作が「どの時点のツリーに対する指定なのか」を持ち回る必要がある
（1件目の追加でパスが変わった後、2件目のパスはどちらの世界の話なのか）。
**1操作なら「成功して保存」か「何も書かずに失敗」の2択にしかならず、
Phase 2からの方針がそのまま自明に成り立つ。**

既存の `apply-edit`（値の編集、複数件バッチ）は**一切変更していない**。
ジョブ種別を `structural-edit` として分けた。

## 3. 【実測で確定】idは「保存してから」取らないと一致しない

シーンモードでは、保存前のGameObjectはまだファイル上のlocalFileIdを持たない。
**`EditorSceneManager.SaveScene` → `GetGlobalObjectIdSlow`** の順にしてある。

実測: 追加が返した
`GlobalObjectId_V1-2-8486ba72...-5926636036730157123-500634145` が、
**直後の再ダンプに出てくるidと文字列として完全一致**した（S2）。
Prefabモードのヒエラルキーパス（`FaceEmoPrefab`）も同様に一致（274→280ノード）。

## 4. 【実測】Prefabへの追加は入れ子Prefabとして保存される

**剥がれてただのGameObject群になっていたら「衣装を着せる」として使い物にならない**ため、
YAMLで直接確認した（S4）。`Plum_kaihen.prefab` に `PrefabInstance` が1つ増え、
`m_SourcePrefab` が追加したPrefabのGUID（`f5636fa2e163829459c2c8502cd253e7`）を
指している。ノード数 271→277。

**シーン側は「PrefabInstanceの `m_AddedGameObjects` オーバーライド」として入る**
（シーン上の `Plum` 自体がPrefabインスタンスのため）。Unity本体でドラッグしたときと同じ形。

## 5. 【実測】循環参照は1バイトも書く前に止まる

`AssetDatabase.GetDependencies(追加するPrefab, recursive: true)` に
編集中のPrefabが含まれるかで判定する。**「Variantのベース」「入れ子の入れ子」も
この1つの判定で拾える**。

| # | 内容 | 結果 |
|---|---|---|
| S5a | `Plum_kaihen` に自分自身を追加 | 拒否。**ファイル無変更**（sha256一致） |
| S5b | `Plum_kaihen` に下流のVariant `Plum_kaihen_kisekae` を追加 | 拒否。同上 |
| S6 | 存在しないPrefabパス | 失敗。ファイル無変更 |

理由は日本語のまま `failedReason` に届く（常駐Unityがログをレスポンスに載せる経路）:

```
Unityでの処理に失敗しました: [Error] [UnibridgeTools] AddPrefabInstanceToPrefab failed:
System.Exception: Assets/…/Plum_kaihen_kisekae.prefab は編集中のPrefab（…/Plum_kaihen.prefab）を
参照しているため追加できません（循環参照になります）
```

**失敗時に前回の結果が残らないこと**も確認した（S6の直後に
`GET /api/structural-edit/result` が404）。workerがジョブの実行前に結果JSONを消している
（Quest対応で踏んだ「実行すらされていないのに前回の成功が出る」を作らないため）。

## 6. 【実機で発見・修正】追加後に「再ダンプ」を投げていなかった

**実ブラウザで最初に追加したとき、UIが
「FaceEmoPrefab を追加しましたが、Hierarchyの中に見つけられなかったため
Inspectorは開けませんでした」と出した。**

原因: 成功後に `fetchHierarchy()` を呼んでいたが、これは
**最後にダンプされた `hierarchy.json` を読むだけ**で、Unityにダンプさせ直さない。
そのため追加前のツリーが返り、`newId` が見つからなかった。
API経由の検証（S2）では自分で明示的にダンプジョブを投げていたので露見しなかった。

修正: 成功後に `hierarchy-dump` ジョブを投げ、完了してから読む。
修正後は `FaceEmoPrefab (1) を追加しました` と出て、**Inspectorが
追加されたGameObjectに切り替わる**ところまで実ブラウザで確認した。

**「見つからなかったら別のものを選ばない」という作りにしておいたおかげで、
画面が嘘をつく代わりに不具合を教えてくれた。** 黙って親を選んだままにしていたら
「追加されていない」と誤読していた。

## 7. 【実機で発見・修正】ガードを「予期しないエラー」として出していた

未保存の編集がある状態で追加すると、選択が移ってInspectorを取り直すため
**未保存の変更が黙って消える**。これを止めるガードは最初から入れていたが、
`ErrorNotice` に流していたため画面には**「予期しないエラー」**という見出しが出た。

意図的な前提条件のチェックであって異常ではないので、これは画面が嘘をついている。
専用の状態（`addBlockReason`）に分け、保存前の入力チェック（`validationError`）と
同じ見た目の1行にした。**この判断は「UIを先回りで磨かない」の例外側**
（誤った判断を招く類）として扱った。

## 8. 実測値

| 操作 | 実測 | Unity側 |
|---|---|---|
| シーンへの追加（常駐が生きている） | **0.77秒** | 758ms |
| Prefabへの追加 | **0.41秒** | 226ms |
| 循環参照の拒否 | 0.41秒 | 0ms（自分自身）/ 382ms（依存の走査） |
| 存在しないPrefabパス | 0.41秒 | — |

ブラウザから見ると、この後に再ダンプ（0.4秒）＋Inspector取得（0.4秒）が続く。
**追加後は自動プレビューも撮り直される**（S7で
`structural-edit` → `hierarchy-dump` → `inspector-dump` → `screenshot` の順に
ジョブが積まれることを確認）。

## 検証で確認した項目

| # | 内容 | 結果 |
|---|---|---|
| S1 | シーンで選択したGameObjectの配下にPrefabを追加 | 成功。274→280ノード |
| S2 | `newId` が再ダンプのidと一致するか | **完全一致**（シーン・Prefabとも） |
| S3 | 同名の兄弟がある状態で追加 | `FaceEmoPrefab (1)` に一意化。実ブラウザでも確認 |
| S4 | Prefabへの追加が `PrefabInstance` として保存されるか | **YAMLで確認** |
| S5 | 循環参照（自分自身／下流のVariant） | 2件とも拒否・ファイル無変更 |
| S6 | 存在しないPrefabパス | 失敗・ファイル無変更・結果JSONは404 |
| S7 | 追加後の自動プレビュー | 撮り直される |
| S8 | 追加UIが**初期表示の視界に入っている**か | **スクリーンショットで確認**（GameObjectを選ぶとInspectorの先頭に出る） |
| S9 | 所要時間 | 8章 |
| S10 | 控えからの復元 | **6ファイルとも sha256 一致** |
| — | `tsc --noEmit`（backend/frontend）・`eslint .` | 既存の警告1件のみ |
| — | 未保存の編集があるときの追加 | 止まる。編集は保持され、保存もされない |

**VRChatへのアップロードは一切していない。実アバター `Plum Base` にも触れていない。**

## 今回やらなかったこと（申し送り）

- **GameObjectの削除**・コンポーネントの追加削除・移動・並べ替え・複製・
  空のGameObjectの新規作成。取り消し（Undo）も無い（戻すときはGitパネル）
- **シーンのルート直下への追加**（選択中のGameObjectの配下のみ）。
  親を選ばずに追加する導線が要る
- **追加できるのは `.prefab` だけ**（`GET /api/prefabs` の対象）。
  FBXのモデルPrefabをそのまま置くことはできない
- **追加したGameObjectの行までツリーが自動スクロールしない。**
  Inspectorは切り替わるが、木の中では画面外にいることがある
  （UIの使い勝手の話なのでユーザーのまとめ指摘待ち）
- 複数の構造変更を1回にまとめて投げること（1操作の往復が0.8秒前後なので、
  必要になってから考える）

---
---

# Findings（構造的な変更 その2＝GameObjectの削除）

## 2026-08-06

検証環境: gco / `~/Documents/git-cloned/plum-avatar-testproj`
控え: `~/backup-verify/structural-edit-delete-2026-08-06/`（`baseline-sha256.txt`）

着手時の決定は `plan.md` 15章。ユーザーが選んだのは
**Prefab由来の子の削除も許す（Unity本体と同じ振る舞い） / 確認は2段階ボタン**。
対象と検証アセットはその1と同じ（シーンとPrefabの両方、`base 1.unity` と
`Plum_kaihen.prefab`、実アバター `Plum Base` とVRChatには触れない）。

---

## 1. 【R0・実測】`DestroyImmediate` はPrefabインスタンスの子でも通る

着手前に未検証だった最大の点。**例外は投げず、Removed GameObject
オーバーライドとして記録された**（Unity 2022.1で入った機能が効いている）。

判断材料にしたのは、`UnityEditor.CoreModule.dll` に
`GetRemovedGameObjects` / `RevertRemovedGameObject` /
`RemoveRemovedGameObjectOverride` は**あるのに、オーバーライドを「作る」APIが無い**
こと。作る側が無いのは素の削除がそれを兼ねているからだろう、と読んで実測したら当たった。
（エラー文言はネイティブ側にあり、DLLのstringsからは判定できなかった）

## 2. 【核心・実測】同じ「削除」が3通りの意味になる

シーンの `Plum` 自体がPrefabインスタンスなので、消す対象によって起きることが違う。
**`removalKind` として返し、画面にも出す。**

| removalKind | 何が起きるか | 実測 |
|---|---|---|
| `plain` | 実体が消える | — |
| `added-override-removed` | `m_AddedGameObjects` が減る＝**追加の取り消し** | R1 |
| `removed-override` | `m_RemovedGameObjects` が増える。**アセットは無傷** | R2・R3 |

**`Plum.prefab` の sha256 は今回の全工程を通じて一度も変わらなかった**
（`82030d58…`）。Prefab由来の子をシーンからもVariantからも消したのに、である。

**「削除しました」だけ出していたら画面が嘘をつく。** 2行目の意味は
「Prefabからは消えていない、ここで出さないだけ」であり、同じPrefabを使う
他の場所には影響しない。そこで通知を
`… ただし Assets/…/Plum.prefab には残っており、ここでは出さないという指定が
増えただけです（同じPrefabを使っている他の場所には影響しません）` としてある。
実体が残っているPrefabのパスは `GetCorrespondingObjectFromSource` から取る。

## 3. 【実測】追加→削除はバイト単位で元に戻る

R1で `FaceEmoPrefab` を追加してから削除したところ、
シーンのsha256が**追加前の値（`885c9cc4…`）に完全に戻った**。
`added-override-removed` が「追加の取り消し」であることの実データでの裏付け。

## 4. 削除は追加の裏返しではない（設計）

| | 追加 | 削除 |
|---|---|---|
| 識別子の問題 | **これから作るものを操作前に指せない** | **指せていたものが操作後に消える** |
| 結果として返すid | `newId`（新しく作られたもの） | `parentId`（**削除後に選択する先**） |
| 取り消し | 消せばよい | **無い**（Gitパネルのみ） |

**削除後は親を選ぶ。親は必ず存在する**（ルートを両方の入口で断っているため）。
確認は2段階ボタン（パネル内）にした。**別のGameObjectを選び直したら構えは解除する**
（前の対象で構えた「本当に削除する」が新しい対象に効いてはいけない）。

## 5. 【backendで踏んだ】zodのdiscriminatedUnionは同じ判別値を2つ持てない

`op` を union に広げるとき、`submitSchema` の
`z.discriminatedUnion("name", …)` に `structural-edit` を2つ並べた。
**`tsc --noEmit` は通るが、起動時に落ちる**
（`Discriminator property name has duplicate value structural-edit`）。

構造的な変更だけ内側でもう一段 `z.discriminatedUnion("op", …)` に分け、
外側は `z.union([otherJobsSchema, structuralEditSchema])` にした。
**型検査だけでは分からず、実際に起動して初めて分かる類**（このプロジェクトで
Phase 0から繰り返している教訓と同じ形）。

## 6. 【実機で発見・修正】前提条件が解消しても警告が残っていた

編集を**破棄したのに**「未保存の変更が1件あります。先に保存するか破棄してから
削除してください」が出たままだった。もう変更は残っていないので、これは画面の嘘。

原因は、`pendingEdits` を空にする経路（破棄ボタン・保存の成功）で
`deleteBlockReason` / `addBlockReason` を消していなかったこと。
`clearUnsavedEditBlocks()` を両方の経路から呼ぶようにした。
**追加側（`addBlockReason`）にも同じ嘘があった**ので一緒に直している。
「UIを先回りで磨かない」の**例外側（誤った判断を招く類）**として扱った。

## 7. 実測値

| 操作 | 実測 | Unity側 |
|---|---|---|
| シーンからの削除 | **0.47秒** | 442ms |
| Prefabからの削除 | **0.47秒** | 151ms |
| ルート／存在しないidの拒否 | 0.47秒 | 270〜323ms |

ブラウザから見ると削除の後に再ダンプ（0.29秒）＋Inspector取得（1.43秒。
`Plum` はコンポーネントが多い）が続き、**選択が親に移るまで約2.2秒**。
その後に自動プレビューの撮り直し（3.1秒）がバックグラウンドで走る。

## 検証で確認した項目

| # | 内容 | 結果 |
|---|---|---|
| R0 | `DestroyImmediate` の挙動 | **例外なし。オーバーライドになる**（1章） |
| R1 | 追加したものの削除 | `added-override-removed`。**sha256が追加前に完全復帰**（3章） |
| R2 | Prefab由来の子の削除（シーン） | `m_RemovedGameObjects` が増加。**`Plum.prefab` 無変更** |
| R3 | Prefabアセット内の子の削除 | 同上（Variantでも同じ）。271→270ノード |
| R4 | ルートの拒否（シーン直下／Prefabルート） | シーンはUnity側で、Prefabルートは**backendの入口で400**。ファイル無変更 |
| R5 | 存在しないid | 失敗。ファイル無変更。結果JSONは**404** |
| R6 | 削除後に親が選択されInspectorが開く | 実ブラウザで確認。**Prefabモードのルート（id=""）も解決できた** |
| R7 | 未保存の編集があるとき | 止まる。編集は保持され、削除もされない |
| R8 | 自動プレビュー | `structural-edit`→`hierarchy-dump`→`inspector-dump`→`screenshot` の順に積まれた |
| R9 | 削除UIが**初期表示の視界に入っている**か | **スクリーンショットで確認**（追加バーの直下） |
| R10 | 所要時間 | 7章 |
| R11 | 控えからの復元 | **7ファイルとも sha256 一致** |
| — | `tsc --noEmit`（backend/frontend）・`eslint .` | 既存の警告1件のみ |

**VRChatへのアップロードは一切していない。実アバター `Plum Base` にも触れていない。**

## 今回やらなかったこと（申し送り）

- **コンポーネントの追加・削除**・移動・並べ替え・複製・空のGameObjectの新規作成。
  取り消し（Undo）も無いまま（戻すときはGitパネル）
- **シーンのルート直下のGameObjectは削除できない**（削除後に選択する親が無いため
  断っている）。ルート直下を扱うなら「選択解除」を正式な状態として設計する必要がある
- **オーバーライドとして消したものを戻す導線が無い**。Unity本体には
  「Revert Removed GameObject」があり、APIも `RevertRemovedGameObject` として
  存在するが、今回は入れていない。**Prefab由来を消すと、ブラウザからは
  ツリーに出てこなくなるので戻せない**（Gitパネルでファイルごと戻すしかない）
- **選択中のGameObjectとツリーの取得元がずれても選択が残る**（その1からの既存の挙動）。
  シーンで選んだ状態でPrefabに切り替えて更新すると、Inspectorは前の対象のまま残る。
  この状態で削除しても**identifierの形式が違うため必ず失敗する**（誤った対象を
  消すことはない）が、操作としては紛らわしい。UIの使い勝手の話なので
  ユーザーのまとめ指摘待ちに回した
- 複数の構造変更を1回にまとめて投げること（1操作0.5秒前後なので必要になってから）
