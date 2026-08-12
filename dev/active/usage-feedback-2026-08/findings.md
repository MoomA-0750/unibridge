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

## 7. 環境の確認（S1・S2の前提）

- **プロジェクトを切り替えても常駐Unityはその場では落ちない。**
  `setCurrentProject` はウォッチャーを切り替えるだけで、常駐は次に
  Unityを使う操作が来た時に「プロジェクトが切り替わったため」落ちる。
  放置した場合はアイドル10分で落ちる
- `PROJECTS_ROOT`（`~/Documents/git-cloned`）直下に実在する4つ:
  `.unibridge-history/` `.unibridge-thumbnails/` `.unibridge-state.json`
  `.unibridge-vpm-registries.json`
