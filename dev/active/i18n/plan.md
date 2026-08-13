# Plan — S9 英語対応

決定は `context.md` 5章。作業は `tasks.md`。結果は `findings.md`。

## 1. 進め方

**仕組みを先に作り、パネル単位で訳し切って進める。**
1画面の中で日本語と英語が混ざる状態で止めない（`context.md` 6章）。

```
lib/i18n/
  ja.ts       日本語の辞書（キーの正）
  en.ts       英語の辞書（Record<keyof typeof ja, string> で型が付く）
  index.ts    Locale型・t()・補間・辞書の解決
  locale.ts   端末ごとの保存（theme.ts と同じ作り）
app/context/LocaleContext.tsx   切り替えで再描画させるためのProvider
```

- **キーの正は `ja.ts`。** `en.ts` は `Record<keyof typeof ja, string>` で受けるので、
  キーが1つ足りないだけで `tsc --noEmit` が落ちる。これが訳し漏れの検出器になる
- 補間は `t("key", { name })` の形。`{name}` を置換するだけの実装にする
  （複数形は英語側だけの都合なので、必要な箇所は**キーを分ける**）

## 2. 順番

1. **仕組み**（辞書・`t()`・Provider・localStorage・設定パネルの項目）
2. **backendのエラーをコード化**（33件 → 重複を畳んで実際はもっと少ない）。
   `{ error: 英語, code, params }` にし、`lib/api.ts` が `code` を優先して訳す
3. **frontendをパネル単位で変換**。塊の大きい順ではなく**触りやすい順**に:
   共通（ヘッダ・メニュー・パネル名）→ 小さいパネル → Git → VPM →
   Hierarchy → History → アップロード系3ファイル（187件・最大）
4. **画面で確認**（日本語／English、PC幅・スマホ幅）
5. README・親の索引

## 3. やらないこと

- **ログ行の翻訳**（Q30）。Unityとvrc-getの生出力が英語のまま混ざるので揃わない
- **URLで言語を切る作り**（`/ja/...`）。端末ごとの設定で切り替えるため不要
- **日本語以外の第3言語**。仕組みとしては足せる形にするが、辞書は作らない
- コメントの英訳。コードのコメントは日本語のままでよい（読み手は開発者）

## 4. 判断が要りそうなところ（作業中に出たら `findings.md` へ）

- 「3件」「5分前」のような**数と単位**。英語では語順も複数形も変わる。
  キーを分けるか、専用のヘルパーを1つ置くか
- `THEME_LABEL` / `CONTROL_LABEL` のような**モジュール定数**。
  そのままだと切り替えで再描画されないので、関数に変えるか `t()` を呼ぶ側へ移す
- Unityやgitの**固有名詞**（`.gitignore`・`GameObject`・`Prefab`）は訳さない
