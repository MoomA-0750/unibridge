# Context — S4 設定パネル＋VPMリポジトリ管理（着手前に分かっていること）

対象リポジトリ: unibridge / 作業機: linux-host / 起票 2026-08-12
親: `dev/done/usage-feedback-2026-08/`（S4はそこの単位の1つ）
元メモ: Vault `Inbox/Unibridge-使用メモ.md` p.8-10, p.31-33, p.35

---

## 0. これは何か（1行）

**「リポジトリが登録されていないせいでパッケージの更新可否が分からない」状態を、
画面から直せるようにする。** そのための入れ物として設定パネルを作る。

## 1. 出発点の実測（2026-08-12、linux-host実機）

`sample-avatar-testproj` は 11 パッケージ入りで、うち **7件が「未照合」**
（どのリポジトリにも見つからず、最新版と比較できない）。

| 未照合のパッケージ | 配布元 |
|---|---|
| `jp.lilxyzw.liltoon` / `jp.lilxyzw.avatar-utils` | lilxyzw |
| `jp.suzuryg.face-emo` | suzuryg |
| `com.anatawa12.avatar-optimizer` | anatawa12 |
| `io.github.azukimochi.light-limit-changer` / `.bone-renamer` | azukimochi |
| `dev.hai-vr.animation-viewer` | hai-vr |

登録されているのは bd_（`https://vpm.nadena.dev/vpm.json`）1件だけ:

```
$ vrc-get repo list
dev.nadena.vpm: bd_ (from https://vpm.nadena.dev/vpm.json)
```

## 2. **着手前に見つけた設計上の穴**（これがS4の本体）

**今のAPIのまま画面を作っても、リポジトリを足して「未照合」は解消しない。**

- 「更新可能か」を判定しているのは **vrc-get**。vrc-getが見るリポジトリ一覧は
  `~/.local/share/VRChatCreatorCompanion/settings.json` の `userRepos`
  （ALCOM/VCC と共有。vrc-getは書き換える前に `vrc-get/vcc-settings-backup.json`
  を作るので、書き手であることも確認できる）
- unibridge は `~/.unibridge/vpm-registries.json` に**自分用の写し**を別に持っている
- 既存の `POST /api/vpm/registries` は**写しにしか書かない**。
  `syncAlcomRepos()` が settings.json → 写し の一方向コピーをするだけで、
  逆向き（unibridgeで足したものをvrc-getに教える）が無い

実機でも両方 bd_ 1件で一致しているので今は症状が出ていないだけ。
**画面から追加できるようにした瞬間に食い違う。**

→ **リポジトリの正は vrc-get 側**にする。追加・削除は `vrc-get repo add/remove` を
通し、`vpm-registries.json` は vrc-get が無い環境のフォールバックとしてのみ残す。
一覧では**どちらに載っているか**を出す（vrc-getが知らないリポジトリは
パッケージの解決に使われないので、黙って混ぜると嘘になる）。

## 3. 決定（2026-08-12、Q5）

| # | 項目 | 決定 |
|---|---|---|
| Q5-a | 既定のプロジェクト配置先（`.env` の `PROJECTS_ROOT` と重なる） | **画面は読み取り専用。** `.env` が正。現在の値と「どこで決まっているか」を出すだけにする。配置先を変えるとプロジェクト一覧が丸ごと入れ替わり、履歴・サムネイルの結び付きも切れるので、画面から気軽に変えられない方が安全 |
| Q5-b | テーマ | **OS追従／ダーク／ライトの3択を設定に置く。** 保存先は**端末ごと**（localStorage）。スマホとPCから同じbackendを見るので、片方を変えたらもう片方も変わるのは違う |
| Q5-c | 言語 | S9でやる。**動かないものを設定に並べない**ので、今回は項目自体を作らない |

## 4. 現状の把握（コードを読んで確認済み）

### リポジトリまわり
- `vpm/registry.ts`: `BUILTIN_REGISTRIES`（VRChat Official / Curated）＋
  `loadUserRegistries()`（写し）＝ `allRegistries()`
- `allRegistries()` は**同期関数**で、`routes/vpm.ts` の5か所と
  `vpm/manifest.ts` から呼ばれている。displayName の解決とカタログ表示に使う
- `fetchRegistry(url, localPath)` は localPath があればローカルキャッシュを優先。
  ALCOM の `Repos/*.json` は `{ repo: {...} }` でラップされている（対応済み）
- vrc-get のCLI: `repo add <URL> [NAME]` / `repo remove --url <URL>` /
  `repo list` / `repo export`（URLが1行ずつ。**listより解析が堅い**） /
  `repo packages <URL>`

### 設定パネルの入れ物
- S3で `panels.tsx` に種類・アイコン・初期レイアウトが分離済み。
  種類を1つ足してヘッダの「パネル」メニューから開ける
- 管理画面（`/`）とUnity画面の両方から開けるようにする（`MANAGE_PANELS`には
  並べず、メニューからだけ出す手もある）

### テーマ
- `globals.css` の `:root` にトークン、`@media (prefers-color-scheme: light)` で
  上書き。dockviewの色も同じトークンに載せ替え済み（`.unibridge-dock`）
- **`data-theme` 属性での上書きが無い**ので、明示的な切り替えには
  セレクタを足す必要がある

## 5. 落とし穴（このリポジトリで繰り返し踏んでいるもの）

- **「ファイルに書いてある値」と「実際に使われる値」は食い違う。** 読み込ませて確かめる
  （今回の2章はまさにこれ。`vpm-registries.json` に書いても vrc-get は見ない）
- 新しい表示を足す時は、**backendが「分からない」と言えるようにしてから画面に出す**
- backendの `done` イベントに `success` を載せ忘れると画面は必ず「失敗」と読む
- 検証で書き換えるファイル（`settings.json`）は**内容をコピーして控える**
