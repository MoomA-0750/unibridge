"use client";

import { useEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { tags } from "@lezer/highlight";
import { json } from "@codemirror/lang-json";
import { clike, csharp } from "@codemirror/legacy-modes/mode/clike";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import { javascript } from "@codemirror/legacy-modes/mode/javascript";
import { xml } from "@codemirror/legacy-modes/mode/xml";
import { css } from "@codemirror/legacy-modes/mode/css";

// ---------------------------------------------------------------------------
// テキストのパネルの編集部品（CodeMirror 6）。色分け・行番号・括弧の対応・検索（Ctrl+F）・折りたたみ・
// 元に戻す（Ctrl+Z）を付ける。中身は親が持ち、ここは打たれたら onChange で返すだけ。
// ---------------------------------------------------------------------------

const words = (s: string) => Object.fromEntries(s.split(" ").map((w) => [w, true]));

/** Unity のシェーダー（ShaderLab と HLSL・CG）。legacy-modes には無いので C 系の形で語を足す */
const hlsl = clike({
  name: "hlsl",
  keywords: words(
    "if else for while do switch case default break continue return discard struct cbuffer " +
      "static const uniform in out inout inline register packoffset typedef " +
      "Shader Properties SubShader Pass Tags LOD Cull ZWrite ZTest Blend BlendOp ColorMask Stencil " +
      "CGPROGRAM ENDCG HLSLPROGRAM ENDHLSL CGINCLUDE HLSLINCLUDE Fallback FallBack CustomEditor UsePass GrabPass Name Offset AlphaToMask",
  ),
  types: words(
    "void bool int uint half float double fixed min16float " +
      "float2 float3 float4 half2 half3 half4 fixed2 fixed3 fixed4 int2 int3 int4 uint2 uint3 uint4 bool2 bool3 bool4 " +
      "float2x2 float3x3 float4x4 float3x4 float4x3 half3x3 half4x4 " +
      "sampler sampler2D sampler3D samplerCUBE SamplerState Texture2D Texture3D TextureCube Texture2DArray " +
      "Range Color Vector Float Int 2D 3D Cube",
  ),
  blockKeywords: words("if else for while do switch struct cbuffer"),
  atoms: words("true false"),
  hooks: {
    "#": (stream: { skipToEnd: () => void }) => {
      stream.skipToEnd();
      return "meta";
    },
  },
});

function languageOf(path: string): Extension[] {
  const ext = /\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  switch (ext) {
    case "cs":
      return [StreamLanguage.define(csharp)];
    case "shader":
    case "cginc":
    case "hlsl":
    case "hlslinc":
    case "compute":
    case "glsl":
    case "glslinc":
      return [StreamLanguage.define(hlsl)];
    case "json":
    case "asmdef":
    case "asmref":
    case "inputactions":
      return [json()];
    case "yaml":
    case "yml":
    case "asset":
    case "unity":
    case "prefab":
    case "mat":
    case "anim":
    case "controller":
    case "meta":
      return [StreamLanguage.define(yaml)];
    case "js":
    case "mjs":
    case "cjs":
    case "ts":
      return [StreamLanguage.define(javascript)];
    case "xml":
    case "uxml":
    case "html":
      return [StreamLanguage.define(xml)];
    case "css":
    case "uss":
      return [StreamLanguage.define(css)];
    default:
      return [];
  }
}

/** 色は CSS の変数で持ち、テーマ（ライト・ダーク）は ui.module.css の .codeEditor で切り替える */
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword], color: "var(--syn-keyword)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--syn-type)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-string)" },
  { tag: [tags.number, tags.bool, tags.atom, tags.null], color: "var(--syn-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.meta, tags.processingInstruction], color: "var(--syn-meta)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--syn-property)" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--syn-function)" },
  { tag: tags.tagName, color: "var(--syn-keyword)" },
  { tag: tags.invalid, color: "var(--danger, #e5484d)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--background)", color: "var(--foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: 'ui-monospace, "Geist Mono", monospace', fontSize: "var(--ui-font-small)", lineHeight: "18px" },
  ".cm-content": { caretColor: "var(--foreground)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
  ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted)", borderRight: "1px solid var(--border)" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--foreground) 5%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--foreground) 7%, transparent)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 32%, transparent) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 28%, transparent)", outline: "none" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, #f5a623 30%, transparent)" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, #f5a623 55%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--raised)", color: "var(--foreground)", borderColor: "var(--border)" },
  ".cm-panel input, .cm-panel button": { font: "inherit", fontSize: "var(--ui-font-small)" },
  ".cm-textfield": {
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    border: "1px solid var(--border-strong, var(--border))",
    borderRadius: "4px",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--raised)",
    color: "var(--foreground)",
    border: "1px solid var(--border-strong, var(--border))",
    borderRadius: "4px",
  },
  ".cm-foldPlaceholder": { backgroundColor: "var(--raised)", border: "1px solid var(--border)", color: "var(--muted)" },
});

/** 検索の窓などの文言（日本語のとき） */
const PHRASES_JA: Record<string, string> = {
  Find: "探す",
  Replace: "置き換え",
  next: "次",
  previous: "前",
  all: "すべて",
  "match case": "大文字小文字",
  regexp: "正規表現",
  "by word": "単語で",
  replace: "置き換え",
  "replace all": "すべて置き換え",
  close: "閉じる",
  "Go to line": "行へ移る",
  go: "移る",
  "Folded lines": "たたんだ行",
  "Unfolded lines": "広げた行",
  "Fold line": "行をたたむ",
  "Unfold line": "行を広げる",
};

export function CodeEditor({
  path,
  value,
  onChange,
  onSave,
  locale,
}: {
  path: string;
  value: string;
  onChange: (text: string) => void;
  onSave: () => void;
  locale: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // 最新の関数を参照する（作り直さずに済むように）
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onChangeRef.current = onChange;
    onSaveRef.current = onSave;
  });

  // ファイルごとに作る（親は key={path} で付け替える）
  useEffect(() => {
    if (!hostRef.current) return;
    const tabs = /\n\t/.test(value) || value.startsWith("\t");
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          syntaxHighlighting(highlight),
          bracketMatching(),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          search({ top: true }),
          indentUnit.of(tabs ? "\t" : "    "),
          EditorState.tabSize.of(4),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            indentWithTab,
          ]),
          ...languageOf(path),
          theme,
          locale === "ja" ? EditorState.phrases.of(PHRASES_JA) : [],
          EditorView.contentAttributes.of({ "aria-label": path, spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 作るのはファイルが替わったときだけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, locale]);

  // 外から中身が替わったとき（読み直す）は、打った分と食い違うときだけ入れ替える
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) view.dispatch({ changes: { from: 0, to: cur.length, insert: value } });
  }, [value]);

  return (
    <div
      ref={hostRef}
      className="codeEditorHost"
      style={{ flex: "1 1 auto", minWidth: 0, minHeight: 0, height: "100%" }}
      // ほかのパネルのショートカット（Delete・Ctrl+D など）に渡さない
      onKeyDown={(e) => e.stopPropagation()}
    />
  );
}
