# 画面の使い勝手テスト B（sample-world-test, 2026-12-07）

途中で区切り。パスは /home/example-user/.local/state/unibridge-test-20261207/ の下。重さ: S=データ損失・嘘の表示、A=操作できない、B=状態が分かりにくい、C=見た目。

| # | 重さ | 場所 | 再現 | 起きること | 期待 | 証拠 | 原因の当たり |
|---|---|---|---|---|---|---|---|
| 1 | A | Scene の「表示」メニュー | 800×600 で開く（390×844 も下端が少し出る） | 下端が y=817 まで伸び、スクロールもできず下の項目（スナップなど4つの部品）が押せない | 画面内に収めて中でスクロール | layers-800.png | app/ui.module.css:8681 .sceneViewMenu に max-height・overflow が無い（PreviewPanel.tsx:1587） |
| 2 | A（コード読みのみ） | Inspector の文字列・数値の欄 | 文字列欄で日本語を入力し、変換確定の Enter | Enter が親へ届き、isComposing を見ずに保存が走る | 変換中は何もしない | なし（実機で未再現） | InspectorPanel.tsx:769-773。String/Number の input（同 520-565 付近）は stopEnterPropagation も無い |
| 3 | A（1回の観察） | Inspector（Unity の部品の写し） | 1200×760（125% 相当）で読み込み、SceneDescriptionBlock を選択 | 右側が切れ、Mesh の×・選ぶボタンと選択欄の矢印が見えない | 幅に合わせて並べ直す | size-ja-z125.png | 未特定（写しの幅の追従） |
| 4 | B | ≡ メニュー・ビルド対象メニュー | 開いて Escape | 閉じない（外押しでは閉じる） | Escape で閉じる | burger-800-esc.png | MenuBar.tsx:45-51 は pointerdown だけ。BuildTargetChip.tsx にも Escape の処理なし |
| 5 | B | ＋などのポップアップメニュー（PopupMenu） | ＋を開いて ↓ キー | 焦点が＋ボタンに残り、矢印で項目に移れない（body 末尾に出るので Tab でもすぐには届かないはず。Tab は未確認） | 開いたら先頭の項目へ焦点、↑↓で移動、閉じたら戻る | t6-plusmenu.png | PopupMenu.tsx（focus と矢印キーの処理が無い） |
| 6 | B | ペインの分割・閉じる | Claude タブを中央の右端へ運んで分割し、×で閉じる | Hierarchy の幅が 216→364→549px に勝手に広がり、閉じても戻らない | 分けた枠の中だけで幅を分け、閉じたら隣が引き取る | t4-split-done.png, t7-added.png | DockviewShell.tsx（dockview の均等割り）と推測 |
| 7 | B | Hierarchy（狭い窓） | 1024×700、150% 相当 | 名前が1字か0字になり、どれがどれか分からない（左の目・ピックの列と字下げが幅を食う）。既定の 1500px でも多くが省略 | 名前が読める最小幅 | size-ja-z150.png, size-en-1024.png | 初期幅 W*0.2（DockviewShell.tsx buildAreaLayout）と字下げ |
| 8 | B（7秒時点のみ） | Package Manager パネル | ＋から開く | 中身が真っ白で、読み込み中の表示も見えない（DOM には「まだ内容が描画されていません」の文がある） | 状態が見える | sheet3.png | 未特定 |
| 9 | B（要確認） | ウィンドウの一覧 | Unity の窓のパネルを一通り開閉してから開く | Audio Mixer・Frame Debugger・Light Explorer・Lighting・Occlusion が2枚ずつある（19件） | 1型1枚（コードの意図） | sheet2.png (21) | UnityToolWindowPanel.tsx:27-38。dev の effect 二重実行で同時に open した可能性（本番ビルドでは未確認） |
| 10 | C | Scene の道具の帯 | 1000×633・1200×760・800×600 | 帯が映像の上端に重なり、アイコンが薄くなって無効に見える（押せはする） | 映像と分ける、または読める下地 | stage-fresh-1000.png, size-ja-z125.png | PreviewPanel の重ね配置 |
| 11 | C | Scene の道具の帯（スマホ） | 390×844 | 「フレーム」ボタンだけ2段目に落ちて映像に重なる。説明の帯は4行で映像の下を覆う | 1段に収める・説明を畳む | size-ja-390.png | 同上 |
| 12 | C | ファイルの「フォルダ／商品ごと」選択欄（英語） | en で 1024×700 | 矢印だけに潰れ、文字が見えない（日本語は HANDOFF に既知） | 最小幅を持たせる | size-en-1024.png | FileBrowser の上の帯の flex |
| 13 | C | Claude パネルの入力例 | ワールドのプロジェクトで開く | 「Plum の元の服（ドレス）を隠して」「Milk Tea Twintails を…」という特定の持ち物の例が固定で出る | プロジェクトに依らない例 | sheet1.png (03), t7-added.png | lib/i18n/ja.ts:434,436（en も同じキー） |
| 14 | C | Profiler パネル | ＋から開く | 「0.1ms (10000FPS)」が何重にも重なって黒くつぶれる | 重ならない | sheet3.png | Unity の窓の写し |
| 15 | C | Git パネル・ファイルの上の帯 | 開く／右の枠を細くする | 左右の余白が 0 で文字やボタンが枠に接する。細い枠では Pull/Push などが切れて横スクロール | 他のパネルと同じ余白・折り返し | s4-insp-min.png | GitPanel の本体に余白が無い |
| 16 | C | Inspector の Transform | オブジェクトを選ぶ | -0.70000005・-90.00001 のように float の誤差がそのまま出て欄からはみ出す | Unity と同じ桁で表示 | reset.png | InspectorHeader.tsx の軸の値 |
| 17 | C | 読み込み直後の Hierarchy | Unity 停止中に開く | 「「更新」を押してください」と出るが、その場に「更新」ボタンが無い（自動で読まれる） | 読み込み中の文にする | start.png | HierarchyPanel.tsx:1247-1249、ja.ts hierarchy.not_dumped |

## 台本の項目ごと

| 項目 | 結果 |
|---|---|
| B1 タブの移動・分ける・閉じる・＋・境目のドラッグ・レイアウトを戻す | 操作は全部通った。不具合 #6 |
| B2 1500×950・1024×700・800×600・390×844・125%・150%（拡大率は表示領域を割って再現） | 撮影済み。不具合 #1 #3 #7 #10 #11 |
| B3 日英の撮り比べ（初期の画面） | 訳の抜けは見つからず。不具合 #12。パネル個別の英語は未実施 |
| B4 端で切れない・Escape・外押し | ≡・ビルド対象・レイアウト・Unity の状態・Scene の表示・＋ を確認。外押しは閉じた。不具合 #1 #4 #5。右クリックメニュー（Hierarchy・Files）の端は未実施 |
| 全パネル: 日本語・広い窓 | 32枚を一度ずつ開いた。不具合 #8 #9 #13 #14 |
| 全パネル: 英語・広い窓 | 未実施 |
| 全パネル: 日本語・狭い窓／英語・狭い窓 | 未実施 |
| Files: 検索・選択・Ctrl/Shift・右クリック・名前変更の実操作・ツリー展開・Space | 未実施（Assets/_ubtest_ui は作っていない） |
| Files: 名前変更の isComposing（コード読み） | 通った（explorer-parts.tsx:63、DownloadsPanel.tsx:165 とも isComposing を見る。レイアウト名 LayoutMenu も同じ） |
| キーボードだけ（Tab の移動） | 未実施 |
| キーボードだけ（Escape） | メニュー類のみ確認（#4） |

## 注意
- レイアウトは 1500px 幅と狭い幅の両方で「初期レイアウトに戻す」を実行済み。
- sample-world-test のシーン CSimTest が途中から未保存（*）になった。保存はしていない。履歴に今日の操作は無く、原因は未特定（選択して Unity の Inspector が描いたためか、私の押下かは不明）。
- テスト中に Unity 側で開いたツールの窓（Audio Mixer など）は残っている。
- 「ストリームを開始しています…」が映像の上に残るのは、見えないブラウザの既知の症状（HANDOFF）なので不具合にしていない。
- 英語 390px で「Fetching the hierarchy…」の通知がシーン名の行を覆う指摘が点検役から1件（読み込み中の一時表示の可能性があり未確認）。
