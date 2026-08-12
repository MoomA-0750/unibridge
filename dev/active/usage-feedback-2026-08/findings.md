# Findings（使用メモからの指摘）

## 2026-08-12

検証環境: gco / backend `:3001`（`pnpm dev:backend`）/ Redis は `docker compose`。
検証用プロジェクト: `~/Documents/git-cloned/plum-avatar-testproj`（および素の `gco-testproj`）。

---

## 1. 「レジストリ更新で[失敗]」は表示だけの問題だった

更新自体は成功していた（ユーザーのメモも「実際には更新は成功しているのか
アップデート情報などは拾われていた」と書いている）。

原因は `POST /api/vpm/registries/update-cache` の `done` イベントが
`{"method":"vrc-get"}` しか返しておらず、**`success` が入っていなかった**こと。
`VpmPanel.tsx` は `if (!result.success)` で判定するので、成功しても必ず
`[失敗] unknown error` と出る。`vrc-get update` 自体は gco で exit 0（実測）。

直したあと:

```
event: done
data: {"success":true,"method":"vrc-get"}
```

HTTPフォールバック側にも `success: fail === 0` を入れた（1件でも取れなければ
成功とは言わせない）。

## 2. 指摘の裏に、もっと大きい嘘があった

`vrc-get outdated --json-format 1 --offline` を gco で直接叩いた結果:

```
e: latest version for package jp.suzuryg.face-emo not found.
e: latest version for package com.anatawa12.avatar-optimizer not found.
e: latest version for package io.github.azukimochi.light-limit-changer not found.
e: latest version for package jp.lilxyzw.liltoon not found.
e: latest version for package dev.hai-vr.animation-viewer not found.
e: latest version for package io.github.azukimochi.bone-renamer not found.
e: latest version for package jp.lilxyzw.avatar-utils not found.
[{"package_name":"nadena.dev.ndmf",...},{"package_name":"nadena.dev.modular-avatar",...}]
exit=0
```

**vrc-getは「見つからない」を stderr に出して exit 0 で終わる。**
unibridgeは stdout しか読んでいなかったので、7件を黙って捨てて
「更新可能 2」と表示していた。**分からないものを0として数えていた**ことになる。

`vrc-get repo list` が返すのは1つだけ:

```
dev.nadena.vpm: bd_ (from https://vpm.nadena.dev/vpm.json)
```

つまり lilToon・face-emo 等は**どのリポジトリにも登録されていない**状態で入っている。
`~/.local/share/VRChatCreatorCompanion/settings.json` の `userRepos` も bd_ のみ
（`Repos/` に `vrc-official.json` などのキャッシュはあるが登録はされていない）。

直したあとの `GET /api/vpm/status`（実測）:

```
engine vrc-get installed 11 updatable 2 unresolved [7件]
```

`problems` に `no-registry` として7件並び、画面のツールバーにも「未照合 7」が出る。

## 3. 「すべて更新」が失敗する理由は2章と同じ根

ユーザーが見たログ:

```
Error: Command failed: vrc-get upgrade --project /…/plum-avatar-testproj --yes
no matching package not found
```

`vrc-get upgrade --help` のとおり NAME は省略可だが、**省略すると依存全体を対象にする**。
2章の7件が引けないため、その時点で中断し、**更新できるはずの2件も更新されない**。

`vrcgetUpdate()` を「`outdated` で新版が確定したものだけを名指しで `upgrade`」に変更した。
照合できなかったものは `unresolved` として返し、ログに `[注意]` として出す。
1件失敗しても残りは続行し、`done` に `failed` を載せる。

**実走は未検証**（プロジェクトを実際に書き換えるため、ユーザーの合図待ち）。
対象は ndmf 1.14.1→1.14.4 と modular-avatar 1.17.1→1.18.1。

## 4. GitなしプロジェクトのHTTP 500

`routes/git.ts` は `git status` の失敗をそのまま投げていたので、Gitでない
プロジェクトでは `APIエラー (HTTP 500) Internal Server Error` と出ていた。
**壊れているのではなくGitリポジトリでないだけ**なので状態として返す。

`gco-testproj`（`.git` 無し）で実測:

```
GET /api/git/local/status   → 200 {"isRepo":false,"branch":null,"remotes":[],"files":[]}
GET /api/git/local/branches → 200 {"isRepo":false,"branches":[]}
```

`plum-avatar-testproj`（`.git` あり）は `{"isRepo":true,"branch":"master",…}` で従来どおり。
画面は「Gitリポジトリではありません」と出し、Pull/Pushを無効にする。
`git init` と `.gitignore` の生成は未実装（`tasks.md` S7）。

## 5. Hierarchyの行が名前の文字部分しか押せなかった

`.hierarchyName` が `padding: 0` の素のボタンで、右側の余白と
コンポーネント数のバッジは行の中の**押せない領域**だった。
ボタンを `flex: 1` にしてバッジもボタンの中に入れ、行の中に押せない場所を無くした。
（トグルの▸だけは別ボタンのまま。開閉と選択は別操作なので）

## 6. プロジェクトパネルだけ枠が二重だった理由

`Panel`（Phase 1の枠付きコンポーネント）を**まだ使っていたのはこのパネルだけ**だった。
dockview導入時に他のパネルは `fileBrowser` ＋ ツールバーの形に移ったが、
ProjectPanelだけ移行から漏れていた。結果、dockviewのタブに「プロジェクト」と
出ているうえに、中でもう一度ヘッダ付きの枠が出ていた。

他と同じ形にして、`Panel.tsx` と `.panel*` / `.disabledNote` のCSSを削除した
（他に参照は無し。`eslint` の `jsx-a11y` 警告も一緒に消えた）。

## 8. 「すべて更新」の実走で、直したはずの側にバグが出た

控え: `~/backup-verify/vpm-update-all-2026-08-12/`（`Packages/` 丸ごと 6619ファイル・95MB）。
`Packages/` はgit管理下だが**44件の未コミット変更がある**ので、`git checkout` では
検証前に戻せない。コピーで控えた。

1回目の実走:

```
[vrc-get] vrc-get upgrade nadena.dev.modular-avatar 1.18.1 …
upgraded nadena.dev.modular-avatar to 1.18.1
upgraded nadena.dev.ndmf to 1.14.4          ← 依存として一緒に上がった
[vrc-get] vrc-get upgrade nadena.dev.ndmf 1.14.4 …
nothing to do
[失敗] nadena.dev.ndmf: Command failed: …   ← 成功しているのに失敗と報告
```

**vrc-getは「nothing to do」を非ゼロで返す。** 1件更新すると依存も一緒に上がるので、
素直にループすると**上がりきったものを失敗として報告する**。直したばかりの
「成功を失敗と表示する」のと同じ種類の嘘を、自分で作っていた。

対策は**1件終わるごとに `outdated` を引き直し、残りから外す**こと。
メッセージの文面（"nothing to do"）で判定すると文面が変わったときに壊れる。

控えから戻して再実行:

```
{"success":true,
 "updated":[{"id":"nadena.dev.ndmf","version":"1.14.4"},
            {"id":"nadena.dev.modular-avatar","version":"1.18.1"}],
 "failed":[], "unresolved":[7件]}
```

依存で一緒に上がる経路も手で確認した（`modular-avatar` を単体で更新 → その後の
`outdated` が `[]` → `ndmf` は残りから外れる、が成立する）。
実行後の `/api/vpm/status` は `更新可能 0 / 未照合 7 / インストール済み 11`。

## 9. 設定ファイルの `~/.unibridge/` への移行（S2）

構造は平らにした。履歴もサムネイルも**中で既にプロジェクト別に分かれている**ので、
さらに `projects/<id>/` で切ると二重になる。

```text
~/.unibridge/
├── history/<id>/            （旧 PROJECTS_ROOT/.unibridge-history）
├── thumbnails/<id>.png      （旧 .unibridge-thumbnails）
├── state.json               （旧 .unibridge-state.json）
└── vpm-registries.json      （旧 .unibridge-vpm-registries.json）
```

移行は起動時に自動。**コピー → 中身の一致を確認 → 旧い方を消す**の順で、
移動（rename）は使わない。履歴は「戻せる」ことが売りなので、
移行の途中で落ちて失うと機能そのものが嘘になる。

実機（gco）での結果: 47件の履歴・3件のサムネイル・状態・レジストリがすべて移り、
旧い場所の4つは消えた。移行後に `GET /api/history` が47件を返し、
サムネイルは200、レジストリ一覧も3件のままであることを確認した。

一時ディレクトリでの4通りの確認:

| 状況 | 結果 |
|---|---|
| まっさら（旧いものが無い） | 何もしない。`~/.unibridge`も作らない |
| 旧い場所にある | 移して旧い方を消す |
| もう一度呼ぶ | 何も起きない（冪等） |
| 新旧どちらもある | **混ぜずに旧い方を残し**、警告を出す |

`saveState`・`saveUserRegistries` は書き込み前に親ディレクトリを作る
（以前の親は`PROJECTS_ROOT`で必ず存在したが、`~/.unibridge`は無いことがある）。

### 手順の反省

`tsx watch` が動いたままbackendのコードを保存したため、**控えを取る前に
移行が走った**。コピー → 確認 → 削除の順にしてあったので実害は無かったが、
「置き場を変える」類の変更をする時は先にdevサーバーを止めること。

## 10. パネルを出す導線と複数枚（S3）

### dockview側で分かったこと

- `api.addPanel({ id })` の **IDはパネル1枚の識別子**で、種類（`component`）とは別。
  今までは種類名をそのままIDにしていたので**同じ種類を2枚出せなかった**。
  1枚目は種類名のまま（`files`）、2枚目から `files-2` と採番する形にした。
  1枚目のIDを変えていないので、初期レイアウトも `primaryId` もそのまま効く
- **`DockviewDefaultTab` は名前しか出せない。** 実装が `title` を自前で描いていて
  `children` を見ないので、アイコンを足すには自前のタブを書くしかない
  （`tabComponents` に登録して `addPanel({ tabComponent })` で指定する）。
  中クリックで閉じる挙動は標準タブが持っていたので同じものを入れてある
- タブの名前は `panel.api.setTitle()` で変えられる。変更は
  `api.onDidTitleChange` を購読しないとタブに反映されない
- アイコンはインラインSVG＋`stroke="currentColor"`。dockviewが選択中/非選択で
  文字色（`--dv-*-tab-color`）を変えるので、色の指定を足さなくても追従する

### 構成

| ファイル | 役割 |
|---|---|
| `components/panels.tsx` | 種類・中身・アイコン・初期レイアウト（`MANAGE_PANELS`／`EDITOR_PANELS`） |
| `components/DockviewShell.tsx` | 器。採番と配置 |
| `components/PanelTab.tsx` | タブ（アイコン＋名前＋閉じる） |
| `components/PanelMenu.tsx` | ヘッダの「パネル」メニュー |
| `context/PanelHostContext.tsx` | ヘッダ（dockviewの外）とシェルの橋渡し |

ヘッダにはdockviewのapiではなく**「パネルを足す関数」だけ**を預けている。
apiを直接配ると採番と配置のルールがヘッダ側に漏れる。

### 画面での確認（1280px幅・403px幅）

| 見たところ | 結果 |
|---|---|
| メニューから増やせるか | ○（両方の幅で。増やした側がアクティブになる） |
| タブのアイコンと名前 | ○（種類ごとのアイコン。ファイルは `Library` `Editor` のように現在地が出る） |
| スマホ幅（≤800px） | ○（1グループに畳まれ、ヘッダは2段に折り返す。横スクロールなし） |
| 初期表示のタブ | ○（PC幅=プロジェクト左＋ファイルがアクティブ、スマホ幅=プロジェクト） |

## 11. 画面で見て初めて出た不具合（Reactのkey重複）

`VpmPanel` の問題一覧が `key={p.id}` だったが、**2章で `no-registry` を足したことで
1つのパッケージが2つの問題を持つようになった**（実機の
`io.github.azukimochi.bone-renamer` が「中身が空」と「更新を確認できない」の2件）。
Next.jsのdevオーバーレイが `Encountered two children with the same key` を出していた。

どちらの問題も別々に本当のことなので**両方出したまま**、keyを
`${p.id}:${p.health}` にした。ビルドもlintも通っていて、
**画面を見るまで気づけなかった**類の不具合。

なおこの時の表示は「インストール済み 11 / 更新可能 0 / 未照合 7 / 問題 8」で、
2〜3章の直しとS2の移行が実際に効いていることも同時に確認できた。

## 7. 環境の確認（S1・S2の前提）

- **プロジェクトを切り替えても常駐Unityはその場では落ちない。**
  `setCurrentProject` はウォッチャーを切り替えるだけで、常駐は次に
  Unityを使う操作が来た時に「プロジェクトが切り替わったため」落ちる。
  放置した場合はアイドル10分で落ちる
- `PROJECTS_ROOT`（`~/Documents/git-cloned`）直下に実在する4つ:
  `.unibridge-history/` `.unibridge-thumbnails/` `.unibridge-state.json`
  `.unibridge-vpm-registries.json`
