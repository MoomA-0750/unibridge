# Tasks — S9 英語対応

決定は `context.md` 5章、進め方は `plan.md`、結果は `findings.md`。

## 1. 調査（済み）
- [x] 元メモ p.13-14 を読み直した（要求の芯は「コードを2つ持たない」）
- [x] 規模を実測した（frontend 577 / backend 227、画面に出るエラーは33件）
- [x] 端末ごとの設定の前例を確認した（`theme.ts` / `previewControls.ts`）
- [x] backendのエラーが画面に出るまでの経路を確認した（`lib/api.ts` の `request()`）
- [x] ユーザーに3つ確認した（Q29〜Q31）

## 2. 仕組み
- [x] `lib/i18n/ja.ts` / `en.ts` / `index.ts`（`t()`・補間・`hasKey`・`UiError`）
- [x] `lib/i18n/locale.ts`（**cookie**。理由は `findings.md` 2-1）
- [x] `app/context/LocaleContext.tsx`（切り替えで再描画・`<html lang>` も追従）
- [x] `layout.tsx` がサーバーで言語を決める（cookie → `Accept-Language`）
- [x] 設定パネルに「言語」を作った（Q5-cで保留していた項目）
- [x] **文字列を持ってはいけない場所を3つ直した**（`findings.md` 2-2）:
      モジュール定数／dockviewの `title`（保存したレイアウトに焼き付く）／
      投げる場所と出す場所が離れた例外

## 3. backendのエラーをコード化
- [x] `api-errors.ts`（コード51個・英語の落ちどころ・`CodedError`）
- [x] `{ error: 英語, code, params }` で返す（`routes/*` と各エラークラス）
- [x] `lib/api.ts` が `code`/`params`/`hintCode` を運び、`ErrorNotice` が訳す
- [x] `hintFor(status)` を本文との連結から切り離した（括弧の付け方も辞書へ）
- [x] 巻き戻しを断る理由（`blockedReason`）もコード化した

## 4. frontendの変換（パネル単位で訳し切った）
- [x] 共通（ヘッダ・パネルメニュー・レイアウトメニュー・パネル名・エラー表示）
- [x] 小さいパネル（プロジェクト・ログ・プレビュー・ファイル・常駐Unityの状態）
- [x] 設定（＋vrc-getの導入の案内）
- [x] Gitパネル（39）
- [x] VPM（パネル26＋カタログ17）
- [x] Hierarchy / Inspector（79）
- [x] History（54）
- [x] アップロード系3ファイル（187）

## 5. 確認
- [x] `tsc --noEmit`（両パッケージ）と frontend の `eslint`
- [x] **日本語の文字列リテラルが0件**になったことを計測で確認（`findings.md` 1章）
- [x] サーバーが返すHTMLが言語で入れ替わること（`Accept-Language` とcookie）
- [x] backendのエラーがコードを載せて返ること
- [x] **実機の画面で日本語／Englishを見た**（管理画面・編集画面の両方）。
      切り替えがその場で効くこと・リロードで保たれることも確認
- [x] **画面で見て初めて出た不具合を5つ直した**（`findings.md` 6章）:
      タブが生のIDで並んでいた／英語が「1 packages」で壊れていた／
      VPMの問題の説明がbackend由来の日本語のままだった／日付が言語に追従して
      いなかった／英語で文がくっついていた（JSXが改行の空白を落とす）

## 6. 書き足す
- [x] README（言語の設定と、辞書の足し方）
- [x] 親の索引（`usage-feedback-2026-08/tasks.md` のS9）

## 7. 残した穴
- [x] **Unity（C#）が返すアップロードの失敗の文面**は①（英語にする）で決着
      （2026-08-13）。`SetFail` 35箇所を英語にし、判断の理由を `SetFail` の
      docコメントに書いた。`findings.md` 5章を結論に書き換えた
