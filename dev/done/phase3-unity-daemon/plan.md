# Plan

## EARS（受け入れ条件）

- WHEN ユーザーがHierarchy取得・Inspector取得・プロパティ編集を要求したとき、
  THE システム SHALL 常駐しているUnityへ指示を送り、**2秒以内**に結果を返す
  （実測目標は0.5秒以内。プロトタイプ実測0.32秒）
- WHEN 常駐Unityが起動していない状態で最初の要求が来たとき、
  THE システム SHALL Unityを起動してから処理し、その回だけ起動時間を要してよい
- WHEN 常駐Unityが`UNITY_DAEMON_IDLE_MS`の間使われなかったとき、
  THE システム SHALL 常駐Unityを終了させメモリを解放する
- WHEN 配置済みの`UnibridgeTools.cs`が更新されたとき、
  THE システム SHALL 次の要求の前に常駐Unityを再起動し、新しいコードで処理する
- WHEN 選択中のプロジェクトが切り替わったとき、
  THE システム SHALL 旧プロジェクトの常駐Unityを使わず、新プロジェクトで起動し直す
- WHEN Unity側の処理が失敗したとき、
  THE システム SHALL 失敗原因（`[UnibridgeTools]`のエラー行）をジョブのログと
  `failedReason`に載せる
- WHEN 常駐Unityの起動そのものが失敗したとき、
  THE システム SHALL Unityのログから原因を抽出して提示する（既存の仕組みを流用）
- WHEN 常駐Unityが応答しなくなったとき、
  THE システム SHALL それを検知して起動し直し、**1回だけ**要求を再試行する
- THE システム SHALL 同一プロジェクトに対してUnityプロセスを同時に2つ起動しない

## 実装方針

### A. Unity側（`unity-editor/UnibridgeTools.cs`）

1. **引数の入口を差し替える**
   ```csharp
   private static string[] requestArgs = null;  // 非nullなら常駐リクエスト処理中
   private static string GetArg(string name) {
       string[] args = requestArgs ?? Environment.GetCommandLineArgs();
       ...  // 以下は現状のまま
   }
   ```

2. **終了の出口を差し替える**
   ```csharp
   private static int daemonExitCode = 0;
   private static void Done(int code) {
       if (requestArgs != null) { daemonExitCode = code; return; }
       EditorApplication.Exit(code);
   }
   ```
   既存メソッド内の`EditorApplication.Exit(n)`をすべて`Done(n)`に置換する。
   `Done(1); return;`で以降の処理を飛ばす制御フローは現状と同一。

3. **`StartDaemon()`を追加**（`-executeMethod UnibridgeTools.StartDaemon -daemonPort N`、`-quit`なし）
   - `TcpListener`をループバック（127.0.0.1）に立てる。**`HttpListener`は使わない**
   - 受信スレッド: 最小限のHTTPを自前でパース（リクエスト行 → ヘッダ → Content-Length分のボディ）
   - リクエストは`EditorApplication.update`のポンプ経由でメインスレッドへ渡し、
     `ManualResetEventSlim`で完了を待ってからレスポンスを書く
   - 1接続1リクエストで`Connection: close`。keep-aliveの状態機械を持たない
   - `Content-Length`は**UTF-8バイト数**（日本語ログが載るため）

4. **エンドポイント**

   | パス | 内容 |
   |---|---|
   | `/ping` | `{"ok":true}`。死活監視と起動完了判定に使う |
   | `/run` | `{"method":"DumpHierarchy","args":["-scenePath","..."]}` を実行 |
   | `/shutdown` | レスポンスを返してから`EditorApplication.Exit(0)` |

   `/run`のレスポンス: `{"ok":bool,"exitCode":int,"elapsedMs":int,"logs":[...]}`
   `logs`は処理中の`Application.logMessageReceived`から集めた
   `[UnibridgeTools]`行と警告・エラー行。

5. **ドメインリロードからの復帰**
   `SessionState`に「常駐すべき」フラグとポートを持たせ、`[InitializeOnLoad]`の
   静的コンストラクタで待ち受けを立て直す。想定外のリロードで
   2GBのゾンビが無反応のまま残るのを防ぐ保険。

### B. backend側（`packages/backend/src/unity/process.ts`）

- `extractUnityLogExcerpt()`は**そのまま残す**（起動失敗時に使う）
- `runUnityJob(options, onLog)`のシグネチャは維持し、内部で経路を選ぶ
  - `options.requiresFreshDomain === true` → 従来のspawn（常駐を落としてから）
  - それ以外 → 常駐へHTTP
- 常駐のライフサイクル
  - `ensureDaemon(projectPath)`: 生きていて・同じプロジェクトで・
    `UnibridgeTools.cs`のスタンプが同じなら再利用。違えば落として起動し直す
  - 起動: 空きポートを取得 → spawn（`-quit`なし・`-logFile unity-daemon.log`）→
    `/ping`が通るまでポーリング（既定300秒。冷起動271秒の実績があるため）
  - 起動失敗: プロセスをkill → `extractUnityLogExcerpt()`で原因を出して throw
  - `<screenshotDir>/unity-daemon.json`にpid/port/projectPathを記録し、
    backend再起動時にpingが通れば拾い直す
  - アイドルタイマー（既定10分）で`/shutdown`
  - 要求は直列化（BullMQのconcurrencyは1だが、多重呼び出しに耐えるようにする）
  - 接続エラーは1回だけ再起動して再試行
- `stopUnityDaemon(reason)`をexportし、Unityの外でプロジェクトが変わる箇所から呼ぶ
  （git pull・ファイルのアップロード/削除・VPM操作）

### C. `config.ts`

| 環境変数 | 既定 | 意味 |
|---|---|---|
| `UNITY_DAEMON_IDLE_MS` | 600000 | 無操作でこの時間が過ぎたら常駐を落とす |
| `UNITY_DAEMON_STARTUP_TIMEOUT_MS` | 300000 | 起動完了待ちの上限（冷起動271秒の実績） |
| `UNITY_DAEMON_REQUEST_TIMEOUT_MS` | 300000 | 1リクエストの上限 |
| `UNITY_DAEMON_ENABLED` | true | falseで全部従来のspawn方式に戻す（退避経路） |

## 検証

1. `/ping`の往復と`/run`の`elapsedMs`をbackendのログに出す
2. Hierarchy取得・Inspector取得・編集・シーン一覧を実測（目標0.5秒以内）
3. **プレビュー撮影の所要時間を実測する**（このタスクの主要な成果物のひとつ。
   撮影はレンダリングを伴うのでHierarchy取得とは別物）
4. 失敗経路: 存在しないPrefabパスを投げてエラーがAPIに出ること
   （**ファイルを退避する方法は取らない** — 前回`.meta`のGUIDが再生成されて
   Variantの参照を壊しかけた）
5. アイドル終了・スクリプト更新での再起動・プロジェクト切替を確認
6. 実ブラウザ（`/chrome`）で体感を確認
7. 常駐プロセスが残っていないことを確認して終わる
