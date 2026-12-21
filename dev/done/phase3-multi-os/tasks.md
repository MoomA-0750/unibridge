# Tasks

Phase 3の3項目のうちユーザーが最優先に選んだ「複数OS完全対応の仕上げ」（対象: gco/Fedora Linux 44）に着手する。
ただしこのセッションはwindows-host（Windows）上で動いており、linux-host実機での実行検証はできないため、
**静的コードレビュー＋直せるものは直す＋実機検証が必要な項目のリスト化**という形でこのタスクを完結させる。

## 監査

- [x] `packages/backend/src/**` をWindows固有の前提（パス区切り・OS分岐・環境変数名・
      レジストリ/AppDataパス決め打ちなど）でgrep・レビュー
- [x] `unity-editor/UnibridgeTools.cs`（C#側）をWindows固有の前提でレビュー
      （`Path.Combine`一貫使用を確認、backslash決め打ち箇所なし）
- [x] `packages/frontend/**`をレビュー（ブラウザ内実行のためサーバーOS依存なしを確認）
- [x] `docker-compose.yml`・ルート`package.json`をレビュー（OS依存なしを確認）

## 修正

- [x] `unity/process.ts`: Linux版Xvfb起動に`-a`（自動サーバー番号選択）を追加
- [x] `routes/files.ts`: チャンクアップロード完了時の`renameSync`に`EXDEV`
      （クロスファイルシステム）フォールバックを追加
- [x] `vpm/registry.ts`: `findAlcomSettingsPath()`にLinux（XDG Base Directory準拠）の
      候補パスを追加
- [x] `.env.example`: Linux向け`UNITY_EDITOR_PATH`例をUnity Hub実インストールパス形式に修正
- [x] `tsc --noEmit`（backend）で型エラーが無いことを確認

## まとめ

- [x] 実機検証が必要な残項目を洗い出し、`context.md`に記録
- [x] Vaultに今回の対応内容と、linux-host実機セッションへの引き継ぎ事項を記録

### 受け入れ条件の充足状況

このタスクは「Windows固有の前提を洗い出し、修正できるものは直接修正し、実機検証が
必要な項目は明確にリストアップする」という、ユーザーとの合意事項自体が受け入れ条件。

| 条件 | 状況 |
|---|---|
| コードレビューでWindows固有の前提を洗い出す | ✅ 完了（`context.md`参照） |
| 修正できるものは直接修正する | ✅ 4件修正（Xvfb `-a`、EXDEVフォールバック、ALCOM設定パス、.env.example） |
| 実機検証が必要な項目を明確にリストアップする | ✅ `context.md`の「実機検証が必要」節に記載 |

### 持ち越し・将来検討事項

- `-force-vulkan` + Xvfb がlinux-hostで実際に動作するかは未検証。動かない場合は
  `-nographics`への切り替えやlavapipe導入などの代替策が必要になる可能性がある
- ALCOM/VCC設定ファイルのLinux実パスは推測ベース（.NETのSpecialFolder解決先からの
  類推）であり、linux-host実機での確認が必要
- linux-hostへのUnity Editor本体・`vrc-get`のインストール自体はこのタスクのスコープ外
  （環境構築はlinux-host実機セッションで行う）
