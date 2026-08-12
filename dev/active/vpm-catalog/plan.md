# Plan — S4b パッケージのカタログ

決定は `context.md` 3章、手順は `tasks.md`、実測は `findings.md`。

---

## 1. 何を足すか（全体像）

```
GET  /api/vpm/catalog        登録済みリポジトリ横断の「入れられるもの」一覧
POST /api/vpm/install-many   選んだものをまとめて入れる（SSE）

VpmPanel  ┬ 「インストール済み」= 今までの中身
          └ 「追加」= VpmCatalog（新規。検索・リポジトリ別・チェックボックス）
```

## 2. backend

### 2-1. `vpm/registry.ts`

- `latestVersion(pkg)` を**安定版だけ**から選ぶようにする（`context.md` 2-2）。
  安定版が無い時は `null` を返す。**「0.0.0」のような作り物を返さない**
- 組み込みリポジトリの `localPath` を vrc-get のキャッシュから解決する
  （`Repos/` を探し、`repo.id` が一致したファイルだけを採用）

### 2-2. `vpm/catalog.ts`（新規）

```ts
buildCatalog(projectPath) → {
  packages: [{ id, displayName, description, version, unity,
               registryUrl, registryName, installed, installedVersion,
               installable, reason? }],
  registries: [{ url, name, source, packageCount, from, error? }],
}
```

- `installed` は `vpm-manifest.json`（＝いま入っているものの正）から付ける
- `installable: false` になるのは**安定版が無い時だけ**。理由を1文で持たせる
- リポジトリが読めなかった時は `packageCount: null` と `error` を返す。
  **0件にしない**（読めなかったことと空であることは違う）

### 2-3. `routes/vpm.ts`

- `GET /catalog` — vrc-getが無ければ `/status` と同じ形（`vrcgetMissing`）を返す
- `POST /install-many` — SSE。`withWatcherPaused` の**中で1回だけ**回す
  （1件ずつ別リクエストにすると、その都度ウォッチャーと常駐Unityを止め直す）
  - 1件終わるごとにmanifestを読み直し、**依存として一緒に入ったもの**を
    残りから外して「◯◯の依存として一緒に入りました」と書く
    （`vrcgetUpdate` で踏んだのと同じ形。名指しで追いかけると成功を失敗と報告する）
  - `done` は `{ success: failed.length === 0, installed, failed, skipped }`
- `POST /registries/update-cache` を**単発化**する（Q13）。実行中に来た2本目は
  同じ処理の完了を待つ。二重に `vrc-get update` を走らせない

## 3. frontend

- `lib/events.ts` に `notifyPackagesChanged` / `onPackagesChanged` を足す。
  **VPMパネルは何枚でも開ける**ので、片方で入れたらもう片方も読み直す
- `VpmPanel.tsx`: 「インストール済み」／「追加」の切り替えを足し、
  マウント時に1回だけレジストリを自動更新する（p.35）
- `VpmCatalog.tsx`（新規）: 検索 / リポジトリ絞り込み / インストール済みも表示 /
  チェックボックス / 「選択した◯件をインストール」（Gitパネルと同じ形）

## 4. 絶対に守ること

- **カタログで更新可否を言わない**（Q12）。版の比較はvrc-getの仕事
- **プレリリースを最新として出さない**（Q11）。出した版と入る版が違うのは嘘
- **読めなかったリポジトリを0件にしない**
- 検証で `Packages/vpm-manifest.json` を書き換える前にコピーで控える。
  入れたものは検証後に**画面から削除して元に戻す**
