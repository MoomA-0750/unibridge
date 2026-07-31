# Tasks

編集したらプレビューが自動で撮り直されるようにする。トグルで切れるようにする。

## 0. 着手前に確認する

- [ ] 自動再撮影の**既定値**（ON / OFF）をユーザーに1問だけ聞く
      （判断材料: 画像1枚245KB、編集20回で約5MB）

## 1. 先読み起動（backend）

- [ ] `routes/projects.ts` の `PUT /current` の自動キャプチャから
      「サムネイルが無ければ」の条件を外し、毎回積むようにする
- [ ] コメントを実態（常駐の先読み起動＋初回プレビュー）に合わせて直す
- [ ] プロジェクト選択のレスポンスがブロックされないことを確認

## 2. 自動再撮影の状態（frontend）

- [ ] `app/context/AutoPreviewContext.tsx` を作る
      （`ProjectContext.tsx` と同じ形。portal境界を越えることは実証済み）
- [ ] provider を `page.tsx` の `ProjectContext.Provider` と同じ階層に置く
- [ ] トグルの状態を localStorage に永続化する
- [ ] デバウンス（600ms程度）と重複排除を provider 側に実装する

## 3. 発火と受け取り（frontend）

- [ ] `HierarchyPanel` の apply-edit 完了時に `requestRecapture()` を呼ぶ
- [ ] `PreviewPanel` が撮影完了を受けて画像を更新する
- [ ] 手動の `capture()` と provider 側の撮影で二重管理にならないよう整理する
- [ ] `PreviewPanel` ヘッダにトグルを置く（モバイルのタップ領域に配慮）

## 4. 検証（実機ブラウザ / `/chrome`）

- [ ] トグルON: 編集 → プレビューが自動で変わる
- [ ] トグルOFF: 編集しても撮影ジョブが投入されない
- [ ] 連続編集で撮影が1回にまとまる。Hierarchy取得が詰まらない
- [ ] プレビュータブを閉じた状態で編集 → 開き直すと最新になっている
- [ ] プロジェクト選択だけで常駐が起き、プレビューが出る
- [ ] リロード後もトグルの状態が保たれる
- [ ] **Prefab編集がシーンのプレビューに反映されるか**を確認し、
      反映されないなら撮り直さない or UIで明示する
- [ ] 撮影が失敗しても編集操作が失敗扱いにならない

## 5. 仕上げ

- [ ] eslint（`react-hooks/set-state-in-effect`はdisableコメントで対応する方針）
- [ ] READMEに自動再撮影とトグルの説明を追記
- [ ] `findings.md` に実測と判断を記録
- [ ] Vaultに反映
- [ ] 常駐Unityの残存が無いことを確認
- [ ] `dev/active/` → `dev/done/`
