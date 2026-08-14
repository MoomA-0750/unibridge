# Plan — vrc-getを前提条件にする

決定の経緯は `context.md`、実測は `findings.md`、手順は `tasks.md`。

---

## 1. どこを外し、どこに案内を置くか

```
外す                              代わりに置く
─────────────────────────────────────────────────────────────
loadUserRegistries /              （何も置かない。登録先はvrc-get側だけ）
saveUserRegistries
config.vpmRegistriesFile
RegistrySource "unibridge-only"

resolvePackageStatuses            GET /api/vpm/status →
（engine: "http"）                  { engine: "none", vrcgetMissing: true }

update-cache のHTTP再取得          done { success: false, vrcgetMissing: true }
```

画面側は1つの部品（`VrcgetRequired`）に寄せる。**同じことを2か所で別々に
書かない**。出す先はVPMパネルと設定パネルの「VPMリポジトリ」の2つ。

## 2. 「前提が無い」は失敗ではない

`VrcgetMissingError` を作り、ルータで **409** に変換する。500（処理が失敗した）
でも200（成功した）でもない。SSEの `done` にも `vrcgetMissing: true` を載せて、
画面が「失敗の理由」ではなく「導入の案内」を出せるようにする。

## 3. 入れた直後に効くようにする

`findVrcget()` の探索結果はプロセスが生きている間ずっと握られる。
導入を促すなら、入れたあとに**backendを再起動せずに反映できる経路**が要る。

- `resetVrcgetCache()` と `POST /api/vpm/tools/recheck`
- 画面の「入れたので再確認」ボタンがこれを叩く
- 見つかったら `notifyRegistriesChanged()` を流す。**案内は2つのパネルに
  同時に出ている**ので、片方で押したらもう片方も直す

## 4. 絶対に守ること

- **`~/.unibridge/vpm-registries.json` は控えてから消す。** 中身がvrc-get側と
  同じであることを確かめてから（sha256）
- **旧い場所のファイルは消さない。** 移行対象から外すだけ
- 検証で `~/.local/bin/vrc-get` を隠す場合は、**必ず戻す**（mvで退避し、
  戻したあとに `--version` が通ることまで確認する）
