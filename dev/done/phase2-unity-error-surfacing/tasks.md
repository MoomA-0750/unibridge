# Tasks

Unityジョブが失敗した時に、原因をAPI経由で見えるようにする。

## 受け入れ条件（EARS記法）

- IF Unityジョブが失敗した場合、THEN THE システム SHALL Unityのログから
  エラー内容を抽出して`failedReason`とジョブのログに含める
- THE システム SHALL Unityの終了時統計等のノイズでログ抜粋を埋めない
- IF Unityのログにエラーらしき行が見つからない場合、THEN THE システム SHALL
  ログ末尾を代わりに提示する（何も出さないより手がかりになる）
- IF Unityのログファイル自体が読めない場合、THEN THE システム SHALL
  そのこと自体を報告し、例外で落ちない
- THE 変更 SHALL 成功したジョブの挙動・ログを変えない

## 実装

- [x] `extractUnityLogExcerpt()`を`unity/process.ts`に追加
- [x] エラー行のパターン（`[UnibridgeTools] ... failed`、`Exception:`、`error CS`等）を定義
- [x] Unityの終了時統計等のノイズ行の除外パターンを定義
- [x] 失敗時に抜粋を`onLog`へ流し、要約を`Error`メッセージに含める
- [x] `tsc --noEmit` → エラー0

## 検証（linux-host実機）

- [x] 存在しないPrefabパスでジョブを失敗させ、`failedReason`に原因が出ること
- [x] ログ抜粋がアロケータ統計で埋まらないこと
- [x] エラー行が無いログでのフォールバック（ノイズ除外込み）
- [x] ログファイルが存在しない場合に落ちないこと
- [x] 成功したジョブのログが従来どおりであること

### 検証結果

**修正前**:
```
failedReason: Unity exited with code 1
logs: [start job, spawn]            ← 原因はサーバーのunity.logにしか無い
```

**修正後**:
```
failedReason: Unity exited with code 1: [UnibridgeTools] DumpPrefabHierarchy failed:
              System.ArgumentException: Path: Assets/Nope/Missing.prefab, does not exist
logs:
    [Worker] start job: hierarchy-dump (id=31)
    [Unity] spawn: xvfb-run -a ...
    --- Unityログ中のエラー ---
    [UnibridgeTools] DumpPrefabHierarchy failed: System.ArgumentException: Path: ... does not exist
    (全文: /home/example-user/.local/share/unibridge/screenshots/unity.log)
```

**フォールバック**（エラー行が無いログ）: 末尾が出て、`[ALLOC_*]`・`Peak *`・
`##utp:`等のノイズ行は除外され、`Aborting batchmode due to failure:`のような
意味のある行は残ることを確認。

**ログ欠損時**: `(Unityのログを読めませんでした: <path>)` を返し、例外にならない。

**成功時**: ログは`[Worker] start` / `[Unity] spawn` / `[Worker] completed`の
3行のままで従来と変わらない（抜粋処理は失敗経路にのみ入るため）。

### 受け入れ条件の充足状況

| 条件 | 状況 |
|---|---|
| 失敗時にUnityのエラー内容を`failedReason`とログに含める | ✅ |
| ノイズで埋めない | ✅ エラー行が取れた場合は末尾を付けない＋ノイズ除外 |
| エラー行が無ければ末尾を提示 | ✅ |
| ログが読めなくても落ちない | ✅ |
| 成功ジョブの挙動を変えない | ✅ |

## 持ち越し

- **frontendでの見せ方**は未確認（linux-hostでfrontendを起動していないため）。
  ジョブのログはSSEで表示される既存の仕組みに載るので、backendが正しい内容を
  流せば届くはずだが、実ブラウザでの確認はしていない
- エラー行のパターンは実地で拾いながら育てる前提。現状は
  `[UnibridgeTools] ... failed` / `Exception:` / `error CS` / `Unhandled Exception`
