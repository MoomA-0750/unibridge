# Tasks

編集したらプレビューが自動で撮り直されるようにする。トグルで切れるようにする。

## 0. 着手前に確認する

- [x] 自動再撮影の**既定値**（ON / OFF）をユーザーに1問だけ聞く
      （判断材料: 画像1枚245KB、編集20回で約5MB）

## 1. 先読み起動（backend）

- [x] `routes/projects.ts` の `PUT /current` の自動キャプチャから
      「サムネイルが無ければ」の条件を外し、毎回積むようにする
- [x] コメントを実態（常駐の先読み起動＋初回プレビュー）に合わせて直す
- [x] プロジェクト選択のレスポンスがブロックされないことを確認

## 2. 自動再撮影の状態（frontend）

- [x] `app/context/AutoPreviewContext.tsx` を作る
      （`ProjectContext.tsx` と同じ形。portal境界を越えることは実証済み）
- [x] provider を `page.tsx` の `ProjectContext.Provider` と同じ階層に置く
- [x] トグルの状態を localStorage に永続化する
- [x] デバウンス（600ms程度）と重複排除を provider 側に実装する

## 3. 発火と受け取り（frontend）

- [x] `HierarchyPanel` の apply-edit 完了時に `requestRecapture()` を呼ぶ
- [x] `PreviewPanel` が撮影完了を受けて画像を更新する
- [x] 手動の `capture()` と provider 側の撮影で二重管理にならないよう整理する
- [x] `PreviewPanel` ヘッダにトグルを置く（モバイルのタップ領域に配慮）

## 4. 検証（実機ブラウザ / `/chrome`）

- [x] トグルON: 編集 → プレビューが自動で変わる
- [x] トグルOFF: 編集しても撮影ジョブが投入されない
- [x] 連続編集で撮影が1回にまとまる。Hierarchy取得が詰まらない
      → **詰まらないことは確認（`waiting`は常に空）。「1回にまとまる」は
      UI上ほぼ起きない**（保存の直列化とworkerの同時実行数1で、編集の成功間隔が
      最短0.8秒＝デバウンス600msの窓に入らない）。重複排除は撮影5連打で検証し、
      投入されたジョブは2件（実行中1件＋畳んだ1件）。詳細は`findings.md`
- [x] プレビュータブを閉じた状態で編集 → 開き直すと最新になっている
- [x] プロジェクト選択だけで常駐が起き、プレビューが出る
- [x] リロード後もトグルの状態が保たれる
- [x] **Prefab編集がシーンのプレビューに反映されるか**を確認し、
      反映されないなら撮り直さない or UIで明示する
- [x] 撮影が失敗しても編集操作が失敗扱いにならない

## 5. 仕上げ

- [x] eslint（`react-hooks/set-state-in-effect`はdisableコメントで対応する方針）
- [x] READMEに自動再撮影とトグルの説明を追記
- [x] `findings.md` に実測と判断を記録
- [x] Vaultに反映
- [x] 常駐Unityの残存が無いことを確認
- [x] `dev/active/` → `dev/done/`
