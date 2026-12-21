# Findings（Unityエラーの可視化の作業ログ）

## 2026-07-31

## 実装

`packages/backend/src/unity/process.ts` のみの変更。frontendとUnity側(C#)は無変更。

- `extractUnityLogExcerpt(logPath)` を追加（テストしやすいよう`export`している）
- `-logFile`のパスを`unityLogPath`変数に切り出し（従来は`args`配列にインラインで
  埋め込まれていて、失敗時に参照できなかった）
- `proc.on("close")`の失敗経路で抜粋を`onLog`へ流し、要約を`Error`メッセージに含める

配置は**失敗経路のみ**。`code === 0`の早期returnと、
`TOLERATED_EXIT_CODES`（スレッドabortによる擬似エラー）の早期returnの後ろに置いた。

## 途中で直した設計ミス

最初の実装では、エラー行を抽出したうえで**無条件にログ末尾20行も付けていた**。
実機で試したところ、Unityは終了時に必ずアロケータの統計を吐くため、
抜粋がこうなった:

```
--- Unityログ末尾 ---
      Peak Large allocation bytes 0 B
    [ALLOC_PROFILER]
      Requested Block Size 16.0 MB
      Peak Block count 1
      ...
    ##utp:{"type":"MemoryLeaks","version":2,...}
```

**原因が1行取れているのに、その下に無意味な20行が続く**という、
かえって読みにくい状態だった。そこで:

- エラー行が取れた場合は**末尾を付けない**
- 取れなかった場合のみ末尾を出し、その際も`[ALLOC_*]`・`Peak *`・`Requested *`・
  `##utp:`等のノイズ行を除外する

に変更した。「とりあえず情報を多く出す」が有害になる典型例だった。

## 検証結果

### 本題: 失敗原因がAPIから見えるようになった

存在しないPrefabパスでジョブを失敗させた場合。

**修正前**:
```
failedReason: Unity exited with code 1
```

**修正後**:
```
failedReason: Unity exited with code 1: [UnibridgeTools] DumpPrefabHierarchy failed:
              System.ArgumentException: Path: Assets/Nope/Missing.prefab, does not exist
```

ジョブのログにも同じ内容が載るので、SSEの進捗表示にも流れる。
`unity.log`のフルパスも併記しているので、さらに詳しく見たい場合の入口にもなる。

### 3つの分岐すべてを確認した

`extractUnityLogExcerpt`を直接呼んで分岐を確認した（`tsx`で実行）:

1. **エラー行あり** → エラー行のみ。`summary`が`failedReason`に載る
2. **エラー行なし** → 末尾を提示。ノイズ行（`[ALLOC_TEMP_TLS]`・`Peak Allocated memory`・
   `##utp:`）は除外され、`Aborting batchmode due to failure:`のような
   意味のある行は残った
3. **ログファイルが存在しない** → `(Unityのログを読めませんでした: <path>)`を返し、
   例外を投げない（失敗処理の途中でさらに落ちるのを避けるため）

### 成功したジョブは従来どおり

```
logs (件数=3):
    [Worker] start job: hierarchy-dump (id=32)
    [Unity] spawn: xvfb-run -a ...
    [Worker] completed: hierarchy-dump
```

抜粋処理は失敗経路にしか入らないので、成功時のログは1行も増えていない。

## 気づいたこと

- この問題は**Phase 1のEARSに明記されていた**（「失敗した事実とUnityのログを
  ユーザーに表示する」）にもかかわらず、プレビュー以外のジョブでは
  満たされていなかった。受け入れ条件を「そのタスクで作った機能」の範囲でしか
  確認しておらず、後から同じ仕組みに乗った機能（Hierarchy・Inspector・編集）には
  適用されていなかった、という構図
- 今回の発見も、意図的な失敗テストではなく**こちらのパス指定ミスという事故**が
  きっかけだった。Phase 1完了時の申し送りに「Unity失敗時のエラー表示は
  仕組みのみ実装済みで、意図的な失敗テストは未実施」とあったのが、
  そのまま現実になった形

## 対応しなかったもの

- **frontendでの表示確認**: linux-hostでfrontendを起動していないため未確認。
  既存のSSEログ表示の仕組みに載せているだけなので届くはずだが、実ブラウザ確認はしていない
- **エラーパターンの網羅**: 現状は`[UnibridgeTools] ... failed`・`Exception:`・
  `error CS`・`Unhandled Exception`の4種。実地で拾いながら育てる前提。
  取りこぼしてもフォールバック（末尾表示）が効くので、致命的にはならない設計にした
- **成功時のログ要約**: 今回は失敗時のみを対象にした
