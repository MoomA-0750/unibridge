# Findings（使用メモからの指摘）

## 2026-08-12

検証環境: linux-host / backend `:3001`（`pnpm dev:backend`）/ Redis は `docker compose`。
検証用プロジェクト: `~/Documents/git-cloned/sample-avatar-testproj`（および素の `gco-testproj`）。

---

## 1. 「レジストリ更新で[失敗]」は表示だけの問題だった

更新自体は成功していた（ユーザーのメモも「実際には更新は成功しているのか
アップデート情報などは拾われていた」と書いている）。

原因は `POST /api/vpm/registries/update-cache` の `done` イベントが
`{"method":"vrc-get"}` しか返しておらず、**`success` が入っていなかった**こと。
`VpmPanel.tsx` は `if (!result.success)` で判定するので、成功しても必ず
`[失敗] unknown error` と出る。`vrc-get update` 自体は linux-host で exit 0（実測）。

直したあと:

```
event: done
data: {"success":true,"method":"vrc-get"}
```

HTTPフォールバック側にも `success: fail === 0` を入れた（1件でも取れなければ
成功とは言わせない）。

## 2. 指摘の裏に、もっと大きい嘘があった

`vrc-get outdated --json-format 1 --offline` を linux-host で直接叩いた結果:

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
Error: Command failed: vrc-get upgrade --project /…/sample-avatar-testproj --yes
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

`sample-avatar-testproj`（`.git` あり）は `{"isRepo":true,"branch":"master",…}` で従来どおり。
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

実機（linux-host）での結果: 47件の履歴・3件のサムネイル・状態・レジストリがすべて移り、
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

---

## 2026-08-14

## 12. Inspectorを独立したパネルにした（小粒1つ目、p.48）

決定は `context.md` 3章のD5〜D7。

### 12-1. いちばん大事なのは配置ではなく**状態の置き場**

`HierarchyPanel.tsx` は1877行でリポジトリ最大のファイルだった。ツリー・
「隠しているもの」一覧・追加/削除・Inspectorが1枚のパネルに同居していて、
状態も全部そのコンポーネントの中にあった。

**Inspectorを別のパネルにすると、状態をそこに置いたままにはできない。**
dockviewはタブを切り替えるとパネルをアンマウントする（`ProjectWorkspace` に
既に書いてある通り）。つまり

- 未保存の編集は**Inspectorのタブから離れた瞬間に黙って消える**
- 選択中のGameObjectも消えるので、戻ってくると何も選ばれていない

`UploadContext` を外に出したのと同じ理由で、`HierarchyProvider` を作って
`ProjectWorkspace` に置いた。分割後:

| ファイル | 行 | 役割 |
|---|---|---|
| `context/HierarchyContext.tsx` | 914 | 状態と操作（ツリー取得・選択・保存・追加・削除・戻す・巻き戻し後の取り直し） |
| `components/InspectorPanel.tsx` | 603 | プロパティの描画と保存バー |
| `components/HierarchyPanel.tsx` | 464 | ツリー、隠しているもの一覧、構造の変更 |
| `lib/inspector.ts` | 169 | 両方から引かれる値まわり（`validateEdits` は保存側、`AXIS_LABELS` 等は描画側） |

`lib/inspector.ts` を作ったのは、**パネルとcontextが互いを参照するのを防ぐため**。
`validateEdits` を `InspectorPanel` に置くと、保存する `HierarchyContext` が
パネルをimportすることになる。

### 12-2. ついでに直った: タブを行き来するたびにUnityが走っていた

分割前は、パネルがマウントするたびに `loadScenes` / `loadPrefabs` /
`loadHierarchy` を呼んでいた。dockviewはタブを切り替えるとアンマウントするので、
**Hierarchyタブとプレビュータブを行き来しただけで毎回Unityにダンプを頼んでいた。**
状態がcontextに移ったので、取得は `ensureLoaded()` で初回だけにした。

取りに行くきっかけを**providerではなくツリーの表示**に紐づけてあるのは、
providerがページを開いた時点で立つため。providerで取ると、Hierarchyを
閉じたレイアウトを使っている人の常駐Unityまで起こしにいくことになる。

### 12-3. 画面で見て直したこと: 左列の50/50でツリーが8行に切れた

dockviewの `direction: "below"` は既定で**半分ずつ**に割る。実測（高さ1000px弱の
ウィンドウ）でHierarchyのツリーが8行で切れた。ツリーはいちばんスクロールする
場所なので、積んだ2枚目に `initialHeight` を渡して6:4にした（12行出るようになった）。
呼び出した人が動かせるし、その状態はレイアウトとして保存できる。

### 12-4. 保存したレイアウトは壊れない（確認）

`layoutRejectReason` は**知らない種類が入っていたら断る**という向きの検査なので、
種類が1つ増えても既存の保存済みレイアウトはそのまま当たる。
当てた場合Inspectorは並ばないが、ヘッダの「パネル」メニューから開ける。

### 12-5. `osascript` でのキー送信はこのMacでは使わないこと

画面を撮り直すのに `tell application "System Events" to keystroke "r" using command down`
を使ったら、アクセシビリティ権限の確認で**返ってこなくなった**（120秒でタイムアウト）。
`open <URL>` で開き直す方でよい。
（`osascript` でUnityを終了させられなかったのと合わせて2件目）

## 13. キーボードショートカット（小粒2つ目、p.11）

使用メモがVaultにありこのMacから読めなかったので、**4つとも入れるかを
ユーザーに選んでもらった**（2026-08-14、全部入れる）。

| キー | 何が起きるか |
|---|---|
| Ctrl / Cmd + S | Inspectorの変更を保存 |
| Esc | Inspectorの変更を破棄（**2回押す**） |
| ↑ ↓ ← → | Hierarchyのツリーを移動・開閉 |
| / または Ctrl / Cmd + F | 今見ているパネルの検索欄へ |
| Ctrl + 1〜9 | パネルを切り替え |

### 13-1. **Cmd+数字は使えない**

macOSのブラウザは Cmd+1〜9 を自分のタブ切り替えに予約していて、
ページ側の `preventDefault` が効かない。Ctrlなら空いているのでそちらにした
（Windows/LinuxのChromeではCtrl+数字がタブ切り替えなので、あちらでは競合する。
実機が無いので直していない）。

判定に `e.key` ではなく `e.code` を使っているのは、日本語入力の状態や
修飾キーの絡みで `key` が数字以外になることがあるため。

### 13-2. Escで一発で破棄しない

**Undoが無い。** 打ち込んだ値を戻す手段が無いのに、Escは「今開いているものを
閉じる」つもりで押されるキーでもある。GameObjectの削除を2段階にしたのと
同じ扱いにして、1回目は「もう一度Escを押すと◯件の変更を破棄します」を出すだけにした。

構えた状態は**真偽値ではなく「構えた時点の件数」で持っている。**
真偽値だと、保存や巻き戻しで変更が消えたあとに構えたままになり、
それを消しに行くeffectが要る（`react-hooks/set-state-in-effect` に怒られる形になる）。
件数なら、保存・巻き戻し・追加の編集のどれが起きても自動的に外れる。

ドロップダウンや絞り込み欄の中のEscは `stopEnterPropagation` が止める。
Reactの合成イベントの `stopPropagation` はネイティブ側の伝播も止めるので、
`document` に付けたショートカットまで届かない（Enterで踏んだ問題と同じ形）。

### 13-3. ツリーを入れ子の `<ul>` から**平らな一覧**にした

↑↓で動くには「次に見えている行」が要る。木のままだと押すたびに辿り直すことになる。
`flattenVisible()` で開いているところだけを1枚のリストにした。
見た目は変わらない（字下げは元から `depth * 16` のinline styleで、
入れ子の `<ul>` は箇条書きの点を消していただけだった。CSSの
`.hierarchyChildren` は消した）。

**開閉の状態は「開いているIDの集合」ではなく「既定からの差分」で持つ。**
既定は深さ2未満だけ開いた状態で、集合にすると取り直すたびに種を蒔き直すことになり、
**ユーザーが自分で開いた場所が「更新」を押すたびに閉じる**。
差分なら既定の規則を変えずに上書きだけ覚えられる。
置き場はprovider側なので、タブを切り替えて戻っても開いたままになった。

Enter / Space は**書いていない**。行そのものが `<button>` なので、
ブラウザが最初からその2つでクリックを起こす。
開閉ボタンは `tabIndex={-1}` にした（Tabで止まると1つのGameObjectにつき2回押すことになる）。

### 13-4. 「今見ているパネル」は**フォーカスの位置**で決める

dockviewのDOM構造（クラス名）に依存すると、dockviewを上げた時に
黙って効かなくなる。`useSearchShortcut(ref)` は、フォーカスが自分の
コンテナの中にある時だけ働く。

飛ばす先は `data-search` の付いた最初の入力欄。**位置ではなく印で拾う**のは、
Inspectorのように検索欄が「開いた配列の数だけ増える」画面があるため。

**飛ばす先が無いパネルでは `preventDefault` しない。** Cmd+Fはブラウザの
検索なので、こちらが使わないなら渡す。

### 13-5. 押せることを画面に書く

ショートカットは押した時に何かが出るわけではないので、**どこにも書かないと
無いのと同じ**。設定パネルに一覧を置いた（設定できる項目ではないが、
設定パネルは既に「この画面のことを知りたい時に開く場所」になっている）。
保存バーにも「Ctrl / Cmd + S でも保存できます」を1行出している。

## 14. プロジェクトの新規作成（小粒3つ目、p.22-23）

### 14-0. 【訂正】使用メモは**このMacにある**。`p.NN` は行番号

`~/Documents/git-cloned/Obsidian-Vault/Inbox/Unibridge-使用メモ.md`。
`PROJECTS_ROOT` の中にあるので、`find ~` が `ghostty-reference`（15GB）を
掘っている間にタイムアウトして「無い」と誤認した。**`find ~` で探して
出てこなかったことを『無い』の根拠にしない。**

`p.11` `p.22-23` `p.48` は**ページではなく行番号**（全52行）。

これで分かったこと:

- **11行目**「キーボードショートカット対応が欲しい / 具体的にはShift+クリックで
  複数選択ができるとか」。**具体例はShift+クリックだけで、それはS7で実装済み。**
  残りは開いた要望なので、13章の4つは妥当（ユーザーが選択済み）
- **23行目**「アバター、ワールド(U#/graph)の2つを選択肢とする」
- **48行目**「Inspectorは独立したパネルで欲しい」（12章の通り）

### 14-1. 作り方: Unityに空で作らせて vrc-get でSDKを入れる

**`vrc-get` にプロジェクトを作るコマンドは無い**（install / resolve / repo 系だけ）。
このMacにVCC/ALCOMのテンプレートも無い。ユーザーの選択で、雛形は抱えずに

1. `Unity -batchmode -force-metal -createProject <path> -quit`
2. `vrc-get install com.vrchat.avatars`（または `com.vrchat.worlds`）
3. Unity側スクリプト（`UnibridgeTools.cs` / `UnibridgeUpload.cs`）を配置

とした。雛形を置くとSDKのバージョンがそこに焼き付き、古いまま配り続けることになる。

`-createProject` は `-executeMethod` を伴わないので `unity/process.ts` の
`runUnityJob` は使えない（あちらは常駐と「今のプロジェクト」が前提）。
`projects/create.ts` で自前に起動している。Xvfbの分岐と `graphicsApiArg` は
同じものを通す。

**常駐Unityは先に落とす。** ライセンス上は同時に動くが、1本2GBを作成中だけ
2本立てる意味がない（VPM操作・ファイル書き換えと同じ扱い）。

### 14-2. 実測（M1 Mac）

| | 実測 |
|---|---|
| アバター（初回） | **28.2秒**（Unity 12.3秒 + vrc-get 約15秒）/ 53MB |
| ワールド（キャッシュが温まった後） | **12.8秒** / 182MB |

UIの注意書きに「初回は数分かかります」と書いていたが、**測ったら28秒だった**ので
「実測30秒ほど」に直した。**測る前に書いた見積もりをそのまま画面に出さないこと。**

### 14-3. 【実測して見つけた不具合】ワールドにUdonSharpを足したら壊れた

メモの「ワールド(U#/graph)」を「U#とgraphの両方が使えるようにする」と読んで、
`com.vrchat.worlds` に加えて `com.vrchat.udonsharp` も入れるようにした。**間違い。**

- `com.vrchat.worlds` 3.10.4 は**UdonSharpを同梱している**
  （`Packages/com.vrchat.worlds/Integrations/UdonSharp/` を実機で確認）。
  単体の `com.vrchat.udonsharp`（1.1.9）は昔の配り方
- そこに単体版を入れようとすると、`vrc-get install` は
  **「追加します」と出したうえで終了コード0のまま何もしない。**
  `vpm-manifest.json` の `dependencies` にだけ書き足して `locked` には入れず、
  `Packages/` にもフォルダを作らない
- 結果、**作ったばかりのプロジェクトが「マニフェストは言っているのに
  実体が無い」状態**で出来上がる。これは**VPMパネルが問題として拾う状態**
  （`vpm_folder_missing`）。「作れました」と言った直後に、自分のアプリが
  そのプロジェクトを壊れていると言う

さらに悪いことに、一度この状態になると次からは
`vrc-get install com.vrchat.udonsharp` が **`nothing to do` で終了コード1**
になる（`dependencies` には既に居るため）。直すには手でマニフェストを削るしかない。

**直したこと2つ:**

1. ワールドも `com.vrchat.worlds` 1つだけにした（それでU#もgraphも使える）
2. **入ったことを見てから成功と言う。** インストール後に
   `Packages/<id>` の存在を確認し、無ければ `project_create_sdk_missing` で落とす。
   `vrc-get` が終了コード0で何もしないことがある以上、**終了コードだけを
   信じてはいけない**（「更新可能◯件」で照合できなかった分を黙って落としていたのと
   同じ形。`findings.md` 2章）

### 14-4. 残っている穴: **作ったプロジェクトにシーンが無い**

`-createProject` はUnity Hubのテンプレートを通らないので、`Assets/` には
Unibridgeのスクリプトしか入らない（`SampleScene.unity` が無い）。

そのため作った直後のプロジェクトは、Hierarchyパネルが「シーンが見つかりません」、
プレビューは撮れず、アップロードもできない。**unibridge側にシーンを作る機能が
無い**ので、ユーザーはUnityのGUIを開くしかない — ブラウザで完結させるという
この道具の前提から外れる。

要望（23行目）は「新規作成ができると嬉しい / 2つを選択肢とする」までで、
シーンの話は書かれていない。**スコープを勝手に広げず、ユーザーの判断待ちにする。**

### 14-5. 一度だけSSEが返ってこなかった（再現せず）

3回目の実行で、`rm -rf`（182MB）に続けて投げたリクエストが10分返らなかった。
プロジェクト自体は正しく出来上がっていた。その後の実行は12.8秒で
`done` まで届いており**再現していない**ので、原因は特定できていない。
**再現したらここに追記すること。**

（`curl > file` は `-N` を付けてもstdioのバッファに載るので、
killすると受信済みの行が消える。測る時は `| tee` を挟むこと）

## 15. シーンの新規作成（14-4の穴を埋めた）

ユーザーの依頼で、14-4に書いた「作ったプロジェクトにシーンが無い」を埋めた。

### 15-1. 入れたもの

| 層 | 内容 |
|---|---|
| Unity C# | `UnibridgeTools.CreateScene`（`-scenePath`）。常駐のディスパッチにも登録 |
| backend | ジョブ `scene-create` と `POST /api/scenes` |
| 新規作成 | SDKを入れたあとに `Assets/Scenes/SampleScene.unity` を作る |
| frontend | Hierarchyパネルの「シーンを作る」。**シーンが0枚のときは最初から開いておく** |

**壊さないための断り方を3つ入れた。**

- **すでにあるシーンは絶対に潰さない**（Unity側とbackend側の両方で見る）。
  これは「作る」操作であって「置き換える」操作ではない。上書きを許すと、
  名前を打ち間違えただけで作業中のシーンが白紙に戻る（戻す手段はGitパネルだけ）
- **開いているシーンに未保存の変更があるなら何もしない。**
  `NewScene(..., Single)` は今開いているシーンを閉じるので、
  進むと保存していない編集を黙って捨てる。常駐Unityは画面が見えないぶん
  こちらで気をつけるしかない
- **プロジェクトの外に書かせない**（`Assets/` の下・`.unity` で終わる・`..` を含まない）。
  `Assets/../../evil.unity` が400で断られることを実測した

### 15-2. 【実測して見つけた不具合】`-createProject` のプロジェクトでは**SDKがコンパイルできない**

シーン作成を足して最初に流したら `Scripts have compiler errors.` で止まった。
**私のC#ではなく、VRChat SDK側**だった:

```
Packages/com.vrchat.base/Editor/VRCSDK/**/Tests/*.cs: error CS0246:
  The type or namespace name 'NUnit' could not be found
```

SDKにはテストが同梱されていてNUnit（＝Unity Test Framework）を参照している。
ところが `-createProject` で作ったプロジェクトの `Packages/manifest.json` は
**`com.unity.modules.*` しか持たない**（Unity Hubのテンプレートを通らないため）。

**14章の時点では見つからなかった。** あの時はUnityを1回しか起動しておらず、
コンパイルが必要な場面が無かったから。**「作れた」と「使える」は別**で、
シーンを作ろうとして初めてUnityにコンパイルさせたことで表面化した。

直し方は**推測せず、実機のVCC製プロジェクトの `manifest.json` を写した**
（`.gitignore` の雛形でやったのと同じ。`dev/done/git-panel/`）:

```
com.unity.feature.development  1.0.1   ← これがTest Frameworkを連れてくる
com.unity.textmeshpro          3.0.6
com.unity.timeline             1.7.5
com.unity.ugui                 1.0.0
```

`com.unity.collab-proxy`（Unity Version Control）だけは外した。
unibridgeはgitを使うので、入れても使われないまま起動時間を延ばすだけ。

### 15-3. 所要時間が大きく振れる

Unityを**2回**起動する（1回目は空のプロジェクト、2回目はシーン作成。
`UnibridgeTools` は1回目の時点でまだ置かれていないので、1回で済ませられない）。

| | 実測 |
|---|---|
| 14章の時点（パッケージ・シーンなし） | 28.2秒 |
| シーン作成込み | **6分25秒**（うち `-createProject` が243.9秒） |

同じ `-createProject` が9.3秒の回と243.9秒の回がある。**原因は特定できていない**
（パッケージの取り込みは後の工程なので説明にならない）。画面の注意書きは
「30秒〜6分半と大きく振れます」と実測の幅のまま出した。
**測る前の見積もりを画面に出さない**（14-2で一度やった）。

### 15-4. 気づいたが直していないこと（既存の挙動）

別のプロジェクトを開いた直後、Hierarchyパネルの見出しに
**前のプロジェクトのシーンのパス**が出ていた（`Scene: Assets/Scene/base 1.unity`）。
`GET /api/hierarchy` が「最後にダンプされたJSON」を1つだけ持っていて、
プロジェクト別になっていないため。**Inspectorの分離より前からある挙動**で、
今回の変更とは関係ない。画面が嘘をつく類なので記録しておく。

### 15-5. 実機での確認（Chrome + CDP）

このセッションから**ブラウザを操作できるようになった**（下の16章）。
確認したこと:

- 新規作成したプロジェクトに `SampleScene`（Main Camera と Directional Light）が
  でき、シーンのドロップダウンに出る
- Hierarchyパネルの「シーンを作る」で2枚目（`Second.unity`）が作れ、
  一覧に増え、「作りました」が出る
- すでにある名前 → 409 `scene_exists` / `.txt` → 400 / `..` を含む → 400

## 16. ブラウザを操作できるようになった（CDP）

これまで「クリックとキー入力ができない」ことを理由に、画面の確認をユーザーに
頼んでいた。2026-08-14、**Chrome DevTools Protocol で駆動できるようにした。**

```bash
# ユーザーが使っているChromeとは別インスタンス（プロファイルを分ける）
"/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary" \
  --remote-debugging-port=9222 --user-data-dir=<scratchpad>/chrome-profile \
  --no-first-run --no-default-browser-check
```

**すでに起動しているChromeには繋げない**（`--remote-debugging-port` は
起動時にしか効かない）。ユーザーのセッションを畳ませないために、
プロファイルを分けた別インスタンスを立てる。

ドライバは `scratchpad/cdp.mjs`（Node標準の `WebSocket` だけで書ける。依存なし）。
`eval` / `click` / `key` / `text` / `shot` / `goto`。
`click` は `.click()` ではなく `Input.dispatchMouseEvent` にしてある
（Reactのフォーカスと `:focus-visible` まで本番と同じ経路を通すため）。

### 16-1. 踏んだ罠: キーの `code` を間違えると「機能が効いていない」と誤読する

Ctrl+1〜9 を試して「効かない」と判断しかけたが、**テスト側の不備**だった。
CDPに `code: "Key6"` を送っていて、アプリ側は `code === "Digit6"` を見ている。
`Digit6` を送ったら通った。

`/` も同様に `code: "Slash"` が要る。**`key` だけ送って動くかどうかは
アプリ側が `key` と `code` のどちらを見ているかで変わる。**

### 16-2. これで確認できたこと（12・13章の積み残し）

| | 結果 |
|---|---|
| ツリーの行を押すとInspectorに出る | **出た**（Body → Transform / SkinnedMeshRenderer、26行） |
| ↑↓ で行を移動 | Body → Body_base → Bra → Body_base |
| ← で畳む / → で開く / もう一度→で最初の子へ | 26行→25行→26行→Hips |
| 保存バーとその案内 | `Save changes (1) / Discard / Ctrl / Cmd + S also saves` |
| Escを1回 | `Discard for real` と `Press Esc again to discard 1 change(s)` に変わる |
| Escを2回 | 破棄され保存バーが消える |
| **Cmd+S** | **実際に保存された**（`base 1.unity` に `m_LocalRotation` が書かれた。控えから戻してsha256一致を確認） |
| Ctrl+6 / Ctrl+4 | Git / Upload に切り替わる |
| `/`（ツリーにフォーカスがある状態） | `data-search` の付いた絞り込み欄にフォーカスが移る |

**検証で書き換えた `base 1.unity` は控えから戻し、sha256の一致と
`git status` が空であることを確認した。**

## 17. 「前回Unityが異常終了しました」のダイアログの原因（2026-08-14）

ユーザーから「Unityが開くたびにこのポップアップが出る」（macOSの
"The last time you opened Unity, it unexpectedly quit while reopening windows"）
という報告。**unibridgeの不具合だった。**

### 17-1. 追い方

macOSのダイアログは「アプリがクラッシュした」という記録に対して出る。まず現物を見る:

```bash
ls ~/Library/Logs/DiagnosticReports/ | grep -i unity
```

**今日の6件だけ**（8/7からの他アプリの記録は残っているのでフォルダは消えていない）。
`.ips` はJSONが2つ連結されたファイルで、2つ目に落ち方とスタックが入っている:

```
exception: {'type': 'EXC_CRASH', 'signal': 'SIGABRT'}
termination: {'byProc': 'Unity', 'indicator': 'Abort trap: 6'}
parentProc: node          ← unibridge が起動したUnity
asi: {'libsystem_c.dylib': ['abort() called']}

faultingThread:
  abort
  CrashDontLaunchBugReporter()
  EditorMonoConsole::LogToConsoleImplementation(...)
  DebugStringToFile(...)
  HandleProjectAlreadyOpenInAnotherInstance()   ← これ
  Application::InitializeProject()
```

**SIGKILLではなくSIGABRT**、つまりUnityが自分で `abort()` している。
理由は `HandleProjectAlreadyOpenInAnotherInstance`。`unity-daemon.log` にも出ていた:

```
Fatal Error! It looks like another Unity instance is running with this project open.
Multiple Unity instances cannot open the same project.
Project: /Users/example-user/Documents/git-cloned/sample-avatar-testproj
```

**同じプロジェクトを2つ目のUnityで開こうとしたときの終わり方が `abort()`。**
SIGKILLで落とすぶんにはクラッシュ扱いされないが、これはされる。
だからmacOSが「前回異常終了した」と覚え、次に開くたびに聞いてくる。

### 17-2. 原因: `stopUnityDaemon` が「殺さずに記録だけ消す」ことがあった

```ts
const target = daemon;   // ← メモリ上の参照
daemon = null;
clearPersisted();        // ← 状態ファイルを消す
if (!target) return;     // ← 参照が無いとここで終わる
```

**backendを起動し直すと `daemon` は空になる。** `tsx watch` はソースを触るたびに
再起動するので、開発中は何度でも起きる。ところがUnityは
プロジェクトのロックを握ったまま生き続けている。

この状態で `stopUnityDaemon` が呼ばれると（プロジェクトの切り替え・
`POST /api/projects/current/close`・新規作成の頭など）、**生きているUnityには
指一本触れずに状態ファイルだけ消す。** 以降そのUnityは誰からも把握されない孤児になる。

次に常駐が要る操作が来ると `adoptPersisted` は消えた記録を読めないので
新しいUnityを起動し、**それがabortする。**

実際、報告を受けた時点で現物がその状態だった:

| | |
|---|---|
| Unity | pid 93340 が27分間 `sample-avatar-testproj` を掴んで生存 |
| `unity-daemon.json` | **存在しない** |
| `GET /api/unity/status` | `{"state":"stopped"}` |

### 17-3. 直したこと2つ

**1. 記録が残っていれば、参照が無くてもそれを落とす**（`readPersistedDaemon`）。
`adoptPersisted` と違って「使えるか」は見ない。落とす相手を探すためのものなので、
プロジェクトが違っても古くても、生きているなら対象。

**2. 起動する前にロックの持ち主を確かめる**（`findLockHolder`）。
記録ごと失われた場合の最後の砦として、`Temp/UnityLockfile` を
`lsof` で引く（`pgrep -f` は自分のコマンドラインに当たる事故があるので使わない。
`unity/process.ts` と同じ方法）。持ち主が居たら:

- **うちが起動した常駐なら**（`ps` の引数に `UnibridgeTools.StartDaemon` がある）
  落としてから起動する
- **そうでなければ**（人がUnity Hubから開いている等）**勝手に落とさない。**
  `unity_project_locked` で断る。**起動して落ちるのではなく、起動する前に断る**
  ——これがダイアログを出さないための肝

### 17-4. 実測での確認

修正後、**孤児が残ったまま**（状態ファイルも無いまま）常駐が要る操作を投げた。

| | |
|---|---|
| クラッシュレポート | **6件のまま増えなかった**（修正前なら必ず1件増える場面） |
| 孤児 | 落とされ、新しい常駐に置き換わった |

### 17-5. 【もっと悪い】あのダイアログは**常駐の起動を止めていた**

17-4のあと、常駐が「300秒以内に待ち受けが立ちませんでした」で立たなくなった。
Unityは生きているのにCPU 0.8%で、ログはライセンスの26行で止まったまま。
`sample <pid>` を採ると、待っている場所がそのまま出た:

```
NSApplicationMain → [NSApplication run] → _handleAEOpenEvent:
  → _reopenWindowsAsNecessaryIncludingRestorableState:
  → [NSPersistentUIManager promptToIgnorePersistentState]
  → [NSPersistentUIRestorer promptToIgnorePersistentStateWithCrashHistory:]
  → [NSAlert runModal] → [NSApplication runModalForWindow:] → _doModalLoop
```

**Unityが、まさにあのダイアログをモーダルで出して人のクリックを待っていた。**
`-batchmode` でも出るし、押す人は居ない。つまりあのダイアログは
**見た目の問題ではなく、unibridgeのUnity起動を止めるデッドロック**だった
（常駐が要る操作は全部300秒待たされたうえで失敗する）。

17-1〜17-3で直したのは「クラッシュを起こさない」側。**すでに記録されて
しまったクラッシュ履歴**に対しては別の手当が要る。

### 17-6. 直し方: 起動する子プロセスにだけ復元を切る

macOSは**argvの `-Key Value` をNSUserDefaultsの上書きとして読む**。
Unityの起動引数に

```
-ApplePersistenceIgnoreState YES
```

を足すと、**その子プロセスにだけ**ウィンドウ復元が無効になる。
`defaults write com.unity3d.UnityEditor5.x ...` と違って
**ユーザーのUnityの設定は変えない**（GUIで自分で開くUnityは今までどおり）。

unibridgeがUnityを起こす3か所すべてに入れた: `unity/daemon.ts`（常駐）、
`unity/process.ts`（使い捨てとGUIのアップロード）、`projects/create.ts`（新規作成の2回）。

**実測:**

| | 直す前 | 直したあと |
|---|---|---|
| `unity-daemon.log` | 26行で停止（ライセンスまで） | **727行、常駐が起動** |
| `GET /api/unity/status` | `starting` のまま300秒 | `running` |
| ジョブ | 300秒後に失敗 | `completed` |
| クラッシュレポート | — | **6件のまま増えず** |

### 17-7. ユーザー側の後始末

上の対処で**unibridge経由のUnityではもう出ない**。
自分でUnity Hubから開いたときに残っていたら `Don't Reopen` で構わない
（バッチモードのUnityに復元すべきウィンドウは無い）。

## 18. Unity冷起動中のUI体験を検証した（Phase 1からの積み残し）

Phase 1から「Unity冷起動（Library無し、初回約5分）でのUI体験は未検証」と
申し送られ続けていた最後の1件。

**やり方**: ユーザーのプロジェクトは触らず、`sample-avatar-testproj` を
`Library` / `Temp` / `Logs` / `obj` / `.git` を除いて複製し（190MB）、
それを冷起動させた。CDPでブラウザを駆動して15秒ごとに画面と集約ログを採った。

### 18-1. 【実測して見つけた不具合】案内した先が空だった

**冷起動の4分間、画面に出るのはこれだけだった:**

| 場所 | 表示 |
|---|---|
| ヘッダ | `Unity: 起動中…` |
| プレビュー | `撮影中… 進捗をログで見る` |

そして**「進捗をログで見る」の先が空だった。** 集約ログは11行のまま止まり、
その間Unityのログは**9,399行**まで伸びてアセットを取り込んでいた。

`launch()` の待ちループが**`ping` するだけ**で、何も報告していなかった。
**S5で直したはずの形（「詳細は上のUnityログ抜粋を参照」と書いてあるのに
上に何も無い）の再発。**

**直した**: 待っている間、10秒ごとに「起動を待っています（N秒） — <Unityのログの最終行>」を流す。
全部は流さない（冷起動の取り込みは数千行あり、メモリのバスが埋まる）。
末尾8KBだけ読んで最後の1行を採る。

### 18-2. 直したあとの実測（冷起動 234.2秒）

ログが実際の作業を映すようになった。4行→28行で、埋まりもしない。

```
（10秒） — [Physics::Module] Initialized MultithreadedJobDispatcher
（40秒） — Application.AssetDatabase Initial Refresh Start
（50秒） — [API Updater] Processing imported assemblies took 16144 ms
（101秒）— Start importing Packages/com.anatawa12.avatar-optimizer/...
（131秒）— Start importing Assets/Amatousagi/Plum/Texture/...
（182秒）— Launched and connected shader compiler UnityShaderCompiler
起動しました (234.2秒)
```

**タイムアウトは300秒で、実測234.2秒。余裕は65.8秒しかない。**
`config.ts` のコメントは「冷起動は271秒かかった実績がある」と書いており、
その回なら余裕は29秒。**遅い日には落ちる**が、落ちても
「常駐Unityの起動に失敗しました（300秒以内に待ち受けが立ちませんでした）」と
理由は出るし、次の操作で再試行される。上限を延ばすかは様子見。

### 18-3. 【実測して見つけた不具合】削除したプロジェクトのシーン名が出ていた

冷起動中の画面に `Scene: Assets/Scenes/Second.unity` が出ていた。
**これは既に削除した別プロジェクト（`unibridge-scene-test`）のシーン**。

`hierarchy.json` / `inspector.json` / `edits.json` / `scenes.json` は
`screenshotDir` に**1つずつ**しか無く、プロジェクト別になっていない。
`GET /api/hierarchy` は「最後にダンプしたもの」を返すだけなので、
プロジェクトを切り替えても前の中身が残る。

15-4で「気づいたが直していない」と書いたものだが、**実際には
「もう存在しないプロジェクト」の名前まで出ていた**ので直した。
`setCurrentProject` で**別のプロジェクトに移るときだけ**キャッシュを捨てる
（同じものを選び直しただけなら残す。「更新」の押し直しを増やさない）。
捨てれば「まだHierarchyが取得されていません」に戻るだけ。

実測: 切り替え後の `GET /api/hierarchy` が 404 `hierarchy_not_dumped` を返す。

### 18-4. 測定を自分で汚した（1回目のやり直し）

1回目の測定中に `daemon.ts` を編集したので、`tsx watch` が250秒地点で
backendを再起動し、345秒という数字が出た。**編集した本人が測っている以上、
測定中はソースを触らない。**

副産物として、17章で入れた孤児検出が**実地で効いた**のは確認できた:
backend再起動で記録を失った状態のUnity（pid 19851）を、衝突させずに
`記録に無い常駐が残っていたので落とします` で落として起動し直していた。
