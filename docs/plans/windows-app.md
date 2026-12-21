# Windows 版をアプリとして入れる（計画、2026-11-22）

本人の依頼: (1) インストーラーで入れられる (2) 起動すると redis とサーバーの設定ができる (3) 通知領域に常駐する。
この文書は設計の比べと推す案。**2026-11-22 に本人が決めた（下の「決まったこと」）。実装はフェーズ1から。**

## 今の立て方（調べた事実）

- 画面 Next.js（:3000、/api/* を backend へ rewrite）＋ backend Hono/Node（:3001、`tsx watch`）＋ Redis（BullMQ の仕事の列だけ）
- windows-host の起動: タスクスケジューラ ub-test-dev（ログオン中のみ）→ `scripts/prod/start.ps1` → `front.ps1`（next build → next start）。ログは `%LOCALAPPDATA%\unibridge-logs`
- 設定: `packages/backend/.env`。Web の設定パネルは読み取り専用（decisions 2026-08-12 Q5-a）。データは `~/.unibridge`
- Redis: WSL（FedoraLinux-44）の podman。`.env` の REDIS_HOST は WSL の IP で、Windows の再起動で変わる。**11-22 に見たとき WSL は Stopped**（＝ Redis が落ちていた見込み）。ビルド中に WSL の Redis が遅れて BullMQ の鍵の延長が切れた件もある（decisions 2026-11-01）
- 前提の道具: Node・pnpm・git・vrc-get・claude CLI（winget）・Unity Hub・Chrome/Edge・tailscale
- 更新: git pull → index.ts の時刻を触る → 画面が変わったら front.ps1
- windows-host にある道具: dotnet SDK 9、cargo、tailscale（Inno Setup などは無い。入れられる）

## 推す案

| 軸 | 推す案 | 主な理由 |
|---|---|---|
| インストーラー | Inno Setup。管理者なし（`PrivilegesRequired=lowest`）で `%LOCALAPPDATA%\Programs\unibridge` に入れる | 「アプリと機能」に載る・上書き更新・AppMutex。WiX は数千ファイルとユーザー単位が重い、MSIX は署名と AppData の仮想化が Unity・外の CLI と読めない |
| 同梱 | node.exe（版を固定）、backend は tsc の出力を木のまま＋`pnpm deploy --prod` の node_modules、Next は `output: "standalone"`、unity-editor・tool-data・assistant・scripts、Redis | backend はリポジトリの中を相対パスで読む所が5か所あり、1本にまとめると壊れる |
| 常駐アプリ | .NET 9 WinForms（NotifyIcon）。新しく `tray/` | トレイと設定の窓が標準で作れる。windows-host に dotnet 9、visor の先例。WinUI 3 はトレイが標準に無い |
| 子の監督 | トレイが redis・backend・frontend を起こし、落ちたら起こし直す。Job Object でまとめて止める | トレイを落としても node・redis が残らない |
| Redis | Windows で直に動く 7.2 系（redis-windows の MSYS2/Cygwin ビルド）を同梱し、127.0.0.1 の専用の口で起こす | 7.2 までは BSD-3 で配れる（7.4 以降は RSAL/SSPL、8 は AGPL を含む。同梱前に原文で確かめる）。WSL の止まり・IP の変化・遅れがまとめて消える |
| 設定の画面 | トレイの WinForms の窓。初回は自動で開く。保存は `%APPDATA%\unibridge\config.json`、トレイが環境変数で backend に渡す（config.ts は変えずに読める） | backend・Redis が起きなくても直せる。Web の画面は読み取り専用のまま（Q5-a を崩さない） |
| データ | 今の `~/.unibridge` のまま | windows-host・手元と同じ |
| 自動起動 | `HKCU\...\Run`（設定の窓で入り切り、アンインストールで消す） | 管理者不要、タスクマネージャーで切れる |
| サービスにしない | Windows サービス（Session 0）では見えないデスクトップで GUI の Unity を起こせない | ログオンしたユーザーのセッションで動く常駐アプリが要件に合う |
| 更新 | インストーラーを入れ直す。インストーラーがトレイに止まるよう頼み、トレイは走っている仕事（/api/tasks・Claude の返答）を確かめてから止める。自分で新版を見に行く仕組みは作らない（本人の判断） | appshelf は本人用の道具で、ほかの人はそこから更新できない |

## 変える場所

新しく作る
- `tray/`: .NET 9 WinForms（子の監督・config.json・設定の窓・メニュー「ブラウザで開く／状態／ログを開く／再起動／設定／終了」）
- `installer/unibridge.iss`: Inno Setup（日本語、AppMutex、Run キー、アンインストール）
- `scripts/package/build-win.ps1`（BOM 付き）: backend build → pnpm deploy --prod → next build（standalone）→ static を写す → node.exe・redis を置く → dotnet publish → iscc

変える既存のファイル
- `packages/frontend/next.config.ts`: standalone（指定があるときだけ）、outputFileTracingRoot
- `packages/backend/src/index.ts`＋新しい routes: 127.0.0.1 だけが呼べる「止まる準備」（Unity の常駐を閉じてから終わる。今は SIGTERM を扱っていない）と「今止めてよいか」
- `packages/backend/src/routes/settings.ts`＋設定パネル: 値の出どころに「アプリの設定」を足し、「トレイの設定で変える」と案内
- `.gitignore`、根の `package.json`（`package:win`）
- 文書: `SPEC.md`（全体・19. 設定と表示・未決事項）、`docs/decisions.md`、`README.md`

## 手順（フェーズ）

1. 配る物を手で組み、同梱の Node と Redis で動くか windows-host で確かめる（画面・API が 200、koffi、見えないデスクトップの Unity、Claude パネルの MCP、BullMQ の長い仕事で鍵が切れない）
2. backend に「止まる準備」「止めてよいか」の口
3. トレイアプリ（監督・メニュー・Job Object）
4. 設定の窓と config.json（Unity の場所・プロジェクトの置き場・ブラウザ・画面の口・自動起動。見つかるものは自動で埋め、vrc-get・claude・git が見つかるかを出す）
5. Inno Setup と自動起動（管理者なしで入る、上書き更新で設定とデータが残る、アンインストールで Run キーが消える）→ appshelf に載せる
6. windows-host の ub-test-dev からの移行

## windows-host で確かめる不確かな点

- T1: pnpm ワークスペースの Next standalone が Windows でシンボリックリンクの EPERM にならないか（駄目なら組むときだけ hoisted）
- T2: `pnpm deploy --prod` の node_modules で koffi が同梱の node から読めるか、大きさ（koffi の他 OS 分を削る）
- T3: redis-windows 7.2 で BullMQ 5 が通るか（Lua・ブロッキング・鍵の延長、ビルド中の負荷）。駄目なら Garnet で同じ試験
- T4: Job Object の中の backend が起こす Unity・claude・Chrome の扱い（トレイが落ちたら道連れでよいか、見えないデスクトップの PowerShell が抜けるか）
- T5: standalone の server.js で rewrites と proxyTimeout 15 分が今と同じに効くか
- T6: 上書き更新のとき、インストーラーから「止まる準備」を呼べるか、仕事中なら更新を待たせられるか

## 本人に決めてもらう点（推す方が先）

- A. Redis: (1) 7.2 の Windows 版を同梱 / (2) Garnet（.NET・MIT）を同梱 / (3) BullMQ をやめて自前の列（依存は消えるが jobs まわりの15ファイルを作り直す）
- B. トレイの .NET: (1) self-contained（大きいが相手の PC に何も要らない） / (2) .NET 9 Desktop Runtime を入れてもらう
- C. windows-host の試験環境: (1) どちらか一方だけ動く（使用中を見つけたら止まる）。移したら ub-test-dev を外す / (2) 別の口・別のデータの置き場で並べる
- D. 前提の道具（git・vrc-get・claude・Unity Hub・Chrome）: (1) 同梱せず、設定の窓で見つかるかと winget の入れ方を出す / (2) vrc-get だけ同梱
- E. 更新の知らせ: (1) appshelf を見に行く（見に行く先は設定で変えられる） / (2) 入れ直すだけ
- F. 設定を変える所: (1) トレイの窓だけ、Web は読み取り専用のまま / (2) Web の画面からも書ける
- G. 署名: (1) 署名なし（SmartScreen の警告を受け入れる。本人以外に配るときに考え直す） / (2) 今から署名する

## 決まったこと（2026-11-22、本人）

- A①（Redis 7.2 の Windows 版を同梱）・B①（self-contained）・C①（同時にはどちらか一方。移したら ub-test-dev を外す）・D①（前提の道具は同梱せず、見つかるかと入れ方を出す）・F①（変えるのはトレイの窓だけ、Web は読み取り専用）・G①（署名なし）
- E は②: 更新は入れ直すだけ。アップデーターはまだ作らない。理由: appshelf は本人用の道具で、そこを見に行く方式だと本人しか更新できない


## フェーズ1の結果（2026-11-22、windows-host で実測）

組み方は `scripts/package/stage-win.ps1`、別の口で起こす・止めるのは `try-start.ps1`・`try-stop.ps1`（口は redis 6390・backend 3101・画面 3100、データは `C:\Users\example-user\ub-app\data`。今の 3000・3001・ub-test-dev・`~/.unibridge` は触っていない）。

| 確かめる点 | 結果 |
|---|---|
| T1 Next standalone（Windows） | 組めた。ただし pnpm のシンボリックリンクの木はそのまま配れない。リンクを実体に置き換えると next が隣の `@swc/helpers` を見つけられず動かない。ワークスペース全体を hoisted で入れると他 OS の依存まで取りに行き 25 分で終わらない。**画面だけを `pnpm --filter frontend deploy --legacy --config.node-linker=hoisted` で作った木で組む**とリンク 0 個・37 秒で入る（standalone の tracing の根は `UNIBRIDGE_TRACE_ROOT`、画面の版は git が無いので `UNIBRIDGE_BUILD_ID`） |
| T2 backend の木と koffi | `pnpm --filter backend deploy --legacy --prod --config.node-linker=hoisted` でリンク 0 個。同梱の node 26.7.0 で koffi 3.3.8 が読め `timeBeginPeriod(1)` が 0 で返る。`node dist/index.js` は **`../api-errors` の import に `.js` が無く動かなかった**（今まで tsx でしか動かしていなかった）ので 20 か所に `.js` を付けた |
| T3 Redis 7.2.16（redis-windows の msys2 ビルド）と BullMQ 5.81 | 通った（`dev/checks/redis-bullmq-win.check.mjs`）。300 件・遅延・lockDuration 10 秒で 60 秒の長い仕事（途中で event loop を 3 秒ふさぐ）で stalled 0・失敗 0・BGSAVE 成功。ビルド中の負荷をかけた長い仕事は未試験 |
| T5 standalone の中継 | 画面 3100 から backend 3101 へ `/api/*` が通る（projects・tasks・settings 200）。`proxyTimeout` 900000 は焼き込まれている。15 分近い実要求では試していない |
| 見えないデスクトップの Unity | sample-world-test で batch・GUI の両方が起き、hierarchy-dump が BullMQ 経由で完了（batch は初回 105 秒、GUI への切り替えは 38 秒）。GUI の親は `windows-hidden-desktop.ps1` の PowerShell で、主窓の無い状態 |
| Claude パネルの MCP | 同梱の node で MCP を起こして `mcp__unibridge__get_status` が通った（haiku・8 秒） |

大きさ（組んだ木 7071 ファイル 212MB）: node 111MB・画面 50MB・redis 29MB・backend 21MB。常駐時のメモリは backend 227MB・画面 76MB・redis 19MB。

後のフェーズへ渡す注意:
- **Redis の引数は Cygwin の形**（`/cygdrive/c/...`）。`C:/...` を渡すと `/cygdrive/c/Users/example-user/C:/...` と読む。設定ファイルの中の `dir` は `C:/...` でよい。Redis は ssh のセッションが閉じると一緒に落ちる（トレイが起こす前提なら問題ない）。`ulimit` の都合で maxclients が 3168 に下がる
- **画面の `/api/*` の中継先は組むときに焼き込まれる**（3101 で組んだので 3101 を向いた）。配る物は backend の口を決め打ちにするか、起動時に `required-server-files.json` の rewrites を書き換える
- backend の設定の既定: `PROJECTS_ROOT` の既定は `~/UnityProjects`、`UNITY_EDITOR_PATH` の既定は 2022.3.22f1 の決め打ち。設定の窓（フェーズ4）で埋める
- `pnpm exec` は deploy の後に install し直そうとして TTY が無く止まるので、組み立てでは next を `node node_modules\next\dist\bin\next` で直に呼ぶ
- Windows の PowerShell 5.1 は BOM の無い日本語の .ps1 を読み違える。ssh の `powershell -Command` に複雑な引用符を渡さない

## フェーズ2の結果（2026-11-22）

backend に `/api/lifecycle/can-stop`・`prepare-stop`・`stop`（`{force}`）を足した。127.0.0.1 の直の呼び出しだけ（中継・別ページは 403）。仕事中は 409 `stop_blocked`。止めるときは Unity の常駐を保存して閉じてから終わる。SIGTERM/SIGINT も同じ。理由・やめた案は decisions.md の同じ日付、仕様は SPEC.md 19 の終わり。確かめ: `dev/checks/lifecycle.check.mts`。

フェーズ3（トレイ）へ渡す注意:
- 呼ぶときは `X-Unibridge-Lifecycle: 1` と Host を 127.0.0.1（または localhost）にし、Origin・`x-forwarded-*` を付けない。口は backend の口（画面の口ではない）
- 止める手順: `can-stop` → 仕事中なら本人に確かめて待つ/force → `POST /stop` → プロセスの消えるのを見る → redis を止める。/stop は返事のあと 50ms で動き、Unity を閉じる間（数秒〜）終わらない。長く待っても消えなければ Job Object で落とす
- 未確認: Unity を閉じる実際の経路（手元の Unity か windows-host で）、画面から中継して 403 になること（T6 の上書き更新でインストーラーから呼ぶ前に）



## フェーズ3の結果（2026-11-22、windows-host で実測）

`tray/`（.NET 9 WinForms、`unibridge-tray.exe`）。※後に本人の依頼で WinUI 3 の `app/` へ作り直した（下の「WinUI 3 への作り直し」）。redis → backend → 画面の順に子を起こして見張り、落ちたら 1・2・4…30 秒の間隔で起こし直す（60 秒続いたら間隔を戻す）。全部を1つの Job Object（KILL_ON_JOB_CLOSE）に入れる。メニューは「ブラウザで開く（太字・ダブルクリックも同じ）／状態（各子の状態）／ログを開く／再起動／終了」。アイコンの点の色で全体の状態（緑・黄・赤・灰）。ログは `<data>\logs\{redis,backend,frontend,tray}.log`（5MB で `.1` に回す）。口・置き場は今はコマンドライン（`--root --data --redis-port --backend-port --front-port`。フェーズ4で config.json へ）。`--data` を付けると backend に `UNIBRIDGE_CONFIG_DIR`・`SCREENSHOT_DIR` も渡す（試験用の別の置き場）。

| 確かめた点 | 結果 |
|---|---|
| 起動 | windows-host の別の口（6390・3101・3100）で3つとも立ち、画面の `/api/projects` が 200。今の 3000・3001 は触っていない |
| 落ちたら起こし直す | backend の node を強制終了 → 数秒で別の pid で立ち直った |
| T4 Job Object | トレイを強制終了すると redis・backend・画面が即全部消える（`procs=0`、口も閉じた）。Unity・claude・Chrome を起こしている最中は未試験 |
| 止める（`--quit`） | `can-stop` → `/stop` → backend が自分で exit 0（0.1 秒、Unity なし）→ redis に SHUTDOWN NOSAVE → トレイも終わる。全体 0.8 秒 |
| 再起動（`--restart`） | 同じ手順で止めて起こし直し、3つとも戻った |
| 二重起動 | 同じ backend の口のトレイは1つだけ（Global ミューテックス）。2つ目は画面を開いて終わる（ダイアログは出さない） |
| 画面の中継から lifecycle | 画面の口から `/api/lifecycle/can-stop` は 403（フェーズ2の未確認が済んだ） |

外からの頼み口: 名前付きパイプ `unibridge-tray-<backend の口>`（同じユーザーの SID だけ許す）。`unibridge-tray.exe --quit|--restart [--force]` が頼み、終了コード 0＝通った・2＝仕事中で止めなかった（`blocked: …` を標準エラーへ。コンソールは無いので WinExe では見えない）・1＝トレイが見つからない・失敗。フェーズ5のインストーラー（T6）はこれを使う。

フェーズ4・5へ渡す注意:
- backend の exit 0 は「/stop で閉じて終わった」とみなし起こし直さない（更新のインストーラーと争わない）。メニューの「再起動」で起こせる。0 以外は落ちたとみなして起こし直す
- パイプの ACL は `CurrentUserOnly` を使わない。管理者の昇格したセッション（ssh・インストーラー）からは所有者が違って弾かれたため
- Windows の `Start-Process -Wait` は子孫（ブラウザなど）まで待って戻らない。試験では `[Diagnostics.Process]::Start` と `WaitForExit` を使う
- 画面の `/api/*` の中継先はまだ組むときの焼き込み（3101）。トレイは backend の口を env で渡すだけで、画面の rewrites は書き換えていない
- メニューは windows-host の画面で確かめた（11-23。スケジュールタスクで見える側のセッションに入り、UI Automation で通知領域のアイコンを右クリック→スクショ）。5項目が出て、「状態」の下に「Redis／サーバー／画面: 動いています（pid）」、アイコンは緑の点、メニューの「再起動」で3つとも別の pid で戻った。見た目は Windows 11 の丸い角ではなく従来の角の四角いメニュー（ダークモードにも従わない。直すなら ToolStripProfessionalRenderer の差し替え）
- **未確認**: 仕事中の確認ダイアログ、仕事中の `blocked`・force、Unity を閉じる経路、15 分近い実要求の中継、ビルド中の負荷をかけた BullMQ の長い仕事も未試験。self-contained の publish（B①）はフェーズ5で
- 試験の道具: `scripts/package/try-tray.ps1`（windows-host の ssh から）。windows-host のタスク ub-tray-test・ub-app\tray-out\（組んだ exe）・tray-src\（ソース）は残してある（タスクは消した）


## WinUI 3 への作り直し（2026-11-23、本人の依頼）

本人の依頼: (1) メニューを Mica に (2) 設定の窓などを WinUI 3 で作り、足りない道具のセットアップ・プロジェクトの置き場・リポジトリ・ダウンロードしたファイルを管理できるように (3) メニューも WinUI ベースに (4) 英語にも対応 (5) 起動時に PowerShell の窓が出続けないように。`tray/`（WinForms）をやめ、`app/`（WinUI 3・Windows App SDK 1.7、unpackaged・self-contained、`unibridge.exe`）に1プロセスでまとめた。

- 構成: 子の監督（`Supervisor`・`JobObject`）・外からの頼み口（`TrayControl`、`--quit/--restart [--force]`、新しく `--settings [page]`）は WinForms 版のまま。通知アイコンは Shell_NotifyIcon を直に呼ぶ（`TrayIcon.cs`。WinForms の NotifyIcon は WinUI と同じプロジェクトに入れられない: `UseWindowsForms` と `UseWinUI` が衝突して MC6000）。メニューは WinUI の枠なし窓（`MenuWindow`、Mica、押すと出る・離れると消える。状態を並べて見せる）、確認は `ConfirmWindow`（Mica）、設定は `SettingsWindow`（NavigationView: 状態／セットアップ／プロジェクト／ダウンロード／一般）
- WinForms のメニュー（ContextMenuStrip）に Mica を当てる案は、背景が黒く出るだけで Mica にならなかった（ポップアップに DWM のバックドロップが効かない）ので、メニュー自体を WinUI の窓にした
- セットアップ: Git・Unity Hub・Unity Editor・vrc-get・Claude Code・Chrome/Edge・Tailscale（任意）の有無と場所を出し、無いものは winget で入れる（出力を窓に出す）。Unity Editor は Unity Hub の `unityhub://` で入れる。プロジェクト: 置き場の選択、置き場の Unity プロジェクト一覧（Unity の版・git のブランチ）、フォルダを開く・`git pull`・`git clone`、VPM リポジトリの一覧・追加・削除（vrc-get に任せる）。ダウンロード: BOOTH などで落としたファイルの一覧・合計・フォルダを開く・選んで削除（確認あり、置き場の外は消さない）。一般: 言語・自動起動（HKCU Run）・Unity Editor の場所・口
- 設定は `%APPDATA%\unibridge\config.json`（`--data` を付けた試験では `<data>\config.json`）。backend には `PROJECTS_ROOT`・`UNITY_EDITOR_PATH` を環境変数で渡す。口・Unity の場所を変えたら再起動が要る（帯と「今すぐ再起動」）
- 英語: `L.T("日本語", "English")`。設定の言語が auto なら Windows の表示言語に従う（ja 以外は英語）。ログの記録（tray.log）は日本語のまま
- 初めて起こしたとき（`SetupShown` が false）は設定の窓を「セットアップ」で開く。窓が1つも無い間は見せない窓でアプリを生かしている
- PowerShell の窓: windows-host の `ub-test-dev` の action を `-WindowStyle Hidden` に変え、`scripts/prod/start.ps1`・`front.ps1` の cmd の起こし方も Hidden にした（次のログオンから効く。起こす瞬間に一瞬出ることはある）。アプリ版（`unibridge.exe`）は子を `CreateNoWindow` で起こすので窓は出ない。Unity の見えないデスクトップの PowerShell は別のデスクトップにいるので出ない
- windows-host で確かめた: 起動（3つの口・画面の API 200）、メニューが出て5項目・状態の点・Mica 風の透過（英語表示）、設定の各ページ、VPM リポジトリが実際に読めた、`--restart`・`--quit` 0.8 秒で全部止まる、トレイを落とすと子が全部消える。常駐時の working set は約 185MB（WinUI の分が増えた）
- 未確認: セットアップの「インストール」（winget の実行）・クローン・pull・ダウンロードの削除・口を変えた再起動は押していない。日本語表示の見た目。self-contained の publish（フォルダの大きさ）とインストーラー（フェーズ5）。メニューの「再起動」「終了」の仕事中ダイアログ

## 設定の窓の直し（2026-11-23、本人の依頼）

- 標準のタイトルバー（白い帯・アイコン）を外し、Mica を上まで広げた（`ExtendsContentIntoTitleBar`＋つかめる 36px の帯。最小化・最大化・閉じるは重なって出る）。
- 右にはみ出す件: 原因は各ページの `StackPanel`（`HorizontalAlignment` 既定の Stretch＋`MaxWidth=900`）。窓の幅に対して中身が右へずれ、狭い中身のページほど大きくずれた（ログ上のレイアウトの幅は正しいのに描画だけずれる）。幅を自分で `min(900, 窓の幅)` に決めて中央に置くと直った。あわせて窓の大きさを Content を付ける前に決める。
- 状態が同期しない件の切り分け: 原因は2つ。(a) アプリの既定の口（3000・3001・Redis 6391）を、windows-host の旧環境（ub-test-dev）のサーバーが使っていた。子の「口が開いているか」だけで動いていると見ていたので、別のプロセスの口で「動いています」と出ていた。→ 起こす前に口が使われていたら「別のプロセスが使っています（このアプリが起こしたものではありません）」と赤で出し、5 秒おきに待つ。(b) 設定の窓の置き場・プロジェクトは config.json（既定 ~/UnityProjects）を出していて、動いているサーバーが実際に読んでいる値ではなかった。→ 状態ページにサーバーの `/api/settings`・`/api/projects` を聞いた実際の置き場・読み込んだプロジェクトを出し、アプリの設定と違えば警告（管理外のサーバーなら「そのサーバーの .env で変える」）。プロジェクトページにも同じ注記。
- Tailscale のページ（新）: `tailscale serve status --json` を一覧（開く・削除）にし、追加（https/http・口・パス・出す先）。コマンドは `serve --bg --https=P [--set-path=/x] <target>`、削除は `serve --https=P [--set-path=/x] off`。Funnel は使わず、公開中のものは赤く出す。windows-host で `https:8444/ubtest`（文字）を画面から追加→削除して元の設定に戻ることを確かめた。
- 確かめ方: windows-host で `ub-app\shot-ui.ps1`（見える側のタスクで窓を撮る。別の口の試験用インスタンス）。管理外の口は `foreign.js`（3201 で偽の /api を返す）で再現。


## フェーズ5の結果（2026-12-03、windows-host で組んで確かめ、appshelf に載せた）

- 作り: `installer/unibridge.iss`（Inno Setup 6、windows-host に per-user で入っている `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`）・`scripts/package/build-win.ps1`（stage-win.ps1 → `app\` を `dotnet publish`（self-contained、.pdb は除く）→ ISCC）・ローカルのビルド用タスク・`ローカルのパッケージ掲載スクリプト`（手元から: bundle を ub-lib\src へ → 見える側のタスクで組む → exe を `dist/windows/` へ → `appshelf publish -app unibridge -os windows -arch x86_64`）。組むのは約 4 分。
- 大きさ: 入れる木 7624 ファイル 385MB（うち常駐アプリの publish が約 170MB）、インストーラー 96MB（lzma2/normal・solid）。
- 版: `0.1.0`＋組んだ日時（`yyyyMMddHHmm`）。版の数字はまだ上げる決まりが無い（更新は入れ直すだけなので、日時で新旧が分かれば足りる）。
- 上書き更新・アンインストールの前に止める相手を、**同じ場所から動いている常駐アプリだけ**にした（`--quit --only-this-root`。パイプの名前は口で決まるので、口が同じ別の場所の unibridge＝windows-host の ub-app\install まで止めてしまうため）。古い版の常駐アプリは `quit\t<場所>` を知らないので「unknown command」（終了コード 1＝動いていない扱い）を返し、止まらない。
- 確かめ（`ローカルのインストーラー確認スクリプト`、全部通った）: 黙って入る 42 秒・木が揃う・自動起動の値・アプリと機能・別の口（6393/3131/3130）と別の置き場（--data）で起こしてサーバー・画面 200・別の場所（組んだ木）からの --only-this-root は 3 で止まらない・同じ場所からは 0 で止まり子（redis・node）が残らない・上書き更新・置き場が残る・アンインストールで場所・自動起動の値・アプリと機能が消える。本番の自動起動の値は試験の間だけ書き換わり、最後に戻した。
- 画面で見た: `/LANG=ja` の最初の窓（インストール先の指定・既定の場所・385.5MB）。言語の選び直しの窓は Windows の表示言語（windows-host は英語）に合わせて English が既定。
- 気づいたこと: 入れた node.exe を初めて動かすと Windows ファイアウォールの許可の確認が出る（新しい場所の exe ごとに聞かれる）。試験の分は「キャンセル」で閉じ、できた遮断の規則 2 つは消した。
- 未確認: 対話で最後まで押す流れ（終わりの「起動する」）・仕事中の確認（Busy）・windows-host の本番を ub-app\install からインストーラーの場所へ移すこと（今の本番は ローカル反映スクリプト の入れ替えのまま）・SmartScreen の警告の出方（appshelf から落とした exe）。
