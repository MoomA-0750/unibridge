# Findings — S4b パッケージのカタログ（実測）

作業機: linux-host / 2026-08-12
決定は `context.md` 3章、進め方は `plan.md`。

---

## 1. 着手前に見つけた既存のバグ: プレリリースが「最新」として出ていた

`latestVersion()` の `compareSemver` は数字以外を落とすので、`1.9.17-beta.1` は
`1.9.17` と同じ [1,9,17] になり、**どちらが先に来るかは並びの運**だった。

```
com.anatawa12.avatar-optimizer     → 1.9.17-beta.1   （安定版 1.9.17）
com.anatawa12.apple-silicon-harmony → 0.1.0-beta.1   （安定版 0.1.0）
com.anatawa12.liltoon-vat          → 1.0.2-beta.1    （安定版 1.0.2）
```

`vrc-get install` は `--prerelease` を付けない限り安定版を入れるので、
**カタログにこの版を出していたら「出した版と入る版が違う」**になっていた。

実測で確かめた（画面が 0.1.0 と出し、押した結果も 0.1.0）:

```
$ 画面の「追加」で Harmony Patches for Apple Silicon（0.1.0）を選んでインストール
$ python3 -c "..." Packages/vpm-manifest.json
dep:    {'version': '0.1.0'}
locked: {'version': '0.1.0', 'dependencies': {}}
```

## 2. カタログの材料は、vrc-getのキャッシュをそのまま読む

`Repos/*.json` は vrc-get／ALCOM／VCC が共有していて、**vrc-getが解決に使う実体**。
`settings.json` の `userRepos[].localPath` がそこを指しているので、
ユーザーリポジトリは元から読めていた。

**組み込み（公式・Curated）だけ `localPath` が無く、HTTPで取りに行っていた。**
`Repos/vrc-official.json` は実在するのに使っていなかった。ファイル名はvrc-get側の
都合なので、中の `repo.id` を照合してから使うようにした（合わなければ従来どおりHTTP）。

実測（8リポジトリすべて `from: cache`）:

```
VRChat Official  builtin  4  cache
VRChat Curated   builtin  8  cache
bd_              vrc-get  4  cache
lilxyzw          vrc-get 11  cache
suzuryg          vrc-get  1  cache
anatawa12        vrc-get 14  cache
Azukimochi       vrc-get  2  cache
docs.hai-vr.dev  vrc-get 28  cache
packages: 71（重複1件を除いた数）/ インストール済みの印: 11
```

### 重複は「版が高い方」を残す

`nadena.dev.ndmf` は bd_ と anatawa12 の両方にある（実機）。VPMの解決は
全リポジトリを合わせた中から高い版を選ぶので、低い方を出すと入る版と食い違う。
実測では bd_ の 1.14.4 が残った（anatawa12 側は 1.9.x）。

## 3. 読めないリポジトリを0件にしない

`XDG_DATA_HOME` を分けて、存在しない `localPath` と届かないURLのリポジトリを
1件だけ持つ設定で `buildCatalog` を直接叩いた。

```
VRChat Official | count: 4    | from: network |
VRChat Curated  | count: 8    | from: network |
壊れたリポジトリ | count: null | from: network | ... を取得できませんでした（…）
```

**`null`（分からない）と 0 は別物**として返る。画面はこの時
「◯◯の中身を読めませんでした。この一覧には含まれていません」と出す。
ついでに、組み込みのキャッシュが見つからなければHTTPに落ちることも確認できた。

## 4. まとめてインストールと、依存で一緒に入る分

`dev.hai-vr.animator-as-code.v1.modular-avatar` と `dev.hai-vr.animator-as-code.v1`
の2つを選んで押した。結果:

```
画面: 1件を追加しました。dev.hai-vr.animator-as-code.v1は依存として一緒に入りました。
数字: インストール済み 11 → 13
manifest: .v1.modular-avatar 1.1.2 (dependencies) / .v1 1.2.0 (lockedのみ)
```

**2件入ったが、自分で入れたのは1件。** 名指しで追いかけると
「すでに入っている」で失敗扱いになる（`vrcgetUpdate` で踏んだ形）ので、
1件ごとにmanifestを読み直して残りから外している。

## 5. 実測して初めて出た不具合（その場で直した）

**2枚目のパネルで削除したあとも、1枚目に「1件を追加しました」が残っていた。**
その時点では入っていないものについての報告なので、残す意味が無い。

`onPackagesChanged` を受けたら結果の文面も消すようにし、**自分の操作の結果は
知らせを流したあとに書く**（先に書くと自分の知らせで自分が消してしまう）。
実ブラウザで、追加 → 別パネルで削除 → 戻る、で消えることを確認した。

## 6. 自動更新は二重に走らない

パネルを開いた時の自動更新（p.35）を入れたので、2枚開くと `vrc-get update` が
同時に走りうる。**書き込み先はALCOM／VCCと共有のディレクトリ**なので単発化した。

```
$ 2本同時にPOST /api/vpm/registries/update-cache
1本目: 他の画面が実行中の vrc-get update の完了を待っています... / done success:true
2本目: vrc-get update を実行中... / done success:true
```

「実行中」と書くのは実際に走らせる方だけ（走っていないコマンドを走ったように書かない）。

## 7. 画面（実ブラウザ）

- 1316x903: 「インストール済み」／「追加」の切り替え、検索、リポジトリ絞り込み
  （Azukimochi（2）→ 2件）、「インストール済みも表示」、チェックボックス、
  「選択した◯件をインストール」
- **プレリリースのみの2件**（`dev.hai-vr.external-expressions-menu` /
  `dev.hai-vr.lightbox-viewer-urp`）が、理由付きで選べない状態で出る
- 403x655: 横にはみ出さない。絞り込みは折り返して全部見える
- vrc-getを隠すと、カタログも含めてパネルごと導入の案内に差し替わる。
  「入れたので再確認」で戻る（隠した `vrc-get` は戻して `1.9.2` を確認）
- コンソールにエラー・hydration警告なし（ブラウザ拡張のログのみ）

## 8. 検証で触ったもの（控えと復帰）

| 対象 | 控え | 最終状態 |
|---|---|---|
| `sample-avatar-testproj/Packages/vpm-manifest.json` | scratchpadにコピー | **sha256一致で元どおり**（`45a5c56d…`） |
| `Packages/` の中身 | `ls` を控え | 一致（入れた3件は画面から削除した） |
| `~/.local/bin/vrc-get` | mvで退避 | 戻した。`vrc-get 1.9.2` を確認 |
| `~/.local/share/VRChatCreatorCompanion/` | — | 変更なし（`vrc-get update` のキャッシュ更新のみ） |

## 9. 実測できていないこと

- **yanked（配布取り下げ）版の除外**。仕様にはあるが、linux-host実機の8リポジトリには
  1件も無かったので、その経路は動かせていない（コードでは除いている）
- Windowsでの `Repos/` の場所（`%LocalAppData%` 側）。Linuxでのみ確認
