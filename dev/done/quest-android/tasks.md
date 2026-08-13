# Tasks — Quest（Android）向けアップロード

決定事項と検証項目は `plan.md`。ここは作業の順序と状態。

## 進行

| # | 作業 | 状態 |
|---|---|---|
| 0 | 検証対象（シーン・マテリアル・Prefab）を `Assets` の外へコピーして控える | **完了** `~/backup-verify/quest-2026-08-02/` |
| 1 | ビルドターゲット切り替えコストの実測（M0〜M4） | **完了**（`plan.md` 2章） |
| 2 | backend: 選ばれた全ターゲットの結果JSONを先に消す | **完了** |
| 3 | frontend: 型とAPI（`buildTargets` を送る） | **完了** |
| 4 | frontend: `UploadPanel` にプラットフォームのチェックボックス | **完了** |
| 5 | frontend: `UploadContext` の結果をターゲット別に持つ | **完了** |
| 6 | frontend: 確認ダイアログの「アップロード先」 | **完了** |
| 7 | frontend: 結果表示をターゲット別カードに | **完了** |
| 8 | `build_failed` のhintにQuestのシェーダー制約を足す | **完了** |
| 9 | 検証 V1〜V4（実アップロードなし） | **完了**（スクリーンショット確認済み） |
| 10 | 検証 V5・V6（**実アップロード①**: lilToonのまま PC+Quest） | **完了**（PC成功・Quest失敗を実データで確認） |
| 11 | Quest対応マテリアルの新規作成 → ブラウザから差し替え（V7） | **完了** |
| 12 | 検証 V8・V9（**実アップロード②**: 両方成功 → アバター削除） | **完了** |
| 13 | V10（復元）・V11（tsc/eslint）・findings.md・Vault更新 | **完了** |
| 14 | **結果カードの実ブラウザでの目視確認** | **完了**（3状態ともスクリーンショット。`findings.md` V12） |
| 15 | 【追加】サムネイル二重送信の修正（10で発見） | **完了** |
| 16 | 【追加】SSEがgzipに詰まって進捗が届かない（14の途中で発見） | **完了**（`no-transform`） |
| 17 | 【追加】SSEが無言で切れてもパネルが固まらないよう保険を入れる | **完了**（`followJob` のポーリング） |

## 変更するファイル

| ファイル | 内容 |
|---|---|
| `packages/backend/src/unity/upload.ts` | `runUploadExecute` の冒頭で全ターゲットの結果をクリア＋**2つ目以降はサムネイルを送らない** |
| `packages/frontend/lib/types.ts` | `UploadTargetOutcome` を足す |
| `packages/frontend/app/context/UploadContext.tsx` | 結果をターゲット別配列に。`buildTargets` を送る |
| `packages/frontend/app/components/UploadPanel.tsx` | プラットフォーム選択・結果カード |
| `packages/frontend/app/components/UploadAgreementDialog.tsx` | 「アップロード先」を選択内容から出す |
| `packages/frontend/app/components/UploadErrorNotice.tsx` | `build_failed` のhint |
| `packages/frontend/app/ui.module.css` | 結果カードのスタイル |

**Unity側C#（`unity-editor/UnibridgeUpload.cs`）は無変更**（`SupportedTargets` に
`BuildTarget.Android` が既に入っており、ターゲットは起動引数 `-buildTarget` で決まる）。

## 実アップロードの記録（VRChat側に作ったもの）

| 日時 | 何を | 状態 |
|---|---|---|
対象は終始 `avtr_643d6282-4bbd-424f-83f4-2fcf9b7f4fca`（使い捨て）1体のみ。**最後に削除する。**

| # | 内容 | 結果 |
|---|---|---|
| 1 | PC新規作成（lilToonのまま） | **成功** ver 2 / 8.7MB / 77.0秒 |
| 2 | 続けてQuest | **失敗** `build_failed`（lilToon）。VRChat側は無変更 |
| 3 | PC上書き（Questマテリアル適用後） | **成功** ver 5 |
| 4 | 続けてQuest | **失敗** `upload_failed: This file was already uploaded`。**実装の不具合を発見**（サムネイル二重送信）→ backend修正 |
| 5 | 修正後にPC+Questをやり直し | PC **失敗** `upload_failed`（同じ画像の再送。既知の制約）→ Questは**実行されず** |
| 6 | サムネイル「変更しない」でPC+Quest | **両方成功**。PC ver 9 / 8.38MB / 40.6秒、Quest ver 11 / 8.88MB / 41.2秒 |
| 7 | アバターを削除 | **成功**（2.3秒）。VRChat側に残骸なし |

結果カードの目視確認（後日、ユーザーがChromeを前面に出して実施）。
2体目の使い捨てアバター `avtr_86be5dc3-92f4-43d6-894f-d686768a4e54` を使い、**終了後に削除した**。

| # | 内容 | 結果 |
|---|---|---|
| 8 | PC新規作成（lilToonのまま） | **成功** ver 2 |
| 9 | サムネイル「変更しない」でPC+Quest | PC **成功** ver 7 → **成功カード**、Quest **失敗**（lilToon）→ **失敗カード** |
| 10 | 同じサムネイルを再送してPC+Quest | PC **失敗**（`upload_failed`）→ Quest **実行されず** → **「実行しませんでした」カード** |
| 11 | アバターを削除 | **成功**（2.3秒）。VRChat側に残骸なし |

**実アバター `Plum Base` には触れない。** 使い捨ての1体だけを対象にする。

### macOSでの追試（2026-08-13）

3体目の使い捨てアバター `avtr_1ec59523-b1ea-42ca-9d0a-fd35c0d80f68`
（移行検証でPC向けに作ったもの、private）への上書き。

| # | 内容 | 結果 |
|---|---|---|
| 12 | Quest単独で上書き（`keepThumbnail`） | **成功** ver 3 / 8.88MB / ビルド27.5秒・転送98.5秒・合計126.8秒 |

**PCと同時ではなくQuest単独にした。** 同時に上げるとサムネイルの再送に
なりうるため（7章の既知の制約）で、そうすると失敗の原因がAndroidの
ビルドなのか画像の再送なのか切り分けられない。PCは同日に成功済み。

**このアバターは削除していない**（移行検証から使い回している使い捨て。
消すかどうかはユーザーの判断待ち）。
