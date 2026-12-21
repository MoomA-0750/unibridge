# Unity操作の常駐化（レイテンシ改善）

## 目的

Unity操作1回あたり約25秒かかっている現状を、常駐Unityへ指示を投げる方式に
変えて0.3秒台にする。ユーザーは25秒を「正直待てない」と明言している。

前提となる実測データと罠はすべて `dev/done/phase3-unity-latency-spike/` にある。
**このタスクを触る前に findings.md を読むこと。**

## 調査で確定している事実（再掲）

- 25秒の**100%が起動(17〜21秒)と終了(約6秒)のオーバーヘッド**。実処理は0.000秒
- 常駐方式のプロトタイプで **Hierarchy取得0.32秒 / 純粋な往復3ms** を実測済み
- **`HttpListener`は使えない**。UnityのMonoでは例外なく`Start()`が成功するのに
  ソケットが開かない。**`TcpListener`で最小限のHTTPを自前で喋る**
- 常駐UnityはRSS **2.0GB**を占有する → アイドル時に落とす設計が要る
- バッチモードのUnityは**スクリプト変更を検知しない** →
  `UnibridgeTools.cs`を配置し直したら常駐の再起動が要る
- `EditorApplication.update`はバッチモードでも回る（メインスレッドへの受け渡しに使える）
- 常駐中でもGit操作は正常（ファイルロックの問題なし）

## 現状の構造（変更前）

```
routes/*  --POST /api/jobs-->  jobs/worker.ts  --runUnityJob-->  unity/process.ts
                                                                      |
                                                    spawn: Unity -batchmode
                                                      -executeMethod X -quit
                                                                      |
                                        <screenshotDir>/{hierarchy,inspector,scenes}.json
                                        <screenshotDir>/latest.png
                                                                      |
routes/{hierarchy,inspector,scenes,preview}.ts  <--ファイルを読んで返す--
```

**重要**: Unity側は結果を「ファイルに書く」契約になっており、routesはそれを読むだけ。
この契約を維持すれば backend routes と frontend は無変更で済む。

## 主要ファイル

| ファイル | 役割 |
|---|---|
| `unity-editor/UnibridgeTools.cs` | Unity側の全処理（1090行）。ユーザーが手で`<project>/Assets/Editor/`に配置する |
| `packages/backend/src/unity/process.ts` | spawn管理・Unityログからのエラー抽出 |
| `packages/backend/src/jobs/worker.ts` | ジョブ種別 → executeMethod + 引数のマッピング |
| `packages/backend/src/config.ts` | 環境変数 |
| `packages/backend/src/routes/preview.ts` | `isUnityRunning()`を使っている唯一のroute |

## 決定事項

### 1. 出力の契約（ファイル経由）は変えない

Unity側がJSON/PNGをファイルに書き、routesがそれを読む構造を維持する。
レスポンスに結果を載せる方式に変えると routes 全部と frontend に波及するため。
**backend routes・frontend は無変更で済ませる。**

### 2. Unity側は「引数の入口」と「終了の出口」だけを差し替える

既存の各メソッド本体は一切触らない。差し替えるのは2点だけ:

- `GetArg(name)`: 常駐リクエスト処理中はリクエストで渡された引数配列を見る。
  それ以外は従来どおり`Environment.GetCommandLineArgs()`
- `EditorApplication.Exit(code)` → `Done(code)`: 常駐中はプロセスを殺さず
  終了コードを記録するだけにする

引数の形式をコマンドラインと同じ`["-scenePath", "Assets/x.unity"]`の**文字列配列**に
揃えることで、`GetArg`のロジックをそのまま再利用できる（`JsonUtility`は
`Dictionary`を扱えないという制約とも噛み合う）。

### 3. 単一ファイルのまま（`UnibridgeDaemon.cs`を別に作らない）

README上、ユーザーが手で`Assets/Editor/`にコピーする運用のため。
2ファイルにすると「片方だけコピーした」という分かりにくい失敗経路が増える。

### 4. インポート系（ImportFbx / ImportPackage）は従来のspawn方式を残す

`AssetDatabase.Refresh()`がドメインリロードを起こし、常駐の待ち受けと
処理中のリクエストが飛ぶため。頻度が低く元々遅い処理なので25秒で妥当。

**同一プロジェクトでUnityを2つ起動することはできない**（Unityのロックファイル）ので、
spawn方式を走らせる前に必ず常駐を落とす。

### 5. 常駐を落とす条件

- アイドル（既定10分。`UNITY_DAEMON_IDLE_MS`）
- プロジェクトが切り替わった
- 配置済み`Assets/Editor/UnibridgeTools.cs`のmtime/サイズが変わった（罠への直接対応）
- Unityの外でプロジェクトファイルが変わった（git pull・アップロード・VPM操作）
  — 常駐はAssetDatabaseを抱えたままなので陳腐化する

### 6. 常駐プロセスはbackend再起動をまたいで再利用する

`<screenshotDir>/unity-daemon.json`にpid・port・projectPathを書く。
backend再起動時にpingが通れば拾い直す。通らなければkillして起動し直す。
これが無いと、開発中のbackend再起動のたびに2GBのゾンビが残り、
Unityのロックファイルで次の起動が失敗する。

### 7. エラー処理

常駐方式では`Debug.LogError`をレスポンスで返せるので、
ログファイルを漁る必要がなくなる（`Application.logMessageReceived`で拾う）。
**ただし`extractUnityLogExcerpt()`は残す** — 常駐の起動自体が失敗した場合は
レスポンスが存在せず、Unityのログを見るしかないため
（`dev/done/phase2-unity-error-surfacing/`の仕組みがここで効く）。

## 環境（linux-host / Fedora Linux 44）

- Redis: podmanコンテナ `unibridge-redis`（dockerは無い。`pnpm docker:up`は動かない）
- backend `pnpm dev:backend`（:3001） / frontend `pnpm dev:frontend`（:3000）
- 検証用プロジェクト: `~/Documents/git-cloned/sample-avatar-testproj`
- Unity: `~/Unity/Hub/Editor/2022.3.22f1/Editor/Unity`（xvfb-run経由・`-force-vulkan`）
- Unityライセンスは未アクティベート。`No ULF license found`はログに出るが正常
- `pkill -f`のパターンが自分のコマンドライン自体にマッチしないか毎回確認する
  （前セッションで自分のシェルごと落とす事故があった）

## このタスクでやらないこと

- VRChatアバターアップロード連携（次タスク。1セッション1タスク）
- 自動プレビューの実装（**所要時間の実測まで**がこのタスク。実装要否はその数字で判断）
- frontend の変更（不要なはず）
