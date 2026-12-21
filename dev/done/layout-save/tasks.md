# Tasks — S6 レイアウト保存

決定は `context.md` 3章、進め方は `plan.md`、結果は `findings.md`。

## 1. backend
- [x] `layouts/store.ts`: 読み書き（`~/.unibridge/layouts.json`）・採番・上限
- [x] `routes/layouts.ts`: `GET`（scope別）/ `POST`（新規）/ `PUT /:id`（上書き）/ `DELETE /:id`
- [x] `index.ts` に登録
- [x] curlで往復（保存 → 一覧 → 上書き → 削除 → ファイルの中身。
      名前の重複409・空の名前400・無いID404も確認）

## 2. frontend
- [x] `lib/types.ts` / `lib/api.ts`: レイアウトの型と4つの呼び出し
- [x] `lib/layouts.ts`: 使用中のレイアウトIDを端末に覚える（localStorage・scope別）＋
      当てる前の確認（`layoutRejectReason`）
- [x] `PanelHostContext`: 預かるものを `addPanel` だけから
      `{ addPanel, getLayout, applyLayout, resetLayout }` に広げる
- [x] `DockviewShell`: 呼び出し中は幅で組み直さない／マウント時に当て直す
- [x] `LayoutMenu.tsx`: 一覧・保存・上書き・削除（確認あり）・初期に戻す
- [x] `page.tsx` / `ProjectWorkspace.tsx`: `scope` を渡してメニューを置く
- [x] `FileBrowser` / `FilesDockPanel`: 見ている場所を `params.path` に載せる（Q18）
- [x] `ui.module.css`: メニューの中の入力と行（新しい配色は足していない）

## 3. 検証（linux-host実機・実ブラウザ）
- [x] V1 保存 → 初期に戻す → 呼び出しで**保存した並びに戻る**
- [x] V2 呼び出し中に並べ替えてもファイルは変わらない（**勝手に上書きしない**・p.18）
- [x] V3 「上書き保存」を押した時だけ変わる（`findings.md` 2章）
- [x] V4 リロードで使用中のレイアウトが当たり直る
- [x] V5 「初期レイアウトに戻す」で既定に戻り、以後は幅に追従する
- [x] V6 呼び出し中は幅をまたいでも組み直されない（対照つき。同3章）
- [x] V7 管理画面とUnity画面で一覧が混ざらない（Q6・同4章）
- [x] V8 知らない種類を含むレイアウトを弾く（ファイルを手で壊して確認）
- [x] V9 複数枚のファイルパネルが見ていた場所ごと戻る（Q18）
- [x] V10 削除（確認を挟む）・同名は409・使用中を消した時の後始末
- [x] V11 403x655（**はみ出していたのを直した**。同5-2）
- [x] V12 コンソールにエラー・hydration警告なし（拡張機能のログのみ）
- [x] V13 `tsc --noEmit`（backend / frontend）、frontendの `eslint`

### 実測して初めて出た不具合（その場で直した）
- [x] 保存できなかった理由に、関係のない補足が付いていた
      （名前の重複に「プロジェクトが開かれていない可能性があります」。同5-1）
- [x] スマホ幅でメニューが画面からはみ出して押せなかった（同5-2）

## 4. 仕上げ
- [x] README（「レイアウトの保存」＋ `~/.unibridge/` の中身）
- [x] `findings.md`
- [x] 親（`usage-feedback-2026-08`）に済みを書く
- [x] コミット（ワーキングツリーをクリーンに）
