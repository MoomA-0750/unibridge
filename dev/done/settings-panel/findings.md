# Findings — S4a 設定パネル＋VPMリポジトリ管理（実測）

作業機: linux-host / 2026-08-12
決定は `context.md` 3章、進め方は `plan.md`。

---

## 1. 「リポジトリを足しても未照合は解消しない」を実機で確かめた

着手前の想定を、コードを読むだけでなく実際に走らせて確認した。

```
$ vrc-get repo list
dev.nadena.vpm: bd_ (from https://vpm.nadena.dev/vpm.json)

$ cat ~/.unibridge/vpm-registries.json
[{ "name": "bd_", "url": "https://vpm.nadena.dev/vpm.json", ... }]
```

**両方に同じ1件しか無いので、今は症状が出ていなかっただけ。**
`syncAlcomRepos()` が settings.json → `vpm-registries.json` の一方向コピーを
していたため一致していた。逆向き（画面から足したものをvrc-getに教える経路）は
存在しなかったので、**設定画面を素直に作っていたらここで嘘になっていた。**

- vrc-getが書き手であることの裏取り: `vrc-get repo add` を実行すると
  `~/.local/share/VRChatCreatorCompanion/vrc-get/vcc-settings-backup.json` が
  作られ、`settings.json` の更新時刻が変わる

## 2. 一覧の取得は `repo list` ではなく `repo export` を使う

| コマンド | 出力 | 判断 |
|---|---|---|
| `vrc-get repo list` | `dev.nadena.vpm: bd_ (from https://…)` | 表示文面。解析が脆い |
| `vrc-get repo export` | URLが1行ずつ | **こちらを使う** |

名前と localPath は settings.json 側から取る（`loadVccUserRepos`）。
「vrc-getが知っているか」の判定だけを `repo export` に任せる形にした。

## 3. 未照合7件の配布元をすべて特定した

読み取りだけで先に確認した（間違ったURLを登録しないため）。

| リポジトリ | URL | 解消するパッケージ |
|---|---|---|
| lilxyzw | `https://lilxyzw.github.io/vpm-repos/vpm.json` | liltoon / avatar-utils |
| suzuryg | `https://suzuryg.github.io/vpm-repos/vpm.json` | face-emo |
| anatawa12 | `https://vpm.anatawa12.com/vpm.json` | avatar-optimizer |
| Azukimochi | `https://azukimochi.github.io/vpm-repos/index.json` | light-limit-changer / bone-renamer |
| hai-vr | `https://hai-vr.github.io/vpm-listing/index.json` | animation-viewer |

外したURL: `https://vpm.hai-vr.dev/index.json`（到達しない）、
`https://suzuryg.github.io/vpm-repos/index.json`（404）。

**lilxyzw のJSONにはBOMが付いている。** Python の `json.load` は
`utf-8-sig` を指定しないと落ちるが、`Response.json()`（undici）とvrc-getは
どちらもBOMを剥がすので実害は無かった。自前でファイルを読む処理を足すときは注意。

## 4. 受け入れ条件: 未照合7件 → 0件（画面から）

| 段階 | 未照合 | 問題 |
|---|---|---|
| 着手前 | 7 | 8 |
| Azukimochi を1件追加（API直叩き） | 5 | — |
| 同じものを登録解除 | 7 | — |
| 画面から5件すべて追加 | **0** | **1** |

残った問題1件は `io.github.azukimochi.bone-renamer` の
「Packages/ が空」で、これは元からあるディスク側の問題（リポジトリとは無関係）。

副産物:
- **パッケージ名がIDから表示名に変わった**（`jp.lilxyzw.liltoon` → `lilToon`、
  `FaceEmo`、`AAO: Avatar Optimizer`、`Haï ~ Animation Viewer` …）。
  displayNameはレジストリから引くので、未登録だとIDのままだった
- **本物の更新が1件見つかった**（AAO: Avatar Optimizer 1.9.15 → 1.9.17）。
  「更新可能0件」は、比較できていなかっただけだった

## 5. **画面を見て初めて出た不具合**: 直した側の画面が古いままだった

設定パネルでリポジトリを5件登録し、backendは `unresolved: []` を返しているのに、
**VPMパネルは「未照合7件」を出し続けた。** マウント時に一度読んだきりだったため。

一番困る形の嘘（ユーザーが直したのに直っていないように見える）なので、
S4bの「パネルを開いた時に自動更新」を待たずにその場で直した。

- `lib/events.ts`: `unibridge:registries-changed` をwindowに流すだけの薄い仕組み。
  contextで状態を共有しないのは、**2つのパネルが別のグループにいて、
  そもそも開いているとも限らない**ため
- 設定パネルは追加・解除の両方で流す（解除で照合できなくなる側も同じ問題になる）
- 再検証: リポジトリを全部消して画面を開き直し、左にVPM・右に設定を並べて
  1件追加 → **左が7→5にその場で変わった**

## 6. テーマ: `@media (prefers-color-scheme)` をCSSから外した

`globals.css` は `:root`（ダーク）と `:root[data-theme="light"]` の2つだけを持つ。
「端末に合わせる」の解決は**描画前に走るスクリプト**が行い、必ず
`light` / `dark` のどちらかを属性に立てる。

理由: メディアクエリを残すと**同じ色の組を2か所に持つ**ことになる。
このリポジトリはライトの配色を一度作り直しているので、片方だけ直し忘れる形は
作らないほうがいい。

- スクリプトは `<body>` の先頭。`next/script` の `beforeInteractive` は
  ルートレイアウトの `<body>` 末尾に置く前提（Next 16.2.12のドキュメント）なので
  この用途には使えない
- `<html suppressHydrationWarning>` が要る。サーバーの返すHTMLに属性は無い
- OSの切り替えへの追従は `ThemeWatcher` が `matchMedia` で拾う
  （メディアクエリを外したので、これが無いと追従が止まる）
- 検証: 3択すべて切り替わる／リロードしてもライトのまま／
  コンソールにhydration警告なし

**検証中の注意**: `computer` の `screenshot` は切り替え直後に古いフレームを返した
（計算済みスタイルは `--background: #eceef2` なのに画面は暗いまま写る）。
`zoom` は毎回描き直すので、こちらで確認した。

## 7. vrc-getが無い環境のフォールバック

`PATH` からvrc-getを外し、`UNIBRIDGE_CONFIG_DIR` と `HOME` を分けた
別プロセス（:3099）で確認した。

- 一覧は組み込み2件のみ、`vrcgetAvailable: false`
- 追加すると `vpm-registries.json` に書かれ、`source: "unibridge-only"` になる
- ログに「vrc-get が見つからないため、unibridge の一覧にのみ追加します
  （この状態ではパッケージの更新可否の判定には使われません）」が出る
- 削除も効く

## 8. 検証で触ったもの（控えと復帰）

| 対象 | 控え | 最終状態 |
|---|---|---|
| `~/.local/share/VRChatCreatorCompanion/settings.json` | scratchpadにコピー | **リポジトリ5件が増えた**（ユーザーの意図どおり。元は bd_ のみ） |
| `~/.unibridge/vpm-registries.json` | scratchpadにコピー | 変更なし（bd_ の写しが残っている。一覧では settings.json 側が優先されるので二重には出ない） |
| `sample-avatar-testproj/Packages/vpm-manifest.json` | scratchpadにコピー | 変更なし（インストール操作はしていない） |
