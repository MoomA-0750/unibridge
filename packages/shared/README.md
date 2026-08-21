# @unibridge/shared

backend と frontend の**両方が同じ形だと思っている**データの型。

## なぜ `.d.ts` 1本なのか

**実行時には何も存在しない。** 型しか置かないので、どちらから import しても
`import type` で消える。ビルド成果物も要らず、backend の `rootDir: src` にも
frontend の bundler 解決にも引っかからない。

値（定数・関数）をここに置きたくなったら、それは共有パッケージではなく
どちらかの持ち物なので、置き場所から考え直すこと。

## なぜ既存の型を移していないのか

`packages/frontend/lib/types.ts` には937行の型があり、その多くは backend の
JSON をそのまま写したもの。一度に移すと差分が巨大になり、レビューできない。
**新しく作る型からここに置く**という方針で、既存の移行は必要になったときに行う
（`dev/active/editor-tool-integration/plan.md`）。

## 実際に何が起きたか

`expectedTypeId`（D24）を backend の zod で必須にしたとき、frontend 側の
`PropertyEdit` は別に定義されていたため**型検査は通ったまま、実行時に400になる**
状態が一瞬できた。二重定義がある限りこれは繰り返し起きる。
