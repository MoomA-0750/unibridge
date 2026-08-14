# Plan — S6 レイアウト保存

決定は `context.md` 3章、手順は `tasks.md`、実測は `findings.md`。

---

## 1. 形

```
ヘッダ  [パネル ▾] [レイアウト ▾]        ← 追加するのは右の1つだけ
          └ 保存したものの一覧（この画面のもの）
          └ 現在のレイアウトを保存…（名前を入れる）
          └ 上書き保存（呼び出し中だけ）
          └ 初期レイアウトに戻す

backend  GET/POST /api/layouts, PUT/DELETE /api/layouts/:id
         → ~/.unibridge/layouts.json
```

## 2. データ

```jsonc
// ~/.unibridge/layouts.json
{
  "layouts": [
    {
      "id": "l-1a2b3c",
      "name": "作業用",
      "scope": "manage",          // manage | editor（Q6）
      "savedAt": "2026-08-12T...",
      "savedWidth": 1316,          // 保存した時の画面幅。一覧に出して判断材料にする
      "grid": { /* dockviewの toJSON() そのまま */ }
    }
  ]
}
```

- `scope` は保存した画面。**一覧はその画面のものだけ返す**
- `savedWidth` は「スマホで保存したものをPCで呼ぶ／その逆」を
  ユーザーが分かるようにするためだけの表示用。動作は変えない

## 3. 進める順番

1. **backend**（`layouts/store.ts` + `routes/layouts.ts`）。curlで往復を確かめる
2. **frontend の橋**（`PanelHostContext` に `getLayout`/`applyLayout`/`resetLayout` を足す）
3. **`LayoutMenu.tsx`**（保存・呼び出し・上書き・削除・既定に戻す）
4. **復元**（`DockviewShell` のマウント時。端末に記録したIDを当て直す）
5. **ファイルパネルの場所**（`params.path`。Q18）
6. 実機・実ブラウザで検証 → README → コミット

## 4. 気をつけること（このリポジトリで踏んだもの）

- **パネルは何枚でも開ける。** レイアウトを呼び出したら、開いていた
  「レイアウト」メニューの表示（使用中の名前）もその場で直す
- **`fromJSON` は例外を投げうる。** 当てる前に `contentComponent` が
  この画面の種類にあるか確かめる。壊れていたら既定に戻して、そう言う
- 「保存しました」を出す前に、backendの応答を待つ（`done`/`success`と同じ話）
- 新しい色は足さない。既存の `panelMenu*` クラスに寄せる
