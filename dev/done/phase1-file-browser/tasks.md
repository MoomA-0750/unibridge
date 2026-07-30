# Tasks

Vault `Human/Projects/Unibridge.md` の「T2: ファイルブラウザ」の受け入れ条件を満たすことがゴール。

## backend
- [x] `resolveSafe()`のパストラバーサル判定を境界チェックに修正
- [x] `GET /api/files/download` を新設（バイナリ安全なダウンロード）
- [x] チャンクアップロードAPI（`POST .../start`・`PUT .../chunk`・`POST .../complete`・`DELETE`）
- [x] アップロード一時ファイルをPROJECTS_ROOT外（`os.tmpdir()/unibridge/uploads/`）に配置
      → 当初案の`.unibridge-uploads/`をwatcher/一覧から除外する方式より単純で安全なため変更
- [x] 既存の一覧・テキスト取得エンドポイントは維持（ダウンロードとテキスト編集で用途を分離）

## frontend
- [x] `lib/upload.ts`（チャンク送信＋進捗コールバック）
- [x] `FilesDockPanel`をプレースホルダーから実装に差し替え
      （パンくず・一覧・ダウンロードリンク・アップロードボタン＋進捗表示）
- [x] エラー表示（`ErrorNotice`を再利用）

## 検証
- [x] curl: 一覧・パストラバーサル拒否・バイナリダウンロードのハッシュ整合性
- [x] curl: チャンクアップロードのend-to-end（20MBダミーファイル、ハッシュ一致確認）
      ＋不完全アップロードの拒否・中断時に最終配置先へ残らないことも確認
- [x] 実ブラウザ（Claude in Chrome）で一覧・パンくず移動を確認
      → アップロード実行（OSのネイティブファイル選択ダイアログ）とダウンロードの
      実クリックはブラウザ自動化の限界で未実施。ロジック自体はcurlで担保済み（詳細findings.md）
- [x] `tsc --noEmit` / `eslint .`（プロジェクト全体）通過確認

## まとめ
- [x] 受け入れ条件の充足状況を記録する
- [x] 次タスク（VPM）に申し送る事項を整理する
- [x] 結論をVault側 `Human/Projects/Unibridge.md` に反映する

### 受け入れ条件の充足状況（T2）

| 条件 | 状況 |
|---|---|
| ディレクトリを開くとファイル・ディレクトリ一覧を表示 | ✅ curl・実ブラウザで確認済み |
| ダウンロード時にバイナリを破損させない | ✅ sha256一致で確認済み（curl） |
| 数GB級ファイルをチャンク分割・進捗表示付きでアップロード | ✅ ロジックはcurlで確認済み（20MB）。フロントの進捗バーUIは実装済みだが、
      実際のOSファイル選択を伴う実クリックはブラウザ自動化からは未確認 |
| アップロード中断時に不完全ファイルを最終配置先に残さない | ✅ 一時ファイルをPROJECTS_ROOT外に置く設計＋curlでの中断テストで確認済み |
| プロジェクトルート外へのアクセスを拒否 | ✅ Phase 0で実証された兄弟ディレクトリ経由の手口を再現し拒否を確認 |

### 次タスク（T3: VPMパッケージ管理）への申し送り

- `FileBrowser.tsx`のパターン（`useProjectContext()`で現在のプロジェクトを取得し、
  `DockviewShell.tsx`の該当プレースホルダーを差し替える）がそのまま踏襲できる
- `vpm/*`はPhase 0の判定で**改修して流用（重度）**。`vrcget outdated`が
  `--format json`という存在しないフラグを渡していて即失敗し、`.catch(() => [])`で
  握り潰されていた（Phase 0のfindings参照）。実際のCLI出力フィールド名
  （`package_name`/`newer_version`等）に合わせる必要がある
- `eslint-config-next`の`react-hooks/set-state-in-effect`は、データ取得effectに
  一律で引っかかる。今回と同じ理由（教科書通りのfetch-on-mountパターン）で
  disableコメントを付けてよい。「propが変わったらstateをリセットする」ケースは
  レンダー中比較パターンで書けないか先に検討すること
