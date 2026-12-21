# Tasks — S4b パッケージのカタログ

決定は `context.md` 3章、進め方は `plan.md`、結果は `findings.md`。

## 0. 準備
- [x] `Packages/vpm-manifest.json` をscratchpadへコピーして控える（検証で入れるため）

## 1. backend
- [x] `registry.ts`: `latestStableVersion()` を足し、`latestVersion()` も安定版優先に
      （**プレリリースが「最新」として出ていた既存のバグ**。`findings.md` 1章）
- [x] `registry.ts`: 組み込みリポジトリの `localPath` を vrc-get のキャッシュから解決
      （`repo.id` で照合。合わなければHTTPのまま）
- [x] `registry.ts`: `fetchRegistryDetailed()`（どこから読んだかを返す）
- [x] `vpm/catalog.ts`（新規）: `buildCatalog(projectPath)`
- [x] `routes/vpm.ts`: `GET /catalog`
- [x] `routes/vpm.ts`: `POST /install-many`（SSE・依存で一緒に入った分を数え直す）
- [x] `routes/vpm.ts`: `update-cache` の単発化
- [x] `types.ts`: `CatalogPackage` / `CatalogRegistryStatus` / `yanked`

## 2. frontend
- [x] `lib/types.ts` / `lib/api.ts`: カタログの型と取得
- [x] `lib/events.ts`: `notifyPackagesChanged` / `onPackagesChanged`
- [x] `VpmCatalog.tsx`（新規）: 検索・リポジトリ絞り込み・チェックボックス・まとめて追加
- [x] `VpmPanel.tsx`: 「インストール済み」／「追加」の切り替え、マウント時の自動更新
- [x] `ui.module.css`: 切り替えと行の器（新しい配色は足していない）

## 3. 検証（linux-host実機・実ブラウザ）
- [x] V1 `/api/vpm/catalog` が71件を返し、インストール済み11件に印が付く
      （8リポジトリすべて `from: cache`）
- [x] V2 **プレリリースを最新として出していない**（avatar-optimizer 1.9.17 /
      apple-silicon-harmony は画面0.1.0・実際に入ったのも0.1.0）
- [x] V3 安定版が無い2件が「プレリリースのみ」として選べない状態で出る
- [x] V4 読めないリポジトリを0件と言わない（`packageCount: null` + 理由）
- [x] V5 画面: 検索・リポジトリ絞り込み（Azukimochi 2件）・インストール済みの表示切り替え
- [x] V6 **まとめてインストールが実際に入る**（2件選び、うち1件は依存として一緒に入った）
- [x] V7 入れたあと「インストール済み」の数字が 11 → 13 になる
- [x] V8 パネル2枚: 片方で消したらもう片方の一覧も直る
- [x] V9 自動更新が走り、**二重には走らない**（2本同時POSTで片方が待つ）
- [x] V10 vrc-getが無い時はカタログもろともパネルが案内に差し替わる／再確認で戻る
- [x] V11 403x655（横にはみ出さない・絞り込みが折り返して全部見える）
- [x] V12 コンソールにエラー・hydration警告なし（拡張機能のログのみ）
- [x] V13 `tsc --noEmit`（backend / frontend）、frontendの `eslint`
- [x] V14 入れたものを画面から削除し、manifestが控えとsha256一致

### 実測して初めて出た不具合（その場で直した）
- [x] 2枚目のパネルで削除したあとも、1枚目に「1件を追加しました」が残っていた
      （`findings.md` 5章）

## 4. 仕上げ
- [x] README（「パッケージを追加する（カタログ）」）
- [x] `findings.md`
- [x] 親（`settings-panel` / `usage-feedback-2026-08`）に済みを書く
- [x] コミット（ワーキングツリーをクリーンに）
