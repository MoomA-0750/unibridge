# Plan — S4 設定パネル＋VPMリポジトリ管理

決定の経緯は `context.md` 3章。実測は `findings.md`。

---

## 0. 結論（先に書く）

**2段に割る。** 受け入れ条件（未照合7件が解消すること）は前半だけで満たせる。
後半（パッケージのカタログ）は前半のリポジトリ一覧が正しくないと意味が無い。

| 段 | やること | 受け入れ条件 |
|---|---|---|
| S4a | リポジトリの正をvrc-getに寄せる＋設定パネル | **今「未照合7件」のパッケージが、画面からリポジトリを足すと解消する** |
| S4b | パッケージのカタログ（未インストール一覧・検索・一括インストール） | 登録済みリポジトリの中から、入っていないパッケージを選んで入れられる |

## 1. S4a の中身

### backend
1. `vrcget.ts` に `vrcgetRepoAdd` / `vrcgetRepoRemove` / `vrcgetRepoUrls` を足す。
   一覧は `repo export`（URLが1行ずつ）を使う。`repo list` の
   `<id>: <name> (from <url>)` は解析が脆い
2. `registry.ts`: `allRegistries()` が settings.json の userRepos を**直接**含むようにする
   （写しへのコピーを介さない）。URLで重複排除し、settings.json 側を優先
3. `registry.ts`: `registryEntries()` を足す。各リポジトリに
   `source: "builtin" | "vrc-get" | "unibridge-only"` を付ける。
   **`unibridge-only` は vrc-get が解決に使わない**ので、そう分かるようにする
4. `registry.ts`: `addRegistry` / `removeRegistry`（async）。
   vrc-getがあれば vrc-get に、無ければ写しに。削除は両方から消す
5. `routes/vpm.ts`: `POST/DELETE /api/vpm/registries` を上記に付け替える。
   追加は**ネットワーク取得を伴う**（vrc-getがJSONを取りに行く）ので SSE にする
6. `routes/settings.ts`（新規）: `GET /api/settings` —
   読み取り専用の値（`projectsRoot`・`configDir`・各ファイルの実パス・
   vrc-getの有無とバージョン・settings.jsonの場所）を返す
7. `syncAlcomRepos()` とそのエンドポイントを消す（2の変更で不要になる。
   残すと写しを増やすだけで害になる）

### frontend
8. `panels.tsx` に `settings` を足す（アイコン＋メニュー）
9. `SettingsPanel.tsx`: VPMリポジトリ / テーマ / 保存場所（読み取り専用）の3節
10. テーマ: `globals.css` に `:root[data-theme="light"]` / `[data-theme="dark"]` を足し、
    `<html>` に属性を立てる。**描画前に当てる**（後から当てると一瞬もう片方が出る）
11. `VpmPanel` の「未照合」から設定パネルへ誘導する（今はどこにも行けない）

## 2. S4b の中身（S4aの後）

12. `GET /api/vpm/catalog`: 登録済みリポジトリを横断して
    「未インストールで入れられるもの」を返す（インストール済みは印を付けて残す）
13. 検索・フィルター（リポジトリ別／インストール済み／未インストール）
14. チェックボックスで複数選択 → まとめてインストール（Gitパネルと同じ形）
15. パネルを開いた時にリポジトリ情報を自動更新（手動ボタンは残す）

## 3. 絶対に守ること

- **リポジトリを足したのに解決に使われない、という状態を黙って作らない。**
  vrc-getが知らないリポジトリは一覧でそう分かるようにする
- **`.env` の値を画面から書き換えない。** 出すのは現在値と出どころだけ（Q5-a）
- **動かない項目を設定に並べない。** 言語はS9まで作らない（Q5-c）
- `settings.json` は ALCOM/VCC と共有している**ユーザーの資産**。
  unibridgeが勝手に整理・並べ替えをしない（追加・削除だけをvrc-get経由で行う）
- 検証で `settings.json` を触る前に**コピーで控える**
