# Tasks — S5 ログ集約パネル

親: `dev/done/usage-feedback-2026-08/`（そちらのS5）。
決定は `context.md` 4章と `plan.md` 2章、実測は `findings.md`。

## 完了（2026-08-12）

### 決定
- [x] Q7: 各パネルのログ行は**集約パネルに寄せる**。
      ただし「実行中」「失敗の理由」「ログパネルへの導線」は残す
- [x] Q8: **メモリだけ**（backendの再起動で消えてよい）

### backend
- [x] `logs/bus.ts`: リングバッファ・`seq`・`source`・`level`・購読
- [x] `logs/bus.ts`: 捨てた件数を数える（**黙って捨てない**）
- [x] `logs/bus.ts`: `OnLog` 型（`(line, level?)`）。
      **抜粋を赤くするために要る**（`findings.md` 4章）
- [x] `config.ts`: `logs.maxEntries`（既定2000）
- [x] ジョブ: `worker.ts` の `onLog` 1か所で全種類を載せる。
      失敗の理由は `worker.on("failed")` で1回だけ
- [x] SSE直結: `routes/vpm.ts` の `sseLog` / `sseDone`、`routes/projects.ts` の clone
- [x] Git: `routes/git.ts` の checkout/stage/commit/push/pull と onError
- [x] console: daemon・watcher・manager・editor-scripts・history・redis・
      migration・index を `reportLog` に。**ターミナルへの出力は残した**
- [x] `routes/logs.ts`: `GET /api/logs`・`GET /api/logs/stream`・`DELETE /api/logs`
- [x] SSEに圧縮させないヘッダ（`routes/jobs.ts` と同じ）

### frontend
- [x] `LogPanel.tsx`（時刻・出どころ・行／出どころ別の絞り込み／検索／
      エラーと警告だけ／自動追尾／消す）
- [x] `panels.tsx` に `logs` を足す（アイコン＋メニュー、`initial: false`）
- [x] `PanelActivity.tsx`（実行中・失敗の理由・ログパネルへの導線）
- [x] VPM・設定・Hierarchy・プレビュー・アップロード・Git からログ行を外した
- [x] `UploadContext` の `log: string[]` → `notice: string | null`
      （**進捗の読み取りは残す**。外すと進捗バーが動かない）
- [x] `.vpmLog` をCSSごと削除

### 文言
- [x] `daemon.ts` / `process.ts` の「詳細は上のUnityログ抜粋を参照」を
      「原因はログパネルのUnityログ抜粋を確認してください」に

### 検証（実機）
- [x] **受け入れ条件: Unityの起動失敗で、案内が指す場所に抜粋が出た**
      （偽Unityで2通り。`findings.md` 3章）
- [x] SSEが中継で詰まらない（`Accept-Encoding: gzip` を明示したcurl）
- [x] ログパネルを開いていない状態の操作も、後から開くと残っている
- [x] 検索・出どころ別の絞り込み・エラーと警告だけ・消す
- [x] 1280px幅と403px幅。初期レイアウトは変わっていない（ログタブは出ない）
- [x] コンソールにエラー・hydration警告なし
- [x] `.env` を控えて戻した（sha256一致）

### 実測して初めて出た不具合（どちらもその場で直した）
- [x] **抜粋が2回バスに載っていた**。しかも片方が `info` で
      「エラーと警告だけ」から漏れていた（`findings.md` 4章）
- [x] **空のログ箱が全高を占め**、案内文が下へ押し出されていた（同5章）

## 残り

- [x] **実アップロードでの見え方を確認した**（2026-08-13、macOSでの実アップロード）。
      `source: "upload"` で79行ちゃんと載っていたが、**失敗行まで `info` だった**ので
      「エラーと警告だけ」で絞ると失敗が1行も出なかった。`findings.md` 10章に書いて直した
## 残した制約（作業ではない）

`config.ts` 自身の起動ログ（`[Config] …`）はバスに載せていない。
`logs/bus.ts` が `config` を読むので循環importになるため。
設定パネルに同じ値が出ているので実害は無い。

**チェックボックスにしていたが、これは「やり残し」ではなく決定。**
未完のまま `dev/active` に居座る理由になっていたので、書き方を直した。
