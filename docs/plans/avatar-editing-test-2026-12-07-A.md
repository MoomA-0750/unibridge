# 通しテスト A（改変 1〜9、salt-avatar-eval）2026-12-07 途中で区切り

実施は台本 1〜4 まで。5〜9 は未実施。画面は localhost:3107、日本語、1500x950。en では見ていない。screen-auditor は使っていない（自分の目で確認）。
重さ: S=データを失う・嘘の表示、A=操作できない、B=状態が出ない・分かりにくい、C=見た目の崩れ。
証拠の画像はこのフォルダの A-*.png。

## 不具合（重い順）

| # | 重さ | 場所 | 再現手順 | 起きること | 期待 | 証拠 | 原因の当たり |
|---|---|---|---|---|---|---|---|
| 1 | S | Files のリスト表示（その場の展開） | _ubtest を一度開いてから画像をもう1枚アップロード → Assets に戻り、リストの > で _ubtest を展開 | 中身が古いまま（ubA_blue.png が出ない。中に入ると2件ある） | 今の中身 | A-t1.png, A-t2.png | FileBrowser.tsx:325-362, 415 の treeChildren は展開時（未読のとき）と移動時しか読まず、アップロード・名前変更・削除のあと load(currentPath) しかしない |
| 2 | A（S の恐れ） | Files の「アップロード」 | PNG を1枚アップロード | 常駐の Unity が終了して起動し直し（34〜72秒操作不可）。事前の知らせなし | Unity を止めず取り込む（SPEC.md:426 の Assets の見張りがある） | A-s1s.png | backend/src/routes/files.ts:387 が stopUnityDaemon（保存しない版）。コード上は未保存のシーンを捨てる。実際に失う所は未確認（今回の編集は自動保存されていた）。ただし開始時の「Salt_Chibi*」は最初の再起動後に消えた。SPEC.md:80 は意図として書いている |
| 3 | B | Files のサムネイル・Space のプレビュー | 画像を足して少し待つ／選んで Space | 行の絵が壊れた画像アイコン、プレビューが空の灰色の枠 | 画像が出る | A-d5.png, A-f5.png | /api/files/previews/<guid>.png は img から開くのでプロジェクトのヘッダが無く 404（?project=salt-avatar-eval を付けると 200）。backend files.ts:430,450,512 の URL に project を付けていない |
| 4 | A | Scene へ Prefab の D&D | Files の .prefab を Scene に落とす | 何も起きない（受け付けない表示も出ない） | シーンに配置（Hierarchy へは入る） | A-p5.png, A-p7.png | Scene に落とし先が無い（data-asset-drop があるのは Hierarchy・Files・NativeWindowView だけ） |
| 5 | B | ☰ メニューの子メニュー | ☰ → GameObject にマウスを乗せる（開く）→ そのまま押す | 子メニューが閉じる | 開いたまま | A-h6.png | MenuBar.tsx:127-139（mouseenter で開き、click で反転） |
| 6 | B | Hierarchy の矢印キー | 行を押す → ↓ → Delete | フォーカスの枠だけ動き、選択と Inspector は元のまま。Delete は枠の無い元の物が対象 | Unity と同じく選択が動く | A-h6m.png, A-h28.png | 未調査 |
| 7 | B | Files のキー操作 | F2 で名前変更・Ctrl+D・削除のあと、続けて Delete などを押す | フォーカスが body に落ち、キーが効かない | 対象の行に残る | 画面なし（activeElement=BODY、Delete で確認が出ない） | FileBrowser.tsx:955 の onKeyDown はパネル内のフォーカスが前提 |
| 8 | B | Files の矢印キー | 行を選んで ↑↓（Space のプレビュー中も） | 動かない | 選択が移る（Finder・Unity） | 画面なし | FileBrowser.tsx:955-977 に矢印の処理が無い |
| 9 | B | 空の GameObject の作り方 | Hierarchy の「＋」と右クリックメニューを見る | Create Empty が無い。☰ → GameObject にしか無く、表示のショートカット Ctrl+Shift+N は通常の Chrome ではシークレット窓に取られる（これは実機未確認） | ＋ と右クリックの先頭に置く | A-hm.png | HierarchyPanel.tsx:650 createItems |
| 10 | B | アップロード | ファイル選択／OS からドラッグ | 1度に1ファイルだけ。OS からの D&D は何も起きない（実ブラウザでは画像がタブで開く恐れ、未確認） | 複数選択と D&D | 画面なし | FileBrowser.tsx:595,1204（multiple なし、drop の処理なし） |
| 11 | B | Inspector（Unity 起動直後） | 物を選んだまま Unity が起動し直す | 「APIエラー (HTTP 400) GameObject が見つかりません: GlobalObjectId_…」が出たまま。「再試行」で直る | 起動完了後に自分で取り直し、内部 ID を出さない | A-u4.png | 起動途中に取得して失敗したまま（推定） |
| 12 | B | Files の左の木 | 左の Assets を右クリック | メニューが出ない（新規フォルダは右の一覧の空き地が必要で、一覧が埋まると作りにくい） | 木にもメニュー | 画面なし | explorer-parts.tsx の FolderTree（推定） |
| 13 | B | Hierarchy の検索を消す | 検索で物を選んでから欄を空にする | 一覧が先頭に戻り、選んだ物が画面外 | 選択が見える位置へ | A-h6m.png | 未調査 |
| 14 | C | Files の上の帯 | パンくずが伸びる | 「フォルダ」の選択欄が「フ」まで潰れる。幅次第で2段に折れてボタンの位置が動く | 潰れない | A-d5.png, A-s1q.png | 帯の flex の縮み方 |
| 15 | C | 削除の確認の文 | シーン直下の空の物で Delete | Prefab の中の物の説明が出る | 対象に合う文だけ | 画面なし | 未調査 |

参考（不具合にしていない）
- Files のフォルダは1回押すと開くので、マウスで「選ぶだけ」ができない（F2・Delete は右クリックから）。仕様かもしれない
- Scene の中央に「ストリームを開始しています…」がテスト中ずっと出たまま（静止画は更新される）。見えない Chrome で動画を復号できないせいかもしれず、未切り分け

## 台本の項目ごと

| 項目 | 結果 |
|---|---|
| 1 取り込み | 通った（フォルダ作成・アップロード）。不具合 2・3・10 |
| 2 Files の操作 | 通った: 検索・選択・Ctrl／Shift・右クリック・名前変更（変換中の Enter は無視される）・複製・削除・ツリー展開・Space の開閉。不具合 1・3・7・8・12・14。コピー貼り付け（Files）は未実施 |
| 3 Prefab の D&D | Hierarchy へは通った。Scene へは不具合 4 |
| 4 Hierarchy | 通った: 検索・選択・Shift の複数選択・まとめて親子付け・親から外す・並べ替え・右クリックメニュー表示・F2（変換中の Enter は無視、Escape で取り消し）・Ctrl+D・Ctrl+C/V・Delete。不具合 5・6・9・13・15。左右キー・切り取り・Ctrl 複数選択は未実施 |
| 5 Inspector | 未実施 |
| 6 マテリアル・テクスチャ | 未実施 |
| 7 Scene | 未実施 |
| 8 表情・メニュー・Animator | 未実施 |
| 9 Undo／Redo・History・保存 | 未実施 |
| 本人の指摘 2（値の変更で Scene が更新） | 未実施（参考: Prefab の追加では、Scene を触らずに絵が変わった） |
| 本人の指摘 8（フレームに合わせた後のドラッグ） | 未実施 |
| 本人の指摘 9（FaceEmo の操作） | 未実施 |
| 本人の指摘 10（Target Avatar へ D&D） | 未実施 |

## 残した変更（salt-avatar-eval、控えあり）

- Assets/_ubtest/ に ubA_blue.png・ubA_check.png・ubA_third.png（Unity が作った .meta を含む）。テスト画像.png は削除（OS のゴミ箱）
- シーン Salt_Chibi（操作のたびに保存されている）:
  - Chibi_SaltN_Kisekae の下に pearl_drop_snow（Prefab）を追加
  - Hair を有効にした（元は無効）
  - 空の物: /ubA_P、/ubA_P (1)、/ubA_A、Chibi_SaltN_Kisekae/pearl_drop_snow/ubA_B
- アップロードにより Unity が3回起動し直した
- 画面のレイアウトは初期レイアウトに戻した
- アップロード（VRChat）・パッケージ・git の操作はしていない。リポジトリのファイルは変えていない
