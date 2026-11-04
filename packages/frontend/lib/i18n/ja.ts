/**
 * 日本語の辞書。**キーの正はこのファイル。**
 *
 * `en.ts` は `Record<keyof typeof ja, string>` で受けるので、ここにキーを足すと
 * 英語側が足りないうちは `tsc --noEmit` が落ちる。それが訳し漏れの検出器。
 *
 * キーの付け方: `<場所>.<もの>`。`error.*` の後半は**backendが返すコード**と
 * 一致させる（`translateCode` が `error.` を前に付けて引く）。
 *
 * 訳さないもの: Unity・git・VPMの固有名詞（`GameObject` `Prefab` `.gitignore`
 * `commit` `push`）。英語の画面でも日本語の画面でも同じ綴りで出す。
 */

export const ja = {
  // -------------------------------------------------------------------------
  // 共通
  // -------------------------------------------------------------------------
  "common.loading": "読み込み中…",
  "common.retry": "再試行",
  "common.cancel": "キャンセル",
  "common.close": "閉じる",
  "common.select_project_first": "先にプロジェクトを選択してください。",

  // -------------------------------------------------------------------------
  // ヘッダ
  // -------------------------------------------------------------------------
  "header.current": "選択中:",
  "header.no_project": "プロジェクト未選択",
  "header.back_to_projects": "プロジェクト一覧",

  // -------------------------------------------------------------------------
  // パネルの名前（タブとメニューの両方で使う）
  // -------------------------------------------------------------------------
  "dock.add_tab": "この帯にパネルを足す",
  "explorer.location": "見る場所",
  "explorer.this_project": "{name}（開いているプロジェクト）",
  "panel.project": "プロジェクト",
  "panel.files": "ファイル",
  "panel.vpm": "パッケージ (VPM)",
  "panel.git": "Git",
  "panel.preview": "Scene",
  "panel.hierarchy": "Hierarchy",
  "panel.inspector": "プロパティ",
  "panel.upload": "アップロード",
  "panel.history": "履歴",
  "panel.logs": "Console",
  "menubar.label": "メニューバー",
  "menubar.save_label": "メニューから保存",
  "menubar.file.new_scene": "新しいシーン",
  "menubar.file.open_scene": "シーンを開く",
  "menubar.file.save": "保存",
  "menubar.file.upload": "VRChat にアップロード…",
  "menubar.file.projects": "プロジェクトの一覧に戻る",
  "menubar.edit.history": "操作履歴（元に戻す）",
  "menubar.edit.settings": "設定…",
  "menubar.assets.import": "パッケージを取り込む…",
  "menubar.assets.refresh": "読み直す",
  "menubar.component.add": "コンポーネントを追加…",
  "menubar.window.menu_list": "メニューの一覧",
  "menubar.window.rebuild": "メニューを読み直す",
  "menubar.confirm_again": "「{name}」は前回 Play Mode に入りました。実行するなら、もう一度選んでください。",
  "menubar.close_result": "閉じる",
  "editor_windows.window_gone": "この窓は Unity で閉じられました。",
  "editor_windows.close_tab": "このタブを閉じる",
  "hierarchy.vis.hide": "Scene で隠す（Alt で子は残す）",
  "hierarchy.vis.show": "Scene に出す（Alt で子は残す）",
  "hierarchy.vis.pick_off": "Scene で押せなくする（Alt で子は残す）",
  "hierarchy.vis.pick_on": "Scene で押せるようにする（Alt で子は残す）",
  "sceneView.title": "表示",
  "sceneView.draw": "描き方",
  "sceneView.draw.shaded": "ふつう（Shaded）",
  "sceneView.draw.wire": "線だけ（Wireframe）",
  "sceneView.draw.shadedWire": "線を重ねる（Shaded Wireframe）",
  "sceneView.grid": "グリッド",
  "sceneView.skybox": "空（Skybox）",
  "sceneView.snap": "スナップ",
  "sceneView.snap_move": "移動 (m)",
  "sceneView.snap_rotate": "回転 (°)",
  "sceneView.snap_scale": "拡大 (倍)",
  "sceneView.snap_hint": "オフでも、Ctrl（⌘）を押しながら動かすと刻みに合わせます",
  "files.prefab_drop.original": "元の Prefab にする",
  "files.prefab_drop.variant": "Prefab Variant にする（Prefab の根のとき）",
  "native.object_clear": "外す（None にする）",
  "color_picker.intensity": "明るさ（HDR）",
  "files.favorites": "お気に入り",
  "files.menu.favorite": "お気に入りに足す",
  "files.menu.unfavorite": "お気に入りから外す",
  "unity_console.tab": "Unity",
  "unity_console.tab_unibridge": "unibridge",
  "unity_console.collapse": "まとめる",
  "unity_console.errors_only": "警告とエラーだけ",
  "unity_console.counts": "ログ {log}・警告 {warn}・エラー {err}",
  "unity_console.not_running": "Unity が動いていないので、ここには何も出ません（動き出すと出ます）",
  "unity_console.skipped": "一度に多く出たので、古い分を飛ばしました",
  "unity_console.empty": "Unity のログはまだありません",
  "game.aspect": "縦横比",
  "game.aspect_free": "Free（枠に合わせる）",
  "game.stats": "{width}×{height}・{fps}fps",
  "history.detail.anim-edit": "{clip} のキーを{count}件編集",
  "animation.loop_toggle": "ループ",
  "animation.value": "値",
  "animation.frame": "フレーム",
  "animation.delete_key": "キーを消す",
  "animation.delete_curve": "この行を消す",
  "animation.edit_hint": "キーを横に引いて動かす・行の空いた所をダブルクリックでキーを足す・Delete でキーを消す",
  "animation.label.set_key": "{name} のキーを {value} に",
  "animation.label.add_key": "{name} にキーを足す",
  "animation.label.move_key": "{name} のキーを動かす",
  "animation.label.delete_key": "{name} のキーを消す",
  "animation.label.delete_curve": "{name} の行を消す",
  "animation.label.loop": "ループを切り替える",
  "animation.save_failed": "アニメーションを書き換えられませんでした",
  "hierarchy.search": "検索",
  "hierarchy.search_none": "見つかりません",
  "hierarchy.prefab_prefix": "プレハブ:",
  "hierarchy.menu.create": "作成",
  "hierarchy.menu.scene": "シーンのメニュー",
  "hierarchy.menu.place_prefab": "プレハブを置く",
  "hierarchy.menu.place_prefab_under": "{name} の下にプレハブを置く",
  "hierarchy.menu.place_prefab_here": "ここにプレハブを置く",
  "hierarchy.menu.save_scene": "シーンを保存",
  "hierarchy.menu.open_prefab": "プレハブを開く",
  "hierarchy.menu.back_to_scene": "シーンに戻る",
  "hierarchy.menu.activate": "有効にする",
  "hierarchy.menu.deactivate": "無効にする",
  "hierarchy.menu.properties": "プロパティ",
  "hierarchy.menu.delete": "削除",
  "gizmo.tools": "道具",
  "gizmo.tool.view": "視点",
  "gizmo.tool.move": "移動",
  "gizmo.tool.rotate": "回転",
  "gizmo.tool.scale": "拡大",
  "gizmo.applying": "書き込んでいます…",
  "gizmo.unsaved_edits": "先にプロパティの未保存の変更を保存するか、取り消してください",
  "gizmo.job_label": "{name}: {what}",
  "upload.info_only.title": "情報だけ更新（ビルドしない）",
  "upload.info_only.open": "送る内容を確かめる…",
  "upload.info_only.help": "上の名前・説明・タグ・公開範囲・サムネイルを、紐づいているアバターに送ります。アバター本体はビルドも送信もしません（1分かかりません）。空欄は今の値のままです。",
  "upload.info_only.nothing": "送るものがありません。上の欄を埋めるか、サムネイルを選んでください。",
  "upload.info_only.keep": "（今のまま）",
  "upload.info_only.thumb_preview": "送る直前に撮る Scene の絵",
  "upload.info_only.target": "VRChat 上の「{name}」（{id}）を書き換えます。",
  "upload.info_only.confirm": "VRChat で更新する",
  "upload.info_only.running": "更新しています…",
  "upload.info_only.done": "更新しました。",
  "upload.info_only.unchanged": "変わったところはありませんでした（同じ値でした）。",
  "upload.info_only.open_vrchat": "VRChat で見る",
  "upload.info_only.failed": "VRChat のアバターを更新できませんでした",
  "job.compile_errors": "プロジェクトのスクリプトにコンパイルエラーがあり、Unity が処理を始められませんでした。先にここを直してください: {error}",
  "job.compile_errors_more": "プロジェクトのスクリプトにコンパイルエラーがあり、Unity が処理を始められませんでした。先にここを直してください: {error}（ほか{more}件）",
  "play.group": "Play Mode",
  "play.play": "Play",
  "play.stop": "Play をやめる",
  "play.pause": "一時停止",
  "play.step": "1フレーム進める",
  "play.entering": "Play に入っています…",
  "play.exiting": "Play を抜けています…",
  "play.banner": "Play 中です。いまの変更は Play を抜けると消えます。シーンの保存もできません。",
  "play.banner_paused": "Play 中（一時停止）です。いまの変更は Play を抜けると消えます。シーンの保存もできません。",
  "play.failed": "Play の切り替えができませんでした: {error}",
  "editor_windows.popup": "小窓",
  "lock.lock": "固定する（選んだものに追従しない）",
  "lock.unlock": "固定を外す（選んだものに追従する）",
  "inspector_head.active": "有効",
  "inspector_head.name": "名前",
  "inspector_head.tag": "タグ",
  "inspector_head.layer": "レイヤー",
  "inspector_head.transform": "Transform",
  "inspector_head.position": "位置",
  "inspector_head.rotation": "回転",
  "inspector_head.scale": "スケール",
  "inspector_head.unity_view": "Unity の表示のまま",
  "inspector_head.open_preview": "プレビュー",
  "inspector_head.open_preview_hint": "選んだ物のプレビューを別のタブで出す",
  "object_preview.none": "この物にはプレビューがありません",
  "object_preview.no_selection": "Hierarchy か Project で選ぶと、ここにプレビューが出ます",
  "object_preview.hint": "ドラッグで回す",
  "object_preview.alt": "選んだ物のプレビュー",
  "inspector_head.unity_view_hint": "上の部分（名前・タグ・Transform など）も Unity の描画で出す",
  "files.icon_size": "アイコンの大きさ",
  "files.view": "表示",
  "files.view_list": "リスト",
  "files.view_icons": "アイコン",
  "settings.browser.heading": "ブラウザ",
  "settings.browser.auto_extract": "落とした zip を自動で展開する",
  "settings.browser.auto_extract_note": "ブラウザで落とした zip を、落とし終えたら同じ場所の同じ名前のフォルダへ展開します（Safari の「ダウンロード後、安全なファイルを開く」と同じ）。zip は残します。進み具合は右上の Unity の状態と、ファイルタブに出ます。この設定はこのサーバーに1つで、どの端末から開いても同じです。",
  "settings.preview_mode.heading": "Scene の映し方",
  "settings.preview_mode.stream": "ストリーム（動き続ける）",
  "settings.preview_mode.snapshot": "1枚ずつ撮る",
  "settings.preview_mode.note_stream": "Unity と同じく Scene が動き続けます。スマホでは通信量が多めです。",
  "settings.preview_mode.note_snapshot": "変更のたび（または「撮影」で）1枚ずつ撮ります。回線が細いときに軽くなります。",
  "viewgizmo.label": "視点の向き",
  "viewgizmo.+x": "+X の側から見る（右）",
  "viewgizmo.-x": "-X の側から見る（左）",
  "viewgizmo.+y": "上から見る",
  "viewgizmo.-y": "下から見る",
  "viewgizmo.+z": "+Z の側から見る（アバターの正面）",
  "viewgizmo.-z": "-Z の側から見る（アバターの背中）",
  "viewgizmo.persp": "Persp",
  "viewgizmo.iso": "Iso",
  "viewgizmo.to_persp": "透視投影にする",
  "viewgizmo.to_iso": "平行投影（Iso）にする",
  "panel.game": "Game",
  "game.alt": "Game ビュー",
  "game.no_camera": "シーンにカメラがありません。Game ビューを見るにはカメラを置いてください（GameObject > Camera）。",
  "modal.from_unity": "Unity",
  "modal.untitled": "確認",
  "modal.hide": "あとで答える",
  "modal.banner": "Unity でダイアログが開いています（答えるまでほかの操作は待たされます）。",
  "modal.open": "ダイアログを出す",
  "modal.close": "閉じる（キャンセル）",
  "upload.checks.title": "検査（Validations）",
  "upload.checks.run": "VRChat SDK の検査を走らせる",
  "upload.checks.rerun": "検査し直す",
  "upload.checks.running": "検査しています…（1分半ほど）",
  "upload.checks.not_yet": "VRChat SDK の Builder タブと同じ問題とパフォーマンスランクを出します。",
  "upload.checks.stale": "この検査のあとでシーンが変わっています。",
  "upload.checks.blocking": "エラーが{count}件あり、このままでは上げられません。",
  "upload.checks.no_items": "問題は見つかりませんでした。",
  "upload.checks.auto_fix": "Auto Fix",
  "upload.checks.fix_note": "Auto Fix は VRChat SDK のボタンと同じ処理です。操作履歴で戻せるのはシーンだけで、アニメーションやテクスチャのインポート設定などアセットの変更は戻せません。",
  "upload.checks.basis_pc": "PC の基準",
  "upload.checks.basis_mobile": "Quest（モバイル）の基準",
  "upload.checks.stats_all": "パフォーマンスの全項目を出す（{count}）",
  "upload.checks.stats_less": "改善が要る項目だけ出す",
  "upload.checks.failed": "VRChat SDK の検査が失敗しました",
  "upload.checks.level.error": "エラー",
  "upload.checks.level.warning": "警告",
  "upload.checks.level.info": "情報",
  "upload.checks.level.link": "リンク",
  "upload.blueprint.title": "Blueprint ID",
  "upload.blueprint.no_target": "上でアバターを選んでください（「シーンから探す」）",
  "upload.blueprint.no_pipeline": "このアバターには Pipeline Manager がありません",
  "upload.blueprint.none": "なし（新しいアバターとして上がります）",
  "upload.blueprint.copy": "写す",
  "upload.blueprint.remote_name": "（{name}）",
  "upload.blueprint.copied": "写しました",
  "upload.blueprint.detach": "外す",
  "upload.blueprint.help_attached": "次のアップロードは VRChat のこのアバターを上書きします。新しいアバターとして上げるなら外してください。",
  "upload.blueprint.help_new": "前に上げたアバターを更新するなら、下の自分のアバターから選んでください。",
  "upload.blueprint.fetch": "自分のアバターを VRChat から読む",
  "upload.blueprint.refresh": "自分のアバターを読み直す",
  "upload.blueprint.fetching": "VRChat から読んでいます…",
  "upload.blueprint.show_list": "自分のアバターを出す（{count}）",
  "upload.blueprint.hide_list": "隠す",
  "upload.blueprint.use": "この ID を使う",
  "upload.blueprint.linked": "紐づけ済み",
  "upload.blueprint.list_failed": "VRChat から自分のアバターを読めませんでした",
  "upload.blueprint.attach_label": "{name}: Blueprint ID {id}",
  "upload.blueprint.detach_label": "{name}: Blueprint ID を外す",
  "panel.assistant": "Claude",
  "browser.keyboard_toggle": "キーボードを出す・しまう",
  "browser.open_in_client": "このページを、この端末のブラウザの新しいタブで開く",
  "panel.downloads": "ファイル",
  "downloads.root": "ダウンロード",
  "downloads.place_label": "見る場所",
  "downloads.current_mark": "（選択中）",
  "downloads.add_to": "プロジェクトに追加",
  "downloads.import_to": "取り込む…",
  "downloads.pick_place": "「{name}」を追加する場所を選んでください（プロジェクトとフォルダ）",
  "downloads.pick_import": "「{name}」を取り込むプロジェクトを選んでください",
  "downloads.add_here": "{place} に追加",
  "downloads.import_here": "{name} に取り込む",
  "downloads.import_selects": "このプロジェクトを選択中にして、Unity で取り込みます。",
  "downloads.cancel": "やめる",
  "downloads.added": "{name} を {project} に追加しました（{path}）",
  "import.title": "{name} を取り込む",
  "import.reading": "中身を読んでいます…",
  "import.summary": "{total} 件（NEW {fresh}・更新 {changed}・同じ {same}）のうち {picked} 件を選んでいます。",
  "import.changed": "更新",
  "import.changed_title": "プロジェクトにあるものと中身が違います（取り込むと置き換わります）",
  "import.moved": "別の場所にある",
  "import.nothing_new": "すべてプロジェクトにあるものと同じです。取り込み直すときは選んでください。",
  "import.into": "取り込み先: {project}",
  "import.preparing": "準備しています…",
  "import.waiting": "順番待ち",
  "import.active": "{count} 件を取り込んでいます（{seconds} 秒）",
  "import.starting": "Unity を起動しています（{seconds} 秒）",
  "import.completed": "取り込みました",
  "import.failed": "失敗しました",
  "import.resumed": "{name} の取り込みを続けています。終わったら知らせます。",
  "import.name_join": "、",
  "import.done": "{name} の取り込みが終わりました。",
  "import.all": "すべて選ぶ",
  "import.none": "すべて外す",
  "import.start": "取り込む",
  "import.background": "閉じる（取り込みは続きます）",
  "downloads.extract": "展開",
  "downloads.activity": "落としている・展開しているもの",
  "downloads.extract_failed": "{name} を展開できませんでした",
  "downloads.extracted": "{name} を展開しました",
  "downloads.in_package": "Unitypackage の中を見ています（読むだけです。取り込むと、中のどれを入れるかを選べます）",
  "downloads.in_zip": "zip の中を見ています（展開すると、中のファイルを取り込んだりプロジェクトに置いたりできます）",
  "downloads.empty": "まだ何も落としていません。「ブラウザ」で落としたものがここに並びます",
  "downloads.empty_folder": "空のフォルダです",
  "downloads.delete_confirm": "もう一度押すと消す",
  "panel.browser": "ブラウザ",
  "browser.back": "戻る",
  "browser.forward": "進む",
  "browser.reload": "読み込み直す",
  "browser.address_placeholder": "URL か検索する言葉",
  "browser.starting": "ブラウザを起動しています…",
  "browser.keyboard": "ブラウザへの文字入力",
  "browser.downloads_button": "ダウンロード",
  "browser.downloads_empty": "まだ何も落としていません",
  "browser.download_failed": "失敗しました",
  "browser.downloads": "ダウンロード（サーバーに保存）",
  "browser.import": "取り込む",
  "browser.place": "プロジェクトに置く",
  "browser.delete": "消す",
  "browser.importing": "{name} を取り込んでいます…",
  "browser.imported": "{name} を取り込みました",
  "browser.placed": "{name} をプロジェクトに置きました（{path}）",
  "assistant.empty": "開いている Unity プロジェクトについて聞いたり、作業を頼んだりできます。ブラウザで探して落とし、取り込むところまで頼むこともできます。Claude が変えたことは History に残るので、そこから戻せます。",
  "assistant.example1": "いまアバターに何が着ている？衣装の部品を並べて",
  "assistant.example2": "Plum の元の服（ドレス）を隠して",
  "assistant.example3": "衣装をセットアップするメニューはどれ？いま実行できる？",
  "assistant.example4": "BOOTH のライブラリから Milk Tea Twintails を探して、落としてプロジェクトに取り込んで",
  "assistant.sessions": "会話",
  "assistant.session_new": "（新しい会話）",
  "assistant.sessions_empty": "まだ会話はありません。",
  "assistant.running": "返答中",
  "assistant.message_count": "{count} 件",
  "assistant.session_untitled": "（名前なし）",
  "assistant.other_running": "別の会話「{title}」が返答中です（同時に動かせるのは1つです）。",
  "assistant.show": "見る",
  "assistant.tool.browser_open": "ページを開いた",
  "assistant.tool.browser_read": "ページを読んだ",
  "assistant.tool.browser_click": "ページの部品を押した",
  "assistant.tool.browser_type": "ページに文字を入れた",
  "assistant.tool.browser_key": "ページでキーを押した",
  "assistant.tool.browser_scroll": "ページを送った",
  "assistant.tool.browser_back": "前のページに戻った",
  "assistant.tool.browser_screenshot": "ページの画面を見た",
  "assistant.tool.list_downloads": "落としたものを見た",
  "assistant.tool.extract_download": "zip を展開した",
  "assistant.tool.place_download": "落としたものをプロジェクトに置いた",
  "assistant.tool.scene_screenshot": "シーンを撮った",
  "assistant.tool.preview_clips": "アニメーションを当てて撮った",
  "assistant.tool.import_download": "落としたものを取り込んだ",
  "assistant.placeholder": "聞きたいこと・頼みたいこと（Enter で送る、Shift+Enter で改行）",
  "assistant.send": "送る",
  "values.title_scene": "ふだんの顔",
  "values.title_clip": "{clip}",
  "values.kind_scene": "シーンの値",
  "values.kind_clip": "表情（アニメーション）の値",
  "values.unset": "未設定",
  "values.remove": "外す",
  "values.save_failed": "値を変えられませんでした",
  "values.label_set": "{name} を {value} に",
  "values.label_remove": "{name} を外す",
  "assistant.stop": "止める",
  "choices.label": "選択肢",
  "choices.recommended": "おすすめ",
  "choices.other": "その他（自分で書く）",
  "assistant.tools_summary": "{count} 件の操作",
  "assistant.tools_failed": "（{count} 件は失敗）",
  "assistant.jump_latest": "最新へ",
  "assistant.placeholder_running": "返答中も送れます。Claude が次の区切りで読みます（Esc で止める）",
  "assistant.queued": "待機中（Claude が次の区切りで読みます）",
  "assistant.new": "新しい会話",
  "assistant.thinking": "Claude が作業しています…",
  "assistant.cancelled": "止めました。",
  "assistant.failed": "Claude が最後までできませんでした: {detail}",
  "assistant.note": "Claude は Claude Code と同じように、このプロジェクトを読んだり変えたりします。シーンの変更は History に残ります。アップロードを頼むと確認の窓が出て、押したときだけ上がります。返答中も続けて送れます。",
  "assistant.mode.label": "許可のモード",
  "assistant.mode.manual": "毎回聞く",
  "assistant.mode.acceptEdits": "編集は自動で許可",
  "assistant.mode.auto": "Auto",
  "assistant.mode.plan": "Plan",
  "assistant.permission.ask": "Claude がこれをしようとしています:",
  "assistant.permission.allow": "許可",
  "assistant.permission.deny": "拒否",
  "assistant.permission.allowed": "許可した",
  "assistant.permission.denied": "拒否した",
  "assistant.tool.not_done": "（行っていない）",
  "assistant.tool.Bash": "コマンドを実行した",
  "assistant.tool.Edit": "ファイルを編集した",
  "assistant.tool.Write": "ファイルを書いた",
  "assistant.tool.NotebookEdit": "ノートブックを編集した",
  "assistant.tool.WebFetch": "Web ページを読んだ",
  "assistant.tool.WebSearch": "Web を検索した",
  "assistant.tool.ExitPlanMode": "計画を出した",
  "assistant.tool.get_status": "Unity の様子を見た",
  "assistant.tool.list_scenes": "シーンの一覧を見た",
  "assistant.tool.list_prefabs": "プレハブの一覧を見た",
  "assistant.tool.get_hierarchy": "Hierarchy を読んだ",
  "assistant.tool.get_inspector": "Inspector を読んだ",
  "assistant.tool.set_property": "値を変えた",
  "assistant.tool.add_prefab": "プレハブを置いた",
  "assistant.tool.delete_gameobject": "GameObject を消した",
  "assistant.tool.remove_component": "コンポーネントを外した",
  "assistant.tool.list_menu_items": "メニューの一覧を見た",
  "assistant.tool.run_menu_item": "メニューを実行した",
  "assistant.tool.save_scene": "シーンを保存した",
  "assistant.tool.list_history": "操作履歴を見た",
  "assistant.tool.Read": "ファイルを読んだ",
  "assistant.tool.Glob": "ファイルを探した",
  "assistant.tool.Grep": "ファイルの中を探した",
  "panel.settings": "設定",

  // パネルのメニュー・タブ
  "panel_menu.button": "パネル",
  "panel_tab.fallback": "パネル",
  "panel_tab.close": "{name}を閉じる",
  "panel_tab.float": "浮かせる",
  "panel_tab.dock": "元の並びに戻す",

  // -------------------------------------------------------------------------
  // エラー表示（`ErrorNotice`）
  // -------------------------------------------------------------------------
  "error.title.api": "APIエラー (HTTP {status})",
  "error.reconnecting": "サーバーとつながるのを待っています。つながったら自動で読み直します。",
  "error.title.offline": "backendに接続できません",
  "error.title.unexpected": "予期しないエラー",
  "error.title.known": "エラー",
  // パネルが落ちたときの表示（`PanelErrorBoundary`）。`error.*` は backend のコードと揃える決まりなので分ける
  "panel_crash.chunk": "このパネルの読み込みに失敗しました。ページを読み込み直すと直ります。",
  "panel_crash.reload": "ページを読み込み直す",
  "error.unreachable":
    "backendに接続できませんでした（{path}）。backendが起動しているか確認してください。",

  // 本文に補足を足す時の組み方（括弧は言語で違う）
  "error.with_hint": "{message}（{hint}）",

  // ステータスコードからの補足。**backendが理由を言っていない時だけ**足る
  "error.hint.409": "プロジェクトが開かれていない可能性があります",
  "error.hint.404": "対象が見つかりません",
  "error.hint.502": "backendから外部サービス（Gitea等）へ到達できません",
  "error.hint.500": "backend側で処理に失敗しました",

  // -------------------------------------------------------------------------
  // backendが返すエラーコード（`error.` の後ろがコード）
  // -------------------------------------------------------------------------
  "error.project_not_selected": "プロジェクトが選択されていません",
  "error.assistant_busy": "Claude がまだ返事をしています。終わるまで待つか、止めてください",
  "error.project_not_found": "プロジェクトが見つかりません",
  "error.project_not_open": "プロジェクトが開かれていません",
  "error.project_switched": "待っている間に別のプロジェクトが開かれたため、取りやめました",
  "error.not_a_git_repo": "git リポジトリではありません",
  "error.already_git_repo": "{path} はすでにGit管理下です",
  "error.outer_repo_tracks_project":
    "外側のリポジトリ {root} がこのプロジェクトのファイルをすでに管理しています。ここでリポジトリを作ると、同じファイルを2つのリポジトリが二重に管理する状態になります",
  "error.hierarchy_not_dumped":
    "まだHierarchyがダンプされていません。先に更新を実行してください。",
  "error.inspector_not_dumped":
    "まだInspectorがダンプされていません。GameObjectを選択してください。",
  "error.structural_edit_no_result":
    "構造的な変更の結果がありません（まだ実行していないか、結果を書く前にUnityが終了しました）",
  "error.parse_failed": "{file} の解析に失敗しました: {detail}",
  "error.history_snapshot_missing": "この操作の控えはありません",
  "error.unknown_phase": "未知のphaseです: {phase}",
  "error.unknown_build_target": "未知のbuildTargetです: {target}",
  "error.phase_result_missing": "{phase} の結果がまだありません",
  "error.login_in_progress": "VRChatへのログインがすでに進んでいます",
  "error.login_not_waiting_for_code": "ログインはコードを待っていません",
  "error.no_target_gameobject":
    "追加先のGameObjectが指定されていません（Hierarchyで選択してください）",
  "error.prefab_root_not_deletable": "Prefabのルート自身は削除できません",
  "error.no_target_prefab": "戻す先のPrefabインスタンスが指定されていません",
  "error.layout_save_failed": "レイアウトを {path} に保存できませんでした: {detail}",
  "error.bad_scope": "scope は manage か editor です",
  "error.bad_body": "リクエストの本文が読めません",
  "error.vrcget_missing": "vrc-getが見つかりません。{hint}",
  "error.layout_name_required": "レイアウトの名前を入れてください",
  "error.layout_name_too_long": "名前が長すぎます（{max}文字まで）",
  "error.layout_empty": "レイアウトの中身がありません",
  "error.layout_too_large": "レイアウトが大きすぎます（{kb}KB）",
  "error.layout_duplicate": "「{name}」はもうあります",
  "error.layout_duplicate_advice":
    "「{name}」はもうあります。別の名前にするか、そちらを上書き保存してください",
  "error.layout_limit":
    "保存できるレイアウトは{max}件までです。いらないものを消してください",
  "error.layout_not_found": "そのレイアウトはもうありません",
  // -------------------------------------------------------------------------
  // 設定パネル
  // -------------------------------------------------------------------------
  "settings.vpm.heading": "VPMリポジトリ",
  "settings.vpm.note":
    "パッケージの配布元。ここに登録されていないリポジトリのパッケージは、最新版と比べられないため「更新を確認できない」と出ます。ALCOM／VCCに登録済みのリポジトリはそのまま出ます（設定ファイルを共有しています）。",
  "settings.vpm.source.builtin": "組み込み",
  "settings.vpm.unregister": "登録解除",
  "settings.vpm.url_placeholder":
    "リポジトリのURL (例: https://vpm.anatawa12.com/vpm.json)",
  "settings.vpm.name_placeholder": "表示名（省略可）",
  "settings.vpm.add": "追加",
  "settings.vpm.checking": "リポジトリを確認しています（配布元のJSONを取得します）…",
  "settings.vpm.add_failed": "リポジトリを追加できませんでした",

  "settings.theme.heading": "テーマ",
  "theme.system": "端末に合わせる",
  "theme.light": "ライト",
  "theme.dark": "ダーク",
  "settings.shape.heading": "形",
  "shape.flat": "フラット（線で区切る）",
  "shape.islands": "Islands（パネルを角丸の島にする）",
  "settings.palette.heading": "配色",
  "palette.linear": "Linear",
  "palette.geist": "Geist",
  "palette.shadcn": "shadcn",
  "palette.github": "GitHub",
  "palette.catppuccin": "Catppuccin",
  "palette.nord": "Nord",
  "palette.rosepine": "Rosé Pine",
  "palette.unibridge": "以前の配色",
  "settings.device_only":
    "この端末（このブラウザ）にだけ保存されます。スマホとPCで別々に選べます。",

  "settings.language.heading": "言語",
  "language.system": "端末に合わせる",
  "language.ja": "日本語",
  "language.en": "English",

  // -------------------------------------------------------------------------
  // キーボードショートカット（設定パネルの一覧と、その場に出す案内）
  //
  // **キーの綴りも辞書に置く。** 「/ または Cmd+F」の「または」は日本語。
  // -------------------------------------------------------------------------
  "settings.shortcuts.heading": "キーボードショートカット",
  "settings.shortcuts.note":
    "Cmd+数字は使えません（macOSのブラウザがタブの切り替えに握っていて、こちらからは止められない）。そのためパネルの切り替えはCtrlです。",
  "shortcut.save": "Inspectorの変更を保存",
  "shortcut.discard": "Inspectorの変更を破棄（2回押す）",
  "shortcut.tree": "Hierarchyのツリーを移動・開閉",
  "shortcut.search": "今見ているパネルの検索欄へ",
  "shortcut.panels": "パネルを切り替え",
  "shortcut.keys.save": "Ctrl / Cmd + S",
  "shortcut.keys.discard": "Esc",
  "shortcut.keys.tree": "↑ ↓ ← →",
  "shortcut.keys.search": "/ または Ctrl / Cmd + F",
  "shortcut.keys.panels": "Ctrl + 1〜9",
  "shortcut.hint.save": "Ctrl / Cmd + S でも保存できます",
  "shortcut.hint.esc_again": "もう一度Escを押すと{count}件の変更を破棄します",

  "settings.controls.heading": "プレビューの視点操作",
  "controls.simple": "単純",
  "controls.unity": "本家Unity寄り",
  "controls.hint.simple": "押して選ぶ／Ctrl+ドラッグ・長押しして動かすと囲んで選ぶ／ドラッグで回転／ホイール・ピンチで拡縮／Shift・2本指で平行移動",
  "controls.hint.unity":
    "押して選ぶ／ドラッグで囲んで選ぶ／Alt+ドラッグで回転／右ドラッグで見回し／中ドラッグで平行移動／WASDで移動",
  "settings.controls.touch_note":
    "タッチ操作では、どちらを選んでも指1本で回転・2本指で拡縮と平行移動になります（修飾キーとWASDが押せないため）。",

  "settings.projects.heading": "プロジェクトとUnity",
  "settings.storage.heading": "unibridgeのデータの置き場",
  "settings.daemon.heading": "常駐Unity",
  "settings.daemon.enabled":
    "操作が{minutes}分間なければ自動で終了し、メモリを解放します。パッケージの更新やプロジェクトの切り替えでも終了します。",
  "settings.daemon.disabled":
    "常駐は無効です。操作のたびにUnityを起動し直します（1操作あたり25秒ほどかかります）。",
  "settings.daemon.default_suffix": "（既定値）",

  "settings.tools.heading": "パッケージ管理ツール",
  "settings.tools.vrcget_missing":
    "vrc-getが見つかりません。パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、vrc-getを入れるまで動きません（入れ方は上に出しています）。",
  "settings.tools.registry_location": "リポジトリの登録先（ALCOM／VCCと共有）:",

  "settings.readonly_note.before": "上の値はこの画面からは変えられません。変えるにはbackendの",
  "settings.readonly_note.after": "を編集してbackendを起動し直してください。",
  "settings.readonly.not_found": "見つかりません",
  "settings.readonly.origin_default": "既定値",

  // 読み取り専用の項目の名前。**backendの `key` で引く**
  "settings.item.projectsRoot": "プロジェクトを探す場所",
  "settings.item.projectsRoot.note":
    "ここの直下にあるUnityプロジェクトが一覧に出ます。変えるとプロジェクト一覧が丸ごと入れ替わり、履歴やサムネイルとの結び付きも切れます。",
  "settings.item.unityEditorPath": "Unity Editor",
  "settings.item.configDir": "設定・データの置き場",
  "settings.item.stateFile": "選択中のプロジェクト等",
  "settings.item.historyDir": "操作履歴",
  "settings.item.thumbnailsDir": "サムネイル",

  // -------------------------------------------------------------------------
  // vrc-getの導入の案内（`VrcgetRequired`）
  // -------------------------------------------------------------------------
  "vrcget.title": "vrc-getが見つかりません",
  "vrcget.why":
    "パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、すべてvrc-getを通して行っています。unibridgeだけでは代わりができないため、この画面はvrc-getを入れるまで動きません。",
  "vrcget.how": "次のどちらかで入れてください。",
  "vrcget.releases_before": " のバイナリを PATH（または ",
  "vrcget.releases_after": "）に置く",
  "vrcget.shared_note":
    "ALCOM／VCCで登録済みのリポジトリは、vrc-getを入れればそのまま使えます（設定ファイルを共有しています）。",
  "vrcget.rechecking": "確認中…",
  "vrcget.recheck": "入れたので再確認",
  "vrcget.still_missing":
    "まだ見つかりません。backendを動かしているマシンのPATHに入っているか確認してください（スマホから見ている場合、入れる先はスマホではなくbackendのマシンです）。",

  // -------------------------------------------------------------------------
  // プレビュー
  // -------------------------------------------------------------------------
  "preview.no_scenes": "シーンが見つかりません",
  "preview.capturing": "撮影中…",
  "preview.capture": "撮影",
  "preview.stream_stop": "ストリーム停止",
  "preview.stream_start": "ストリーム",
  "preview.frame_content": "フレームに合わせる",
  "preview.focus_selected": "{name} に寄せる",
  "preview.focusing_selected": "寄せています…",
  "preview.focused_on": "「{name}」に寄せています（「フレームに合わせる」で全体に戻ります）",
  "preview.capturing_activity": "撮影しています…",
  "preview.alt": "プレビュー",
  "preview.not_captured": "まだ撮影されていません。",
  "preview.starting_stream": "ストリームを開始しています…",
  "preview.auto_recapture": "編集したら自動で撮り直す",
  "preview.paused": "　／　表示していない間は止めています",
  "preview.stats": "　／　{fps}fps・{kbps}KB/s",
  "preview.measuring": "　／　計測中…",

  // -------------------------------------------------------------------------
  // ログパネル
  // -------------------------------------------------------------------------
  "log.source.vpm": "パッケージ",
  "log.source.upload": "アップロード",
  "log.source.project": "プロジェクト",
  "log.source.history": "履歴",
  "log.source.system": "サーバー",
  "log.search": "ログを検索",
  "log.errors_only": "エラーと警告だけ",
  "log.clear": "消す",
  "log.dropped": "古い{dropped}行は上限（{capacity}行）を超えたため残っていません。",
  "log.gaps": "再接続までの間のログが一部残っていません。",
  "log.disconnected": "ログの受信が切れています（自動で再接続します）。",
  "log.empty": "まだログがありません。Unityやパッケージの操作をすると、ここに出ます。",
  "log.no_match": "絞り込みに一致するログがありません（全{total}行）。",

  // -------------------------------------------------------------------------
  // プロジェクトパネル
  // -------------------------------------------------------------------------
  "project.count": "{count}件",
  "project.reload": "再読み込み",

  // 新規作成（p.22-23）。雛形は抱えず、Unityに空で作らせてvrc-getでSDKを入れる
  "project.create.button": "新規作成",
  "project.create.name_placeholder": "フォルダ名（英数字と . _ - のみ）",
  "project.create.kind_avatar": "アバター",
  "project.create.kind_world": "ワールド",
  "project.create.submit": "作る",
  "project.create.creating": "作っています…",
  "project.create.note":
    "作るのに数分かかります（マシンにより30秒〜6分ほど）。作っている間 Unity は閉じます（未保存のシーンは先に保存します）。",
  "project.create.done": "{name} を作って選びました。",
  "project.create.failed": "プロジェクトを作れませんでした",
  "project.none":
    "PROJECTS_ROOT配下にUnityプロジェクトが見つかりませんでした。backendの PROJECTS_ROOT 設定を確認してください（Assets/ を持つディレクトリのみ対象です）。",
  "project.current": "選択中",
  "project.switching": "切り替え中…",
  "project.has_git": "git",
  "project.no_git": "git無し",
  "project.updated": "更新 {date}",
  "project.tools_failed.before":
    "Unity側スクリプトを自動で配置できませんでした。このままではUnityで開けません。backendのログで理由を確認するか、unibridgeの",
  "project.tools_failed.middle": "を",
  "project.tools_failed.after": "へ手でコピーしてください。",
  "project.open_in_unity": "Unityで開く",
  "project.upload_tools_missing":
    "を配置できなかったため、VRChatへのアップロードはできません（他の操作は使えます）。",
  "project.not_found": "プロジェクトが見つかりません: {id}",
  "project.editing_in_unity": "Unityで編集中:",

  // -------------------------------------------------------------------------
  // 常駐Unityの状態（ヘッダ）
  // -------------------------------------------------------------------------
  "unity.stopped": "停止中",
  "unity.starting": "起動中…",
  "unity.stopping": "終了中…",
  "unity.running": "常駐中",
  "unity.unknown": "不明",
  "unity.activity.upload": "アップロード中",
  "unity.activity.check": "SDK の検査中",
  "unity.activity.fix": "Auto Fix で修正中",
  "unity.activity.vrchat": "VRChat とやりとり中",
  "unity.activity.import": "取り込み中",
  "unity.activity.other": "別の処理中",
  "unity.busy_notice.upload": "Unity はアップロードの処理をしています。終わったら、ここにまた表示します",
  "unity.busy_notice.check": "Unity は VRChat SDK の検査をしています。終わったら、ここにまた表示します",
  "unity.busy_notice.fix": "Unity は Auto Fix で問題を直しています。終わったら、ここにまた表示します",
  "unity.busy_notice.vrchat": "Unity は VRChat とやりとりをしています。終わったら、ここにまた表示します",
  "unity.busy_notice.import": "Unity は取り込みをしています。終わったら、ここにまた表示します",
  "unity.busy_notice.other": "Unity は別の処理をしています。終わったら、ここにまた表示します",
  "unity.title_running": "{name} の常駐Unityが動いています",
  "unity.title": "常駐Unityの状態",
  "unity.gui_badge_title":
    "GUIモードで常駐しています。この状態では、プロジェクトに入っているエディタ拡張がunibridgeの操作と無関係に動き、ファイルを書き換えることがあります",

  // -------------------------------------------------------------------------
  // ファイル・実行中の表示
  // -------------------------------------------------------------------------
  "files.search": "名前で探す",
  "files.search_none": "見つかりませんでした。",
  "files.search_truncated": "見つかりすぎたので、途中までを出しています。語を足して絞ってください。",
  "files.empty": "このディレクトリは空です。",
  "files.project_root": "プロジェクトルート",
  "files.upload": "アップロード",
  "files.download": "ダウンロード",
  "files.adding": "{name} を追加しています…",
  "files.refreshing": "{name} を Unity に読み込ませています…",
  "files.refresh_failed": "Unity に読み込ませられませんでした",
  "files.added": "{name} を追加しました（{path}）",
  "files.menu.open": "開く",
  "files.menu.create": "新規作成",
  "files.menu.rename": "名前を変更",
  "files.menu.duplicate": "複製",
  "files.menu.copy": "コピー",
  "files.menu.cut": "切り取り",
  "files.menu.paste": "貼り付け",
  "files.menu.copy_path": "パスをコピー",
  "files.menu.delete": "削除",
  "files.create.folder": "フォルダ",
  "files.create.script": "C# スクリプト",
  "files.create.material": "マテリアル",
  "files.create.animation_clip": "アニメーション",
  "files.create.animator_controller": "アニメーターコントローラー",
  "files.create.avatar_mask": "アバターマスク",
  "files.creating": "作っています…",
  "files.new_folder_name": "New Folder",
  "files.new_asset_name": "New Asset",
  "files.renaming": "{name} の名前を変えています…",
  "files.moving": "{name} を動かしています…",
  "files.copying": "{name} を写しています…",
  "files.moved": "{name} を動かしました（{path}）",
  "files.copied": "{name} を写しました（{path}）",
  "files.deleting": "{name} を削除しています…",
  "files.deleted": "{name} を削除しました（OS のゴミ箱から戻せます）",
  "files.path_copied": "パスをコピーしました: {path}",
  "files.op_failed": "操作できませんでした",
  "files.delete_title": "{name} を削除しますか？",
  "files.delete_note": "OS のゴミ箱へ移します（そこから戻せます）。このアセットを使っているものからは外れます。",
  "files.create.folder_new": "新規フォルダ",
  "downloads.delete_note": "OS のゴミ箱へ移します（そこから戻せます）。プロジェクトのアセットなら .meta も一緒に移します。",
  "files.import": "取り込む",
  "files.duplicate": "複製",
  "files.duplicating": "{name} を複製しています…",
  "files.duplicated": "{name} を複製しました（{newName}）",
  "files.duplicate_failed": "複製できませんでした",
  "files.importing": "{name} を取り込んでいます…",
  "files.imported": "{name} を取り込みました",
  "files.importing_many": "{name} を取り込んでいます…（{n} / {total}）",
  "files.imported_many": "{name} の中の {count} 件を取り込みました",
  "error.zip_unreadable": "{path} を zip として読めませんでした: {reason}",
  "error.nothing_selected": "{path} の中から取り込むものが選ばれていません",
  "error.zip_has_no_unitypackage": "{path} の中に .unitypackage がありません",
  "files.import_failed": "{name} を取り込めませんでした",
  "activity.open_logs": "ログを見る",
  "activity.running": "実行中…",
  "activity.watch_logs": "進捗をログで見る",
  "activity.see_logs": "ログで詳細を見る",

  // -------------------------------------------------------------------------
  // レイアウトのメニュー
  // -------------------------------------------------------------------------
  "layout.menu.button": "レイアウト",
  "layout.menu.title_applied": "使用中: {name}",
  "layout.menu.title": "保存したレイアウト",
  "layout.applied_prefix": "使用中:",
  "layout.applied_note": "並べ替えても、上書き保存を押すまで保存内容は変わりません。",
  "layout.none_applied": "初期レイアウト（保存したものは使っていません）",
  "layout.empty": "保存したレイアウトはまだありません。",
  "layout.confirm_delete": "「{name}」を消しますか？",
  "layout.delete": "消す",
  "layout.delete_cancel": "やめる",
  "layout.in_use": "使用中・",
  "layout.width_unknown": "幅は不明",
  "layout.width": "幅{width}px",
  "layout.overwrite": "上書き",
  "layout.overwrite_title": "今の並びでこのレイアウトを書き換える",
  "layout.delete_aria": "{name} を消す",
  "layout.delete_title": "このレイアウトを消す",
  "layout.name_placeholder": "今の並びに名前を付けて保存",
  "layout.save": "保存",
  "layout.reset": "初期レイアウトに戻す",
  "layout.saved": "「{name}」を保存しました",
  "layout.overwritten": "「{name}」を今の並びで上書きしました",
  "layout.deleted": "「{name}」を消しました（今の並びはそのままです）",
  "layout.grid_unreadable": "今のレイアウトを読み取れませんでした",
  "layout.apply_failed": "レイアウトを当てられませんでした: {detail}",
  "layout.reject.unreadable": "このレイアウトの中身を読めませんでした",
  "layout.reject.empty": "このレイアウトにはパネルが1枚もありません",
  "layout.reject.unknown_panels": "この画面には無いパネルが入っています（{types}）",

  // -------------------------------------------------------------------------
  // Gitパネル
  // -------------------------------------------------------------------------
  "git.status.modified": "変更",
  "git.status.added": "追加",
  "git.status.deleted": "削除",
  "git.status.renamed": "リネーム",
  "git.status.untracked": "未追跡",
  "git.status.staged": "ステージ済み",
  "git.status.conflict": "コンフリクト",
  "git.status.other": "その他",
  "git.init.done": "Gitリポジトリを作りました（ブランチ: {branch}）。",
  "git.init.gitignore_created": ".gitignore も作りました。",
  "git.init.gitignore_kept": ".gitignore はすでにあったので触っていません。",
  "git.init.no_commit_yet": "最初のコミットはまだありません。",
  "git.committed": "コミットしました: {hash}",
  "git.no_project": "プロジェクト未選択",
  "git.not_a_repo": "Gitリポジトリではありません",
  "git.branch": "ブランチ: {branch}",
  "git.remotes": " / リモート: {names}",
  "git.creating": "作成中…",
  "git.init.here": "このプロジェクトにリポジトリを作る",
  "git.init.button": "Gitリポジトリを作る",
  "git.not_managed": "このプロジェクトはGit管理下にありません。",
  "git.init.note_kept":
    "git init を実行します。.gitignore はすでにあるので、そのまま使います。",
  "git.init.note_create":
    "git init を実行し、Unity・VRChat向けの .gitignore を作ります。",
  "git.init.note_no_first_commit":
    "最初のコミットは作りません（何を入れるかは、この一覧から選んでください）。",
  "git.no_changes": "変更されたファイルはありません。",
  "git.select_all": "すべて選択",
  "git.selected_count": "{total}件中 {selected}件を選択",
  "git.commit_message": "コミットメッセージ",
  "git.commit_selected": "選択した{count}件をコミット",
  "git.branches": "ブランチ",
  "git.branch_current": "現在",
  "git.branch_remote": "リモート",
  "git.project_not_selected":
    "プロジェクトが選択されていません。プロジェクトパネルで選ぶと、そのプロジェクトの変更がここに出ます。",

  // 外側にリポジトリがある時（3通り）
  "git.outer.warn.before": "このプロジェクト自身にはリポジトリがありません。外側の",
  "git.outer.warn.after":
    "を見ているので、下の一覧にはプロジェクトの外のファイルも入ります。",
  "git.outer.tracked.before":
    "このプロジェクトのファイルは、すでに外側のリポジトリで管理されています。そのため、ここにリポジトリを作ることはできません（同じファイルを2つのリポジトリが二重に管理する状態になり、このプロジェクトの",
  "git.outer.tracked.after": "も外側には効きません）。",
  "git.outer.ignored":
    "外側のリポジトリはこのプロジェクトを無視する設定になっているので、ここにリポジトリを作っても外側には影響しません。",
  "git.outer.plain.before":
    "外側はこのプロジェクトのファイルをまだ管理していないので、作れます。ただし作ったあとは、",
  "git.outer.plain.strong":
    "外側から見るとこのプロジェクトは中身の無い1つの入れ物になります",
  "git.outer.plain.middle":
    "（外側のリポジトリをcloneした人にはファイルが届きません）。",
  "git.outer.plain.add_before":
    "また、ここで最初のコミットを作るまでの間、外側のリポジトリで",
  "git.outer.plain.add_after": "が失敗します。",

  // -------------------------------------------------------------------------
  // その他
  // -------------------------------------------------------------------------
  "capture.failed": "撮影ジョブが失敗しました",
  "job.stream_disconnected": "ジョブの進捗ストリームが切断されました",
  // ★**接続が切れただけで「失敗しました」と言わない。**
  //   レシピもメニュー実行もべき等ではないので、「失敗した」と読ませると
  //   押し直され、**同じものが2回適用される**（`lib/jobs.ts` 冒頭）
  "job.lost_track":
    "接続が切れて、実行の結果を確かめられませんでした。まだ走っている可能性があります。もう一度押す前に、画面を取り直して現物を確かめてください",
  "job.record_gone":
    "実行の記録が見つかりませんでした（古い実行の記録は消えます）。結果は画面を取り直して確かめてください",
  "panel_host.not_ready": "画面の準備ができていません",

  // -------------------------------------------------------------------------
  // VPMパネル
  // -------------------------------------------------------------------------
  "vpm.health.folder-missing": "実体が無い",
  "vpm.health.folder-empty": "中身が空",
  "vpm.health.no-package-json": "認識されない",
  "vpm.health.version-mismatch": "バージョン食い違い",
  "vpm.health.no-registry": "更新を確認できない",
  "vpm.failed": "処理に失敗しました",
  "vpm.summary": "インストール済み {installed} / 更新可能 {updatable}",
  "vpm.summary.unresolved": " / 未照合 {count}",
  "vpm.summary.problems": " / 問題 {count}",
  "vpm.update_registries": "レジストリ更新",
  "vpm.update_all": "すべて更新",
  "vpm.view.installed": "インストール済み",
  "vpm.view.catalog": "追加",
  "vpm.package_id_placeholder": "パッケージID (例: com.vrchat.avatars)",
  "vpm.install": "インストール",
  "vpm.unresolved_hint":
    "{count}件のパッケージが、配布元のリポジトリが登録されていないため最新版と比べられません。",
  "vpm.open_settings": "設定でリポジトリを追加",
  "vpm.problems_title": "パッケージに問題が{count}件あります",
  "vpm.problems_hint":
    "manifest上は入っていることになっているため、「インストール」を押しても直りません。一度「削除」してから入れ直してください（そのパッケージを配布しているレジストリが登録されている必要があります）。",
  "vpm.removing": "{id} を削除しています…",
  "vpm.installing": "{id} を反映しています…",
  "vpm.refreshing": "リポジトリ情報を更新しています…",
  "vpm.none_installed": "インストール済みのパッケージがありません。",
  "vpm.update_available": "更新可能",
  "vpm.update": "更新",
  "vpm.remove": "削除",

  // 「追加」（カタログ）
  "vpm.catalog.installed_n": "{count}件を追加しました。",
  "vpm.catalog.installed_deps": "{ids}は依存として一緒に入りました。",
  "vpm.catalog.install_failed": "インストールに失敗しました",
  "vpm.catalog.partial": "{count}件は追加できました。",
  "vpm.catalog.search": "名前・ID・説明で検索",
  "vpm.catalog.all_registries": "すべてのリポジトリ",
  "vpm.catalog.count_unknown": "（読めません）",
  "vpm.catalog.count": "（{count}）",
  "vpm.catalog.installing": "{count}件をインストールしています…",
  "vpm.catalog.empty": "登録済みのリポジトリにパッケージが見つかりません。",
  "vpm.catalog.no_match": "条件に合うパッケージがありません。",
  "vpm.catalog.no_match_uninstalled": "条件に合う未インストールのパッケージがありません。",
  "vpm.catalog.already_installed": "すでにインストールされています",
  "vpm.catalog.install_selected": "選択した{count}件をインストール",
  "vpm.catalog.selected_names": "選んだもの: {names}",
  "vpm.catalog.clear_selection": "選択を解除",
  "vpm.catalog.badge_installed": "インストール済み",
  "vpm.catalog.badge_prerelease": "プレリリースのみ",

  "vpm.catalog.show_installed": "インストール済みも表示",
  "vpm.catalog.unreadable":
    "{names}の中身を読めませんでした。ここに出ている一覧には、このリポジトリのパッケージが含まれていません（{detail}）。",

  // -------------------------------------------------------------------------
  // アップロード（共通の進行の知らせ）
  // -------------------------------------------------------------------------
  "upload.platform_join": " と ",
  "upload.notice.preparing":
    "アップロードの下調べを始めます（読み取りだけで、VRChat側には何も作られません）。Unityの起動を含めて30秒ほどかかります…",
  "upload.no_result": "Unityが結果を返しませんでした",
  "upload.estimate": "{minutes}分ほど",
  "upload.notice.overwrite":
    "「{name}」を {platforms} に上書きします。ビルドとアップロードで{estimate}かかります…",
  "upload.notice.create":
    "アバターを {platforms} に新規作成します。ビルドとアップロードで{estimate}かかります…",
  "upload.failed": "アップロードに失敗しました",
  "upload.notice.cancelled":
    "アップロードを取りやめました（VRChat側には何も作られていません）",

  // -------------------------------------------------------------------------
  // 履歴パネル
  // -------------------------------------------------------------------------
  "history.job.apply-edit": "値の編集",
  "history.job.structural-edit": "構造の変更",
  "history.job.upload-execute": "アップロード",
  "history.job.upload-fix": "Auto Fix",
  "history.job.history-revert": "巻き戻し",
  // ★このブランチで足した2つ。**辞書に無いとキーがそのまま画面に出る**
  //   （`history.job.tool-adapter-run: …` と出ていた＝F38-9）
  "history.job.tool-adapter-run": "レシピ",
  "history.job.editor-window-input": "Unityの窓の操作",
  "history.job.scene-save": "シーンの保存",
  "history.job.menu-run": "メニューの実行",
  "history.job.asset-duplicate": "アセットの複製",
  "history.job.package-import": "パッケージの取り込み",
  "history.job.fbx-import": "FBXの取り込み",
  "history.job.scene-create": "シーンの作成",
  "history.job.upload-update-info": "アバター情報の更新",
  "history.detail.apply-edit": "プロパティを{count}件編集",
  "history.detail.values-edit-scene": "シーンの値を{count}件変更",
  "history.detail.values-edit-clip": "{clip} の値を{count}件変更",
  "history.detail.add-prefab": "Prefabを追加: {path}",
  "history.detail.delete-gameobject": "GameObjectを削除",
  "history.detail.revert-removed-gameobject": "隠していたGameObjectを1件戻した",
  "history.detail.revert-removed-component": "隠していたコンポーネントを1件戻した",
  "history.detail.scene-save": "シーンを保存（メニューの実行結果）",
  "history.detail.upload-execute": "VRChatへアップロード（{targets}）",
  "history.detail.upload-fix": "VRChat SDK の Auto Fix: {issues}（戻せるのはシーンだけ）",
  "history.detail.history-revert": "{at}の直前に戻した（{count}件の変更を破棄）",
  "history.detail.lost_record": "記録の消えた操作",
  "history.unknown_file": "（対象ファイル不明）",
  "history.revert_job_failed": "巻き戻しジョブが失敗しました",
  "history.blocked": "巻き戻せません: {reason}",
  "history.revert_button": "この操作の直前に戻す",
  "history.revert_confirm_title": "この操作の直前の {file} に戻します。",
  "history.revert_confirm_before": "この操作を含む、このファイルへの",
  "history.revert_confirm_strong": "{count}件の変更が失われます",
  "history.revert_confirm_after": "（巻き戻しの粒度はファイル単位です）。",
  "history.revert_keeps_snapshot":
    "いまの状態はこの巻き戻しの控えとして残るので、戻したくなったら巻き戻しの行から戻せます。",
  "history.warn_drifted":
    "いまの {file} には、unibridge以外からの変更が含まれています（控えがないので一緒に失われます）。",
  "history.warn_chain_broken":
    "失う変更の中に、unibridge以外からの変更をまたぐものがあります。",
  "history.reverting": "巻き戻し中…",
  "history.revert": "戻す",
  "history.fact.target": "対象",
  "history.fact.target_unknown": "特定できませんでした",
  "history.fact.operation": "操作",
  "history.fact.job": "ジョブ",
  "history.fact.job_line": "#{id}（{state}）",
  "history.fact.job_ok": "成功",
  "history.fact.job_failed": "失敗",
  "history.fact.before": "操作前",
  "history.fact.after": "操作後",
  "history.edits_truncated": "（表示しきれない編集があります）",
  "history.deleted_target": "削除した対象: {id}",
  "history.reverted_target": "戻した対象: {id}（Prefabインスタンス: {instance}）",
  "history.instance_root": "（ルート）",
  "history.failure_reason": "失敗の理由: {reason}",
  "history.download_snapshot": "この操作の直前のファイルをダウンロード",
  "history.no_snapshot": "控えなし: {reason}",
  "history.no_snapshot_reason_unknown": "理由は記録されていません",
  "history.reverted_notice": "{path} を巻き戻しました。",
  "history.reverted_refetch": "Hierarchyを取り直します。",
  "history.reverted_recapture": "プレビューも撮り直します。",
  "history.reverted_no_recapture": "自動再撮影がOFFなのでプレビューは撮り直しません。",
  "history.reverted_manage_screen":
    "この画面ではプレビューとHierarchyは取り直しません（Unityで編集する画面で「更新」を押すか、開き直してください）。",
  "history.loading": "取得中…",
  "history.refresh": "更新",
  "history.newest_first": "新しい順",
  "history.count": "・{count}件（上限{max}件）",
  "history.intro_before":
    "値の編集・Prefabの追加・GameObjectの削除・アップロードのたびに、その直前のシーン／Prefabを控えています。行を開くと",
  "history.intro_strong1": "その時点まで巻き戻せます",
  "history.intro_middle": "。",
  "history.intro_strong2": "巻き戻しの粒度はファイル単位",
  "history.intro_after":
    "なので、ある操作の直前に戻すと、そのファイルへのそれ以降の変更もまとめて失われます。",
  "history.empty": "まだ記録がありません。",
  "history.badge.failed": "失敗",
  "history.badge.unchanged": "ファイルは変わっていません",
  "history.badge.no_snapshot": "控えなし",
  "history.badge.chain_broken": "この直前にunibridge以外からの変更あり",
  "history.badge.drifted_after": "この後にunibridge以外からの変更あり",

  "app.description": "Unityアバター編集Web UIリモートクライアント",

  // -------------------------------------------------------------------------
  // Hierarchy / Inspector
  // -------------------------------------------------------------------------
  "hierarchy.job.hierarchy_dump_failed": "Hierarchyの取得ジョブが失敗しました",
  "hierarchy.job.inspector_failed": "Inspector取得ジョブが失敗しました",
  "hierarchy.job.add_prefab_failed": "Prefabの追加ジョブが失敗しました",
  "hierarchy.job.delete_failed": "GameObjectの削除ジョブが失敗しました",
  "hierarchy.job.restore_component_failed":
    "隠していたコンポーネントを戻すジョブが失敗しました",
  "hierarchy.job.restore_gameobject_failed":
    "隠していたGameObjectを戻すジョブが失敗しました",
  "hierarchy.job.save_failed": "保存ジョブが失敗しました",

  "inspector.ref_not_selected": "{name} の参照先が選ばれていません",
  "inspector.not_a_number": "{where} が数値になっていません（\"{raw}\"）",
  "inspector.not_an_integer": "{where} は整数で指定してください（\"{raw}\"）",
  "inspector.axis_of": "{name} の {axis}",
  "inspector.filter": "絞り込み",
  "inspector.no_candidates": "候補が見つかりませんでした",
  "inspector.current_value": "{value}（現在の値）",
  "inspector.not_listed": "ほか{count}件は表示上限のため未掲載",
  "inspector.search_by_name": "名前で検索",
  "inspector.changed_only": "変更ありのみ",
  "inspector.count_all": "{total}件",
  "inspector.count_shown": "{total}件中 {shown}件",
  "inspector.kept_for_edit": "絞り込み対象外（未保存の変更あり）",
  "inspector.no_selection":
    "Hierarchyパネルで GameObject を選ぶと、ここにプロパティが出ます。",

  "hierarchy.type.scene": "シーン",
  "hierarchy.no_scenes": "シーンが見つかりません",
  "hierarchy.no_prefabs": "Prefabが見つかりません",
  "hierarchy.loading": "取得中…",
  "hierarchy.refresh": "更新",
  "hierarchy.fetching":
    "Hierarchyを取得しています（常駐中のUnityが応答すれば1秒以内。常駐が落ちている場合は起動に20秒ほどかかります）…",
  "hierarchy.revert_reloading": "巻き戻したのでHierarchyを取り直しています…",
  "hierarchy.scene_label": "シーン: {path}",
  "hierarchy.prefab_label": "Prefab: {path}",
  "hierarchy.not_dumped": "まだHierarchyが取得されていません。「更新」を押してください。",

  // シーンの新規作成。**シーンが1枚も無いプロジェクトは何もできない**ので、
  // 0件のときは「無い」だけで終わらせずに作る導線をその場に出す
  "hierarchy.scene.new": "シーンを作る",
  "hierarchy.scene.creating": "作っています…",
  "hierarchy.scene.placeholder": "Assets/Scenes/Main.unity",
  "hierarchy.scene.none_hint":
    "このプロジェクトにはシーンがありません。1枚作るとHierarchy・プレビュー・アップロードが使えるようになります。",
  "hierarchy.scene.created": "{path} を作りました。",
  "hierarchy.scene.create_failed": "シーンの作成ジョブが失敗しました",

  "overrides.title": "{name} の Overrides",
  "overrides.removed": "Prefab から消したもの（{count}件）",
  "overrides.removed_none": "消したものはありません",
  "overrides.removed_note": "戻すのは1件ずつで、そのあとにした変更は残ります。",
  "overrides.open_unity": "値の変更・Apply（Unity の Overrides）",
  "hierarchy.removed.kind_component": "コンポーネント",
  "hierarchy.removed.kind_gameobject": "GameObject",
  "hierarchy.removed.attached_to": "ついていたGameObject: {path}",
  "hierarchy.removed.parent_was": "元の親: {path}",
  "hierarchy.removed.unknown": "（不明）",
  "hierarchy.removed.restoring": "戻しています…",
  "hierarchy.removed.restore": "戻す",

  "hierarchy.add.label": "{name} の配下にPrefabを追加",
  "hierarchy.unsaved_scene": "{name} に未保存の変更があります（Unityを閉じると消えます）",
  "hierarchy.unsaved_scene.job_label": "{name} を保存",
  "hierarchy.active.job_off": "{name} を無効にする",
  "hierarchy.active.job_on": "{name} を有効にする",
  "hierarchy.add.label_root": "一番上にPrefabを追加",
  "hierarchy.add.job_label_root": "一番上に {prefab} を追加",
  "hierarchy.add.deselect": "選択を外して一番上に追加",
  "hierarchy.add.select_prefab": "Prefabを選択",
  "hierarchy.add.adding": "追加中…",
  "hierarchy.add.add": "追加",
  "hierarchy.add.job_label": "{parent} の配下に {prefab} を追加",
  "hierarchy.add.done": "{name} を追加しました",
  "hierarchy.add.done_not_found":
    "{name} を追加しましたが、Hierarchyの中に見つけられなかったためInspectorは開けませんでした",

  "hierarchy.delete.label": "{name} を削除",
  "hierarchy.delete.confirm":
    "{name} とその配下をすべて削除します。戻すときは履歴パネルから、この操作の直前に戻せます",
  "hierarchy.delete.deleting": "削除中…",
  "hierarchy.delete.confirm_button": "本当に削除する",
  "hierarchy.delete.button": "削除",
  "hierarchy.delete.job_label": "{name} を削除",
  "hierarchy.delete.done_added_override": "{name} を削除しました（追加を取り消しました）",
  "hierarchy.delete.done_removed_override":
    "{name} を削除しました。ただし {path} には残っており、ここでは出さないという指定が増えただけです（同じPrefabを使っている他の場所には影響しません）",
  "hierarchy.delete.done": "{name} を削除しました",
  "hierarchy.delete.done_no_parent":
    "{message} — ただし削除後に選択する親をHierarchyの中に見つけられなかったため、選択を解除しました",

  "hierarchy.restore.job_label": "{what} を {where} に戻す",
  "hierarchy.restore.done":
    "{name} を {where} に戻しました（この1件だけです。他の変更はそのままです）",
  "hierarchy.restore.done_not_found":
    "{name} を {where} に戻しましたが、Hierarchyの中に見つけられなかったためInspectorは開けませんでした",

  "hierarchy.unsaved.add":
    "未保存の変更が{count}件あります。先に保存するか破棄してから追加してください",
  "hierarchy.unsaved.delete":
    "未保存の変更が{count}件あります。先に保存するか破棄してから削除してください",
  "hierarchy.unsaved.restore":
    "未保存の変更が{count}件あります。先に保存するか破棄してから戻してください",


  // --- コンポーネント（L1） ---
  "hierarchy.unsaved.add_component":
    "未保存の変更が{count}件あります。先に保存するか破棄してからコンポーネントを追加してください",
  "hierarchy.unsaved.remove_component":
    "未保存の変更が{count}件あります。先に保存するか破棄してから取り外してください",
  "hierarchy.unsaved.array_op":
    "未保存の変更が{count}件あります。先に保存するか破棄してから要素を増減してください",

  "hierarchy.job.component_types_failed": "コンポーネント一覧の作成ジョブが失敗しました",
  "hierarchy.job.add_component_failed": "コンポーネントの追加ジョブが失敗しました",
  "hierarchy.job.remove_component_failed": "コンポーネントの取り外しジョブが失敗しました",

  "hierarchy.component.add_job_label": "{name} に {type} を追加",
  "hierarchy.component.remove_job_label": "{name} から {type} を取り外し",
  "hierarchy.component.array_job_label": "{name} の {path} の要素を増減",

  "hierarchy.component.added": "{type} を追加しました",
  "hierarchy.component.added_with":
    "{type} を追加しました（依存しているため {also} も一緒に付きました）",
  // Reset()は呼んだが、拡張側が「Inspectorから足されたときだけ初期化する」と
  // 決めている場合がある。黙って済ませると、値が入っていないことに気づけない
  "hierarchy.component.no_reset":
    "既定値は入っていない可能性があります（このコンポーネントは、Unityの画面から追加されたときだけ初期化する作りになっています）。値を確認してください",

  "hierarchy.component.removed": "{type} を取り外しました",
  "hierarchy.component.removed_override":
    "{type} をこのシーンから取り外しました。**Prefabアセット（{path}）には残っています**（このシーンで出さない指定が増えただけなので、同じPrefabを使う他の場所には影響しません）",

  "hierarchy.component.refused_required_by":
    "{type} は取り外せませんでした。{by} が依存しています（先にそちらを外してください）",
  "hierarchy.component.refused_not_removable": "{type} は取り外せません",
  "hierarchy.component.refused": "{type} を取り外せませんでした: {detail}",

  "hierarchy.component.array_inserted": "要素を1件追加しました",
  "hierarchy.component.array_deleted": "{index}番目の要素を削除しました",

  "inspector.array_count": "{count} 件",
  "inspector.array_changed": "変更あり {count}件",
  "inspector.array_truncated": "表示上限のため一部は未表示",
  "inspector.add_component": "コンポーネントを追加",
  "inspector.add_component_search": "型名で絞り込み",
  "inspector.add_component_loading": "一覧を作成中…（Unityを1往復します）",
  "inspector.add_component_refresh": "一覧を作り直す",
  "inspector.add_component_count": "{shown} / {total} 件",
  "inspector.add_component_none": "一致するコンポーネントがありません",
  "inspector.add_component_excluded":
    "{count}件は一覧に出していません（抽象クラス・エディタ専用・作者が隠す指定をしたもの等）",
  "inspector.add_component_requires": "一緒に {list} も付きます",
  "inspector.add_component_multiple": "1つのGameObjectに1つまで",
  "inspector.remove_component": "取り外す",
  "inspector.open_in_unity": "Unity の Inspector で開く",
  "inspector.own_screen":
    "この部品は Unity 側に専用の画面（ボタンや設定）があります。使うには Unity の Inspector で開いてください",
  "inspector.remove_component_confirm": "本当に取り外す",
  "inspector.array_insert": "＋ 要素を追加",
  "inspector.array_delete": "− この要素を削除",
  "inspector.scene_ref_pick": "Hierarchyから選ぶ",
  "inspector.scene_ref_none": "参照を外す",
  "inspector.scene_ref_current": "現在: {name}",

  "hierarchy.save.job_label": "{name} のプロパティを{count}件編集",
  "hierarchy.save.saving": "保存中…（常駐Unityが落ちている場合は起動に20秒ほどかかります）",
  "hierarchy.save.button": "変更した{count}件を保存",
  "hierarchy.save.discard": "破棄",
  "hierarchy.save.discard_confirm": "本当に破棄する",
  "hierarchy.inspector_loading":
    "{name} を取得中…（常駐Unityが落ちている場合は起動に20秒ほどかかります）",

  "hierarchy.revert.dropped": "。未保存の変更{count}件は巻き戻し前のものなので破棄しました",
  "hierarchy.revert.done_deselected":
    "{path} を巻き戻したのでHierarchyを取り直しました。選択していたGameObjectは無くなったため選択を解除しました{dropped}",
  "hierarchy.revert.done": "{path} を巻き戻したのでHierarchyを取り直しました{dropped}",

  // -------------------------------------------------------------------------
  // アップロードの同意ダイアログ
  // -------------------------------------------------------------------------
  "upload.dialog.title_overwrite": "アバターを上書きします",
  "upload.dialog.title_new": "アバターを新規アップロードします",
  "upload.dialog.target": "対象",
  "upload.dialog.target_scene": "（{path}）",
  "upload.dialog.account": "アカウント",
  "upload.dialog.destination": "アップロード先",
  "upload.dialog.order": "（{order}の順に、1つずつ上げます）",
  "upload.dialog.quest_before": "Quest・iOS向けはビルドターゲットの切り替えが要ります。",
  "upload.dialog.quest_strong1": "このプロジェクトでそのプラットフォーム向けのビルドが初めての場合だけ",
  "upload.dialog.quest_middle":
    "、アセットの再インポートで余計に時間がかかります（2回目以降は往復しても追加コストはありません）。また",
  "upload.dialog.quest_strong2": "Quest・iOSはシェーダーの制約が厳しく",
  // `<code>VRChat/Mobile/*</code>` の直前に挟む繋ぎ。**読点を直に書かないこと。**
  // 英語で全角の「、」が出るうえ、ここは前後の意味を繋ぐ語（"other than"）が要る
  "upload.dialog.quest_before_code": "、",
  "upload.dialog.quest_after":
    "系以外のマテリアル（lilToon等）が付いているとビルドがバリデーションで止まります。",
  "upload.dialog.overwrite_warn": "既存のアバターを上書きします。元に戻せません。",
  "upload.dialog.avatar_name": "アバター名",
  "upload.dialog.no_name": "（名前なし）",
  "upload.dialog.version": "バージョン",
  "upload.dialog.version_current": "現在 ver {version}",
  "upload.dialog.version_note": "（アップロードすると新しいバージョンになります）",
  "upload.dialog.updated_at": "最終更新",
  "upload.dialog.updated_unknown": "不明",
  "upload.dialog.updated_line": "{local}（UTC: {utc}）",
  "upload.dialog.release_status": "公開範囲",
  "upload.dialog.status_public": "公開 (public)",
  "upload.dialog.status_private": "非公開 (private)",
  "upload.dialog.status_unset": "未設定",
  "upload.dialog.name": "名前",
  "upload.dialog.keep_name": "変更しない（{name}のまま）",
  "upload.dialog.name_missing": "未入力",
  "upload.dialog.description": "説明",
  "upload.dialog.keep": "変更しない",
  "upload.dialog.none": "なし",
  "upload.dialog.keep_status_before": "変更しない（",
  "upload.dialog.keep_status_after": "のまま）",
  "upload.dialog.tags": "タグ",
  "upload.dialog.thumbnail": "サムネイル",
  "upload.dialog.thumb_keep_unavailable": "変更しない（新規作成では選べません）",
  "upload.dialog.thumb_keep_strong": "変更しません",
  "upload.dialog.thumb_keep_note": "（現在の画像がそのまま残ります）",
  "upload.dialog.thumb_specified": "指定した画像",
  "upload.dialog.thumb_path": "（{path}）",
  "upload.dialog.thumb_latest_preview": "上げる直前に撮る Scene の絵",
  "upload.dialog.thumb_replaced": "に差し替わります",
  "upload.dialog.thumb_used": "を使います",
  "upload.dialog.thumb_first_only": "（{platform}のときだけ送ります）",
  "upload.dialog.agreement_label": "VRChat SDKの著作権に関する同意事項（原文）",
  "upload.dialog.agreement_translation":
    "（参考訳）私は、このコンテンツをアップロードするために必要な権利を有しており、それが第三者の法的権利または知的財産権を侵害しないことを表明します。",
  "upload.dialog.agreement_translation_note":
    "※ 同意の対象は上の原文です。訳はunibridgeが付けた参考です。",
  "upload.dialog.agree_check": "上記の同意事項に同意します",
  "upload.dialog.overwrite_check":
    "「{name}」(ver {version}) を上書きすることを確認しました",
  "upload.dialog.missing_name":
    "新規作成にはアバター名が必要です。いったん取りやめて、アップロードパネルで名前を入れてからやり直してください。",
  "upload.dialog.missing_thumbnail":
    "サムネイルの「変更しない」は上書きのときだけ選べます（このアバターは新規作成です）。いったん取りやめて、アップロードパネルでサムネイルの画像を選び直してからやり直してください。そのまま進めるとUnityが3分ほど走ったあと missing_thumbnail で止まります。",
  "upload.dialog.cancel": "取りやめる",
  "upload.dialog.agree_overwrite": "同意して上書きする",
  "upload.dialog.agree_upload": "同意してアップロードする",
  "upload.dialog.estimate_suffix": "（約{minutes}分）",

  // -------------------------------------------------------------------------
  // アップロードの失敗の案内（`errorCode` ごと）
  // -------------------------------------------------------------------------
  "upload.err.unsupported_build_target":
    "ビルド対象がVRChat向け（Windows / Android）になっていません。unibridge側の不具合の可能性が高いので、ジョブのログを添えて報告してください。",
  "upload.err.scene_not_found":
    "シーンのパスを確認してください。ファイル一覧で存在を確かめられます。",
  "upload.err.scene_unsaved":
    "シーンに未保存の変更があります。保存してからやり直してください（未保存のまま進めるとUnityが保存ダイアログを開いて応答しなくなります）。",
  "upload.err.no_target":
    "対象のアバターが見つかりません。シーンにVRCAvatarDescriptorを持つGameObjectを置いて保存するか、対象を指定している場合はパネルの「シーンから探す」で選び直してください（名前で指定した候補はシーンのルート直下にあるものしか解決できません。入れ子になっているアバターは「シーンから探す」で選ぶ必要があります）。",
  "upload.err.ambiguous_target":
    "シーンにアバターが複数あります。パネルの「対象のアバター」でどれを上げるか選んでからやり直してください（候補に出ていない・入れ子になっている場合は「シーンから探す」で拾えます）。",
  "upload.err.no_descriptor":
    "選んだGameObjectはアバターではありません（VRCAvatarDescriptorがありません）。",
  "upload.err.no_pipeline_manager":
    "選んだGameObjectにPipelineManagerがありません。VRChatのアバターではない可能性があります。",
  "login.title": "VRChatにログイン",
  "login.username": "ユーザー名またはメールアドレス",
  "login.password": "パスワード",
  "login.note": "VRChat SDKのControl Panelでのログインと同じです。ログイン状態はこのプロジェクトのUnityに保存され、unibridgeはパスワードを保存しません。",
  "login.submit": "ログイン",
  "login.logging_in": "ログインしています…（30秒ほどかかります）",
  "login.code_totp": "認証アプリに表示されている6桁のコード",
  "login.code_email": "メールで届いたコード",
  "login.code_invalid": "コードが違います。もう一度入れてください。",
  "login.code_submit": "確認",
  "login.checking_code": "コードを確かめています…",
  "login.cancel": "やめる",
  "login.cancelled": "ログインをやめました。",
  "login.done": "{name} としてログインしました。下調べをやり直します。",
  "login.failed": "ログインできませんでした: {detail}",
  "login.retry": "入れ直す",
  "upload.fix.title": "VRChat SDKの検査で見つかった問題",
  "upload.fix.fixable": "（自動で直せます）",
  "upload.fix.button": "自動で直す（{count}件）",
  "upload.fix.running": "直しています…（2分ほどかかります）",
  "upload.fix.note": "VRChat SDK Control Panel の「Auto Fix」と同じ処理です。テクスチャのインポート設定などが書き換わります。",
  "upload.fix.done": "{count}件直しました。",
  "upload.fix.none_left": "残っている問題はありません。下調べをやり直します。",
  "upload.fix.job_failed": "自動で直す処理が失敗しました",
  "upload.err.validation_failed": "このままではVRChat SDKがビルドしません。自動で直せる問題は上のボタンで直せます。直せない問題は、内容に沿ってアバターを直してからやり直してください。",
  "upload.err.not_logged_in":
    "このプロジェクトはVRChatにログインしていません（ログインはUnityのプロジェクトごとに保存されます）。下の欄からログインすると、下調べをやり直します。",
  "upload.err.cannot_publish":
    "このアカウントはアバターを公開できません。VRChat側のトラストランクやアカウントの状態を確認してください。",
  "upload.err.remote_not_found":
    "シーンのBlueprint IDに対応するアバターがVRChatにありません（削除された可能性があります）。新規作成としてアップロードするには、対象のPipelineManagerのBlueprint IDを空にしてください。",
  "upload.err.not_owner":
    "他人のアバターは上書きできません。新規作成するにはBlueprint IDを空にしてください。",
  "upload.err.overwrite_not_allowed":
    "上書きの確認が取れていない状態でアップロードされました。下調べからやり直して、確認画面で上書きに同意してください。",
  "upload.err.blueprint_mismatch":
    "確認画面で見せたアバターと、いまシーンにあるアバターが食い違っています。下調べからやり直して、どのアバターを上書きするのか確認し直してください。",
  "upload.err.not_agreed":
    "著作権所有の同意が取れていません。下調べからやり直して、確認画面の同意文に同意してください。",
  "upload.err.missing_name":
    "新規作成にはアバター名が必要です。名前を入れてからやり直してください。",
  "upload.err.missing_thumbnail":
    "新規作成にはサムネイルが必要です。プレビューパネルで一度撮影すると、その画像がサムネイルとして使われます。",
  "upload.err.builder_unavailable":
    "VRChat SDKのビルダーを取得できませんでした。SDKのバージョンやプロジェクトの状態を確認してください。",
  "upload.err.agreement_failed":
    "VRChat APIへの同意の送信に失敗しました。時間をおいてやり直してください。",
  "upload.err.build_failed":
    "アバターのビルドに失敗しました。VRChat SDKのバリデーションに引っかかっている場合は理由を上に出しています（出ていない場合は下のログを確認してください）。Unityで修正してからやり直してください。Quest (Android) で失敗した場合、まずマテリアルのシェーダーを疑ってください。VRChatのQuestは VRChat/Mobile/* 系のシェーダーしか受け付けません（lilToon・Standard等は不可）。Inspectorのマテリアル差し替えでQuest対応のマテリアルに変えてからやり直せます。ポリゴン数・マテリアル枚数などのQuest固有の上限に引っかかることもあります。",
  "upload.err.upload_failed":
    "ビルドはできましたが、VRChatへの送信に失敗しました。サムネイルが原因のことが多いので、まずそちらを疑ってください（実測①「This file was already uploaded」＝前回とまったく同じ画像を送ろうとした。画像を変えないまま上書きするなら、サムネイルで「変更しない（上書きのみ）」を選んでください。差し替えたいならプレビューを撮り直すか別の画像にしてください。実測② 4096×4096 の画像はVRChat側が受け取らない。1200×900 程度に縮めてください）。それでも直らなければ通信状態を確認してやり直してください。新規作成で失敗した場合、採番されたアバターはUnityが削除するので空のアバターは残りません。上書きの場合は「情報→サムネイル→アバター本体」の順に送るため、失敗しても名前・説明・タグ・公開範囲だけは反映済みのことがあります（実測でそうなりました）。",
  "upload.err.timeout":
    "Unity側の制限時間を超えました。採番済みのアバターレコードはbackendが削除します。時間をおいてやり直してください。",
  "upload.err.internal_error":
    "想定外のエラーです。下のログを添えて報告してください。",
  "upload.err.fallback": "下のログを確認してください。",
  "upload.err.no_result":
    "Unityが結果を返す前に終了しました。ジョブのログに理由が出ていることがあります。採番済みのアバターレコードが残っていた場合はbackendが自動で削除します。",
  "upload.login_help":
    "アップロードには VRChat へのログインが要ります。ログインは Unity のプロジェクトごとに残るので、プロジェクトごとに1回だけ聞きます。ログインすると確認を続けます。",
  "upload.err.title_prepare": "アップロードの下調べに失敗しました",
  "upload.err.title_execute": "アップロードに失敗しました",
  "upload.err.code_suffix": "（{code}）",
  "upload.err.candidates": "候補: {names}",
  "upload.err.author": "このアバターの作者: {name}",
  "upload.err.reprepare": "下調べからやり直す",

  // -------------------------------------------------------------------------
  // アップロードパネル
  // -------------------------------------------------------------------------
  "upload.seconds": "{value}秒",
  "upload.hierarchy_failed": "Hierarchyの取得に失敗しました",
  "upload.target.auto": "自動（シーンにアバターが1体だけなら自動で選ばれます）",
  "upload.target.from_scene": "シーンから検出",
  "upload.target.from_unity": "Unityが返した候補",
  "upload.preparing": "下調べ中…",
  "upload.confirm_button": "アップロードの確認",
  "upload.destination": "アップロード先",
  "upload.no_destination": "アップロード先を1つ以上選んでください。",
  "upload.order_note":
    "の順に1つずつ上げます（Unityをプラットフォームごとに起動し直すため、所要時間もその分だけ増えます）。",
  "upload.order_note_strong": "先に失敗したら、そこで止めて残りは実行しません。",
  "upload.quest_note_before": "Quest・iOSはマテリアルのシェーダーが",
  "upload.quest_note_after":
    "系でないとバリデーションで止まります（lilToon等は不可）。またAndroid・iOS向けのビルドがこのプロジェクトで初めての場合だけ、アセットの再インポートで余計に時間がかかります（実測: 検証用アバターで約66秒。2回目以降は追加コストなし）。",
  "upload.active_target": "（このプロジェクトの今のビルド対象: {target}）",
  "upload.target_avatar": "対象のアバター",
  "upload.target_note": "（{note}）",
  "upload.scanning": "検出中…",
  "upload.scan": "シーンから探す",
  "upload.target_help":
    "シーンにアバターが複数ある場合はここで選びます（1体だけなら自動で選ばれます）。「シーンから探す」でシーンの中のアバターを並べます。",
  "upload.scanning_hierarchy": "Hierarchyを取得しています…",
  "upload.scanned_count": "このシーンで見つかったアバター: {count}体",
  "upload.name": "アバター名",
  "upload.name_placeholder": "新規作成には必須（上書きなら空欄で現在の名前のまま）",
  "upload.description": "説明",
  "upload.description_placeholder": "空欄なら、新規は説明なし・上書きは現在の説明のまま",
  "upload.release_status": "公開範囲",
  "upload.status_unspecified": "指定しない（新規は非公開 / 上書きは現在のまま）",
  "upload.tags": "タグ",
  "upload.tags_placeholder": "カンマまたは空白区切り（空欄なら上書き時は現在のタグのまま）",
  "upload.thumbnail": "サムネイル",
  "upload.thumb_use_preview": "上げる直前に Scene の絵を撮って使う",
  "upload.thumb_no_preview":
    "プレビュー画像がまだありません。新規作成にはサムネイルが必要なので、プレビューパネルで一度撮影するか、画像ファイルを指定してください。",
  "upload.thumb_use_file": "画像ファイルを指定する",
  "upload.thumb_keep": "変更しない（上書きのみ）",
  "upload.thumb_keep_note_before":
    "サムネイルを送りません。VRChat側の現在の画像がそのまま残ります。",
  "upload.thumb_keep_note_strong":
    "同じ画像を送り直すとVRChatが拒否する（This file was already uploaded）ので、画像を変えない上書きではこれを選んでください。",
  "upload.thumb_keep_note_after": "新規作成には使えません（サムネイルが必須です）。",
  "upload.thumb_path_placeholder":
    "Assets/Thumbnails/avatar.png（/で始めるとホスト上の絶対パス）",
  "upload.thumb_path_resolved": "Unityに渡すパス: {path}",
  "upload.thumb_project_path_pending": "プロジェクトのパスがまだ取れていません",
  "upload.thumb_enter_path": "パスを入れてください",
  "upload.thumb_size": "画像のサイズ: {w}×{h}",
  "upload.thumb_oversized":
    "大きすぎます。VRChat側が受け取らずアップロードの最後で失敗します（実測: 4096×4096 で失敗）。1200×900 程度に縮めるか、プレビュー撮影の画像（1280×720）を使ってください。",
  "upload.thumb_not_sent": "サムネイルは送りません（現在の画像のまま）",
  "upload.thumb_alt": "送るサムネイル",
  "upload.thumb_outside_project":
    "プロジェクト外の画像はここには出せません（Unityには渡されます）",
  "upload.thumb_pick_to_preview": "画像を指定するとここに出ます",
  "upload.remote_current":
    "下調べで分かった「{name}」の現在の値（ver {version}）。",
  "upload.remote_current_strong": "入力欄が空ならこの値がそのまま保たれます。",
  "upload.remote_current_after": "変えたい場合だけ取り込んで編集してください。",
  "upload.remote_none": "（なし）",
  "upload.remote_unknown": "（不明）",
  "upload.import_name_desc": "名前と説明を入力欄に取り込む",
  "upload.import_note":
    "公開範囲は取り込みません（指定しない＝現在のまま。変えるときだけ選んでください）。",
  "upload.confirm_help":
    "「アップロードの確認」を押すと、対象のアバターとログイン状態を調べて確認画面を出します（読み取りだけで、VRChat側には何も作られません。30秒ほど）。実際のアップロードは確認画面で同意してから始まります。",
  "upload.steps.title_prepare": "アップロードの下調べ",
  "upload.steps.title_execute": "アップロード",
  "upload.steps.elapsed": "経過 {time}",
  "upload.step.thumbnail": "サムネイルを今の視点で撮る",
  "upload.step.launch": "Unity を起動してシーンを開く",
  "upload.step.launch_gui": "Unity を起動してシーンを開く（1分ほどかかります）",
  "upload.step.login": "VRChat のログインを確かめる",
  "upload.step.target": "送り先を確かめる（新規か上書きか）",
  "upload.step.validate": "アバターを検査する",
  "upload.step.build": "ビルドする",
  "upload.step.upload": "VRChat へ送る",
  "upload.step.version": "版 {version}",
  "upload.step.state_active": "（進行中）",
  "upload.step.state_done": "（済み）",
  "upload.step.state_failed": "（ここで止まりました）",
  "upload.result_done": "{label}: アップロードしました",
  "upload.result.avatar": "アバター",
  "upload.result.avatar_value": "{name}（ver {version}）",
  "upload.result.size": "サイズ",
  "upload.result.elapsed": "所要",
  "upload.result.elapsed_value": "合計 {total}（ビルド {build} / 送信 {upload}）",
  "upload.blueprint_saved":
    "新しいBlueprint IDをシーンに保存しました（{id}）。次回からは同じアバターへの上書きになります。保存によりシーンのYAMLが大きく書き換わるため、Gitパネルの差分は膨らみます。",

  "upload.result_skipped": "{label}: 実行しませんでした",
  // 2文を1つのキーにまとめてある。JSXで並べると**改行だけの空白が落ちて
  // 英語で文がくっつく**（S9の `i18n/findings.md` 6章で踏んだ形）
  "upload.result_skipped_note":
    "先に上げるプラットフォームが失敗したため、ここは実行していません。原因を直してからやり直してください。",

  "error.revert_no_snapshot": "この操作の控えがありません — {detail}",
  "error.revert_snapshot_gone":
    "控えのファイルが残っていません（保持数の上限を超えて消えました）",
  "error.revert_file_missing":
    "対象ファイルがいま見つかりません（{path}）。書き戻すと .meta が再生成されGUIDが変わります",
  "error.revert_already_at_state": "いまのファイルはすでにこの状態です",
  "error.gitea_owner_repo_unresolved":
    "owner/repo が指定されておらず、git の remote からも自動検出できませんでした",
  "error.gitea_token_missing": "GITEA_TOKEN が設定されていません",
  "error.project_dir_exists": "{name} はすでに存在します",
  "error.invalid_project_name":
    "{name} はフォルダ名に使えません（英数字と . _ - だけ）",
  "error.project_create_no_assets":
    "Unityは終わりましたが {path} に Assets フォルダがありません",
  "error.project_create_no_scene": "Unityは終わりましたが {path} が作られていません",
  "error.bad_scene_path":
    "{path} はシーンのパスとして使えません（Assets/ の下で、.unity で終わる必要があります）",
  "error.scene_exists": "{path} はすでにあります",
  "error.bad_package_path": "{path} はプロジェクト内の .unitypackage ではありません",
  "error.package_not_found": "{path} がありません",
  "error.unity_project_locked":
    "別のUnity（pid {pid}）がこのプロジェクトを開いています。閉じてからやり直してください",
  // **Inspector専用の文にしないこと**（L2でメニューの実行も同じコードを使う）
  "error.stale_view":
    "画面に出ている一覧が、Unity側の現物と食い違っています" +
    "（コンポーネントの並びか、メニューの中身が変わりました）。" +
    "一覧を取り直してからやり直してください",
  "error.component_required_by": "他のコンポーネントがこれに依存しています",
  "error.component_not_removable": "このコンポーネントは取り外せません",
  "error.component_remove_refused": "Unityがこのコンポーネントの取り外しを断りました",
  "error.prefab_mode_unsupported":
    "この操作はまだPrefabアセットに対しては行えません（シーン上でのみ可能です）",
  "error.component_types_not_listed":
    "コンポーネントの一覧がまだ作られていません",
  "error.unity_license_unbound":
    "このマシンで有効なUnityのライセンスが見つかりません。" +
    "ライセンスのマシン紐付けが外れている可能性が高いです" +
    "（macOSのプライベートWi-Fiアドレスが変わると紐付けが食い違います）。" +
    "Unity Hubを一度起動してライセンスを取り直してから、やり直してください",
  "error.project_create_sdk_missing":
    "vrc-getは成功したと言いましたが、{id} が Packages/ にありません",
  "error.vrcget_repo_list_failed": "vrc-get のリポジトリ一覧を取得できませんでした",
  "error.registry_fetch_failed": "レジストリ取得失敗 ({status}): {url}",
  "error.unity_start_failed": "Unityの起動に失敗しました（pidを取得できませんでした）",
  "error.revert_outside_project": "プロジェクトの外を指しています: {path}",
  "error.revert_blocked": "巻き戻せません: {reason}",
  "error.revert_entry_gone":
    "その操作の記録が見つかりません（保持数の上限を超えて消えた可能性があります）",
  "error.revert_no_asset_path": "対象ファイルが分からないため巻き戻せません — {detail}",
  "error.revert_stale_view":
    "画面の情報が古くなっています（{path} は表示したあとに変わりました）。履歴を更新して、失う変更を確かめ直してからやり直してください",
  "error.revert_sha_mismatch":
    "書き戻した結果が記録と一致しません（期待 {expected} / 実際 {actual}）",
  "error.revert_reread_failed": "書き戻したファイルを読み直せませんでした: {path}",

  "error.vpm_folder_missing":
    "{path} がありません。vpm-manifest.json には {version} と書かれていますが、実体は入っていません",
  "error.vpm_unreadable": "{path} を読めません: {detail}",
  "error.vpm_folder_empty":
    "{path} が空です。vpm-manifest.json には {version} と書かれていますが、Unityからはパッケージとして見えていません",
  "error.vpm_no_package_json":
    "{path} に package.json がありません（または壊れています）。Unityはこのフォルダをパッケージとして認識しません",
  "error.vpm_version_mismatch":
    "vpm-manifest.json は {manifestVersion}、{path}/package.json は {diskVersion} と食い違っています",
  "error.vpm_stray_folder":
    "Packages/{name} は package.json を持たないフォルダです（vpm-manifest.json にもありません）。Unityが起動のたびに警告します",
  "error.vpm_no_registry":
    "どのリポジトリにも見つからないため、最新版と比較できません（リポジトリが未登録の可能性）",

  // --- メニュー項目（L2） ---
  "panel.menus": "メニュー",
  "panel.editorWindows": "窓の一覧",
  "panel.unityInspector": "Inspector",
  "panel.unityPreview": "Preview",
  "panel.animator": "Animator",
  "panel.animation": "Animation",
  "panel.timeline": "Timeline",
  "panel.lighting": "Lighting",
  "panel.lightingExplorer": "Light Explorer",
  "panel.occlusion": "Occlusion Culling",
  "panel.audioMixer": "Audio Mixer",
  "panel.profiler": "Profiler",
  "panel.frameDebugger": "Frame Debugger",
  "panel.physicsDebugger": "Physics Debugger",
  "panel.projectSettings": "Project Settings",
  "panel.packageManager": "Package Manager",
  "animator.select_object": "Hierarchy で物を選ぶか、Project でコントローラー（.controller）を選ぶと、ここにステートの図が出ます。",
  "animator.no_controller": "{name} にはコントローラーがありません（Animator にも Avatar Descriptor のレイヤーにも入っていません）。",
  "animator.controller": "コントローラー",
  "animator.reload": "読み直す",
  "animator.lock": "選んだ物に合わせない",
  "animator.layers": "Layers",
  "animator.parameters": "Parameters",
  "animator.weight": "Weight",
  "animator.additive": "Additive",
  "animator.synced": "Sync",
  "animator.no_parameters": "パラメーターはありません",
  "animator.default_state": "既定",
  "animator.motion": "Motion",
  "animator.speed": "Speed",
  "animator.behaviours": "Behaviour",
  "animator.transitions": "遷移",
  "animator.exit_time": "Exit Time {v}",
  "animator.duration": "遷移 {v}{unit}",
  "animator.default_transition": "Entry から既定のステートへ（条件なし）",
  "animator.graph": "ステートの図",
  "animator.fit": "全体を表示",
  "animation.clip": "クリップ",
  "animation.pick_clip": "クリップを選ぶ",
  "animation.pick_clip_hint": "上でクリップを選ぶと、キーが出ます。Animator のステートのモーションを押しても開けます。",
  "animation.empty": "Hierarchy でアニメーションを持つ物を選ぶか、Project で .anim を選んでください。",
  "animation.summary": "{length}秒 · {fps}fps · {curves}本",
  "animation.loop": "ループ",
  "animation.zoom_in": "拡大",
  "animation.zoom_out": "縮小",
  "animation.events": "イベント",
  "animation.root": "(ルート)",
  "animation.truncated": "大きいクリップなので、一部だけ出しています。",
  "timeline.select_object": "Playable Director を持つ物を選ぶか、Project で .playable を選んでください。",
  "timeline.no_director": "{name} には Playable Director がありません。",
  "timeline.no_asset": "Playable Director に Timeline が入っていません。",
  "timeline.no_tracks": "トラックがありません。",
  "timeline.summary": "{length}秒 · {fps}fps",
  "panel.unityWindow": "窓",
  "panel.toolAdapters": "レシピ",
  "editor_windows.count": "開いている窓 {count}件",
  "editor_windows.refresh": "取り直す",
  "editor_windows.capture": "撮る",
  "editor_windows.open": "開く",
  "editor_windows.not_capturable":
    "この窓はドックに載っているため撮れません（浮いている窓だけ撮れます）",
  "editor_windows.shot_alt": "Unityの窓",
  "editor_windows.blank": "窓は開いていますが、まだ中身が描かれていません",
  "editor_windows.no_meta":
    "絵は撮れましたが、付随する情報を読めませんでした。撮り直してください",
  "editor_windows.type_count": "開ける型 {shown}件（全 {total}件）",
  "editor_windows.types_not_listed": "開ける型はまだ調べていません",
  "editor_windows.list_types": "型を調べる",
  "editor_windows.filter_placeholder": "型名・アセンブリで絞り込む",
  "editor_windows.target": "差す",
  "editor_windows.target_none": "Hierarchyで何も選んでいません",
  "editor_windows.target_result": "{name} を固定しました（施錠 {locked}）",
  "editor_windows.target_empty": "固定はしましたが、窓は何も見ていません",
  "editor_windows.press_hint":
    "絵をクリックするとその場所を押し、なぞるとドラッグします（スライダーを動かす等）。反応が無くても失敗ではありません（押せるものが無かっただけのことがあります）",
  "editor_windows.input_result": "{sent}件送って{used}件受け取られました（{ms}ms）",
  "editor_windows.input_none": "どれも受け取られませんでした。その座標に押せるものが無かった可能性があります",
  "editor_windows.input_opened": "押した結果、窓が{count}件開きました",
  "editor_windows.input_failed": "入力を送れませんでした",
  "editor_windows.view_native": "部品で表示",
  "color_picker.color": "色",
  "color_picker.alpha": "不透明度",
  "color_picker.hex": "16進",
  "color_picker.apply": "この色にする",
  "select.bar": "選択",
  "select.count": "{count} 件を選択中",
  "select.all": "すべて選択",
  "select.done": "選択をやめる",
  "select.start": "選択する",
  "select.items": "{count} 件",
  "hierarchy.delete.done_many": "{count} 件の GameObject を削除しました",
  "shortcut.saved_scene": "{name} を保存しました",
  "hierarchy.gameobject_op.prefab_mode": "Prefab を開いている間は、この操作はまだできません（シーンで使えます）",
  "hierarchy.job.gameobject_op_failed": "GameObject を操作できませんでした",
  "hierarchy.gameobject_op.create_empty": "空の GameObject を作る",
  "hierarchy.gameobject_op.duplicate": "{name} を複製",
  "hierarchy.gameobject_op.paste": "{name} を貼り付け",
  "hierarchy.gameobject_op.move": "{name} を動かす",
  "hierarchy.gameobject_op.unpack": "{name} の Prefab を外す",
  "hierarchy.gameobject_op.unpack_completely": "{name} の Prefab を完全に外す",
  "hierarchy.gameobject_op.make_prefab": "{name} を Prefab にする",
  "hierarchy.gameobject_op.make_variant": "{name} の Prefab Variant を作る",
  "hierarchy.menu.prefab": "Prefab",
  "hierarchy.menu.unpack": "Unpack（外側だけつながりを外す）",
  "hierarchy.menu.unpack_completely": "Unpack Completely（中の Prefab も外す）",
  "hierarchy.menu.make_prefab": "Prefab にする（Assets に置く）",
  "hierarchy.menu.make_variant": "Prefab Variant を作る（元と同じフォルダ）",
  "hierarchy.gameobject_op.many": "{count} 件を操作",
  "history.detail.gameobject-op": "GameObject の操作（{action}・{count} 件）",
  "hierarchy.rename.job": "{name} の名前を変更",
  "hierarchy.delete.confirm_many": "{count} 件の GameObject を削除しますか？",
  "hierarchy.delete.confirm_one": "{name} を削除しますか？",
  "hierarchy.delete.confirm_note": "Prefab の中の物は、ここでは消えず「出さない」指定になります。操作履歴から戻せます。",
  "hierarchy.clip.copied": "{count} 件をコピーしました（Ctrl+V で貼り付け）",
  "hierarchy.clip.cut": "{count} 件を切り取りました（Ctrl+V で動かす）",
  "shortcut.name.save-scene": "シーンを保存",
  "shortcut.name.play": "Play／Stop",
  "shortcut.name.pause": "一時停止",
  "shortcut.name.step": "1コマ進める",
  "shortcut.name.create-empty": "空の GameObject を作る",
  "shortcut.name.create-empty-child": "空の子を作る",
  "shortcut.name.toggle-active": "有効・無効を切り替える",
  "shortcut.name.duplicate": "複製",
  "shortcut.name.delete": "削除",
  "shortcut.name.rename": "名前を変更",
  "shortcut.name.copy": "コピー",
  "shortcut.name.cut": "切り取り",
  "shortcut.name.paste": "貼り付け",
  "shortcut.name.paste-child": "子として貼り付け",
  "shortcut.name.select-all": "すべて選択",
  "shortcut.name.frame": "選んだ物に寄せる",
  "shortcut.name.tool-view": "視点の道具",
  "shortcut.name.tool-move": "移動の道具",
  "shortcut.name.tool-rotate": "回転の道具",
  "shortcut.name.tool-scale": "拡大の道具",
  "shortcut.name.maximize": "パネルを大きくする・戻す",
  "shortcut.name.panel-scene": "Scene を出す",
  "shortcut.name.panel-game": "Game を出す",
  "shortcut.name.panel-inspector": "Inspector を出す",
  "shortcut.name.panel-hierarchy": "Hierarchy を出す",
  "shortcut.name.panel-project": "Project を出す",
  "shortcut.name.panel-console": "Console を出す",
  "shortcut.list.title": "キーボードショートカット",
  "shortcut.list.anywhere": "どこでも",
  "shortcut.list.objects": "Hierarchy・Scene を触っているとき",
  "shortcut.list.scene": "Hierarchy・Scene を触っているとき（Scene の道具）",
  "shortcut.list.note": "Project・ファイルのパネルでは、F2・Delete・Ctrl+D・Ctrl+C/X/V・Ctrl+A がそのパネルの物に効きます。文字を打っている欄では、文字の編集が優先です。Ctrl+Shift+N など一部はブラウザが先に使うことがあり、そのときは GameObject メニューから選んでください。",
  "menubar.help.shortcuts": "キーボードショートカット",
  "shortcut.name.undo": "元に戻す",
  "shortcut.name.redo": "やり直す",
  "shortcut.name.deselect-all": "選択をすべて外す",
  "shortcut.name.select-children": "子をすべて選ぶ",
  "shortcut.name.invert-selection": "選択を反転",
  "undo.job_undo": "元に戻す（Unity の Undo）",
  "undo.job_redo": "やり直す（Unity の Redo）",
  "undo.failed": "元に戻せませんでした",
  "undo.done": "元に戻しました: {name}",
  "undo.redone": "やり直しました: {name}",
  "undo.nothing": "戻せる操作がありません",
  "undo.nothing_redo": "やり直せる操作がありません",
  "undo.menu_undo": "元に戻す {name}",
  "undo.menu_redo": "やり直す {name}",
  "menubar.edit.undo_history": "操作履歴（ファイルごとに巻き戻す）",
  "native.object_picker": "選ぶ",
  "editor_windows.view_image": "画像で表示",
  "editor_windows.scroll_up": "上へ転がす",
  "editor_windows.scroll_down": "下へ転がす",
  "editor_windows.open_note":
    "同じ型を2回開くと窓が2枚できます（Unity側に重複をまとめる仕組みがありません）",
  // ★GUIは「ツールが勝手に動く環境」（F28-8）。**ツール名は出さない**（1つだけの話ではない）
  "editor_windows.gui_writes_intro":
    "GUIで常駐している間は、プロジェクトに入っているエディタ拡張が、unibridgeの操作と無関係に動いてファイルを書き換えることがあります。",
  "editor_windows.gui_writes_check": "増えた差分を見る",
  "editor_windows.gui_writes_none":
    "{since} に控えた時点から、差分は増えていません（その時点で既に差分だった{preexisting}件は比較の対象外です）",
  "editor_windows.gui_writes_found":
    "{since} に控えた時点から、差分が{count}件増えています。ツールが書いたとは限りません（unibridgeから行った編集も混ざります）。コミットする前に中身を確かめてください",
  "editor_windows.gui_writes_not_git":
    "比較する控えがありません（プロジェクトがgit管理外か、GUIで起動する前の状態を控えられませんでした）。書き換わっても気づく手段がない状態です",
  "editor_windows.gui_writes_other_project":
    "控えを取った時とは別のプロジェクトを開いています。比較できません",
  "editor_windows.mode_batch": "通常のモードです。ツールの窓はこのまま開いて操作できます。この方法で扱えない窓に当たったときは、自動でGUIモードに切り替えます",
  "editor_windows.mode_gui": "GUIモードです。窓を撮ったり押したりできます",
  "editor_windows.mode_to_gui": "GUIモードで開き直す",
  "editor_windows.mode_to_batch": "通常のモードに戻す",
  "editor_windows.mode_switching_saving": "Unity をもう一方のモードで開き直しています（未保存のシーンは先に保存します）…",
  "editor_windows.mode_save_label": "{name} を保存（モードを切り替える前）",
  "error.bad_unity_mode": "モードの指定が正しくありません",
  "error.bad_asset_path": "複製できるのは Assets の中のファイルだけです（{path}）",
  "error.asset_not_found": "ファイルが見つかりません: {path}",
  "tasks.title": "Unity と裏の仕事",
  "tasks.badge_title": "裏で動いている仕事: {count} 件",
  "tasks.unity.state": "状態",
  "tasks.unity.project": "プロジェクト",
  "tasks.unity.mode": "モード",
  "tasks.unity.mode_batch": "通常（画面なし）",
  "tasks.unity.mode_gui": "GUI（窓あり）",
  "tasks.unity.unsaved": "未保存",
  "tasks.unity.in_modal": "Unity がダイアログで止まっています。",
  "tasks.unity.start": "Unity を起動",
  "tasks.unity.stop": "Unity を終了",
  "tasks.unity.stop_saves": "未保存のシーンは保存してから終了します（操作履歴から戻せます）",
  "tasks.unity.to_gui": "GUI に切り替え",
  "tasks.unity.to_batch": "通常に戻す",
  "tasks.unity.escape": "ダイアログを閉じる",
  "tasks.play.entering": "Play に入っています",
  "tasks.play.playing": "Play 中",
  "tasks.play.exiting": "Play を抜けています",
  "tasks.play.paused": "一時停止中",
  "tasks.running": "動いているもの",
  "tasks.none": "裏で動いている仕事はありません。",
  "tasks.recent": "終わったもの（30分以内）",
  "tasks.download": "ダウンロード",
  "tasks.extract": "zip の展開",
  "tasks.items": "{done} / {total} 件",
  "tasks.waiting": "順番待ち",
  "tasks.active": "実行中",
  "tasks.importing": "{count} 件を取り込み中",
  "tasks.cancel": "取り消す",
  "tasks.stop": "止める",
  "tasks.open": "開く",
  "tasks.assistant": "返答中",
  "tasks.quiet": "ほかに画面の読み込み {count} 件（{names}）",
  "tasks.ok": "成功",
  "tasks.failed": "失敗",
  "tasks.ago": "{time} 前",
  "tasks.open_logs": "ログを開く",
  "tasks.open_files": "ファイルを開く",
  "tasks.op.vpm": "パッケージ",
  "tasks.op.git": "Git",
  "tasks.op.project-create": "プロジェクトの作成",
  "tasks.job.screenshot": "Scene の撮影",
  "tasks.job.fbx-import": "FBX の取り込み",
  "tasks.job.scene-build": "シーンの組み立て",
  "tasks.job.package-import": "パッケージの取り込み",
  "tasks.job.list-scenes": "シーンの一覧",
  "tasks.job.scene-create": "シーンの作成",
  "tasks.job.asset-duplicate": "アセットの複製",
  "tasks.job.asset-refresh": "アセットの読み直し",
  "tasks.job.asset-op": "アセットの操作",
  "tasks.job.undo-op": "元に戻す・やり直す",
  "tasks.job.scene-save": "シーンの保存",
  "tasks.job.git-pull": "git pull",
  "tasks.job.hierarchy-dump": "Hierarchy の読み込み",
  "tasks.job.inspector-dump": "Inspector の読み込み",
  "tasks.job.component-types": "コンポーネントの一覧",
  "tasks.job.menu-items": "メニューの一覧",
  "tasks.job.menu-run": "メニューの実行",
  "tasks.job.editor-window-input": "Unity の窓の操作",
  "tasks.job.tool-adapter-run": "ツールの実行",
  "tasks.job.apply-edit": "値の書き込み",
  "tasks.job.structural-edit": "GameObject の追加・削除",
  "tasks.job.upload-prepare": "アップロードの準備",
  "tasks.job.upload-execute": "アップロード",
  "tasks.job.vrchat-login": "VRChat へのログイン",
  "tasks.job.upload-fix": "Auto Fix",
  "tasks.job.upload-check": "アップロードの確認",
  "tasks.job.upload-update-info": "アバターの情報の更新",
  "tasks.job.upload-list-avatars": "アバターの一覧",
  "tasks.job.history-revert": "操作履歴の巻き戻し",
  "error.unity_busy": "Unity が作業の途中です。終わってから終了してください。",
  "error.unity_mode_unsaved_scenes":
    "未保存のシーンがあります（{scenes}）。切り替えると Unity を開き直すので、先に保存してください",
  "editor_windows.type_placeholder": "打つ文字（最後にクリックした所へ送ります）",
  "editor_windows.type_send": "打つ",
  "editor_windows.modal_open": "ツールが確認を求めて止まっています。下に出した窓で答えてください（答えるまでほかの操作は待たされます）",
  "editor_windows.modal_stuck": "ツールが確認を求めて止まっていますが、そのダイアログはドックに載っていて撮れません。閉じると操作は取り消されます",
  "editor_windows.modal_escape": "ダイアログを閉じる（取り消し）",
  "editor_windows.prefloat_hint": "{type} を先に浮かせて用意しておくと、次からはツールがその窓を使うので撮って答えられます",
  "editor_windows.prefloat": "浮かせて3枚用意する",
  "editor_windows.gui_writes_not_gui":
    "今は batch モードなので、ツールが勝手に動くことはありません",
  "editor_windows.gui_writes_error": "git status を読めませんでした",
  "menus.empty": "メニュー項目の一覧がまだありません",
  "menus.build": "一覧を作る",
  "menus.updating_for": "{name} 向けに一覧を作り直しています…",
  "menus.rebuild": "一覧を作り直す",
  "menus.building": "一覧を作っています…",
  "menus.target": "対象: {name}",
  "menus.target_none": "対象なし（Hierarchyで何も選んでいません）",
  "menus.filter_placeholder": "メニュー項目を絞り込む",
  "menus.count": "{shown} / {total}",
  "menus.no_match": "一致する項目がありません",
  "menus.run": "実行",
  "menus.run_confirm": "本当に実行",
  "menus.running": "実行しています…",
  "menus.disabled": "今の選択では押せません",
  "menus.checked": "オン",
  "menus.checked_unreliable":
    "この画面ではトグルの現在の状態を確かめられません（表示は当てにしないでください）",
  "menus.warn_creates_assets": "前回はAssetsにファイルを作りました",
  "menus.warn_adds_roots": "前回はシーンにオブジェクトを増やしました",
  "menus.warn_play_mode": "前回はPlay Modeに入りました",
  "menus.result_unsaved_dirty":
    "この結果はまだシーンに保存していません。別のシーンを開いたり、しばらく操作しなかったりすると消えます。ほかの編集を保存したときも一緒に残ります（Assets側の生成物はどちらでも残ります）",
  "menus.save_scene": "シーンに保存",
  "menus.saving_scene": "保存中…",
  "menus.scene_saved": "{path} に保存しました",
  "menus.save_scene_failed": "シーンを保存できませんでした",
  "menus.save_scene_label": "{menu} の結果を保存",
  "menus.result_ran": "実行しました",
  "menus.result_elapsed": "{ms}ms",
  "menus.result_errors": "実行中にエラーが {count} 件出ました",
  "menus.result_return_value_note":
    "Unityは成功を返していますが、それは「メニューを叩けた」という意味しかありません",
  "menus.result_added_roots": "シーンに増えたもの: {names}",
  "menus.result_created_assets": "Assetsに増えたもの: {paths}",
  "menus.result_deleted_assets": "Assetsから消えたもの: {paths}",
  "menus.result_truncated": "多いので {shown} 件だけ出しています（全 {total} 件）",
  "menus.result_outside": "Assets の外にも変化がありました: {paths}",
  "menus.result_outside_note":
    "申告（writes）の判定には含めていません。元に戻すかは git で確かめてください",
  "menus.result_not_saved":
    "シーンは保存していません。別のシーンを開くとこの結果は消えますが、このまま何か編集して保存するとシーンに残ります（Assets側の生成物はどちらの場合も残ります）",
  "menus.result_play_mode":
    "Play Modeに入りました。このままでは以降の編集が保存されません",
  "menus.fail.menu_disabled": "今の選択では実行できません",
  "menus.fail.menu_not_executed": "実行されませんでした（Unityがメニューを叩けませんでした）",
  "menus.fail.menu_threw": "呼び出せましたが、処理の途中で失敗しました",
  "menus.fail.domain_reload": "スクリプトの再読み込みが起きて中断されました",
  "menus.focus": "選ぶ",
  "menus.focusing": "寄せています…",
  "menus.focus_no_id": "このオブジェクトは指定できません（Unityが引ける形のIDがありません）",
  "menus.focus_failed.unresolved":
    "寄せられませんでした。このオブジェクトはまだ保存されていないため、Unityを起動し直したあとや、スクリプトが再読み込みされたあとは指定できなくなります",
  "menus.focus_failed.no-renderers": "寄せられませんでした（このオブジェクトには描かれるものがありません）",
  "menus.show_stack": "詳細",
  "menus.hide_stack": "閉じる",
  "menus.blocked_unsaved":
    "未保存の編集があります。保存するか取り消してから実行してください",
  "menus.job_failed": "メニュー項目の実行に失敗しました",
  "menus.result_not_mine":
    "実行結果が今回のものだと確かめられませんでした（別の実行の結果が残っています）",
  "menus.items_job_failed": "メニュー項目の一覧を作れませんでした",
  "menus.no_records_in_mode":
    "{mode} モードでの実行記録はまだありません（別のモードの記録が{other}件ありますが、モードが違うと起きることも違うので当てになりません）。警告のバッジが出ていないのは「安全だから」ではなく「記録が無いから」です",
  "menus.mode_stale":
    "この一覧は {listed} モードで作られていますが、今は {current} モードです。押せるかどうかの判定も、押した時に起きることも変わります。取り直してください",
  "error.menu_items_not_listed": "メニュー項目の一覧がまだ作られていません",
  "error.menu_run_no_result": "メニュー項目の実行結果がありません",
  "error.editor_window_not_gui":
    "Unityの窓を扱うには、常駐UnityがGUIモードで動いている必要があります（今は {mode} です）",
  "error.operation_busy": "別の操作（{label}）がまだ動いています。終わってからもう一度押してください",
  "error.operation_not_found": "その操作の記録はもう残っていません",
  "error.editor_window_unity_busy":
    "Unityが別の処理で塞がっています。終わるまで窓は扱えません",
  "error.editor_windows_not_listed": "窓の一覧がまだ作られていません",
  "error.editor_window_type_required": "開く窓の型を指定してください",
  "error.editor_window_no_result": "Unityは成功と言いましたが、窓が返ってきませんでした",
  "error.editor_window_stale_generation":
    "その絵を撮ったあとに常駐が入れ替わっています。撮り直してから押してください",
  "error.editor_window_input_required": "送る入力が1つもありません",
  "error.animation_failed": "アニメーションの中身を読めませんでした: {detail}",
  "error.editor_window_failed": "窓の操作に失敗しました: {detail}",

  // -------------------------------------------------------------------------
  // レシピ（L4）
  //
  // ★**読めなかったレシピの理由が、この辞書の主役。**
  //   レシピを書くのはユーザー本人なので、「読めません」で終わらせず
  //   「どこをどう直せばいいか」まで書く
  // -------------------------------------------------------------------------
  "adapters.target": "対象: {name}",
  "adapters.target_none": "対象なし（Hierarchyで何も選んでいません）",
  "adapters.reload": "読み直す",
  "adapters.empty":
    "レシピがまだありません。{dir} にJSONを置くと、ここに出ます",
  "adapters.dir": "置き場: {dir}",
  "adapters.loading": "レシピを読んでいます…",
  "adapters.dir_unreadable":
    "レシピの置き場を読めませんでした（{dir}）。" +
    "「まだ1つも置いていない」のではなく、読みに行けていません: {detail}",
  "adapters.no_match": "一致するレシピがありません",
  "adapters.mode": "今の動き方: {mode}（下の警告はこのモードでの記録です）",
  "adapters.filter_placeholder": "レシピを絞り込む",
  "adapters.count": "{shown} / {total} 件",
  "adapters.broken_count": "うち実行できないもの {count} 件",
  "adapters.steps": "{count} ステップ",
  "adapters.step_n": "ステップ{n}",
  "adapters.run": "実行",
  "adapters.run_confirm": "もう一度押すと実行",
  "adapters.running": "レシピを走らせています…",
  "adapters.no_target": "先にHierarchyで対象のGameObjectを選んでください",
  "adapters.blocked_unsaved":
    "保存していない編集があります。レシピはコンポーネントを足すので、先に保存してください",
  "adapters.job_failed": "レシピの実行に失敗しました",

  // 申告（`writes`）。**観測ではなく申告**であることが伝わる言葉にする
  "adapters.writes_none": "申告: 書き換えなし",
  "adapters.writes_scene": "申告: シーンを書き換える",
  "adapters.writes_assets": "申告: Assetsにも作る",

  // 文中に差し込む用（バッジの「申告: 〜」をそのまま入れると
  // 「申告は「申告: 〜」でしたが」という文になる）
  "adapters.writes_word_none": "書き換えなし",
  "adapters.writes_word_scene": "シーンを書き換える",
  "adapters.writes_word_assets": "Assetsにも作る",

  // 状態
  "adapters.state_unresolved": "このプロジェクトでは使えません",
  "adapters.state_invalid": "書き方が違います",
  "adapters.state_parse-error": "JSONが壊れています",

  // 理由
  "adapters.why_unresolved":
    "レシピが指しているものが、このプロジェクトに見つかりません" +
    "（別のプロジェクト向けのレシピか、パッケージが入っていない可能性があります）:",
  "adapters.why_version":
    "このunibridgeが読める版ではありません（レシピの schemaVersion は {found}）。" +
    "レシピを書き直すか、unibridgeを更新してください",
  "adapters.why_parse_at":
    "{file} の {line}行{column}列でJSONとして読めなくなっています",
  "adapters.why_parse": "{file} をJSONとして読めませんでした: {detail}",
  "adapters.why_unreadable":
    "{file} を読めませんでした（JSONの中身の問題ではなく、ファイルにアクセスできていません）: {detail}",
  // 行は突き止めたが列は分からない場合（V8が位置を言わないメッセージ＝F38-8）。
  // **「あたり」と言い切らないのが大事**——嘘の列を出すより役に立つ
  "adapters.why_parse_between":
    "{file} の {line}〜{lineEnd} 行目のあたりでJSONとして読めなくなりました: {detail}",
  "adapters.why_parse_near":
    "{file} の {line} 行目のあたりでJSONとして読めなくなりました: {detail}",
  "adapters.why_unresolved_also_unverified":
    "このレシピには、まだ確かめていない参照も {count} 件あります" +
    "（一覧を作っていないだけで、無いと分かったわけではありません）",

  // ★確かめていない ≠ 無い
  "adapters.unverified": "未確認 {count} 件",
  "adapters.unverified_hint":
    "コンポーネントやメニューの一覧をまだ作っていないので、" +
    "このレシピが指しているものが在るかどうかを確かめていません（無いという意味ではありません）",

  // 蓄積した観測（D26）
  "adapters.warn_exceeded": "申告より広く書き換えたことがあります",
  "adapters.warn_creates_assets": "Assetsにものを作ったことがあります",
  "adapters.warn_play_mode": "Play Modeに入ったことがあります",

  // 結果
  "adapters.result_ok": "{total} ステップすべて適用しました",
  "adapters.result_partial":
    "{total} ステップのうち {done} 件まで適用し、ステップ{step}で止まりました",
  "adapters.result_not_rolled_back":
    "巻き戻していません。適用済みのぶんはそのまま残っています" +
    "（シーンを書き換えるレシピなら、履歴から実行前の状態に戻せます）",
  "adapters.result_also_added":
    "頼んでいませんが、依存関係で一緒に付いたものがあります: {names}",
  "adapters.result_exceeded":
    "このレシピの申告は「{declared}」でしたが、実際にはそれより広く書き換えました",
  "adapters.result_created_assets": "Assetsに増えたもの: {paths}",
  "adapters.result_added_roots": "シーンに増えたルート: {names}",
  "adapters.result_outside": "Assets の外にも変化がありました: {paths}",
  "adapters.result_outside_note":
    "申告（writes）の判定には含めていません。元に戻すかは git で確かめてください",
  "adapters.result_deleted_assets": "Assetsから消えたもの: {paths}",
  "adapters.result_removed_roots": "シーンから消えたルート: {names}",
  "adapters.result_assets_not_revertable":
    "Assetsにできたものは履歴の対象外です。戻したい場合は自分で消してください",
  "adapters.result_play_mode":
    "Play Modeに入りました。この状態での編集は保存されません",

  "error.tool_adapter_not_found": "{id} というレシピが見つかりません",
  "error.tool_adapter_not_runnable":
    "レシピ {id} は今は実行できません（{state}）。一覧で理由を確認してください",
  "error.tool_adapter_step_no_result":
    "ステップ {step}（{op}）の結果がUnityから返ってきませんでした",
  "error.tool_adapter_step_failed": "ステップ {step} が失敗しました: {menuPath}（{reason}）",
  "error.tool_adapter_no_run_result": "まだレシピを実行していません",
  // ★Unityの中で例外が出た経路。**枠だけ訳して、中身はUnityの言葉のまま出す**
  //   （F38-4。ここが空だったので、この失敗だけ英語で出ていた）
  "error.tool_adapter_step_unity_failed":
    "ステップ {step}（{op}）がUnityの中で失敗しました: {detail}",
  "error.tool_adapter_step_local_failed":
    "ステップ {step}（{op}）はUnityに届く前に失敗しました（unibridge側の問題です。Unityのログには何も出ません）: {detail}",
  "error.tool_adapter_stale_index":
    "レシピの実行中にコンポーネントの位置がずれたため、別のコンポーネントに書き込む前に断りました: {detail}",
  "error.tool_adapter_index_untrusted":
    "ステップ {step} は実行できません。このレシピの手前でメニュー項目を実行しているため、それより前に覚えたコンポーネントの位置が信用できなくなっています（メニューが何をするかは事前に分からず、コンポーネントが1つ消えるだけで並びがずれます）。レシピを分けるか、メニュー実行より前にプロパティを設定してください",
  "error.tool_adapter_play_mode":
    "ステップ {step} で止めました。UnityがPlay Modeに入ったので、これ以降の編集は保存されません",

  // レシピの書き方が違う理由（F38-5）。**どう直せばいいかが分かる文にする**
  "error.tool_adapter_issue_required": "この項目がありません",
  "error.tool_adapter_issue_type": "{expected} を期待しましたが {received} でした",
  "error.tool_adapter_issue_literal": "ここは {expected} でなければなりません",
  "error.tool_adapter_issue_enum": "{options} のどれかにしてください（今は {received}）",
  "error.tool_adapter_issue_op": "知らないステップの種類です。{options} のどれかにしてください",
  "error.tool_adapter_issue_too_small": "最低 {minimum} 必要です",
  "error.tool_adapter_issue_too_big": "多くても {maximum} までです",
  "error.tool_adapter_issue_type_id":
    "型は「Namespace.Type, アセンブリ名」の形で書いてください（型名だけだと、同じ名前の別の型と区別できません）",
  "error.tool_adapter_issue_unknown_key":
    "知らない項目が書かれています: {keys}（打ち間違いか、この版では効かない指定です）",
  "error.tool_adapter_issue_shape": "期待している形と違います（{detail}）",
  "error.tool_adapter_issue_writes":
    "このレシピの申告は「{declared}」ですが、ステップの中身は最低でも「{needed}」です",
  "error.tool_adapter_issue_component_from_step":
    "ステップ {step} は、それより前の add-component のステップを指してください（今は {got} を指しています）",
} as const;
