# Findings（Phase 1 タスク2 作業ログ）

## 2026-07-30

### 環境復旧

作業開始時、backend/frontendのdev serverとDocker Desktop（Redis）がまた落ちていた
（前セッション同様、Claude Codeプロセスの再起動に伴う既知の制約）。
今回はさらに、`config.ts`編集による`tsx watch`の自動再起動が**ポート3001を掴んだまま
ハングする**という新しい症状に遭遇した（`tasklist`で見えるnode.exeプロセスは
アクセス拒否で内容確認・強制終了ができなかった。別セキュリティコンテキストの
プロセスの可能性があり、深追いせず新しいbackendプロセスを起動し直して復旧した。
新プロセスは問題なくポート3001をlistenできたため、古いプロセスは実際には
終了していたか、別プロセスだったと考えられる）。

### backend: `routes/files.ts`を作り直し

Phase 0の判定通り、以下を修正:

1. **パストラバーサル**: `resolveSafe()`を`resolved.startsWith(base)`（前方一致、
   `bar-evil`が`bar`にマッチしてしまう）から`resolved === base || resolved.startsWith(base + path.sep)`
   （境界チェック）に修正
2. **バイナリ破損**: `GET /api/files/download`を新設。`fs.readFileSync(target)`を
   encoding指定なしで呼びBufferのまま返す（既存の`GET /content`はテキスト編集用として
   UTF-8前提のまま残した。用途を分離することで「ダウンロード」と「テキスト編集」の
   要求が混ざらないようにした）
3. **チャンクアップロード**: `POST /upload/start` → `PUT /upload/:id/chunk`（生バイナリを
   逐次追記）→ `POST /upload/:id/complete`（サイズ一致を確認してから`fs.renameSync`で
   最終配置先へ）→ `DELETE /upload/:id`（中断時の明示クリーンアップ）。
   一時ファイルは`PROJECTS_ROOT`の外（`os.tmpdir()/unibridge/uploads/`、
   `config.uploadsTempDir`として新設）に置くため、**中断してもプロジェクト内が
   汚れることは構造的にない**

### 検証（curl、実データで実施）

- ディレクトリ一覧: `Assets`配下を取得、ディレクトリ→ファイルの順・日本語ファイル名
  （`検証用テキスト.txt`）とも正常
- パストラバーサル: Phase 0で実証された`../phase0-testproj-evil/`（兄弟ディレクトリ）
  経由のアクセスを実際に再現し、修正後は`400 Invalid path`で拒否されることを確認
- バイナリダウンロード: `Breast_Size.png`（172,139 bytes）をダウンロードし、
  元ファイルとダウンロード結果の**sha256が完全一致**することを確認
- チャンクアップロード: 20MBのダミーバイナリを4MBずつ5チャンクに分割してアップロードし、
  完了後の最終ファイルのsha256が元と一致することを確認
- 中断時の安全性: アップロードを4MBだけ送った状態で`complete`を呼ぶと
  `400 Incomplete upload`で拒否されることを確認。`DELETE`で中断すると、
  最終配置先にファイルが一切作られないことを確認（そもそも触れられていない）

### frontend: `FileBrowser`コンポーネント

- `lib/upload.ts`を新設（`lib/api.ts`の`request<T>()`とは分離。生バイナリ送信・
  進捗コールバックをJSON前提のヘルパーに無理に共通化しなかった）
- `DockviewShell.tsx`の`FilesDockPanel`をプレースホルダーから`FileBrowser`に差し替え
- パンくず・ディレクトリ移動・ファイル一覧（サイズ表示）・ダウンロードリンク・
  アップロードボタン（進捗バー付き）を実装

### 副産物: `react-hooks/set-state-in-effect`の扱い

`eslint-config-next`の最新版（React Compiler関連ルール）が、ごく標準的な
「マウント時／依存値変更時にfetchする」というuseEffectパターンを一律で
エラー扱いすることが判明した。最小の再現コード（`useEffect(() => { void load() }, [load])`
という教科書通りの形ですら引っかかる）で確認済み。

- `ProjectPanel.tsx`（タスク1で実装、当時は個別にlintしておらず未検出だった）と
  `FileBrowser.tsx`のデータ取得effectには、理由を明記した上で
  `eslint-disable-next-line react-hooks/set-state-in-effect`を付けた
- 一方、「propが変わったら子のstateをリセットする」（`FileBrowser`が
  `projectId`変更時に`currentPath`をルートへ戻す）は、Reactが推奨する
  「レンダー中に前回値と比較して調整する」パターンに書き換えることで、
  disableなしで解消できた（`useEffect`自体を使わない設計に変更）
- `pnpm --filter frontend exec eslint .`（プロジェクト全体）を実行し、
  他に検出漏れがないことを確認した（既存の`Panel.tsx`のa11y警告1件のみ、エラーなし）

### 実ブラウザでの確認（Claude in Chrome）

- `phase0-testproj`選択状態で「ファイル」タブを開き、ルート・`Assets`配下の
  ディレクトリ/ファイル一覧、サイズ表示、日本語ファイル名の表示を確認
- パンくず「プロジェクトルート」クリックでルートに戻れることを確認
- ダウンロードリンクの`href`が正しいURLになっていることを確認
  （実際のクリック＝OSの保存ダイアログはブラウザ自動化から扱えないため未実施。
  ダウンロード自体のバイト整合性は上記curlのハッシュ比較で担保済み）
- アップロードボタンは表示・クリック可能な状態まで確認。ボタンを押すとOSの
  ネイティブファイル選択ダイアログが開くため、それ以降（実ファイル選択）は
  ブラウザ自動化からは検証できない。アップロードのロジック自体はcurlでのend-to-end
  テストで担保済み
- **補足**: 「ファイル」タブをクリックした直後のスクリーンショット取得が
  タイムアウトすることが複数回あった（`Page.captureScreenshot`がフリーズ判定）。
  数秒待ってから撮り直すと正常に取得できた。実際のアプリの不具合ではなく、
  タブ切り替え直後のレンダリングとCDPのスクリーンショット取得のタイミングの
  問題と考えられる（次セッションでも同様の待ちを入れること）
