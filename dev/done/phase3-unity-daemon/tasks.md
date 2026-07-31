# Tasks

Unity操作を常駐方式に変え、25秒 → 0.3秒台にする。

## 1. Unity側: 常駐の待ち受けを作る

- [x] `GetArg`をリクエスト引数対応にする
- [x] `EditorApplication.Exit(n)` → `Done(n)` に置換する
- [x] `StartDaemon()`（TcpListener・自前HTTP・メインスレッドへのポンプ）
- [x] `/ping` `/run` `/shutdown`
- [x] `Application.logMessageReceived`でログを拾ってレスポンスに載せる
- [x] ドメインリロードからの復帰（SessionState + InitializeOnLoad）
- [x] 検証プロジェクトへ配置してコンパイルが通ることを確認
- [x] `/ping`でUnity本体のpidを返す（実装中に判明した`setsid()`問題への対処）

## 2. backend側: ライフサイクル管理

- [x] `config.ts`に常駐関連の設定を追加
- [x] 起動（空きポート・spawn・`/ping`ポーリング・起動失敗時のログ抽出）
- [x] 状態ファイルによるbackend再起動またぎの再利用
- [x] アイドル終了
- [x] プロジェクト切替・`UnibridgeTools.cs`更新の検知で再起動
- [x] リクエストの直列化と、接続エラー時の1回だけの再試行
- [x] リクエスト前の`/ping`による死活確認（無応答時に5分待たないため）
- [x] `runUnityJob`の経路分岐（インポート系は従来のspawn＋事前に常駐を落とす）
- [x] `stopUnityDaemon`をプロジェクト外部変更の箇所から呼ぶ
      （git pull・チェックアウト・ファイル操作・VPM操作）

## 3. 実測

- [x] Hierarchy取得 … シーン 0.40秒 / Prefab 0.072秒
- [x] Inspector取得 … シーン 0.41秒 / Prefab 0.068秒
- [x] プロパティ編集 … 0.50秒
- [x] シーン一覧 … 0.070秒
- [x] **プレビュー撮影 … 0.55秒**（常駐起動後の初回のみ2.93秒）
- [x] 常駐の起動（温）… 21.6〜24.8秒

## 4. 異常系

- [x] Unity側の処理失敗が`failedReason`に出る（存在しないパスを投げる方法で）
- [x] 常駐の起動失敗でUnityログの抜粋が出る
- [x] 応答しなくなった常駐の検知と再起動（SIGSTOPで実測・47秒で自動復帰）
- [x] アイドル終了後の再起動
- [x] `UnibridgeTools.cs`を更新したら再起動される
- [x] 常駐中のGit操作

## 5. 仕上げ

- [x] 実ブラウザで確認（Hierarchy 331ms・撮影 464ms）
- [x] frontendの「約25秒かかります」という案内文を更新
- [x] READMEの更新・`.env.example`に常駐の設定を追記
- [x] `findings.md`に実測値をまとめる
- [x] Vaultに反映
- [x] 常駐プロセスの残存が無いことを確認
- [x] `dev/active/` → `dev/done/`

---

## 結果サマリ

| 操作 | 従来 | 常駐方式 |
|---|---|---|
| Hierarchy取得 | 約25秒 | **0.40秒** |
| Inspector取得 | 約25秒 | **0.41秒** |
| プロパティ編集 | 約25秒 | **0.50秒** |
| プレビュー撮影 | 約25秒 | **0.55秒** |

**実装して初めて分かった罠**: Unityは起動時に`setsid()`して独立した
プロセスグループになるため、`xvfb-run`のpidに対する`kill(-pid)`が届かない。
常駐が`/ping`で自分のpidを名乗る方式で解決した。詳細は`findings.md`。

**自動プレビューの要否**: 撮影が0.55秒になったので前提は変わった。
ただし常駐起動後の初回だけ2.93秒かかる点は判断材料に含める必要がある。
