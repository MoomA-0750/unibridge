# ジョブ失敗時にUnityのログをAPIへ出す

## 背景

`dev/done/phase2-prefab-variant-verify/`（Prefab Variant検証）で発見した制約の3件目。

## 現状の問題

Unityは`-logFile`にログを出すため、`runUnityJob`が拾っている
子プロセスのstdout/stderrはほとんど空になる。その結果、ジョブが失敗しても
APIから得られるのは:

```json
"failedReason": "Unity exited with code 1",
"logs": ["[Worker] start job: ...", "[Unity] spawn: ..."]
```

だけで、**実際の原因はサーバー上の`unity.log`にしか無い**:

```
[UnibridgeTools] DumpPrefabHierarchy failed:
  System.ArgumentException: Path: Assets/.../Plum_kaihen.prefab, does not exist
```

Prefab Variant検証中に実際にこれで詰まり、原因を知るためにlinux-hostの
`unity.log`を直接開く必要があった。**ブラウザからリモート操作する**という
本製品の目的からすると本末転倒な状態。

Phase 1のEARSにも
「IF Unityの起動または撮影が失敗した場合、THEN THE システム SHALL
失敗した事実と**Unityのログ**をユーザーに表示する」
とあり、プレビュー以外のジョブではこれを満たせていなかった。

なお**失敗自体は握り潰されず正しくfailedになる**ので、
Phase 1で問題にした「サイレント失敗」ではない。原因が見えないだけ。

## 方針

`runUnityJob`が`-logFile`のパスを組み立てている当事者なので、そこで対処する。

失敗時（exit code != 0 かつ「許容する終了コード」でもない場合）に:

1. `unity.log`を読んで**エラーらしき行**を抽出する
2. 抽出結果を`onLog`経由で流す → ジョブのログに載るのでSSEでも
   `GET /api/jobs/:id`でも見える
3. 最も確からしいエラー行を`Error`のメッセージに含める → `failedReason`に出る

### ログ全文を返さない理由

Unityのログは数万行になり、しかも終了時に必ずアロケータの統計を大量に吐く。
全文や単純な末尾20行を返すと**統計ノイズで埋まって役に立たない**
（実際に最初の実装で末尾を無条件に付けたところ、`[ALLOC_PROFILER]`と
`Peak Allocated memory`だらけになった）。

そのため:

- エラー行が拾えた場合は**エラー行だけ**を出す（末尾は付けない）
- 拾えなかった場合のみ末尾を出す。その際もアロケータ統計等のノイズ行は除外する
- どちらの場合も`unity.log`のフルパスを併記して、必要なら直接見られるようにする

## スコープ外

- frontendでの見せ方の改善（ジョブのログはSSEで既に表示される仕組みがあるため、
  backendが正しい内容を流せば届く）
- 成功時のログ要約（今回は失敗時のみ）
