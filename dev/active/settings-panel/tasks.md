# Tasks — S4 設定パネル＋VPMリポジトリ管理

親: `dev/active/usage-feedback-2026-08/`（そちらのS4）。決定は `context.md`、
進め方は `plan.md`、実測は `findings.md`。

## S4a. リポジトリの正をvrc-getに寄せる＋設定パネル — 完了

### 決定
- [x] Q5-a: 既定のプロジェクト配置先は**画面から変えない**（`.env` が正）
- [x] Q5-b: テーマは OS追従／ダーク／ライトの3択、保存先は**端末ごと**
- [x] Q5-c: 言語はS9まで作らない（動かないものを設定に並べない）

### backend
- [x] `vrcget.ts`: `vrcgetRepoAdd` / `vrcgetRepoRemove` / `vrcgetRepoUrls`
      （一覧は `repo export`。`repo list` の表示文面は解析しない）
- [x] `registry.ts`: `allRegistries()` が settings.json の userRepos を直接含む
- [x] `registry.ts`: `registryEntries()` で `source` を付ける
      （`builtin` / `vrc-get` / `unibridge-only`）
- [x] `registry.ts`: `addRegistry` / `removeRegistry`（vrc-getがあればそちら、
      無ければ写し。削除は両方から）
- [x] `syncAlcomRepos()` と `POST /api/vpm/registries/sync-alcom` を削除
- [x] `POST /api/vpm/registries` をSSEに（`repo add` はネットワークを伴う）
- [x] `routes/settings.ts`: `GET /api/settings`（すべて読み取り専用。
      値と**どこで決まっているか**を返す）

### frontend
- [x] `panels.tsx` に `settings` を足す（アイコン＋メニュー）
- [x] `PanelSpec.initial` を足し、**メニューに出す種類と初期レイアウトを分けた**
      （設定でタブを1枚占領させない）
- [x] `SettingsPanel.tsx`（VPMリポジトリ／テーマ／読み取り専用の値）
- [x] テーマ: `globals.css` から `@media (prefers-color-scheme)` を外し、
      `data-theme` 一本にする。描画前のスクリプトと `ThemeWatcher`
- [x] `VpmPanel` の「未照合」から設定パネルへの導線
- [x] **画面で見て初めて出た不具合を直した**: リポジトリを足しても
      VPMパネルが古い数字のままだった（`lib/events.ts`。`findings.md` 5章）

### 検証（実機）
- [x] **未照合7件 → 0件**（画面から5つのリポジトリを登録）
- [x] 追加・登録解除の往復（vrc-get側とunibridge側の両方で確認）
- [x] vrc-getが無い環境のフォールバック（別プロセス :3099）
- [x] テーマ3択・リロード後の保持・hydration警告なし
- [x] 1280px幅と403px幅。初期レイアウトは変わっていない（設定タブは出ない）
- [x] READMEに設定パネルとリポジトリの登録先を追記

## S4b. パッケージのカタログ — 完了（`dev/active/vpm-catalog/`、2026-08-12）
- [x] `GET /api/vpm/catalog`: 登録済みリポジトリ横断で「入れられるもの」を返す。
      材料は**vrc-getが解決に使うキャッシュ**（`Repos/*.json`）。組み込み2件も
      `repo.id` を照合してそこから読む
- [x] 検索・フィルター（リポジトリ別／インストール済みの表示切り替え）（p.33）
- [x] チェックボックスでまとめてインストール（p.32、Gitパネルと同じ形）。
      `POST /api/vpm/install-many` で**1回の停止で回す**（1件ずつだと
      ウォッチャーと常駐Unityをその都度止め直す）
- [x] パネルを開いた時にリポジトリ情報を自動更新（手動ボタンは残す）（p.35）。
      2枚開いた時に `vrc-get update` が二重に走らないようbackendで単発化
      ※ 登録の増減による更新はS4aで先に入れた（`lib/events.ts`）
- [x] **着手前に見つけた既存のバグを直した**: `latestVersion()` が
      プレリリースを「最新」として返していた（`vpm-catalog/findings.md` 1章）
- [x] **画面で見て初めて出た不具合を直した**: 2枚目のパネルで削除したあとも
      1枚目に「1件を追加しました」が残っていた（同5章）

## 積み残し
- [x] `~/.unibridge/vpm-registries.json` に `syncAlcomRepos` 時代の写し（bd_）が
      残っていた件 → **`dev/active/vrcget-required/` で片づけた**（2026-08-12）。
      ユーザーの決定で**vrc-getを前提条件**にし、写しを使う経路（自前のリポジトリ一覧・
      HTTP比較）ごと廃止したうえで、ファイルを削除した
