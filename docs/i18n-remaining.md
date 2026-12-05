# 英語の画面に日本語のまま出る文（12-05 の調べ・残り）

**12-05 夜に 1・2 は直した**（decisions.md 12-05「英語の画面に日本語のまま出ていた文を直した」）。残るのは 3・4 の「訳さないと決めたもの」だけ。下の 1・2 は調べたときの記録として残す。

12-05 に Web・Windows アプリ・インストーラーは日英の両対応にした（decisions.md 12-05「画面の日本語・英語の両対応」）。下は、英語の画面でもまだ日本語で出る文。直し方の前からの形: backend の本文は英語、画面に出すものは code（`CodedError`、`error.<code>` のキー）か前置き（`stale_view:` のような英語の取り決め）を付け、frontend の辞書で訳す。

## 1. Unity 側の例外（いちばん多い。約 200 か所）

`throw new Exception("…日本語…")` と `Debug.LogError` が、`daemon.ts` の `reportDaemonResult` を通って `Unity failed to run the operation: [Error] [UnibridgeTools] Xxx failed: <日本語>` の形で各パネルの ErrorNotice にそのまま出る。

- unity-editor/UnibridgeAnimatorEdit.cs（約 40。AnimatorPanel）・UnibridgeAnimationEdit.cs・UnibridgeAnimationScrub.cs（AnimationPanel・TimelinePanel）
- UnibridgeGizmos.cs 533〜859（シーンを開く・閉じる、ベイク、参照）
- UnibridgeCatalog.cs 66〜96・UnibridgeComponents.cs 63〜320・UnibridgePreview.cs 42〜101・UnibridgeSceneVisibility.cs 68・86
- UnibridgeWindows.cs（約 40。EditorWindowsPanel・NativeWindowView）・UnibridgeVirtualWindows.cs 1376
- UnibridgeMenus.cs 265・268・699・702
- UnibridgeTools.cs 2185〜5749（Inspector の値の書き込み・Hierarchy の構造の変更・Prefab の上書きを戻す・アセットの操作）・LogError 135・885・892・1368・6362・6493・7503・7695・7745
- UnibridgeUpload.cs 1202・2229・2244・2263・2327・2412・2724（アップロードのログの抜粋に出る）

案: 例外の文を `ub:<code>|<json の差し込み>|<英語の本文>` のような英語の取り決めにして、backend（`reportDaemonResult`）で `CodedError` に直す。ただし `unity/log.ts:16` が Unity の日本語のログ（「パースに失敗」「できません」「ありません」）をエラーとして拾っているので一緒に直す。

## 2. backend（残り）

| 場所 | 文 | 出る所 |
|---|---|---|
| routes/history.ts:136 | ジョブの label「Claude の返答を戻す」 | HistoryPanel・TaskCenter |
| unity/upload.ts:1161 | label「アップロードで作ったアバターの Blueprint ID（{id}）を書き戻す」 | 同上 |
| routes/booth.ts:220 | `trackExternal("BLM でダウンロード中…")` | TaskCenter・ブラウザのダウンロード一覧 |
| assistant/claude.ts:896 | 会話の題「（画像）」 | Claude の会話一覧・TaskCenter・Web Push の本文 |
| assistant/claude.ts:769 | RESUME_MESSAGE（再起動のあとの再開の文。利用者の発言の位置に出て、Claude への指示も兼ねる） | Claude パネル |
| projects/create.ts:106〜259・editor-scripts.ts:358〜368 | `[Create] …` の進み具合 | ProjectPanel の作成中の一行 |
| projects/manager.ts:390・433・436 | `[Clone] …` の進み具合 | ProjectPanel のクローン中の一行 |

## 3. 訳さないと決めたもの

ジョブのログ行（`[Upload] …` など `[タグ]` 付きの行）・console・Claude への指示文・MCP の道具の説明。TaskCenter は走っている仕事の最後のログ行を出すので、そこは日本語のまま見える（診断の記録の扱い）。frontend がログ行を日本語で照合しているところ（UploadContext.tsx:74 `[Mirror] 写しを揃えました`・lib/upload-steps.ts:40〜43・lib/connection.ts:31）と、backend の routes/preview.ts:952 は、ログを変えるなら一緒に変える。

## 4. frontend の残り

- app/components/CodeEditor.tsx の `PHRASES_JA`（CodeMirror の検索の窓の訳。locale で切り替え済みなので問題なし）
- app/a2ui-trial/page.tsx（試験のページ。訳さない）
