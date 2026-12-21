# Findings — vrc-getを前提条件にする（実測）

作業機: linux-host / 2026-08-12
決定は `context.md` 3章、進め方は `plan.md`。

---

## 1. 消した写しは、vrc-get側と同じ1件しか持っていなかった

```
$ cat ~/.unibridge/vpm-registries.json
[{ "name": "bd_", "url": "https://vpm.nadena.dev/vpm.json",
   "localPath": ".../Repos/dev.nadena.vpm.json" }]

$ vrc-get repo export --offline
https://vpm.nadena.dev/vpm.json
https://lilxyzw.github.io/vpm-repos/vpm.json
https://suzuryg.github.io/vpm-repos/vpm.json
https://vpm.anatawa12.com/vpm.json
https://azukimochi.github.io/vpm-repos/index.json
https://hai-vr.github.io/vpm-listing/index.json
```

**写しにあってvrc-get側に無いものは1件も無い**ので、消して失うものは無い。
scratchpadへコピーして控え、sha256一致を確認してから消した。
消したあとも一覧は8件（組み込み2 + vrc-get 6）で変わらない。

旧い場所（`PROJECTS_ROOT/.unibridge-vpm-registries.json`）は**存在しなかった**
（S2の移行で ~/.unibridge へ移り、旧い方は消えている）。

## 2. vrc-getが無い環境で、書き込み系が全部止まることを確かめた

`PATH` からvrc-getを外し、`HOME` と `UNIBRIDGE_CONFIG_DIR` を分けた
別プロセス（:3099）で確認した。

| 叩いた先 | 返ってきたもの |
|---|---|
| `GET /api/vpm/status` | `{"engine":"none","vrcgetMissing":true,"hint":"..."}` |
| `GET /api/vpm/registries` | 組み込み2件のみ・`vrcgetAvailable: false` |
| `POST /api/vpm/registries` | SSE `done` に `success:false`（自前ファイルに書かない） |
| `DELETE /api/vpm/registries` | **409** + `vrcgetMissing: true` |
| `POST /registries/update-cache` | `success:false` + `vrcgetMissing` |
| `POST /api/vpm/install` | 同上 |
| `POST /api/vpm/update-all` | 同上 |

**`vpm-registries.json` は作られなかった**（配置先には `state.json` だけ）。

### 実測して初めて出た不具合（その場で直した）

**`update-cache` が「vrc-get update を実行中...」とログに書いてから落ちていた。**
走っていないコマンドが走ったように読める。前提の確認をログの前に移した。

## 3. 画面で見て初めて出た不具合（その場で直した）

**設定パネルで「入れたので再確認」を押して直ったのに、VPMパネルは
案内を出したままだった。** 同じ案内が2つのパネルに同時に出ているので、
片方で押しても、もう片方は自分が読み直すまで古い（S4aで踏んだのと同じ形）。

`VrcgetRequired` が見つけた時に `notifyRegistriesChanged()` を流すようにし、
`SettingsPanel` にも `onRegistriesChanged` の購読を足した。
**どちらのパネルで押しても両方が直る**ことを実ブラウザで確認した。

## 4. 「入れたので再確認」は、backendの再起動なしで効く

`~/.local/bin/vrc-get` を退避 → 画面が案内に切り替わる → 戻す → ボタンを押す、
の順で確認した。押した直後にVPMパネルが
「インストール済み 11 / 更新可能 1 / 問題 1」に、設定パネルが8件の一覧に戻った。

これが無いと、探索結果をプロセス内に握っている都合で
**「入れたのに見つからない」ままbackendの再起動を強いる**ことになる。

## 5. 見た目

- 1316x903 / 403x655 の両方で、案内も「入れたので再確認」も初期表示の視界に入る
- 横にはみ出さない。新しい配色は足していない（器は `.settingsWarn` の使い回し）
- コンソールにエラー・hydration警告なし（ブラウザ拡張のログのみ）

## 6. 検証で触ったもの（控えと復帰）

| 対象 | 控え | 最終状態 |
|---|---|---|
| `~/.unibridge/vpm-registries.json` | scratchpadにコピー（sha256一致を確認） | **削除**（ユーザーの依頼） |
| `~/.local/bin/vrc-get` | mvで退避（3回） | 戻した。`vrc-get 1.9.2` が通ることを確認 |
| `~/.local/share/VRChatCreatorCompanion/settings.json` | — | 変更なし（追加・削除は成功していない） |
| `sample-avatar-testproj/Packages/vpm-manifest.json` | — | 変更なし（インストール操作はしていない） |

**検証中に実backendを一度落としてしまった**（`pkill -f` のパターンが自分の
コマンドラインにも一致した）。`tsx watch` の監視下だったので、src に touch して
起動し直した。以後、止める相手はポートからpidを引いて指定した。
