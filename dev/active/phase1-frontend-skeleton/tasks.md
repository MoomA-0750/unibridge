# Tasks

Vault `Human/Projects/Unibridge.md` の「T1: frontend土台＋プロジェクト選択」の受け入れ条件を満たすことがゴール。

## 準備・調査
- [ ] タイリングUIライブラリを決める（dockviewが第一候補。react-mosaic / golden-layout等と比較し、
      スマホ幅での挙動とReact 19 / Next.js App Router対応を確認する）
- [ ] Next.jsのバージョンとルーティング方式を決める（App Router想定）
- [ ] backendとの通信方式を決める（素のfetch + SWR/TanStack Query等。SSEを使う箇所があるため
      `current/watch`との相性も見ておく）

## 実装
- [ ] `packages/frontend` にNext.jsプロジェクトを作成し、pnpm workspaceに組み込む
- [ ] ルートの`package.json`にfrontendの起動スクリプトを追加（backendと同時起動できると楽。
      ルートに`concurrently`が入っている）
- [ ] backendのCORS許可originをNext.js向けに変更する（`packages/backend/src/index.ts`）
      - localhost:3000 に加え、**Tailscale経由のアクセス元も許可する**必要がある
- [ ] プロジェクト一覧の取得・表示（名前・最終更新日時・git有無・リモートURL）
- [ ] プロジェクトの選択（`PUT /api/projects/current`）と選択状態の表示
- [ ] リロード後に選択状態が復元されることの確認（backend側で永続化済み）
- [ ] 未選択時の導線（選択を促す表示、他パネルの操作不可化）
- [ ] APIエラーをUIに表示する仕組み（握り潰さない。Phase 0の教訓）
- [ ] タイリングUIの土台に載せ替える（パネルを並べられる最小構成）
- [ ] スマホ画面幅でのレイアウト調整

## 検証
- [ ] PCのブラウザで受け入れ条件を1つずつ確認する
- [ ] Next.js dev serverを外部からアクセス可能にする（`--hostname 0.0.0.0`等）
- [ ] **Tailscale経由でスマホの実機ブラウザから接続し、操作できることを確認する**
- [ ] 数万ファイル規模のプロジェクト（`phase0-testproj`）で一覧・選択が数秒以内に完了することを確認

## 任意（気になれば本タスクで直してよい小さい修正）
- [ ] `projects/watcher.ts` の`ignored`パターンをフォワードスラッシュに正規化する
      （Windowsで効いておらず、Unity実行のたびにEBUSYエラーが出る。`current/watch`のSSEを使うなら影響あり）

## まとめ
- [ ] 受け入れ条件の充足状況を記録する
- [ ] 次タスク（ファイルブラウザ）に申し送る事項を整理する
- [ ] 結論をVault側 `Human/Projects/Unibridge.md` に反映する
