# 画面の日本語の見直し 前後の一覧（2026-12-05）

決まりは `docs/ui-wording.md`。commit 13cd782。英語は変えていない。

## Web の画面（packages/frontend/lib/i18n/ja.ts、616 件）

| キー | 前 | 後 |
|---|---|---|
| `dock.add_tab` | この帯にパネルを足す | この帯にパネルを追加 |
| `explorer.location` | 見る場所 | 場所 |
| `menubar.assets.import` | パッケージを取り込む… | パッケージをインポート… |
| `menubar.assets.refresh` | 読み直す | 再読み込み |
| `menubar.window.rebuild` | メニューを読み直す | メニューを再読み込み |
| `editor_windows.window_gone` | この窓は Unity で閉じられました。 | このウィンドウは Unity で閉じられました。 |
| `hierarchy.vis.show` | Scene に出す（Alt で子は残す） | Scene に表示（Alt で子は残す） |
| `hierarchy.vis.pick_off` | Scene で押せなくする（Alt で子は残す） | Scene で選択できないようにする（Alt で子は残す） |
| `hierarchy.vis.pick_on` | Scene で押せるようにする（Alt で子は残す） | Scene で選択できるようにする（Alt で子は残す） |
| `sceneView.draw` | 描き方 | 描画モード |
| `sceneView.gizmos.selected` | 選んでいる物 | 選択中のオブジェクト |
| `sceneView.gizmos.all` | すべての物 | すべてのオブジェクト |
| `sceneView.gizmos.off` | 描かない | 表示しない |
| `files.prefab_drop.variant` | Prefab Variant にする（Prefab の根のとき） | Prefab Variant にする（Prefab のルートのとき） |
| `files.menu.favorite` | お気に入りに足す | お気に入りに追加 |
| `files.menu.unfavorite` | お気に入りから外す | お気に入りから削除 |
| `unity_console.not_running` | Unity が動いていないので、Unity のコンソールの記録は動き出してから出ます | Unity が起動すると、Unity のログが表示されます |
| `unity_console.skipped` | 一度に多く出たので、古い分を飛ばしました | ログが多いため、古いログを省略しました |
| `game.input_hint` | Play 中、この枠のキー・マウスを Unity の Input System に送ります（ClientSim で歩くなど）。枠を押すとマウスを捕まえ、Esc で放します | Play 中、この枠のキー・マウス操作を Unity の Input System に送ります（ClientSim で歩くなど）。枠をクリックするとマウスをキャプチャし、Esc で解除します |
| `game.input_no_input_system` | このプロジェクトは Input System を使っていないので送れません（古い Input Manager には外から入れられません） | このプロジェクトは Input System を使っていないため、入力を送れません（Input Manager には外部から入力できません） |
| `animation.delete_key` | キーを消す | キーを削除 |
| `animation.delete_curve` | この行を消す | この行を削除 |
| `animation.edit_hint` | キーを横に引いて動かす・行の空いた所をダブルクリックでキーを足す・Delete でキーを消す | キーを左右にドラッグして移動・行の空いた所をダブルクリックでキーを追加・Delete でキーを削除 |
| `animation.label.add_key` | {name} にキーを足す | {name} にキーを追加 |
| `animation.label.move_key` | {name} のキーを動かす | {name} のキーを移動 |
| `animation.label.delete_key` | {name} のキーを消す | {name} のキーを削除 |
| `animation.label.delete_curve` | {name} の行を消す | {name} の行を削除 |
| `animation.label.loop` | ループを切り替える | ループの切り替え |
| `animator.add_param` | パラメーターを足す | パラメーターを追加 |
| `animator.remove_param` | {name} を消す | {name} を削除 |
| `animator.add_state` | ステートを足す | ステートを追加 |
| `animator.pick_destination` | 行き先のステート（か Exit）を押してください。Esc でやめます | 行き先のステート（か Exit）を押してください。Esc でキャンセルします |
| `animator.delete_state` | ステートを消す | ステートを削除 |
| `animator.delete_transition` | 遷移を消す | 遷移を削除 |
| `animator.add_condition` | 条件を足す | 条件を追加 |
| `animator.not_editable` | この遷移はここでは直せません（Unity の窓で直してください） | この遷移はここでは編集できません（Unity のウィンドウで編集してください） |
| `animator.edit_hint` | ステートは引いて動かせます。空いた所を右クリック（長押し）でステートを足します | ステートはドラッグで移動できます。空いた所を右クリック（長押し）でステートを追加します |
| `animator.label.add_param` | パラメーター {name} を足す | パラメーター {name} を追加 |
| `animator.label.remove_param` | パラメーター {name} を消す | パラメーター {name} を削除 |
| `animator.label.add_state` | ステートを足す | ステートを追加 |
| `animator.label.state` | ステート {name} を直す | ステート {name} を編集 |
| `animator.label.delete_state` | ステート {name} を消す | ステート {name} を削除 |
| `animator.label.move_state` | ステート {name} を動かす | ステート {name} を移動 |
| `animator.label.transition` | {from} → {to} の遷移を直す | {from} → {to} の遷移を編集 |
| `animator.label.delete_transition` | {from} → {to} の遷移を消す | {from} → {to} の遷移を削除 |
| `hierarchy.menu.show_in_scene` | Scene に出す | Scene に表示 |
| `hierarchy.menu.disable_picking` | Scene で押せなくする | Scene で選択できないようにする |
| `hierarchy.menu.enable_picking` | Scene で押せるようにする | Scene で選択できるようにする |
| `overrides.nested_note` | Prefab の中で消されています（ここからは戻せません） | Prefab 内で削除されています（ここからは元に戻せません） |
| `hierarchy.prefab_prefix` | プレハブ: | Prefab: |
| `hierarchy.menu.place_prefab` | プレハブを置く | Prefab を配置 |
| `hierarchy.menu.place_prefab_under` | {name} の下にプレハブを置く | {name} の下に Prefab を配置 |
| `hierarchy.menu.place_prefab_here` | ここにプレハブを置く | ここに Prefab を配置 |
| `hierarchy.menu.close_scene` | シーンを閉じる（変わっていれば保存） | シーンを閉じる（変更があれば保存） |
| `hierarchy.menu.open_prefab` | プレハブを開く | Prefab を開く |
| `gizmo.vertex_hint` | V を押したまま、物の頂点を引いて別の物の頂点へ（頂点に吸着） | V を押したまま頂点をドラッグすると、別のオブジェクトの頂点に吸着します |
| `gizmo.pivot` | Pivot（物の原点） | Pivot（オブジェクトの原点） |
| `gizmo.global` | Global（世界の向き） | Global（ワールドの向き） |
| `gizmo.local` | Local（物の向き） | Local（オブジェクトの向き） |
| `shortcut.name.tool-rect` | 矩形の道具 | 矩形ツール |
| `refs.find_title` | {name} を参照している物 | {name} を参照しているオブジェクト |
| `refs.none` | シーンにこれを参照している物はありません | シーンにこれを参照しているオブジェクトはありません |
| `gizmo.tools` | 道具 | ツール |
| `upload.info_only.open` | 送る内容を確かめる… | 送信内容を確認… |
| `upload.info_only.help` | 上の名前・説明・タグ・公開範囲・サムネイルを、紐づいているアバターに送ります。アバター本体はビルドも送信もしません（1分かかりません）。空欄は今の値のままです。 | 上の名前・説明・タグ・公開範囲・サムネイルを、紐づいているアバターに送ります。アバター本体はビルド・アップロードしません（1分以内に終わります）。空欄は今の値のままです。 |
| `upload.info_only.thumb_preview` | 送る直前に撮る Scene の絵 | 送信の直前に撮影する Scene の画像 |
| `upload.info_only.unchanged` | 変わったところはありませんでした（同じ値でした）。 | 変更はありませんでした（同じ値でした）。 |
| `play.stop` | Play をやめる | Play を停止 |
| `editor_windows.popup` | 小窓 | ポップアップ |
| `lock.unlock` | 固定を外す（選んだものに追従する） | 固定を解除（選んだものに追従する） |
| `inspector_head.open_preview_hint` | 選んだ物のプレビューを別のタブで出す | 選択中のオブジェクトのプレビューを別のタブに表示 |
| `object_preview.none` | この物にはプレビューがありません | このオブジェクトにはプレビューがありません |
| `object_preview.no_selection` | Hierarchy か Project で選ぶと、ここにプレビューが出ます | Hierarchy か Project で選択すると、ここにプレビューが表示されます |
| `object_preview.hint` | ドラッグで回す・ホイールか2本指で寄る・ダブルクリックで戻す | ドラッグで回転・ホイールか2本指でズーム・ダブルクリックでリセット |
| `object_preview.alt` | 選んだ物のプレビュー | 選択中のオブジェクトのプレビュー |
| `inspector_head.unity_view_hint` | 上の部分（名前・タグ・Transform など）も Unity の描画で出す | 上の部分（名前・タグ・Transform など）も Unity の描画で表示 |
| `settings.browser.auto_extract` | 落とした zip を自動で展開する | ダウンロードした zip を自動で展開する |
| `settings.browser.auto_extract_note` | ブラウザで落とした zip を、落とし終えたら同じ場所の同じ名前のフォルダへ展開します（Safari の「ダウンロード後、安全なファイルを開く」と同じ）。zip は残します。進み具合は右上の Unity の状態と、ファイルタブに出ます。この設定はこのサーバーに1つで、どの端末から開いても同じです。 | ブラウザでダウンロードした zip を、ダウンロードが終わったら同じ場所の同じ名前のフォルダへ展開します（zip は残ります）。進行状況は右上の Unity の状態とファイルタブに表示されます。この設定はサーバー全体で共通で、どの端末から開いても同じです。 |
| `settings.still_limit.heading` | 止まったときの細かい1枚 | 静止時の高解像度画像 |
| `settings.still_limit.1920` | 1080p（重ねない） | 1080p（高解像度画像なし） |
| `settings.still_limit.note` | Scene が止まると、動いている間より細かい1枚を重ねます（「1枚ずつ撮る」も同じ上限）。自動では、届くのが遅れ始めたら下げ、落ち着いたら上げます。この端末だけの設定です。 | Scene が止まると、動いている間より高解像度の画像を重ねて表示します（「1枚ずつ撮る」も同じ上限）。自動では、通信が遅れると解像度を下げ、安定すると上げます。この端末だけの設定です。 |
| `settings.preview_mode.heading` | Scene の映し方 | Scene の表示方法 |
| `upload.checks.run` | VRChat SDK の検査を走らせる | VRChat SDK の検査を実行 |
| `upload.checks.rerun` | 検査し直す | 再検査 |
| `upload.checks.not_yet` | VRChat SDK の Builder タブと同じ問題とパフォーマンスランクを出します。 | VRChat SDK の Builder タブと同じ問題とパフォーマンスランクを表示します。 |
| `upload.checks.blocking` | エラーが{count}件あり、このままでは上げられません。 | エラーが{count}件あり、このままではアップロードできません。 |
| `upload.checks.stats_all` | パフォーマンスの全項目を出す（{count}） | パフォーマンスの全項目を表示（{count}） |
| `upload.checks.stats_less` | 改善が要る項目だけ出す | 改善が必要な項目だけ表示 |
| `upload.blueprint.none` | なし（新しいアバターとして上がります） | なし（新しいアバターとしてアップロードされます） |
| `upload.blueprint.copy` | 写す | コピー |
| `upload.blueprint.copied` | 写しました | コピーしました |
| `upload.blueprint.detach` | 外す | 解除 |
| `upload.blueprint.help_attached` | 次のアップロードは VRChat のこのアバターを上書きします。新しいアバターとして上げるなら外してください。 | 次のアップロードは VRChat のこのアバターを上書きします。新しいアバターとしてアップロードする場合は解除してください。 |
| `upload.blueprint.help_new` | 前に上げたアバターを更新するなら、下の自分のアバターから選んでください。 | 以前アップロードしたアバターを更新する場合は、下の自分のアバターから選んでください。 |
| `upload.blueprint.fetch` | 自分のアバターを VRChat から読む | VRChat から自分のアバターを読み込む |
| `upload.blueprint.refresh` | 自分のアバターを読み直す | 自分のアバターを再読み込み |
| `upload.blueprint.fetching` | VRChat から読んでいます… | VRChat から読み込んでいます… |
| `upload.blueprint.show_list` | 自分のアバターを出す（{count}） | 自分のアバターを表示（{count}） |
| `upload.blueprint.list_failed` | VRChat から自分のアバターを読めませんでした | VRChat から自分のアバターを読み込めませんでした |
| `upload.blueprint.detach_label` | {name}: Blueprint ID を外す | {name}: Blueprint ID を解除 |
| `browser.keyboard_toggle` | キーボードを出す・しまう | キーボードの表示・非表示 |
| `downloads.place_label` | 見る場所 | 場所 |
| `downloads.import_to` | 取り込む… | インポート… |
| `downloads.pick_import` | 「{name}」を取り込むプロジェクトを選んでください | 「{name}」をインポートするプロジェクトを選んでください |
| `downloads.import_here` | {name} に取り込む | {name} にインポート |
| `downloads.import_selects` | このプロジェクトを選択中にして、Unity で取り込みます。 | このプロジェクトを選択して、Unity でインポートします。 |
| `downloads.cancel` | やめる | キャンセル |
| `import.title` | {name} を取り込む | {name} をインポート |
| `import.reading` | 中身を読んでいます… | 内容を読み込んでいます… |
| `import.changed_title` | プロジェクトにあるものと中身が違います（取り込むと置き換わります） | プロジェクトにあるものと内容が異なります（インポートすると置き換わります） |
| `import.nothing_new` | すべてプロジェクトにあるものと同じです。取り込み直すときは選んでください。 | すべてプロジェクトにあるものと同じです。インポートし直す場合は選んでください。 |
| `import.into` | 取り込み先: {project} | インポート先: {project} |
| `import.active` | {count} 件を取り込んでいます（{seconds} 秒） | {count} 件をインポートしています（{seconds} 秒） |
| `import.completed` | 取り込みました | インポートしました |
| `import.resumed` | {name} の取り込みを続けています。終わったら知らせます。 | {name} のインポートを続けています。完了したらお知らせします。 |
| `import.done` | {name} の取り込みが終わりました。 | {name} のインポートが完了しました。 |
| `import.all` | すべて選ぶ | すべて選択 |
| `import.none` | すべて外す | すべて選択解除 |
| `import.start` | 取り込む | インポート |
| `import.background` | 閉じる（取り込みは続きます） | 閉じる（インポートは続きます） |
| `downloads.activity` | 落としている・展開しているもの | ダウンロード・展開中のファイル |
| `downloads.in_package` | Unitypackage の中を見ています（読むだけです。取り込むと、中のどれを入れるかを選べます） | Unitypackage の内容を表示しています（読み取り専用です。インポート時に、インポートするものを選べます） |
| `downloads.in_zip` | zip の中を見ています（展開すると、中のファイルを取り込んだりプロジェクトに置いたりできます） | zip の内容を表示しています（展開すると、中のファイルをインポートしたりプロジェクトに配置したりできます） |
| `downloads.empty` | まだ何も落としていません。「ブラウザ」で落としたものがここに並びます | ダウンロードしたファイルはまだありません。「ブラウザ」でダウンロードしたファイルがここに表示されます |
| `downloads.delete_confirm` | もう一度押すと消す | もう一度押すと削除 |
| `browser.read_refresh` | 写しを取り直す | リーダー表示を更新 |
| `browser.read_zoom_reset` | 文字の大きさを戻す（今 {n}%） | 文字の大きさをリセット（現在 {n}%） |
| `browser.read_mode_back` | 読むモードで見る | リーダー表示で見る |
| `browser.read_form` | この送信は読むモードでは扱えません。映像に戻しました。 | この送信はリーダー表示では扱えません。映像表示に戻しました。 |
| `browser.blm_open` | BOOTH Library Manager を開きます（この端末に入っている BLM が受けます） | BOOTH Library Manager を開きます（この端末にインストールされている BLM で開きます） |
| `browser.reload` | 読み込み直す | 再読み込み |
| `browser.downloads_empty` | まだ何も落としていません | ダウンロードしたファイルはありません |
| `browser.import` | 取り込む | インポート |
| `browser.place` | プロジェクトに置く | プロジェクトに配置 |
| `browser.delete` | 消す | 削除 |
| `browser.importing` | {name} を取り込んでいます… | {name} をインポートしています… |
| `browser.imported` | {name} を取り込みました | {name} をインポートしました |
| `browser.placed` | {name} をプロジェクトに置きました（{path}） | {name} をプロジェクトに配置しました（{path}） |
| `assistant.empty` | 開いている Unity プロジェクトについて聞いたり、作業を頼んだりできます。ブラウザで探して落とし、取り込むところまで頼むこともできます。Claude が変えたことは History に残るので、そこから戻せます。 | 開いている Unity プロジェクトについて質問したり、作業を頼んだりできます。ブラウザで探してダウンロードし、インポートするところまで頼むこともできます。Claude による変更は History に残り、そこから元に戻せます。 |
| `assistant.example4` | BOOTH のライブラリから Milk Tea Twintails を探して、落としてプロジェクトに取り込んで | BOOTH のライブラリから Milk Tea Twintails を探して、ダウンロードしてプロジェクトにインポートして |
| `assistant.tool.browser_open` | ページを開いた | ページの表示 |
| `assistant.tool.browser_read` | ページを読んだ | ページの読み取り |
| `assistant.tool.browser_click` | ページの部品を押した | ページ内のクリック |
| `assistant.tool.browser_type` | ページに文字を入れた | ページへの文字入力 |
| `assistant.tool.browser_key` | ページでキーを押した | ページでのキー入力 |
| `assistant.tool.browser_scroll` | ページを送った | ページのスクロール |
| `assistant.tool.browser_back` | 前のページに戻った | 前のページへ移動 |
| `assistant.tool.browser_screenshot` | ページの画面を見た | ページのスクリーンショット |
| `assistant.tool.list_downloads` | 落としたものを見た | ダウンロードしたファイルの確認 |
| `assistant.tool.extract_download` | zip を展開した | zip の展開 |
| `assistant.tool.place_download` | 落としたものをプロジェクトに置いた | ダウンロードしたファイルのプロジェクトへの配置 |
| `assistant.tool.scene_screenshot` | シーンを撮った | シーンの撮影 |
| `assistant.tool.preview_clips` | アニメーションを当てて撮った | アニメーションを適用して撮影 |
| `assistant.tool.check_clipping` | 貫通を測った | 貫通の計測 |
| `assistant.tool.measure_fit` | 頭に付けた物の位置を測った | 頭に付けたオブジェクトの位置の計測 |
| `assistant.tool.audit_avatar` | 焼いたアバターを点検した | ベイク後のアバターの点検 |
| `assistant.tool.import_download` | 落としたものを取り込んだ | ダウンロードしたファイルのインポート |
| `assistant.tool.get_clip_values` | 表情の値を読んだ | 表情の値の読み取り |
| `assistant.tool.read_values` | 値を読んだ | 値の読み取り |
| `assistant.tool.set_values` | アバターの値を変えた | アバターの値の変更 |
| `assistant.tool.upload_avatar` | アップロードを頼んだ | アップロードの依頼 |
| `assistant.tool.add_component` | コンポーネントを付けた | コンポーネントの追加 |
| `assistant.tool.edit_gameobjects` | GameObject を作った・動かした | GameObject の作成・移動 |
| `assistant.tool.read_animator` | Animator を読んだ | Animator の読み取り |
| `assistant.tool.edit_animator` | Animator を変えた | Animator の編集 |
| `assistant.tool.switch_build_target` | ビルド対象を切り替えた | ビルド対象の切り替え |
| `assistant.tool.check_mobile` | Quest 向けに試しにビルドした | Quest 向けのテストビルド |
| `assistant.tool.upload_status` | アップロードの様子を見た | アップロードの状況の確認 |
| `assistant.tool.preview_textures` | テクスチャを見た | テクスチャの確認 |
| `assistant.tool.unity_log` | Unity のログを読んだ | Unity のログの読み取り |
| `assistant.tool.list_packages` | パッケージの一覧を見た | パッケージの一覧の確認 |
| `assistant.tool.search_packages` | パッケージを探した | パッケージの検索 |
| `assistant.tool.install_packages` | パッケージを入れた | パッケージのインストール |
| `assistant.tool.remove_package` | パッケージを外した | パッケージの削除 |
| `assistant.tool.update_all_packages` | パッケージを更新した | パッケージの更新 |
| `assistant.tool.booth_search` | BOOTH で探した | BOOTH の検索 |
| `assistant.tool.booth_item` | BOOTH の品を見た | BOOTH の商品の確認 |
| `assistant.tool.x_search` | X で探した | X の検索 |
| `assistant.tool.x_post` | X の投稿を見た | X の投稿の確認 |
| `assistant.placeholder` | 聞きたいこと・頼みたいこと（Ctrl+Enter で送る、Enter で改行。画像は貼り付けでも添付できます） | 聞きたいこと・頼みたいこと（Ctrl+Enter で送信、Enter で改行。画像は貼り付けでも添付できます） |
| `assistant.send` | 送る | 送信 |
| `values.resize_image` | 右下を引いて写真の大きさを変える | 右下をドラッグして写真の大きさを変える |
| `values.turn_hint` | 引くと回り込む | ドラッグで回転 |
| `values.zoom_in` | 寄る | 拡大 |
| `values.zoom_out` | 引く | 縮小 |
| `values.image_loading` | 写真を撮っています… | 撮影しています… |
| `values.image_waiting_unity` | Unity が起きると写真が出ます | Unity が起動すると写真が表示されます |
| `values.add_shape` | シェイプキーを足す | シェイプキーを追加 |
| `values.add_shape_search` | シェイプキーを探す | シェイプキーを検索 |
| `values.src_base_hint` | ふだんの顔（シーン）の値。表情に無いときはこれが出る | ふだんの顔（シーン）の値。表情に無い場合はこの値が使われます |
| `values.save_failed` | 値を変えられませんでした | 値を変更できませんでした |
| `assistant.stop` | 止める | 停止 |
| `assistant.placeholder_running` | 返答中も送れます。Claude が次の区切りで読みます（Esc で止める） | 返答中も送信できます。Claude が次の区切りで読みます（Esc で停止） |
| `assistant.placeholder_running_short` | 返答中も送れます（Esc で止める） | 返答中も送信できます（Esc で停止） |
| `assistant.send_hint` | 送る（Ctrl+Enter。Enter は改行。画像は貼り付け・引いてきても添付できます） | 送信（Ctrl+Enter。Enter は改行。画像は貼り付け・ドラッグでも添付できます） |
| `assistant.usage_context_now` | 読み直す量 {k}k トークン | 現在 {k}k トークン |
| `assistant.usage_resets` | {at} に戻る | {at} にリセット |
| `assistant.upload_elsewhere` | {name} のアップロードの確認を待っています。プロジェクトのページで確認のカードを押すと、そのまま上がります | {name} のアップロードの確認を待っています。プロジェクトのページで確認のカードを押すと、アップロードされます |
| `assistant.cancelled` | 止めました。 | 停止しました。 |
| `assistant.reply_undo` | この返答の変更を戻す | この返答の変更を元に戻す |
| `assistant.reply_undone` | この返答の変更（{count} 件）を戻しました。History パネルから戻し直せます | この返答の変更（{count} 件）を元に戻しました。History パネルからやり直せます |
| `assistant.framing_busy` | 撮っています… | 撮影しています… |
| `assistant.framing_failed` | 撮り直せませんでした | 撮影し直せませんでした |
| `assistant.attach_remove` | この画像を外す | この画像を削除 |
| `buildtarget.unknown` | 送り先 | ビルド対象 |
| `buildtarget.title` | ビルドの送り先（押すと切り替え） | ビルド対象（押すと切り替え） |
| `buildtarget.note` | 切り替えると Unity を保存して起こし直します。初めての送り先は取り込みに数分〜十数分かかります | 切り替えると Unity を保存して再起動します。初めてのビルド対象では、インポートに数分〜十数分かかります |
| `assistant.tasks_running` | Unity などで進めている作業 | 実行中の作業 |
| `assistant.failed` | Claude が最後までできませんでした: {detail} | Claude の処理を完了できませんでした: {detail} |
| `assistant.note` | Claude は Claude Code と同じように、このプロジェクトを読んだり変えたりします。シーンの変更は History に残ります。アップロードを頼むと確認の窓が出て、押したときだけ上がります。返答中も続けて送れます。 | Claude は Claude Code と同じように、このプロジェクトを読んだり変更したりします。シーンの変更は History に残ります。アップロードを頼むと確認のウィンドウが表示され、押したときだけアップロードされます。返答中も続けて送信できます。 |
| `assistant.permission.allowed` | 許可した | 許可済み |
| `assistant.permission.denied` | 拒否した | 拒否済み |
| `assistant.tool.not_done` | （行っていない） | （未実行） |
| `assistant.tool.Bash` | コマンドを実行した | コマンドの実行 |
| `assistant.tool.Edit` | ファイルを編集した | ファイルの編集 |
| `assistant.tool.Write` | ファイルを書いた | ファイルの書き込み |
| `assistant.tool.NotebookEdit` | ノートブックを編集した | ノートブックの編集 |
| `assistant.tool.WebFetch` | Web ページを読んだ | Web ページの読み取り |
| `assistant.tool.WebSearch` | Web を検索した | Web 検索 |
| `assistant.tool.ExitPlanMode` | 計画を出した | 計画の提示 |
| `assistant.tool.get_status` | Unity の様子を見た | Unity の状態の確認 |
| `assistant.tool.list_scenes` | シーンの一覧を見た | シーンの一覧の確認 |
| `assistant.tool.list_prefabs` | プレハブの一覧を見た | Prefab の一覧の確認 |
| `assistant.tool.get_hierarchy` | Hierarchy を読んだ | Hierarchy の読み取り |
| `assistant.tool.get_inspector` | Inspector を読んだ | Inspector の読み取り |
| `assistant.tool.set_property` | 値を変えた | 値の変更 |
| `assistant.tool.add_prefab` | プレハブを置いた | Prefab の配置 |
| `assistant.tool.delete_gameobject` | GameObject を消した | GameObject の削除 |
| `assistant.tool.remove_component` | コンポーネントを外した | コンポーネントの削除 |
| `assistant.tool.list_menu_items` | メニューの一覧を見た | メニューの一覧の確認 |
| `assistant.tool.run_menu_item` | メニューを実行した | メニューの実行 |
| `assistant.tool.save_scene` | シーンを保存した | シーンの保存 |
| `assistant.tool.list_history` | 操作履歴を見た | 操作履歴の確認 |
| `assistant.tool.Read` | ファイルを読んだ | ファイルの読み取り |
| `assistant.tool.Glob` | ファイルを探した | ファイルの検索 |
| `assistant.tool.Grep` | ファイルの中を探した | ファイル内の検索 |
| `error.project_switched` | 待っている間に別のプロジェクトが開かれたため、取りやめました | 別のプロジェクトが開かれたため、中止しました |
| `booth.load_failed` | BOOTH の品を読めませんでした | BOOTH の商品を読み込めませんでした |
| `error.layout_limit` | 保存できるレイアウトは{max}件までです。いらないものを消してください | 保存できるレイアウトは{max}件までです。不要なものを削除してください |
| `settings.push.test` | 試しに送る | テスト通知を送信 |
| `settings.push.event.permission` | Claude が許可を待っている | Claude の許可待ち |
| `settings.push.event.upload_confirm` | アップロードの確認を待っている | アップロードの確認待ち |
| `settings.push.event.upload_result` | アップロードが終わった・失敗した | アップロードの完了・失敗 |
| `settings.push.event.assistant_done` | Claude の返答が終わった（選択肢で返事を待つとき・3 分以上かかったときだけ） | Claude の返答の完了（選択肢で返事を待つとき・3 分以上かかったときだけ） |
| `settings.push.event.assistant_error` | Claude が止まった（エラー） | Claude のエラーによる停止 |
| `settings.push.skip_when_viewing` | どこかの端末で unibridge を見ているあいだは送らない（2 分操作が無ければ見ていないとみなす） | いずれかの端末で unibridge を表示しているあいだは送信しない（2 分間操作が無い端末は表示中とみなしません） |
| `settings.vpm.note` | パッケージの配布元。ここに登録されていないリポジトリのパッケージは、最新版と比べられないため「更新を確認できない」と出ます。ALCOM／VCCに登録済みのリポジトリはそのまま出ます（設定ファイルを共有しています）。 | パッケージの配布元。ここに登録されていないリポジトリのパッケージは、最新バージョンと比べられないため「更新を確認できない」と出ます。ALCOM／VCCに登録済みのリポジトリはそのまま出ます（設定ファイルを共有しています）。 |
| `settings.shortcuts.note` | Cmd+数字は使えません（macOSのブラウザがタブの切り替えに握っていて、こちらからは止められない）。そのためパネルの切り替えはCtrlです。 | Cmd+数字はmacOSのブラウザがタブの切り替えに使うため使えません。パネルの切り替えにはCtrlを使います。 |
| `settings.storage.heading` | unibridgeのデータの置き場 | unibridgeのデータの保存先 |
| `settings.tools.vrcget_missing` | vrc-getが見つかりません。パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、vrc-getを入れるまで動きません（入れ方は上に出しています）。 | vrc-getが見つかりません。パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、vrc-getをインストールするまで使えません（インストール方法は上に表示しています）。 |
| `settings.item.configDir` | 設定・データの置き場 | 設定・データの保存先 |
| `vrcget.why` | パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、すべてvrc-getを通して行っています。unibridgeだけでは代わりができないため、この画面はvrc-getを入れるまで動きません。 | パッケージの一覧・更新・インストールと、VPMリポジトリの登録は、vrc-getを使って行います。vrc-getをインストールするまで、この画面は使えません。 |
| `vrcget.how` | 次のどちらかで入れてください。 | 次のどちらかの方法でインストールしてください。 |
| `vrcget.shared_note` | ALCOM／VCCで登録済みのリポジトリは、vrc-getを入れればそのまま使えます（設定ファイルを共有しています）。 | ALCOM／VCCで登録済みのリポジトリは、vrc-getをインストールすればそのまま使えます（設定ファイルを共有しています）。 |
| `vrcget.recheck` | 入れたので再確認 | 再確認 |
| `vrcget.still_missing` | まだ見つかりません。backendを動かしているマシンのPATHに入っているか確認してください（スマホから見ている場合、入れる先はスマホではなくbackendのマシンです）。 | まだ見つかりません。backendを動かしているマシンのPATHに入っているか確認してください（スマホから開いている場合も、インストール先はスマホではなくbackendのマシンです）。 |
| `log.source.unity` | Unity の仕事 | Unity の処理 |
| `log.view` | 出すログ | 表示するログ |
| `log.sources` | unibridge の出どころ（選ぶとそれだけに絞る） | unibridge の出どころ（選んだものだけを表示） |
| `log.clear` | 消す | クリア |
| `project.create.submit` | 作る | 作成 |
| `project.create.creating` | 作っています… | 作成しています… |
| `project.create.note` | 作るのに数分かかります（マシンにより30秒〜6分ほど）。作っている間 Unity は閉じます（未保存のシーンは先に保存します）。 | 作成には30秒〜6分ほどかかります（マシンにより異なります）。作成中は Unity を閉じます（未保存のシーンは先に保存します）。 |
| `project.create.done` | {name} を作って選びました。 | {name} を作成して選択しました。 |
| `project.create.failed` | プロジェクトを作れませんでした | プロジェクトを作成できませんでした |
| `project.open_over_limit` | Unity は同時に {max} つまでですが、ほかの Unity が仕事中のため、開くと一時的に {count} つになります | Unity は同時に {max} つまでですが、ほかの Unity が処理中のため、開くと一時的に {count} つになります |
| `project.activity.unity_starting` | Unity 起動しています… | Unity を起動しています… |
| `project.activity.unity_stopping` | Unity 閉じています… | Unity を閉じています… |
| `project.activity.waiting` | 待っている仕事 {count} 件 | 待機中の処理 {count} 件 |
| `unity_limit.gate_over` | Unity は同時に {max} つまでですが、ほかの Unity はどれも仕事中です。開くと一時的に {count} つになり、仕事が終わったものから閉じます。 | Unity は同時に {max} つまでですが、ほかの Unity はどれも処理中です。開くと一時的に {count} つになり、処理が終わったものから閉じます。 |
| `unity.activity.import` | 取り込み中 | インポート中 |
| `unity.busy_notice.import` | Unity は取り込みをしています。終わったら、ここにまた表示します | Unity はインポートしています。終わったら、ここにまた表示します |
| `files.search_truncated` | 見つかりすぎたので、途中までを出しています。語を足して絞ってください。 | 一致する項目が多いため、一部だけを表示しています。キーワードを足して絞り込んでください。 |
| `files.creating` | 作っています… | 作成しています… |
| `files.moving` | {name} を動かしています… | {name} を移動しています… |
| `files.copying` | {name} を写しています… | {name} をコピーしています… |
| `files.moved` | {name} を動かしました（{path}） | {name} を移動しました（{path}） |
| `files.copied` | {name} を写しました（{path}） | {name} をコピーしました（{path}） |
| `files.import` | 取り込む | インポート |
| `files.importing` | {name} を取り込んでいます… | {name} をインポートしています… |
| `files.imported` | {name} を取り込みました | {name} をインポートしました |
| `files.importing_many` | {name} を取り込んでいます…（{n} / {total}） | {name} をインポートしています…（{n} / {total}） |
| `files.imported_many` | {name} の中の {count} 件を取り込みました | {name} の中の {count} 件をインポートしました |
| `error.nothing_selected` | {path} の中から取り込むものが選ばれていません | {path} の中からインポートするものが選択されていません |
| `files.import_failed` | {name} を取り込めませんでした | {name} をインポートできませんでした |
| `layout.confirm_delete` | 「{name}」を消しますか？ | 「{name}」を削除しますか？ |
| `layout.delete` | 消す | 削除 |
| `layout.delete_cancel` | やめる | キャンセル |
| `layout.delete_aria` | {name} を消す | {name} を削除 |
| `layout.delete_title` | このレイアウトを消す | このレイアウトを削除 |
| `layout.deleted` | 「{name}」を消しました（今の並びはそのままです） | 「{name}」を削除しました（今の並びはそのままです） |
| `layout.apply_failed` | レイアウトを当てられませんでした: {detail} | レイアウトを適用できませんでした: {detail} |
| `layout.reject.unreadable` | このレイアウトの中身を読めませんでした | このレイアウトの内容を読み込めませんでした |
| `git.init.gitignore_kept` | .gitignore はすでにあったので触っていません。 | 既存の .gitignore はそのまま残しました。 |
| `job.lost_track` | 接続が切れて、実行の結果を確かめられませんでした。まだ走っている可能性があります。もう一度押す前に、画面を取り直して現物を確かめてください | 接続が切れたため、実行の結果を確認できませんでした。まだ実行中の可能性があります。もう一度押す前に、画面を更新して結果を確認してください |
| `job.record_gone` | 実行の記録が見つかりませんでした（古い実行の記録は消えます）。結果は画面を取り直して確かめてください | 実行の記録が見つかりませんでした（古い実行の記録は消えます）。結果は画面を更新して確認してください |
| `vpm.health.folder-missing` | 実体が無い | フォルダなし |
| `vpm.health.folder-empty` | 中身が空 | フォルダが空 |
| `vpm.health.no-package-json` | 認識されない | 認識不可 |
| `vpm.health.version-mismatch` | バージョン食い違い | バージョン不一致 |
| `vpm.health.no-registry` | 更新を確認できない | 更新確認不可 |
| `vpm.unresolved_hint` | {count}件のパッケージが、配布元のリポジトリが登録されていないため最新版と比べられません。 | {count}件のパッケージは、配布元のリポジトリが登録されていないため最新バージョンと比較できません。 |
| `vpm.problems_hint` | manifest上は入っていることになっているため、「インストール」を押しても直りません。一度「削除」してから入れ直してください（そのパッケージを配布しているレジストリが登録されている必要があります）。 | manifest上はインストール済みのため、「インストール」では直りません。一度「削除」してから、もう一度インストールしてください（そのパッケージを配布しているレジストリが登録されている必要があります）。 |
| `vpm.catalog.installed_deps` | {ids}は依存として一緒に入りました。 | {ids}も依存パッケージとしてインストールしました。 |
| `vpm.catalog.count_unknown` | （読めません） | （読み込めません） |
| `vpm.catalog.selected_names` | 選んだもの: {names} | 選択中: {names} |
| `vpm.catalog.unreadable` | {names}の中身を読めませんでした。ここに出ている一覧には、このリポジトリのパッケージが含まれていません（{detail}）。 | {names}の内容を読み込めませんでした。この一覧には、このリポジトリのパッケージが含まれていません（{detail}）。 |
| `upload.notice.preparing` | アップロードの下調べを始めます（読み取りだけで、VRChat側には何も作られません）。Unityの起動を含めて30秒ほどかかります… | アップロードの事前チェックを始めます（読み取りのみで、VRChat側には何も作成されません）。Unityの起動を含めて30秒ほどかかります… |
| `upload.notice.cancelled` | アップロードを取りやめました（VRChat側には何も作られていません） | アップロードをキャンセルしました（VRChat側には何も作成されていません） |
| `history.job.editor-window-input` | Unityの窓の操作 | Unityのウィンドウの操作 |
| `history.job.package-import` | パッケージの取り込み | パッケージのインポート |
| `history.job.fbx-import` | FBXの取り込み | FBXのインポート |
| `history.detail.revert-removed-gameobject` | 隠していたGameObjectを1件戻した | 隠していたGameObjectを1件戻しました |
| `history.detail.revert-removed-component` | 隠していたコンポーネントを1件戻した | 隠していたコンポーネントを1件戻しました |
| `history.detail.history-revert` | {at}の直前に戻した（{count}件の変更を破棄） | {at}の直前に戻しました（{count}件の変更を破棄） |
| `history.revert_keeps_snapshot` | いまの状態はこの巻き戻しの控えとして残るので、戻したくなったら巻き戻しの行から戻せます。 | 現在の状態は控えとして残るため、巻き戻しの行から元に戻せます。 |
| `history.reverted_refetch` | Hierarchyを取り直します。 | Hierarchyを再読み込みします。 |
| `history.reverted_recapture` | プレビューも撮り直します。 | プレビューも再撮影します。 |
| `history.reverted_no_recapture` | 自動再撮影がOFFなのでプレビューは撮り直しません。 | 自動再撮影がOFFのため、プレビューは再撮影しません。 |
| `history.reverted_manage_screen` | この画面ではプレビューとHierarchyは取り直しません（Unityで編集する画面で「更新」を押すか、開き直してください）。 | この画面ではプレビューとHierarchyは更新されません（Unityで編集する画面で「更新」を押すか、開き直してください）。 |
| `history.intro_after` | なので、ある操作の直前に戻すと、そのファイルへのそれ以降の変更もまとめて失われます。 | のため、ある操作の直前に戻すと、そのファイルへのそれ以降の変更もまとめて失われます。 |
| `app.stale_build` | unibridge の新しい版があります。読み込み直すまで、アップロードの依頼はこの画面では受け持ちません。 | unibridge の新しいバージョンがあります。再読み込みするまで、この画面からはアップロードできません。 |
| `app.reload` | 読み込み直す | 再読み込み |
| `settings.git.note` | GitHub・Gitea のアクセストークンを登録すると、プロジェクトの一覧の「リポジトリから取り込む」で自分のリポジトリを選んで取り込めます。取り込んだプロジェクトの pull・push にも使います。トークンは unibridge のサーバーにだけ置き、画面には出しません。 | GitHub・Gitea のアクセストークンを登録すると、プロジェクトの一覧の「リポジトリをクローン」で自分のリポジトリを選んでクローンできます。クローンしたプロジェクトの pull・push にも使います。トークンは unibridge のサーバーにのみ保存され、画面には表示されません。 |
| `settings.git.remove` | 外す | 削除 |
| `settings.git.help_github` | GitHub の設定でトークンを作ります。Fine-grained なら「Repository access」を「All repositories」にし、「Permissions」の「Contents」を「Read and write」にしてください（「Metadata」の読み取りは自動で付きます）。Classic なら「repo」に印を付けます。期限は自由に決めてかまいません。 | GitHub の設定でトークンを作ります。Fine-grained なら「Repository access」を「All repositories」にし、「Permissions」の「Contents」を「Read and write」にしてください（「Metadata」の読み取りは自動で付きます）。Classic の場合は「repo」にチェックを入れてください。有効期限は任意です。 |
| `settings.git.link_github_classic` | Classic のトークンを作る（repo に印を付けた状態で開きます） | Classic のトークンを作る（repo にチェックを入れた状態で開きます） |
| `settings.git.help_gitea` | Gitea の「設定 → アプリケーション」でトークンを作ります。名前を付け、権限の「repository」を「読み取りと書き込み」、「user」を「読み取り」にしてください。組織のリポジトリも取り込むなら「organization」も「読み取り」にします。 | Gitea の「設定 → アプリケーション」でトークンを作ります。名前を付け、権限の「repository」を「読み取りと書き込み」、「user」を「読み取り」にしてください。組織のリポジトリもクローンする場合は「organization」も「読み取り」にしてください。 |
| `settings.git.link_gitea_wait` | 上に Gitea の URL を入れると、トークンを作る画面へのリンクが出ます。 | 上に Gitea の URL を入力すると、トークンを作成する画面へのリンクが表示されます。 |
| `project.clone.kind.other` | Unity ではない | Unity 以外 |
| `project.clone.kind_filter` | 種類で絞る | 種類で絞り込み |
| `project.clone.none_of_kind` | この種類のリポジトリはありません（中身を調べ終わっていないものは出ません） | この種類のリポジトリはありません（内容を確認中のものは表示されません） |
| `settings.git.adding` | 確かめています… | 確認しています… |
| `project.clone.already` | 取り込み済み | クローン済み |
| `project.clone.button` | リポジトリから取り込む | リポジトリをクローン |
| `project.clone.url_only` | URL を直接入れる（公開リポジトリ） | URL を直接入力（公開リポジトリ） |
| `project.clone.search` | 名前で絞る | 名前で絞り込み |
| `project.clone.submit` | 取り込む | クローン |
| `project.clone.cloning` | 取り込んでいます… | クローンしています… |
| `project.clone.loading` | リポジトリを読んでいます… | リポジトリを読み込んでいます… |
| `project.clone.done` | {name} を取り込みました | {name} をクローンしました |
| `hierarchy.fetching` | Hierarchyを取得しています（常駐中のUnityが応答すれば1秒以内。常駐が落ちている場合は起動に20秒ほどかかります）… | Hierarchyを取得しています（Unityの起動が必要な場合は20秒ほどかかります）… |
| `hierarchy.revert_reloading` | 巻き戻したのでHierarchyを取り直しています… | 巻き戻したため、Hierarchyを再読み込みしています… |
| `overrides.removed` | Prefab から消したもの（{count}件） | Prefab から削除したもの（{count}件） |
| `overrides.removed_none` | 消したものはありません | 削除したものはありません |
| `hierarchy.add.deselect` | 選択を外して一番上に追加 | 選択を解除して一番上に追加 |
| `hierarchy.delete.done_removed_override` | {name} を削除しました。ただし {path} には残っており、ここでは出さないという指定が増えただけです（同じPrefabを使っている他の場所には影響しません） | {name} を削除しました。このシーンからのみ削除され、{path} には残っています（同じPrefabを使っている他の場所には影響しません） |
| `hierarchy.component.removed_override` | {type} をこのシーンから取り外しました。**Prefabアセット（{path}）には残っています**（このシーンで出さない指定が増えただけなので、同じPrefabを使う他の場所には影響しません） | {type} をこのシーンから取り外しました。**Prefabアセット（{path}）には残っています**（同じPrefabを使う他の場所には影響しません） |
| `hierarchy.component.refused_required_by` | {type} は取り外せませんでした。{by} が依存しています（先にそちらを外してください） | {type} は取り外せませんでした。{by} が依存しています（先にそちらを取り外してください） |
| `inspector.add_component_loading` | 一覧を作成中…（Unityを1往復します） | 一覧を作成中… |
| `inspector.own_screen` | この部品は Unity 側に専用の画面（ボタンや設定）があります。使うには Unity の Inspector で開いてください | このコンポーネントは Unity 側に専用の画面（ボタンや設定）があります。使うには Unity の Inspector で開いてください |
| `hierarchy.save.saving` | 保存中…（常駐Unityが落ちている場合は起動に20秒ほどかかります） | 保存中…（Unityの起動が必要な場合は20秒ほどかかります） |
| `hierarchy.inspector_loading` | {name} を取得中…（常駐Unityが落ちている場合は起動に20秒ほどかかります） | {name} を取得中…（Unityの起動が必要な場合は20秒ほどかかります） |
| `hierarchy.revert.dropped` | 。未保存の変更{count}件は巻き戻し前のものなので破棄しました | 。巻き戻し前の未保存の変更{count}件は破棄しました |
| `hierarchy.revert.done_deselected` | {path} を巻き戻したのでHierarchyを取り直しました。選択していたGameObjectは無くなったため選択を解除しました{dropped} | {path} を巻き戻し、Hierarchyを再読み込みしました。選択していたGameObjectが無くなったため、選択を解除しました{dropped} |
| `hierarchy.revert.done` | {path} を巻き戻したのでHierarchyを取り直しました{dropped} | {path} を巻き戻し、Hierarchyを再読み込みしました{dropped} |
| `upload.dialog.remote_unknown` | 上書き先の名前・版は、自分のアバターの一覧にまだありません。下調べで確かめ、そのときもう一度確認します。 | 上書き先の名前・バージョンは、アバターの一覧にまだありません。事前チェックで調べたうえで、もう一度確認します。 |
| `upload.dialog.draft_note` | 同意すると、下調べ（数十秒〜数分）のあと、そのままアップロードします。下調べで分かった上書き先・同意文が、ここに出した内容と違えば止めて、もう一度確認します。 | 同意すると、事前チェック（数十秒〜数分）のあと、そのままアップロードします。事前チェックで分かった上書き先・同意文がここに表示した内容と異なる場合は、中断してもう一度確認します。 |
| `upload.notice.reconfirm` | 下調べの結果が、先に確認した内容と違いました。もう一度確認してください。 | 事前チェックの結果が、先に確認した内容と異なります。もう一度確認してください。 |
| `upload.dialog.order` | （{order}の順に、1つずつ上げます） | （{order}の順に1つずつアップロードします） |
| `upload.dialog.thumb_latest_preview` | 上げる直前に撮る Scene の絵 | アップロード直前に撮影する Scene の画像 |
| `upload.dialog.missing_name` | 新規作成にはアバター名が必要です。いったん取りやめて、アップロードパネルで名前を入れてからやり直してください。 | 新規作成にはアバター名が必要です。いったんキャンセルして、アップロードパネルで名前を入力してからやり直してください。 |
| `upload.dialog.missing_thumbnail` | サムネイルの「変更しない」は上書きのときだけ選べます（このアバターは新規作成です）。いったん取りやめて、アップロードパネルでサムネイルの画像を選び直してからやり直してください。そのまま進めるとUnityが3分ほど走ったあと missing_thumbnail で止まります。 | サムネイルの「変更しない」は上書きのときだけ選べます（このアバターは新規作成です）。いったんキャンセルして、アップロードパネルでサムネイルの画像を選び直してからやり直してください。そのまま進めると、3分ほど処理したあとエラー（missing_thumbnail）で止まります。 |
| `upload.dialog.cancel` | 取りやめる | キャンセル |
| `upload.err.no_target` | 対象のアバターが見つかりません。シーンにVRCAvatarDescriptorを持つGameObjectを置いて保存するか、対象を指定している場合はパネルの「シーンから探す」で選び直してください（名前で指定した候補はシーンのルート直下にあるものしか解決できません。入れ子になっているアバターは「シーンから探す」で選ぶ必要があります）。 | 対象のアバターが見つかりません。シーンにVRCAvatarDescriptorを持つGameObjectを置いて保存するか、パネルの「シーンから探す」で選び直してください（入れ子になっているアバターは「シーンから探す」で選んでください）。 |
| `upload.err.ambiguous_target` | シーンにアバターが複数あります。パネルの「対象のアバター」でどれを上げるか選んでからやり直してください（候補に出ていない・入れ子になっている場合は「シーンから探す」で拾えます）。 | シーンにアバターが複数あります。パネルの「対象のアバター」でアップロードするアバターを選んでからやり直してください（候補に無い・入れ子になっている場合は「シーンから探す」で選べます）。 |
| `login.code_invalid` | コードが違います。もう一度入れてください。 | コードが違います。もう一度入力してください。 |
| `login.checking_code` | コードを確かめています… | コードを確認しています… |
| `login.cancel` | やめる | キャンセル |
| `login.cancelled` | ログインをやめました。 | ログインをキャンセルしました。 |
| `login.done` | {name} としてログインしました。下調べをやり直します。 | {name} としてログインしました。事前チェックをやり直します。 |
| `login.retry` | 入れ直す | もう一度入力 |
| `upload.fix.none_left` | 残っている問題はありません。下調べをやり直します。 | 残っている問題はありません。事前チェックをやり直します。 |
| `upload.fix.job_failed` | 自動で直す処理が失敗しました | 自動修正に失敗しました |
| `upload.err.validation_failed` | このままではVRChat SDKがビルドしません。自動で直せる問題は上のボタンで直せます。直せない問題は、内容に沿ってアバターを直してからやり直してください。 | このままではVRChat SDKでビルドできません。自動で直せる問題は上のボタンで直せます。直せない問題は、内容に沿ってアバターを直してからやり直してください。 |
| `upload.err.not_logged_in` | このプロジェクトはVRChatにログインしていません（ログインはUnityのプロジェクトごとに保存されます）。下の欄からログインすると、下調べをやり直します。 | このプロジェクトはVRChatにログインしていません（ログインはUnityのプロジェクトごとに保存されます）。下の欄からログインすると、事前チェックをやり直します。 |
| `upload.err.overwrite_not_allowed` | 上書きの確認が取れていない状態でアップロードされました。下調べからやり直して、確認画面で上書きに同意してください。 | 上書きの確認が取れていない状態でアップロードされました。事前チェックからやり直して、確認画面で上書きに同意してください。 |
| `upload.err.blueprint_mismatch` | 確認画面で見せたアバターと、いまシーンにあるアバターが食い違っています。下調べからやり直して、どのアバターを上書きするのか確認し直してください。 | 確認画面に表示したアバターと、いまシーンにあるアバターが一致しません。事前チェックからやり直して、上書きするアバターを確認し直してください。 |
| `upload.err.not_agreed` | 著作権所有の同意が取れていません。下調べからやり直して、確認画面の同意文に同意してください。 | 著作権所有の同意が取れていません。事前チェックからやり直して、確認画面の同意文に同意してください。 |
| `upload.err.build_failed` | アバターのビルドに失敗しました。VRChat SDKのバリデーションに引っかかっている場合は理由を上に出しています（出ていない場合は下のログを確認してください）。Unityで修正してからやり直してください。Quest (Android) で失敗した場合、まずマテリアルのシェーダーを疑ってください。VRChatのQuestは VRChat/Mobile/* 系のシェーダーしか受け付けません（lilToon・Standard等は不可）。Inspectorのマテリアル差し替えでQuest対応のマテリアルに変えてからやり直せます。ポリゴン数・マテリアル枚数などのQuest固有の上限に引っかかることもあります。 | アバターのビルドに失敗しました。VRChat SDKの検査で見つかった理由は上に表示しています（表示が無い場合は下のログを確認してください）。Unityで修正してからやり直してください。Quest (Android) で失敗した場合は、まずマテリアルのシェーダーを確認してください。VRChatのQuestでは VRChat/Mobile/* 系のシェーダーしか使えません（lilToon・Standard等は不可）。Inspectorでマテリアルを差し替えてQuest対応のものに変えてからやり直せます。ポリゴン数・マテリアル数などのQuest固有の上限を超えている可能性もあります。 |
| `upload.err.upload_failed` | ビルドはできましたが、VRChatへの送信に失敗しました。サムネイルが原因のことが多いので、まずそちらを疑ってください（実測①「This file was already uploaded」＝前回とまったく同じ画像を送ろうとした。画像を変えないまま上書きするなら、サムネイルで「変更しない（上書きのみ）」を選んでください。差し替えたいならプレビューを撮り直すか別の画像にしてください。実測② 4096×4096 の画像はVRChat側が受け取らない。1200×900 程度に縮めてください）。それでも直らなければ通信状態を確認してやり直してください。新規作成で失敗した場合、採番されたアバターはUnityが削除するので空のアバターは残りません。上書きの場合は「情報→サムネイル→アバター本体」の順に送るため、失敗しても名前・説明・タグ・公開範囲だけは反映済みのことがあります（実測でそうなりました）。 | ビルドはできましたが、VRChatへの送信に失敗しました。多くはサムネイルが原因です。「This file was already uploaded」と出た場合は、前回と同じ画像を送っています。画像を変えずに上書きするならサムネイルで「変更しない（上書きのみ）」を選び、差し替えるならプレビューを撮影し直すか別の画像を指定してください。4096×4096 などの大きな画像はVRChatが受け付けないため、1200×900 程度に縮小してください。それでも失敗する場合は、通信状態を確認してやり直してください。新規作成で失敗した場合、作成途中のアバターは削除されるため空のアバターは残りません。上書きで失敗した場合は、名前・説明・タグ・公開範囲だけが反映されていることがあります。 |
| `upload.err.timeout` | Unity側の制限時間を超えました。採番済みのアバターレコードはbackendが削除します。時間をおいてやり直してください。 | Unity側の制限時間を超えました。作成途中のアバターは自動で削除されます。時間をおいてやり直してください。 |
| `upload.err.no_result` | Unityが結果を返す前に終了しました。ジョブのログに理由が出ていることがあります。採番済みのアバターレコードが残っていた場合はbackendが自動で削除します。 | Unityが結果を返す前に終了しました。ジョブのログに理由が出ていることがあります。作成途中のアバターが残っていた場合は自動で削除されます。 |
| `upload.login_help` | アップロードには VRChat へのログインが要ります。ログインは Unity のプロジェクトごとに残るので、プロジェクトごとに1回だけ聞きます。ログインすると確認を続けます。 | アップロードには VRChat へのログインが必要です。ログインは Unity のプロジェクトごとに保存されるため、プロジェクトごとに1回だけ求められます。ログインすると確認を続けます。 |
| `upload.err.title_prepare` | アップロードの下調べに失敗しました | アップロードの事前チェックに失敗しました |
| `upload.err.reprepare` | 下調べからやり直す | 事前チェックからやり直す |
| `upload.flow_lost` | unibridge のサーバーが起動し直したため、アップロードの進み具合を見失いました。VRChat 側に上がっているかもしれないので、上げ直す前に Blueprint 欄の一覧で版を確かめてください。 | unibridge のサーバーが再起動したため、アップロードの進行状況を確認できなくなりました。VRChat にアップロードされている可能性があるため、もう一度アップロードする前に Blueprint 欄の一覧でバージョンを確認してください。 |
| `upload.preparing` | 下調べ中… | 事前チェック中… |
| `upload.order_note` | の順に1つずつ上げます（Unityをプラットフォームごとに起動し直すため、所要時間もその分だけ増えます）。 | の順に1つずつアップロードします（プラットフォームごとにUnityを再起動するため、その分時間がかかります）。 |
| `upload.quest_note_after` | 系でないとバリデーションで止まります（lilToon等は不可）。またAndroid・iOS向けのビルドがこのプロジェクトで初めての場合だけ、アセットの再インポートで余計に時間がかかります（実測: 検証用アバターで約66秒。2回目以降は追加コストなし）。 | 系でないとバリデーションで止まります（lilToon等は不可）。また、このプロジェクトで初めてAndroid・iOS向けにビルドするときは、アセットの再インポートで時間がかかります（2回目以降はかかりません）。 |
| `upload.thumb_use_preview` | 上げる直前に Scene の絵を撮って使う | アップロード直前に Scene を撮影して使う |
| `upload.thumb_keep_note_strong` | 同じ画像を送り直すとVRChatが拒否する（This file was already uploaded）ので、画像を変えない上書きではこれを選んでください。 | 同じ画像を送り直すとVRChatに拒否されるため（This file was already uploaded）、画像を変えずに上書きするときはこれを選んでください。 |
| `upload.thumb_enter_path` | パスを入れてください | パスを入力してください |
| `upload.thumb_oversized` | 大きすぎます。VRChat側が受け取らずアップロードの最後で失敗します（実測: 4096×4096 で失敗）。1200×900 程度に縮めるか、プレビュー撮影の画像（1280×720）を使ってください。 | 大きすぎます。VRChatが受け付けず、アップロードの最後で失敗します。1200×900 程度に縮小するか、プレビュー撮影の画像（1280×720）を使ってください。 |
| `upload.remote_current` | 下調べで分かった「{name}」の現在の値（ver {version}）。 | 事前チェックで取得した「{name}」の現在の値（ver {version}）。 |
| `upload.remote_current_after` | 変えたい場合だけ取り込んで編集してください。 | 変更する場合だけ、入力欄にコピーして編集してください。 |
| `upload.import_name_desc` | 名前と説明を入力欄に取り込む | 名前と説明を入力欄にコピー |
| `upload.import_note` | 公開範囲は取り込みません（指定しない＝現在のまま。変えるときだけ選んでください）。 | 公開範囲はコピーしません（「指定しない」なら現在のままです。変更するときだけ選んでください）。 |
| `upload.confirm_help` | 「アップロードの確認」を押すと、対象のアバターとログイン状態を調べて確認画面を出します（読み取りだけで、VRChat側には何も作られません。30秒ほど）。実際のアップロードは確認画面で同意してから始まります。 | 「アップロード」を押すと、対象のアバターとログイン状態を調べて確認画面を出します（読み取りだけで、VRChat側には何も作られません。30秒ほど）。実際のアップロードは確認画面で同意してから始まります。 |
| `upload.steps.title_prepare` | アップロードの下調べ | アップロードの事前チェック |
| `upload.steps.mirror_note` | 写しで上げています。揃えた後に変えたものは、今回のアップロードには入らず、次のアップロードで入ります。 | コピーからアップロードしています。開始後の変更は今回のアップロードには含まれず、次回のアップロードで反映されます。 |
| `upload.step.thumbnail` | サムネイルを今の視点で撮る | 今の視点でサムネイルを撮影 |
| `upload.step.launch` | Unity を起動してシーンを開く | Unity の起動とシーンの読み込み |
| `upload.step.launch_gui` | Unity を起動してシーンを開く（1分ほどかかります） | Unity の起動とシーンの読み込み（1分ほどかかります） |
| `upload.step.login` | VRChat のログインを確かめる | VRChat のログインの確認 |
| `upload.step.target` | 送り先を確かめる（新規か上書きか） | アップロード先の確認（新規か上書きか） |
| `upload.step.validate` | アバターを検査する | アバターの検査 |
| `upload.step.build` | ビルドする | ビルド |
| `upload.step.upload` | VRChat へ送る | VRChat へ送信 |
| `upload.step.version` | 版 {version} | バージョン {version} |
| `upload.audit_title` | ビルドしたアバターの点検で {count} 件見つかりました（上がってはいます） | ビルドしたアバターの点検で {count} 件見つかりました（アップロードは完了しています） |
| `upload.result_skipped_note` | 先に上げるプラットフォームが失敗したため、ここは実行していません。原因を直してからやり直してください。 | 先にアップロードしたプラットフォームで失敗したため、ここは実行していません。原因を直してからやり直してください。 |
| `error.project_create_no_assets` | Unityは終わりましたが {path} に Assets フォルダがありません | Unity は終了しましたが {path} に Assets フォルダがありません |
| `error.project_create_no_scene` | Unityは終わりましたが {path} が作られていません | Unity は終了しましたが {path} が作られていません |
| `error.stale_view` | 画面に出ている一覧が、Unity側の現物と食い違っています（コンポーネントの並びか、メニューの中身が変わりました）。一覧を取り直してからやり直してください | 画面の一覧が、Unity側の内容と一致しません（コンポーネントの並びか、メニューの内容が変わりました）。一覧を再読み込みしてからやり直してください |
| `error.component_not_removable` | このコンポーネントは取り外せません | このコンポーネントは削除できません |
| `error.component_remove_refused` | Unityがこのコンポーネントの取り外しを断りました | Unity でこのコンポーネントを削除できませんでした |
| `error.unity_license_unbound` | このマシンで有効なUnityのライセンスが見つかりません。ライセンスのマシン紐付けが外れている可能性が高いです（macOSのプライベートWi-Fiアドレスが変わると紐付けが食い違います）。Unity Hubを一度起動してライセンスを取り直してから、やり直してください | このマシンで有効なUnityのライセンスが見つかりません。ライセンスのマシン紐付けが外れている可能性が高いです（macOSのプライベートWi-Fiアドレスが変わると紐付けが食い違います）。Unity Hubを一度起動してライセンスを再取得してから、やり直してください |
| `error.project_create_sdk_missing` | vrc-getは成功したと言いましたが、{id} が Packages/ にありません | vrc-get は成功を返しましたが、{id} が Packages/ にありません |
| `error.registry_fetch_failed` | レジストリ取得失敗 ({status}): {url} | レジストリを取得できませんでした ({status}): {url} |
| `error.vpm_folder_missing` | {path} がありません。vpm-manifest.json には {version} と書かれていますが、実体は入っていません | {path} がありません。vpm-manifest.json には {version} と書かれていますが、インストールされていません |
| `error.vpm_no_registry` | どのリポジトリにも見つからないため、最新版と比較できません（リポジトリが未登録の可能性） | どのリポジトリにも見つからないため、最新バージョンと比較できません（リポジトリが未登録の可能性があります） |
| `panel.editorWindows` | 窓の一覧 | ウィンドウの一覧 |
| `text.reload` | 読み直す | 再読み込み |
| `text.empty` | Project でスクリプトなどを右クリックして「テキストで開く」を押すと、ここで書けます | Project でスクリプトなどを右クリックして「テキストで開く」を押すと、ここで編集できます |
| `text.hint` | Ctrl+F で探す。Ctrl+S（⌘S）で保存。保存すると Unity が読み込み直します | Ctrl+F で検索、Ctrl+S（⌘S）で保存。保存すると Unity が再読み込みします |
| `text.hint_script` | Ctrl+F で探す。Ctrl+S（⌘S）で保存。保存すると Unity を起こし直してコンパイルします（エラーは Console に出ます） | Ctrl+F で検索、Ctrl+S（⌘S）で保存。保存すると Unity を再起動してコンパイルします（エラーは Console に表示されます） |
| `text.discard_confirm` | 保存していない変更を捨てますか？ | 保存していない変更を破棄しますか？ |
| `bake.cancel` | やめる | キャンセル |
| `bake.clear` | 結果を消す | 結果を消去 |
| `bake.cleared` | ベイクした結果を消しました | ベイク結果を消去しました |
| `animator.select_object` | Hierarchy で物を選ぶか、Project でコントローラー（.controller）を選ぶと、ここにステートの図が出ます。 | Hierarchy で GameObject を選ぶか、Project でコントローラー（.controller）を選ぶと、ここにステートの図が表示されます。 |
| `animator.reload` | 読み直す | 再読み込み |
| `animator.lock` | 選んだ物に合わせない | 選択に合わせない |
| `animator.layer_delete` | レイヤーを消す | レイヤーを削除 |
| `animator.add_layer` | ＋ レイヤーを足す | ＋ レイヤーを追加 |
| `animator.add_blendtree` | ブレンドツリーを足す | ブレンドツリーを追加 |
| `animator.blend_remove` | この子を外す | この子を削除 |
| `animator.behaviour_remove` | この Behaviour を外す | この Behaviour を削除 |
| `animator.behaviour_add` | Behaviour を足す | Behaviour を追加 |
| `animator.behaviour_pick` | 足す Behaviour を選ぶ | 追加する Behaviour を選択 |
| `animator.array_remove` | この要素を消す | この要素を削除 |
| `animation.preview` | プレビュー（選んだ物にこの時刻の姿を当てて Scene に出す。シーンは変わらない） | プレビュー（選択中の GameObject にこの時刻のポーズを当てて Scene に表示します。シーンは変更されません） |
| `animation.preview_needs_target` | Hierarchy で、Animator の付いた物（アバターの根）を選ぶと使えます | Hierarchy で、Animator の付いた GameObject（アバターのルート）を選ぶと使えます |
| `animation.record` | 録画（オンの間は、Inspector・ギズモで変えた値をシーンに書かず、今の時刻のキーにする） | 録画（オンの間は、Inspector・ギズモで変更した値をシーンに書き込まず、今の時刻のキーとして記録します） |
| `animation.empty` | Hierarchy でアニメーションを持つ物を選ぶか、Project で .anim を選んでください。 | Hierarchy でアニメーションを持つ GameObject を選ぶか、Project で .anim を選んでください。 |
| `animation.truncated` | 大きいクリップなので、一部だけ出しています。 | 大きいクリップのため、一部だけ表示しています。 |
| `timeline.select_object` | Playable Director を持つ物を選ぶか、Project で .playable を選んでください。 | Playable Director を持つ GameObject を選ぶか、Project で .playable を選んでください。 |
| `panel.unityWindow` | 窓 | ウィンドウ |
| `editor_windows.count` | 開いている窓 {count}件 | 開いているウィンドウ {count}件 |
| `editor_windows.refresh` | 取り直す | 再読み込み |
| `editor_windows.capture` | 撮る | 撮影 |
| `editor_windows.not_capturable` | この窓はドックに載っているため撮れません（浮いている窓だけ撮れます） | このウィンドウはドッキングされているため撮影できません（フローティングのウィンドウだけ撮影できます） |
| `editor_windows.shot_alt` | Unityの窓 | Unityのウィンドウ |
| `editor_windows.blank` | 窓は開いていますが、まだ中身が描かれていません | ウィンドウは開いていますが、まだ内容が描画されていません |
| `editor_windows.no_meta` | 絵は撮れましたが、付随する情報を読めませんでした。撮り直してください | 画像は撮影できましたが、付随する情報を読めませんでした。撮影し直してください |
| `editor_windows.target_empty` | 固定はしましたが、窓は何も見ていません | 固定しましたが、ウィンドウには何も表示されていません |
| `editor_windows.press_hint` | 絵をクリックするとその場所を押し、なぞるとドラッグします（スライダーを動かす等）。反応が無くても失敗ではありません（押せるものが無かっただけのことがあります） | 画像をクリックするとその位置を押し、なぞるとドラッグします（スライダーを動かす等）。反応が無くても失敗とは限りません（押せるものが無かった場合があります） |
| `editor_windows.input_result` | {sent}件送って{used}件受け取られました（{ms}ms） | {sent}件送信し、{used}件が受け付けられました（{ms}ms） |
| `editor_windows.input_none` | どれも受け取られませんでした。その座標に押せるものが無かった可能性があります | どれも受け付けられませんでした。その位置に押せるものが無かった可能性があります |
| `editor_windows.input_opened` | 押した結果、窓が{count}件開きました | 押した結果、ウィンドウが{count}件開きました |
| `editor_windows.view_native` | 部品で表示 | 要素で表示 |
| `select.done` | 選択をやめる | 選択を終了 |
| `hierarchy.gameobject_op.move` | {name} を動かす | {name} を移動 |
| `hierarchy.delete.confirm_note` | Prefab の中の物は、ここでは消えず「出さない」指定になります。操作履歴から戻せます。 | Prefab の中の GameObject は、ここでは削除されず「出さない」指定になります。操作履歴から戻せます。 |
| `hierarchy.clip.cut` | {count} 件を切り取りました（Ctrl+V で動かす） | {count} 件を切り取りました（Ctrl+V で移動） |
| `shortcut.name.frame` | 選んだ物に寄せる | 選択した物に視点を合わせる |
| `shortcut.name.tool-view` | 視点の道具 | ビューツール |
| `shortcut.name.tool-move` | 移動の道具 | 移動ツール |
| `shortcut.name.tool-rotate` | 回転の道具 | 回転ツール |
| `shortcut.name.tool-scale` | 拡大の道具 | スケールツール |
| `shortcut.name.panel-scene` | Scene を出す | Scene を表示 |
| `shortcut.name.panel-game` | Game を出す | Game を表示 |
| `shortcut.name.panel-inspector` | Inspector を出す | Inspector を表示 |
| `shortcut.name.panel-hierarchy` | Hierarchy を出す | Hierarchy を表示 |
| `shortcut.name.panel-project` | Project を出す | Project を表示 |
| `shortcut.name.panel-console` | Console を出す | Console を表示 |
| `shortcut.list.objects` | Hierarchy・Scene を触っているとき | Hierarchy・Scene の操作中 |
| `shortcut.list.scene` | Hierarchy・Scene を触っているとき（Scene の道具） | Hierarchy・Scene の操作中（Scene のツール） |
| `shortcut.list.note` | Project・ファイルのパネルでは、F2・Delete・Ctrl+D・Ctrl+C/X/V・Ctrl+A がそのパネルの物に効きます。文字を打っている欄では、文字の編集が優先です。Ctrl+Shift+N など一部はブラウザが先に使うことがあり、そのときは GameObject メニューから選んでください。 | Project・ファイルのパネルでは、F2・Delete・Ctrl+D・Ctrl+C/X/V・Ctrl+A がそのパネルの項目に効きます。文字の入力中は、文字の編集が優先されます。Ctrl+Shift+N など一部はブラウザが先に使うことがあります。そのときは GameObject メニューから選んでください。 |
| `shortcut.name.select-children` | 子をすべて選ぶ | 子をすべて選択 |
| `editor_windows.scroll_up` | 上へ転がす | 上へスクロール |
| `editor_windows.scroll_down` | 下へ転がす | 下へスクロール |
| `preview_tab.mode` | プレビューの出し方 | プレビューの表示方法 |
| `preview_tab.large` | 大きい絵 | 大きい画像 |
| `preview_tab.own_note` | Unity が描けない物なので、unibridge が描いています | Unity で描画できないため、unibridge で描画しています |
| `editor_windows.open_note` | 同じ型を2回開くと窓が2枚できます（Unity側に重複をまとめる仕組みがありません） | 同じ型を2回開くとウィンドウが2つ開きます（Unity側で重複はまとめられません） |
| `editor_windows.gui_writes_found` | {since} に控えた時点から、差分が{count}件増えています。ツールが書いたとは限りません（unibridgeから行った編集も混ざります）。コミットする前に中身を確かめてください | {since} に控えた時点から、差分が{count}件増えています。ツールが書いたとは限りません（unibridgeから行った編集も含まれます）。コミットする前に内容を確認してください |
| `editor_windows.gui_writes_not_git` | 比較する控えがありません（プロジェクトがgit管理外か、GUIで起動する前の状態を控えられませんでした）。書き換わっても気づく手段がない状態です | 比較する控えがありません（プロジェクトがgit管理外か、GUIで起動する前の状態を控えられませんでした）。書き換えがあっても検出できません |
| `editor_windows.mode_batch` | 通常のモードです。ツールの窓はこのまま開いて操作できます。この方法で扱えない窓に当たったときは、自動でGUIモードに切り替えます | 通常のモードです。ツールのウィンドウはこのまま開いて操作できます。この方法で扱えないウィンドウがあった場合は、自動でGUIモードに切り替えます |
| `editor_windows.mode_gui` | GUIモードです。窓を撮ったり押したりできます | GUIモードです。ウィンドウを撮影したり操作したりできます |
| `error.file_changed_on_disk` | 開いたあとで、ほかでファイルが書き換わりました（{path}）。読み直してから直してください | 開いたあとで、ほかでファイルが書き換わりました（{path}）。再読み込みしてから編集してください |
| `tasks.title` | Unity と裏の仕事 | Unity とバックグラウンドの処理 |
| `tasks.badge_title` | 裏で動いている仕事: {count} 件 | バックグラウンドの処理: {count} 件 |
| `tasks.unity.mode_gui` | GUI（窓あり） | GUI（ウィンドウあり） |
| `tasks.unity_waiting` | 待っている仕事 {count} 件 | 順番待ちの処理 {count} 件 |
| `tasks.running` | 動いているもの | 実行中 |
| `tasks.none` | 裏で動いている仕事はありません。 | バックグラウンドの処理はありません。 |
| `tasks.importing` | {count} 件を取り込み中 | {count} 件をインポート中 |
| `tasks.cancel` | 取り消す | キャンセル |
| `tasks.stop` | 止める | 停止 |
| `tasks.upload_snapshot` | {time} の内容で上げています | {time} の内容でアップロードしています |
| `tasks.assistant_tools` | 道具 {count} 回 | ツール {count} 回 |
| `tasks.job.fbx-import` | FBX の取り込み | FBX のインポート |
| `tasks.job.package-import` | パッケージの取り込み | パッケージのインポート |
| `tasks.job.asset-refresh` | アセットの読み直し | アセットの再読み込み |
| `tasks.job.editor-window-input` | Unity の窓の操作 | Unity のウィンドウの操作 |
| `tasks.job.upload-bench` | 試しのビルド（上げない） | テストビルド（アップロードなし） |
| `error.lifecycle_forbidden` | この口は、この PC から直接呼んだときだけ使えます。 | この操作は、この PC から直接呼んだときだけ使えます。 |
| `editor_windows.type_placeholder` | 打つ文字（最後にクリックした所へ送ります） | 入力する文字（最後にクリックした位置へ送ります） |
| `editor_windows.type_send` | 打つ | 送信 |
| `editor_windows.modal_open` | ツールが確認を求めて止まっています。下に出した窓で答えてください（答えるまでほかの操作は待たされます） | ツールが確認を求めて止まっています。下に表示したウィンドウで応答してください（応答するまでほかの操作は待機します） |
| `editor_windows.modal_stuck` | ツールが確認を求めて止まっていますが、そのダイアログはドックに載っていて撮れません。閉じると操作は取り消されます | ツールが確認を求めて止まっていますが、そのダイアログはドッキングされているため撮影できません。閉じると操作は取り消されます |
| `editor_windows.prefloat_hint` | {type} を先に浮かせて用意しておくと、次からはツールがその窓を使うので撮って答えられます | {type} を先にフローティングで開いておくと、次からはツールがそのウィンドウを使うため、撮影して応答できます |
| `editor_windows.prefloat` | 浮かせて3枚用意する | フローティングで3つ開く |
| `menus.result_return_value_note` | Unityは成功を返していますが、それは「メニューを叩けた」という意味しかありません | Unity は成功を返していますが、メニューを呼び出せたという意味だけです |
| `menus.fail.menu_not_executed` | 実行されませんでした（Unityがメニューを叩けませんでした） | 実行されませんでした（Unityがメニューを呼び出せませんでした） |
| `menus.focus_failed.no-renderers` | 寄せられませんでした（このオブジェクトには描かれるものがありません） | 寄せられませんでした（このオブジェクトには描画されるものがありません） |
| `menus.no_records_in_mode` | {mode} モードでの実行記録はまだありません（別のモードの記録が{other}件ありますが、モードが違うと起きることも違うので当てになりません）。警告のバッジが出ていないのは「安全だから」ではなく「記録が無いから」です | {mode} モードでの実行記録はまだありません（ほかのモードの記録が{other}件ありますが、モードによって結果が変わるため参考になりません）。警告のバッジが無いのは安全だからではなく、記録が無いためです |
| `menus.mode_stale` | この一覧は {listed} モードで作られていますが、今は {current} モードです。押せるかどうかの判定も、押した時に起きることも変わります。取り直してください | この一覧は {listed} モードで作られていますが、今は {current} モードです。押せるかどうかの判定も、押した時の動作も変わります。一覧を作り直してください |
| `error.editor_window_not_gui` | Unityの窓を扱うには、常駐UnityがGUIモードで動いている必要があります（今は {mode} です） | Unityのウィンドウを扱うには、UnityがGUIモードで動いている必要があります（今は {mode} です） |
| `error.editor_window_unity_busy` | Unityが別の処理で塞がっています。終わるまで窓は扱えません | Unityが別の処理を実行中です。終わるまでウィンドウは操作できません |
| `error.editor_windows_not_listed` | 窓の一覧がまだ作られていません | ウィンドウの一覧がまだ作られていません |
| `error.editor_window_type_required` | 開く窓の型を指定してください | 開くウィンドウの型を指定してください |
| `error.editor_window_no_result` | Unityは成功と言いましたが、窓が返ってきませんでした | Unity は成功を返しましたが、ウィンドウの情報が返ってきませんでした |
| `error.editor_window_stale_generation` | その絵を撮ったあとに常駐が入れ替わっています。撮り直してから押してください | 撮影したあとに Unity が再起動しています。撮影し直してから押してください |
| `error.animation_failed` | アニメーションの中身を読めませんでした: {detail} | アニメーションの内容を読めませんでした: {detail} |
| `error.editor_window_failed` | 窓の操作に失敗しました: {detail} | ウィンドウの操作に失敗しました: {detail} |
| `adapters.reload` | 読み直す | 再読み込み |
| `adapters.empty` | レシピがまだありません。{dir} にJSONを置くと、ここに出ます | レシピがまだありません。{dir} にJSONを置くと、ここに表示されます |
| `adapters.dir` | 置き場: {dir} | 場所: {dir} |
| `adapters.dir_unreadable` | レシピの置き場を読めませんでした（{dir}）。「まだ1つも置いていない」のではなく、読みに行けていません: {detail} | レシピのフォルダを読み込めませんでした（{dir}）。フォルダにアクセスできません: {detail} |
| `adapters.mode` | 今の動き方: {mode}（下の警告はこのモードでの記録です） | 現在のモード: {mode}（下の警告はこのモードでの記録です） |
| `adapters.running` | レシピを走らせています… | レシピを実行しています… |
| `adapters.blocked_unsaved` | 保存していない編集があります。レシピはコンポーネントを足すので、先に保存してください | 保存していない変更があります。レシピを実行する前に保存してください |
| `adapters.why_unresolved` | レシピが指しているものが、このプロジェクトに見つかりません（別のプロジェクト向けのレシピか、パッケージが入っていない可能性があります）: | レシピが指しているものが、このプロジェクトに見つかりません（別のプロジェクト向けのレシピか、パッケージがインストールされていない可能性があります）: |
| `adapters.why_version` | このunibridgeが読める版ではありません（レシピの schemaVersion は {found}）。レシピを書き直すか、unibridgeを更新してください | このバージョンのunibridgeでは読み込めないレシピです（レシピの schemaVersion は {found}）。レシピを書き直すか、unibridgeを更新してください |
| `adapters.why_parse_at` | {file} の {line}行{column}列でJSONとして読めなくなっています | {file} の {line}行{column}列にJSONの書き方の誤りがあります |
| `adapters.why_unreadable` | {file} を読めませんでした（JSONの中身の問題ではなく、ファイルにアクセスできていません）: {detail} | {file} を読み込めませんでした（ファイルにアクセスできません）: {detail} |
| `adapters.why_parse_between` | {file} の {line}〜{lineEnd} 行目のあたりでJSONとして読めなくなりました: {detail} | {file} の {line}〜{lineEnd} 行目のあたりにJSONの書き方の誤りがあります: {detail} |
| `adapters.why_parse_near` | {file} の {line} 行目のあたりでJSONとして読めなくなりました: {detail} | {file} の {line} 行目のあたりにJSONの書き方の誤りがあります: {detail} |
| `adapters.why_unresolved_also_unverified` | このレシピには、まだ確かめていない参照も {count} 件あります（一覧を作っていないだけで、無いと分かったわけではありません） | このレシピには、まだ確かめていない参照も {count} 件あります（見つからないと確定したわけではありません） |
| `adapters.unverified_hint` | コンポーネントやメニューの一覧をまだ作っていないので、このレシピが指しているものが在るかどうかを確かめていません（無いという意味ではありません） | コンポーネントやメニューの一覧をまだ作っていないので、このレシピが参照しているものがあるかどうかは未確認です（見つからないという意味ではありません） |
| `adapters.warn_creates_assets` | Assetsにものを作ったことがあります | Assetsにファイルを作成したことがあります |
| `adapters.result_partial` | {total} ステップのうち {done} 件まで適用し、ステップ{step}で止まりました | {total} ステップのうち {done} ステップを適用し、ステップ{step}で停止しました |
| `adapters.result_also_added` | 頼んでいませんが、依存関係で一緒に付いたものがあります: {names} | 依存関係により一緒に追加されたもの: {names} |
| `adapters.result_assets_not_revertable` | Assetsにできたものは履歴の対象外です。戻したい場合は自分で消してください | Assetsに作成されたものは履歴の対象外です。元に戻す場合は手動で削除してください |
| `error.tool_adapter_stale_index` | レシピの実行中にコンポーネントの位置がずれたため、別のコンポーネントに書き込む前に断りました: {detail} | レシピの実行中にコンポーネントの位置がずれたため、別のコンポーネントに書き込まないよう中止しました: {detail} |
| `error.tool_adapter_index_untrusted` | ステップ {step} は実行できません。このレシピの手前でメニュー項目を実行しているため、それより前に覚えたコンポーネントの位置が信用できなくなっています（メニューが何をするかは事前に分からず、コンポーネントが1つ消えるだけで並びがずれます）。レシピを分けるか、メニュー実行より前にプロパティを設定してください | ステップ {step} は実行できません。前のステップでメニュー項目を実行したため、コンポーネントの位置が変わっている可能性があります。レシピを分けるか、メニュー項目の実行より前にプロパティを設定してください |
| `error.tool_adapter_play_mode` | ステップ {step} で止めました。UnityがPlay Modeに入ったので、これ以降の編集は保存されません | ステップ {step} で停止しました。UnityがPlay Modeに入ったため、これ以降の編集は保存されません |
| `error.tool_adapter_issue_op` | 知らないステップの種類です。{options} のどれかにしてください | 不明なステップの種類です。{options} のどれかにしてください |
| `error.tool_adapter_issue_too_big` | 多くても {maximum} までです | {maximum} 以下にしてください |
| `error.tool_adapter_issue_unknown_key` | 知らない項目が書かれています: {keys}（打ち間違いか、この版では効かない指定です） | 不明な項目があります: {keys}（入力ミスか、このバージョンでは使えない項目です） |
| `error.tool_adapter_issue_writes` | このレシピの申告は「{declared}」ですが、ステップの中身は最低でも「{needed}」です | このレシピの申告は「{declared}」ですが、ステップの内容には最低でも「{needed}」が必要です |
| `library.filter.downloaded` | 落とした | ダウンロード済み |
| `library.filter.not_downloaded` | 落としていない | 未ダウンロード |
| `library.filter.installed` | 取り込んだ | インポート済み |
| `library.count` | {shown} / {total} 品 | {shown} / {total} 件 |
| `library.empty` | 買った物はまだありません。 | 購入した商品はまだありません。 |
| `library.gift` | 贈り物 | ギフト |
| `library.files_downloaded` | 落とした {n}/{total} | ダウンロード済み {n}/{total} |
| `library.installed_in` | 取り込み: {projects} | インポート先: {projects} |
| `library.not_downloaded` | 落としていない | 未ダウンロード |
| `library.downloaded` | 落とした | ダウンロード済み |
| `library.downloaded_dir` | 展開したフォルダがある（zip は無い） | 展開済みのフォルダあり（zip なし） |
| `library.downloaded_guess` | 落とした（同じ名前のファイル） | ダウンロード済み（同じ名前のファイル） |
| `library.installed_at` | {project} に取り込み（{at}） | {project} にインポート（{at}） |
| `library.installed_guess` | {project} に入っているらしい（{at}） | {project} にインポート済みの可能性あり（{at}） |
| `library.import` | 取り込む | インポート |
| `library.import_into` | {project} に取り込む | {project} にインポート |
| `library.import_no_project` | 取り込むプロジェクトを開いてください | インポート先のプロジェクトを開いてください |
| `library.add_tag` | タグを足す | タグを追加 |
| `library.remove_tag` | タグ「{tag}」を外す | タグ「{tag}」を削除 |
| `library.scan.view_items` | 品ごと | 商品ごと |
| `library.scan.view` | 見え方 | 表示 |
| `library.scan.rescan` | 調べ直す | 再スキャン |
| `library.scan.scanning` | 調べています… | スキャンしています… |
| `library.scan.never` | まだ調べていません。「調べ直す」で、入っている物を品ごとにまとめます（ファイルは動かしません）。 | まだスキャンしていません。「再スキャン」で、プロジェクト内のファイルを商品ごとにまとめます（ファイルは移動しません）。 |
| `library.scan.at` | {at} に調べた（{packages} 個の包みと GUID で突き合わせた推定） | {at} にスキャン（{packages} 個のパッケージと GUID で照合した推定） |
| `library.scan.none` | ライブラリの品に当たる物は見つかりませんでした。 | ライブラリの商品に該当するものは見つかりませんでした。 |
| `library.scan.moved` | 動かした {n} | 移動済み {n} |
| `library.scan.moved_one` | 動かした | 移動済み |
| `library.scan.missing` | 欠け {n} | 不足 {n} |
| `library.scan.package` | 一番近い包み: {name} | 最も近いパッケージ: {name} |
| `library.scan.missing_title` | 包みにあってプロジェクトに無い物 | パッケージにあってプロジェクトに無いファイル |
| `library.scan.loose` | ライブラリの品と結べない落としたファイル | ライブラリの商品に結び付かないダウンロード済みファイル |
| `library.scan.more` | ほか {n} 件（上の 500 件だけ出しています） | ほか {n} 件（先頭の 500 件のみ表示） |
| `library.scan_in` | 中に入っている（推定）: {projects} | 含まれているプロジェクト（推定）: {projects} |
| `library.pending` | BOOTH の情報が未取得の品: {n} 件 | BOOTH の情報が未取得の商品: {n} 件 |
| `library.pending_next` | 次の 20 件を取る | 次の 20 件を取得 |
| `library.legacy` | 過去の一覧の控えに、BOOTH の情報をまだ取っていない品が {n} 件あります。 | 以前の一覧に、BOOTH の情報を取得していない商品が {n} 件あります。 |
| `library.legacy_button` | 待ちに足す | 取得待ちに追加 |
| `library.legacy_done` | {n} 件を待ちに足しました。「次の 20 件を取る」で少しずつ取れます | {n} 件を取得待ちに追加しました。「次の 20 件を取得」で順に取得できます |
| `library.add` | 品を足す（BOOTH の URL・品番号） | 商品を追加（BOOTH の URL・商品番号） |
| `library.add_placeholder` | BOOTH の品の URL か番号を、1 行に 1 つ（1 回に 20 件まで） | BOOTH の商品の URL か番号を、1 行に 1 つ（1 回に 20 件まで） |
| `library.add_button` | 足して情報を取る | 追加して情報を取得 |
| `library.add_hint` | 足した品の名前・カテゴリ・タグを、BOOTH の公開の商品情報から少しずつ取ります（ログインは使いません。自動では取りません）。 | 追加した商品の名前・カテゴリ・タグを、BOOTH の公開の商品情報から少しずつ取得します（ログインは使いません。自動では取得しません）。 |
| `library.add_result` | {n} 件を足しました | {n} 件を追加しました |
| `library.add_invalid` | BOOTH の品として読めなかった: {list} | BOOTH の商品として読み取れませんでした: {list} |
| `library.add_failed` | 足せませんでした: {reason} | 追加できませんでした: {reason} |
| `library.meta_fetching` | BOOTH の情報を取っています… | BOOTH の情報を取得しています… |
| `library.booth_gone` | BOOTH に見つかりません（前に取れた情報を出しています） | BOOTH に見つかりません（以前に取得した情報を表示しています） |
| `library.booth_pending` | BOOTH の情報はまだ取れていません | BOOTH の情報はまだ取得していません |
| `library.refetch` | BOOTH の情報を取り直す | BOOTH の情報を再取得 |
| `library.remove_added` | 一覧から外す | 一覧から削除 |
| `library.added` | 足した品 | 追加した商品 |
| `tasks.boothMeta` | BOOTH の品の情報 | BOOTH の商品情報 |
| `library.blm.synced` | BLM: {n} 品を同期（{at}） | BLM: {n} 件を同期（{at}） |
| `library.blm.error` | BLM のデータを読めませんでした（同期だけ止めています）: {reason} | BLM のデータを読み込めませんでした（同期を停止しています）: {reason} |
| `library.blm.allow` | この版（{version}）を読む | このバージョン（{version}）を読み込む |
| `library.blm.integrate_hint` | この品を BLM の管理下に入れ、落としたファイルを BLM の保存先へ移します（以後のダウンロードは BLM に任せます） | この商品を BLM の管理に移し、ダウンロード済みのファイルを BLM の保存先へ移動します（以後のダウンロードは BLM で行います） |
| `library.blm.integrate_confirm` | この品を BLM へ引き渡します。落としたファイル {n} 件を BLM の保存先へ移し、BLM のデータに品を 1 件書き足します（書く前に BLM のデータを丸ごと控えます）。よろしいですか？ | この商品を BLM へ引き渡します。ダウンロード済みのファイル {n} 件を BLM の保存先へ移動し、BLM のデータに商品を 1 件追加します（書き込む前に BLM のデータをバックアップします）。よろしいですか？ |
| `library.blm.integrate_confirm_running` | この品を BLM へ引き渡します。BLM を一度止めてから、落としたファイル {n} 件を BLM の保存先へ移し、BLM のデータに品を 1 件書き足します（書く前に BLM のデータを丸ごと控えます。BLM は自動では開き直しません）。よろしいですか？ | この商品を BLM へ引き渡します。BLM を一度終了してから、ダウンロード済みのファイル {n} 件を BLM の保存先へ移動し、BLM のデータに商品を 1 件追加します（書き込む前に BLM のデータをバックアップします。BLM は自動では再起動しません）。よろしいですか？ |
| `library.blm.integrate_done` | BLM へ引き渡しました（ファイル {n} 件）。BLM を開くと出ます | BLM へ引き渡しました（ファイル {n} 件）。BLM を開くと表示されます |
| `library.blm.renamed` | BLM で付け直した名前 | BLM で変更した名前 |
| `library.blm.tags_overridden` | BLM で付け直したタグ | BLM で変更したタグ |

## Windows アプリ・インストーラー・frontend の直書き（81 件）

| ファイル | 前 | 後 |
|---|---|---|
| `app/App.xaml.cs` | いま仕事の途中です。{verb}すると中断されます。 | 処理中の作業があります。{verb}すると中断されます。 |
| `app/App.xaml.cs` | L.T("やめる", "Cancel") | L.T("キャンセル", "Cancel") |
| `app/Pages3.cs` | このパソコンの口を、Tailscale のネットワーク（tailnet）の中だけに出す設定です。スマホなどから https で開くときに使います。 | このパソコンのポートを Tailscale のネットワーク（tailnet）の中だけに公開します。スマホなどから https で開くときに使います。 |
| `app/Pages3.cs` | いま出しているもの | 公開中 |
| `app/Pages3.cs` | tailnet 側の口 | tailnet 側のポート |
| `app/Pages3.cs` | 出す先（口の番号・URL・フォルダ） | 公開する対象（ポート番号・URL・フォルダ） |
| `app/Pages3.cs` | ）を 443 で出す" | ）を 443 で公開" |
| `app/Pages3.cs` | 同じ口・パスにすでにあるときは置き換わります。インターネットへは出ません（Funnel は使いません）。 | 同じポート・パスに既にある設定は置き換えられます。インターネットには公開されません（Funnel は使いません）。 |
| `app/Pages3.cs` | Tailscale が見つかりません。「セットアップ」で入れられます。 | Tailscale が見つかりません。「セットアップ」からインストールできます。 |
| `app/Pages3.cs` | 状態を読めませんでした:  | 状態を取得できませんでした:  |
| `app/Pages3.cs` | 何も出していません。 | 公開しているものはありません。 |
| `app/Pages3.cs` | L.T("文字 ", "text ") | L.T("テキスト ", "text ") |
| `app/Pages3.cs` | $"失敗（終了コード {code}）" | $"失敗しました（終了コード {code}）" |
| `app/Pages3.cs` | 出す先を入れてください。 | 公開する対象を入力してください。 |
| `app/Pages3.cs` | 出す先に引用符は使えません。 | 公開する対象に引用符は使えません。 |
| `app/Pages3.cs` | L.T("やめる", "Cancel") | L.T("キャンセル", "Cancel") |
| `app/Pages.cs` | サーバーを起こし直すと反映されます | サーバーを再起動すると反映されます |
| `app/Pages.cs` | に届きません。 | に接続できません。 |
| `app/Pages.cs` | プロジェクトの置き場 | プロジェクトの保存先 |
| `app/Pages.cs` | 使っているのは先に立っていたサーバー（このアプリが起こしたものではない）なので、アプリの設定は効きません（そのサーバーの .env で変えます）。 | 使用中のサーバーはこのアプリが起動したものではないため、アプリの設定は反映されません。そのサーバーの .env で変更してください。 |
| `app/Pages.cs` | アバター・ワールドを開く本体（バージョンは Unity Hub で入れる） | アバター・ワールドを開く本体（バージョンは Unity Hub でインストール） |
| `app/Pages.cs` | スマホなど別の端末から開く（なくても動く） | スマホなど別の端末から開く（無くても使えます） |
| `app/Pages.cs` | unibridge が使う道具が入っているかを調べます。無いものは winget で入れられます。 | unibridge が使うツールがインストールされているかを確認します。無いものは winget でインストールできます。 |
| `app/Pages.cs` | もう一度調べる | 再確認 |
| `app/Pages.cs` | Unity Hub で入れる | Unity Hub でインストール |
| `app/Pages.cs` | winget が見つかりません。入手ページから入れてください。 | winget が見つかりません。入手ページからインストールしてください。 |
| `app/Pages.cs` | L.T("入りました。" | L.T("インストールしました。" |
| `app/Pages.cs` | うまくいきませんでした（終了コード {code}）。入手ページから入れてください。 | インストールできませんでした（終了コード {code}）。入手ページからインストールしてください。 |
| `app/Supervisor.cs` | 先に立っていたものを使用:  | 起動済みのものを使用:  |
| `app/Supervisor.cs` | 使っていたものが無くなりました。確かめ直します | 使用中のものが停止しました。再確認しています |
| `app/Supervisor.cs` | $"口 {c.Port} を別のプロセスが使っています（中身が違うので使えません）" | $"ポート {c.Port} は別のプロセスが使用中のため使えません" |
| `app/Supervisor.cs` | ）に届きません" | ）に接続できません" |
| `app/Supervisor.cs` | 外から止められました（「再起動」で起こせます） | 外部から停止されました（「再起動」で起動できます） |
| `app/Supervisor.cs` | 落ちました（exit {code}）。{delay} 秒後に起こし直します | 異常終了しました（exit {code}）。{delay} 秒後に再起動します |
| `app/Supervisor.cs` | サーバーに聞けませんでした:  | サーバーに問い合わせできませんでした:  |
| `app/Pages2.cs` | プロジェクトの置き場 | プロジェクトの保存先 |
| `app/Pages2.cs` | リポジトリからプロジェクトを足す | リポジトリからプロジェクトを追加 |
| `app/Pages2.cs` | 置き場にあるプロジェクト | 保存先にあるプロジェクト |
| `app/Pages2.cs` | サーバーに届かないので、実際の置き場は分かりません。 | サーバーに接続できないため、実際の保存先を確認できません。 |
| `app/Pages2.cs` | そのサーバーは先に立っていたもの（このアプリが起こしたものではない）なので、ここでの変更は効きません。 | そのサーバーはこのアプリが起動したものではないため、ここでの変更は反映されません。 |
| `app/Pages2.cs` | 再起動すると、ここの設定に合わせて読み直します。 | 再起動すると、この設定が反映されます。 |
| `app/Pages2.cs` | 置き場のフォルダがまだありません。 | 保存先のフォルダがまだありません。 |
| `app/Pages2.cs` | $"失敗（終了コード {code}）" | $"失敗しました（終了コード {code}）" |
| `app/Pages2.cs` | $"失敗（終了コード {code}）。Git が入っているか確かめてください（セットアップ）。" | $"失敗しました（終了コード {code}）。Git がインストールされているか「セットアップ」で確認してください。" |
| `app/Pages2.cs` | vrc-get が見つかりません（セットアップで入れられます）。 | vrc-get が見つかりません。「セットアップ」からインストールできます。 |
| `app/Pages2.cs` | 画面の中のブラウザ（BOOTH など）で落としたファイルです。 | 画面の中のブラウザ（BOOTH など）でダウンロードしたファイルです。 |
| `app/Pages2.cs` | ごみ箱には入りません。元に戻せません。 | ごみ箱には移動されず、元に戻せません。 |
| `app/Pages2.cs` | L.T("やめる", "Cancel") | L.T("キャンセル", "Cancel") |
| `app/Pages2.cs` | 自動（立っていればそれを使い、無ければ同梱のを起こす） | 自動（起動済みのものを使い、無ければ同梱のものを起動） |
| `app/Pages2.cs` | 決めた Redis だけを使う（同梱のは起こさない） | 指定した Redis だけを使う（同梱のものは起動しない） |
| `app/Pages2.cs` | ホスト（決めた Redis のとき） | ホスト（指定した Redis を使うとき） |
| `app/Pages2.cs` | 表示の言葉 | 表示言語 |
| `app/Pages2.cs` | ログオンしたとき自動で起こす | サインイン時に自動で起動 |
| `app/Pages2.cs` | L.T("口（ポート）" | L.T("ポート" |
| `app/Pages2.cs` | このパソコンの中だけで使います。変えたときは再起動が要ります。 | このパソコンの中だけで使います。変更後は再起動が必要です。 |
| `app/Pages2.cs` | Redis の口は上の「口」の Redis。事前に立てた Redis（Docker・WSL・別のマシン）があれば自動で使います。 | Redis のポートは上の「ポート」で設定します。起動済みの Redis（Docker・WSL・別のマシン）があれば自動で使います。 |
| `installer/unibridge.iss` | ja.Busy=unibridge は仕事中です（取り込み・アップロード・Claude の返答など）。%n%n「はい」で仕事を止めて続けます。「いいえ」でインストールをやめます（仕事が終わってからもう一度実行してください）。 | ja.Busy=unibridge は処理中です（インポート・アップロード・Claude の返答など）。%n%n「はい」で処理を中止してインストールを続けます。「いいえ」でインストールを中止します（処理が終わってからもう一度実行してください）。 |
| `installer/unibridge.iss` | ja.BusyAbort=unibridge が仕事中のため、インストールをやめました。 | ja.BusyAbort=unibridge が処理中のため、インストールを中止しました。 |
| `installer/unibridge.iss` | ja.StopFailed=動いている unibridge を止められませんでした。 | ja.StopFailed=実行中の unibridge を終了できませんでした。 |
| `packages/frontend/app/components/CodeEditor.tsx` | Find: "探す" | Find: "検索" |
| `packages/frontend/app/components/CodeEditor.tsx` | Replace: "置き換え" | Replace: "置換" |
| `packages/frontend/app/components/CodeEditor.tsx` | "match case": "大文字小文字" | "match case": "大文字と小文字を区別" |
| `packages/frontend/app/components/CodeEditor.tsx` | "by word": "単語で" | "by word": "単語単位" |
| `packages/frontend/app/components/CodeEditor.tsx` | replace: "置き換え" | replace: "置換" |
| `packages/frontend/app/components/CodeEditor.tsx` | "replace all": "すべて置き換え" | "replace all": "すべて置換" |
| `packages/frontend/app/components/CodeEditor.tsx` | "Go to line": "行へ移る" | "Go to line": "行へ移動" |
| `packages/frontend/app/components/CodeEditor.tsx` | go: "移る" | go: "移動" |
| `packages/frontend/app/components/CodeEditor.tsx` | "Folded lines": "たたんだ行" | "Folded lines": "折りたたんだ行" |
| `packages/frontend/app/components/CodeEditor.tsx` | "Unfolded lines": "広げた行" | "Unfolded lines": "展開した行" |
| `packages/frontend/app/components/CodeEditor.tsx` | "Fold line": "行をたたむ" | "Fold line": "行を折りたたむ" |
| `packages/frontend/app/components/CodeEditor.tsx` | "Unfold line": "行を広げる" | "Unfold line": "行を展開" |
| `packages/frontend/app/components/A2uiCard.tsx` | "createSurface は 1 件だけ" | "createSurface は 1 件だけにしてください" |
| `packages/frontend/app/components/A2uiCard.tsx` | 'version "1.0" の createSurface が必要' | 'version "1.0" の createSurface が必要です' |
| `packages/frontend/app/components/A2uiCard.tsx` | "components が空" | "components が空です" |
| `packages/frontend/app/components/A2uiCard.tsx` | `部品が多すぎる（${MAX_COMPONENTS} まで）` | `コンポーネントが多すぎます（${MAX_COMPONENTS} まで）` |
| `packages/frontend/app/components/A2uiCard.tsx` | `許可していない部品: ${name}` | `許可されていないコンポーネント: ${name}` |
| `packages/frontend/app/components/A2uiCard.tsx` | "Button の action は event だけ使える" | "Button の action には event だけを使えます" |
| `packages/frontend/app/components/A2uiCard.tsx` | `許可していない action 名: ${ev.name}` | `許可されていない action 名: ${ev.name}` |
| `packages/frontend/app/components/A2uiCard.tsx` | `許可していない関数: ${bad}` | `許可されていない関数: ${bad}` |
| `packages/frontend/app/components/A2uiCard.tsx` | A2UI の描画をやめました（{message}） | A2UI を表示できませんでした（{message}） |
| `packages/frontend/app/a2ui-trial/page.tsx` | 許可しない部品: | 許可しないコンポーネント: |

## backend・Unity 側から画面に出る文（41 件）

| ファイル | 前 | 後 |
|---|---|---|
| `packages/backend/src/jobs/worker.ts` | "unibridge のサーバーが起動し直したため、この作業は途中で止まりました（Unity も止まりました）。" +             "途中まで反映されている場合があります。結果を確かめてから、必要ならもう一度やり直してください" | "unibridge のサーバーが再起動したため、この操作は中断されました（Unity も終了しました）。" +             "途中まで反映されている場合があります。結果を確認してから、必要に応じてやり直してください" |
| `packages/backend/src/vpm/catalog.ts` | このパッケージにはプレリリース版しかないため、この画面からは入れられません | このパッケージにはプレリリースのバージョンしかないため、ここからはインストールできません |
| `packages/backend/src/routes/vpm.ts` | `${id} は ${packageId} の依存として一緒に入りました` | `${id} も ${packageId} の依存パッケージとしてインストールされました` |
| `packages/backend/src/vpm/vrcget.ts` | `${id} は ${packageId} の依存として一緒に更新されました` | `${id} も ${packageId} の依存パッケージとして更新されました` |
| `unity-editor/UnibridgeGizmos.cs` | "対象の物が見つかりません" | "対象のオブジェクトが見つかりません" |
| `unity-editor/UnibridgeGizmos.cs` | "Play 中はシーンを開け閉めできません" | "Play 中はシーンを開いたり閉じたりできません" |
| `unity-editor/UnibridgeGizmos.cs` | $"知らない操作です: {op}" | $"不明な操作です: {op}" |
| `unity-editor/UnibridgeGizmos.cs` | "ほかのベイクが動いています" | "ほかのベイクを実行中です" |
| `unity-editor/UnibridgeGizmos.cs` | （Occluder Static の物がありますか） | （Occluder Static のオブジェクトがあるか確認してください） |
| `unity-editor/UnibridgeAnimatorEdit.cs` | （読み直してください） | （再読み込みしてください） |
| `unity-editor/UnibridgeAnimatorEdit.cs` | $"欄が見つかりません: {o.path}" | $"プロパティが見つかりません: {o.path}" |
| `unity-editor/UnibridgeAnimatorEdit.cs` | $"知らない操作です: {o.op}" | $"不明な操作です: {o.op}" |
| `unity-editor/UnibridgeAnimationEdit.cs` | $"知らない操作です: {o.op}" | $"不明な操作です: {o.op}" |
| `unity-editor/UnibridgeAnimationScrub.cs` | "当てる先の物が見つかりません" | "適用先のオブジェクトが見つかりません" |
| `unity-editor/UnibridgeAnimationScrub.cs` | "録画の根の物が見つかりません" | "録画のルートのオブジェクトが見つかりません" |
| `unity-editor/UnibridgeAnimationScrub.cs` | $"{go.name} はクリップを当てている {root.name} の外にあるので、録画できません" | $"{go.name} はクリップを適用している {root.name} の外にあるため、録画できません" |
| `unity-editor/UnibridgeWindows.cs` | "Inspector の窓が見つかりません" | "Inspector ウィンドウが見つかりません" |
| `unity-editor/UnibridgeWindows.cs` | "この Unity にはプレビューを窓にする仕組み（PreviewWindow）がありません" | "この Unity のバージョンではプレビューをウィンドウにできません（PreviewWindow がありません）" |
| `unity-editor/UnibridgeWindows.cs` | $"その窓はもう開いていません: id={id}"                                     + "（一覧を取り直してください）" | $"そのウィンドウはもう開いていません: id={id}"                                     + "（一覧を再読み込みしてください）" |
| `unity-editor/UnibridgeWindows.cs` | $"この窓は撮影できません（親={kind}）。"                                     + "撮影できるのは浮いている窓（HostView）だけです" | $"このウィンドウは撮影できません（親={kind}）。"                                     + "撮影できるのはフローティングウィンドウ（HostView）だけです" |
| `unity-editor/UnibridgeWindows.cs` | $"窓が見つかりません: id={id}" | $"ウィンドウが見つかりません: id={id}" |
| `unity-editor/UnibridgeWindows.cs` | $"その窓はもう開いていません: id={id}（一覧を取り直してください）" | $"そのウィンドウはもう開いていません: id={id}（一覧を再読み込みしてください）" |
| `unity-editor/UnibridgeWindows.cs` | $"この窓には対象を差せません（親={kind}）。"                                     + "差せるのは浮いている窓（HostView）だけです" | $"このウィンドウには対象を指定できません（親={kind}）。"                                     + "指定できるのはフローティングウィンドウ（HostView）だけです" |
| `unity-editor/UnibridgeWindows.cs` | $"この窓は対象を固定できません（ | $"このウィンドウは対象を固定できません（ |
| `unity-editor/UnibridgeWindows.cs` | $"この窓には入力できません（親={kind}）。"                                     + "入力できるのは浮いている窓（HostView）だけです" | $"このウィンドウには入力できません（親={kind}）。"                                     + "入力できるのはフローティングウィンドウ（HostView）だけです" |
| `unity-editor/UnibridgeWindows.cs` | "SetColor は色を選ぶ窓（ColorPicker）にだけ送れます" | "SetColor はカラーピッカー（ColorPicker）のウィンドウにだけ送れます" |
| `unity-editor/UnibridgeVirtualWindows.cs` | "押そうとした部品が今の窓に見当たりません。撮り直してください" | "操作しようとした要素がウィンドウに見つかりません。表示を更新してからやり直してください" |
| `unity-editor/UnibridgeTools.cs` | $"（{index} を書いたが {prop.enumValueIndex} が読み戻された）。" | $"（{index} を書き込みましたが、{prop.enumValueIndex} が読み戻されました）。" |
| `unity-editor/UnibridgeTools.cs` | $"（{(target == null ? "(None)" : target.name)} を書いたが " | $"（{(target == null ? "(None)" : target.name)} を書き込みましたが、" |
| `unity-editor/UnibridgeTools.cs` | $"{(prop.objectReferenceValue == null ? "(None)" : prop.objectReferenceValue.name)} が読み戻された）。" | $"{(prop.objectReferenceValue == null ? "(None)" : prop.objectReferenceValue.name)} が読み戻されました）。" |
| `unity-editor/UnibridgeTools.cs` | "外すものがありません" | "Unpack するものがありません" |
| `unity-editor/UnibridgeTools.cs` | $"Assets の中のフォルダにしか作れません: {folder}" | $"Assets の中のフォルダにしか作成できません: {folder}" |
| `unity-editor/UnibridgeTools.cs` | $"{t.name} は Prefab の根ではないので Variant を作れません" | $"{t.name} は Prefab のルートではないため、Variant を作成できません" |
| `unity-editor/UnibridgeTools.cs` | $"{t.name} は Prefab の中の物です。先に Prefab の根を Unpack してください" | $"{t.name} は Prefab の中のオブジェクトです。先に Prefab のルートを Unpack してください" |
| `unity-editor/UnibridgeTools.cs` | $"知らない操作です: {action}" | $"不明な操作です: {action}" |
| `unity-editor/UnibridgeTools.cs` | $"フォルダを作れませんでした: {want}" | $"フォルダを作成できませんでした: {want}" |
| `unity-editor/UnibridgeTools.cs` | $"作れない型です: {GetArg("-typeName")}" | $"作成できない型です: {GetArg("-typeName")}" |
| `unity-editor/UnibridgeTools.cs` | $"作れない種類です: {kind}" | $"作成できない種類です: {kind}" |
| `unity-editor/UnibridgeTools.cs` | $"写せませんでした: {path} → {target}" | $"コピーできませんでした: {path} → {target}" |
| `unity-editor/UnibridgeTools.cs` | $"ありません: {path}" | $"見つかりません: {path}" |
| `unity-editor/UnibridgeTools.cs` | $"知らない操作です: {op}" | $"不明な操作です: {op}" |

## 試験・SPEC.md

- 試験（dev/checks の browser-*.e2e、packages/backend/dev/browser）がボタン名で引いている所を新しい名前に合わせた
- SPEC.md の「」で引いた画面の名前を新しい名前にそろえた（66 か所）
