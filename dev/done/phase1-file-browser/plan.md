# Plan

## パス安全性の修正

`resolveSafe()`の判定を境界チェックに直す:

```ts
if (resolved !== base && !resolved.startsWith(base + path.sep)) {
  throw new Error("Path traversal detected");
}
```

`bar-evil`が`bar`の兄弟ディレクトリとして通ってしまう既存バグを塞ぐ。

## ダウンロード（バイナリ安全）

新設 `GET /api/files/download?path=...`:
- `resolveSafe`でパス検証
- `fs.readFileSync(target)`（encoding指定なし＝Buffer）で読み、`Content-Type`は
  拡張子から簡易マッピング（分からなければ`application/octet-stream`）、
  `Content-Disposition: attachment; filename="..."`を付けて返す
- 既存の`GET /content`（テキスト編集用、UTF-8前提）はテキストファイル向けとして残すが、
  「ダウンロード」の意味では使わない（バイナリ破損の原因だったため用途を分離する）

## アップロード（チャンク分割・進捗・中断時に残さない）

要件を満たす最小構成として、**逐次チャンクPUT＋完了時にrename**方式にする。
レジューム（ページ再読み込みをまたいだ再開）まではT2のEARS要件に含まれていないため作らない。

- `POST /api/files/upload/start` `{ path, size }` → `{ uploadId }`
  - `resolveSafe`で最終配置パスを検証
  - 一時ファイルを`config.uploadsTempDir`（`os.tmpdir()/unibridge/uploads/<uploadId>.part`）に作成。
    実装時にPROJECTS_ROOT配下より`os.tmpdir()`配下の方が単純（watcher/一覧APIの除外が不要）と判断し変更
  - メモリ上のMapで`{ uploadId: { tempPath, finalPath, size, received } }`を管理
- `PUT /api/files/upload/:uploadId/chunk` — 生バイナリボディをそのまま`tempPath`に追記
  （`fs.appendFileSync`。チャンクは順序通り送る前提。サーバー再起動でuploadId情報は失われる＝
  そのアップロードは無効になるが、それはPhase 1の許容範囲とする）
  → `{ received, size }`を返す（進捗計算用）
- `POST /api/files/upload/:uploadId/complete` — `received === size`を確認してから
  `fs.renameSync(tempPath, finalPath)`（同一ファイルシステム内なのでアトミック）
- `DELETE /api/files/upload/:uploadId` — 中断時の明示クリーンアップ（一時ファイル削除）。
  ブラウザタブが閉じられた等でこれが呼ばれなくても、**一時ファイルは`.unibridge-uploads/`に
  残るだけで最終配置先は汚れない**ため、受け入れ条件は満たす
- `.unibridge-uploads/`は`projects/watcher.ts`のignoreリストにも追加し、
  chokidarの監視対象から除外する（ファイル一覧APIにも出さない）

frontend側 `lib/upload.ts`（新設。`lib/api.ts`と分離する理由: JSON前提の`request<T>()`に
進捗コールバック・生バイナリ送信を無理に共通化すると複雑になるため）:
- `uploadFile(relPath, file, onProgress)`: `file.slice()`で4MBチャンクに分割し、
  start Aを呼んでから順にPUT、最後にcomplete。各PUT後に`onProgress(sent/size)`を呼ぶ

## ディレクトリ一覧

既存の`GET /`をベースに大きくは変えない。フロントのFilesDockPanelでパンくず＋
ディレクトリ/ファイル一覧を表示し、ディレクトリクリックで潜れるようにする。

## frontend UI（`DockviewShell.tsx`の`FilesDockPanel`を実装に差し替え）

- パンくずリスト（現在のパス。クリックで上位に戻れる）
- ディレクトリ・ファイル一覧（アイコン代わりに種別テキスト、サイズ、拡張子）
- ファイル行に「ダウンロード」リンク（`<a href="/api/files/download?path=...">`で
  ブラウザの標準ダウンロード機構に任せる。JS経由でBlob化するとメモリに全部乗るため
  数GB級には向かない）
- 「アップロード」ボタン（`<input type=file>`）→ 現在のディレクトリ配下にアップロード、
  進捗バー表示、エラー時は`ErrorNotice`で表示

## 検証

- curlで: 一覧取得、テキストファイル取得、バイナリダウンロードの整合性（ハッシュ比較）、
  パストラバーサル（`../<project>-evil/`）が拒否されることを再確認
  （Phase 0の実証コードと同じ手口で塞がったことを確認する）
- 数十MB程度のダミーファイルでチャンクアップロードのend-to-end確認
  （数GBの実ファイルは用意しない。ロジックはサイズに依存しないため十分な検証になる）
- 実ブラウザ（Claude in Chrome）でディレクトリ移動・ダウンロード・アップロード・進捗表示を確認
