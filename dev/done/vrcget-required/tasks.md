# Tasks — vrc-getを前提条件にする

決定は `context.md` 3章、進め方は `plan.md`、結果は `findings.md`。

## 0. 準備
- [x] `~/.unibridge/vpm-registries.json` をscratchpadへコピーして控える
- [x] 旧い場所（`PROJECTS_ROOT/.unibridge-vpm-registries.json`）の有無を確認（無かった）

## 1. backend — 代わりを務めるのをやめる
- [x] `vrcget.ts`: `VRCGET_INSTALL_HINT` / `VrcgetMissingError` / `resetVrcgetCache()`
- [x] `vrcget.ts`: `throw new Error("vrc-get が見つかりません")` を全部 `VrcgetMissingError` に
- [x] `registry.ts`: `loadUserRegistries` / `saveUserRegistries` を削除。
      `registryEntries()` は 組み込み + vrc-get(settings.json) だけ
- [x] `registry.ts`: `addRegistry` / `removeRegistry` はvrc-getが無ければ投げる
- [x] `types.ts`: `RegistrySource` から `unibridge-only` を削除、未使用の `PackageStatus` も
- [x] `manifest.ts`: `resolvePackageStatuses`（HTTP比較）を削除
- [x] `routes/vpm.ts`: `onError` で `VrcgetMissingError` → **409**
- [x] `routes/vpm.ts`: `/status` は無い時 `{ engine: "none", vrcgetMissing: true }`。
      **`installed: 0` のような数字を返さない**
- [x] `routes/vpm.ts`: `update-cache` のHTTP再取得を削除。
      **前提の確認を「実行中…」を書く前に置く**（走っていないコマンドが走ったように読める）
- [x] `routes/vpm.ts`: install / delete / update-all の `done` に `vrcgetMissing`
- [x] `routes/vpm.ts`: `POST /tools/recheck`
- [x] `config.ts` / `config-migration.ts` / `routes/settings.ts` から `vpmRegistriesFile` を外す

## 2. frontend — 導入の案内
- [x] `lib/types.ts`: `VpmStatusResponse` を union に（`vrcgetMissing` で分ける）、
      `VpmRegistrySource` から `unibridge-only`、`VpmToolsResponse` を追加
- [x] `lib/api.ts`: `recheckVrcget()`
- [x] `components/VrcgetRequired.tsx`（新規）: 入れ方・再確認・見つからない時の一言
- [x] `VpmPanel.tsx`: `vrcgetMissing` なら案内だけを出す（一覧も数字も出さない）
- [x] `SettingsPanel.tsx`: 「VPMリポジトリ」を案内に差し替え（一覧も追加フォームも出さない）
- [x] `SettingsPanel.tsx`: 「パッケージ管理ツール」の文言（HTTP比較の話を消す）
- [x] `ui.module.css`: `.settingsWarn` の中の段落・箇条書き・ボタンの間隔だけ追加

## 3. 検証（linux-host実機・実ブラウザ）
- [x] V1 vrc-getがある状態: `/status` は `engine: "vrc-get"`、一覧8件、
      `vrcgetAvailable: true`、設定の「置き場」から `vpmRegistriesFile` が消えた
- [x] V2 vrc-getが無い環境（`PATH` と `HOME` を分けた別プロセス :3099）:
      `/status` が `vrcgetMissing`、一覧は組み込み2件のみ
- [x] V3 書き込み系が全部止まる（registries追加=SSE done失敗 / 削除=**409** /
      update-cache / install / update-all）。**`vpm-registries.json` が作られない**
- [x] V4 `update-cache` が「実行中…」と書かずに落ちる（V3で見つけて直した）
- [x] V5 画面: VPMパネルが案内だけを出す（1316x903）
- [x] V6 画面: 設定パネルの「VPMリポジトリ」が案内だけを出す
- [x] V7 **「入れたので再確認」でbackendを再起動せずに戻る**
      （`~/.local/bin/vrc-get` を退避→戻す→押す）
- [x] V8 **押した側だけが直っていた**（VPMパネルが案内のまま）。
      `notifyRegistriesChanged()` を足して両方直るようにした（`findings.md` 3章）
- [x] V9 403x655（案内も「再確認」も初期表示の視界に入る・横にはみ出さない）
- [x] V10 コンソールにエラー・hydration警告なし（拡張機能のログのみ）
- [x] V11 `tsc --noEmit`（backend / frontend）、frontendの `eslint`
- [x] V12 隠した `vrc-get` を戻し、`--version` が通ることを確認

## 4. 掃除（ユーザーの依頼）
- [x] `~/.unibridge/vpm-registries.json` を削除（控えとsha256一致を確認してから）
- [x] 削除後も一覧8件・`vrcgetAvailable: true` のまま変わらないことを確認

## 5. 仕上げ
- [x] READMEに「vrc-getは前提条件です」を追加し、置き場の図から写しを削除
- [x] `findings.md`
- [x] 親（`settings-panel` / `usage-feedback-2026-08`）の積み残しに済みを書く
- [x] コミット（ワーキングツリーをクリーンに）
