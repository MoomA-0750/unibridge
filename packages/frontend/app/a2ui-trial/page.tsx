"use client";

import { AssistantMarkdown } from "../components/AssistantMarkdown";
import { ChoicesHostContext } from "../components/ChoicesCard";
import { useState } from "react";

// 【試作】Claude を呼ばずに、A2UI の塊を AssistantMarkdown 越しに描いて確かめるページ（a2ui-lab 併用の試験用）
const GOOD = {
  version: "1.0",
  createSurface: {
    surfaceId: "x",
    catalogId: "https://unibridge.local/catalogs/a2ui-trial-v1.json",
    dataModel: { chk: { shape: true, mat: false, tex: true }, quality: 70, note: "" },
    components: [
      { id: "root", component: "Card", child: "col" },
      { id: "col", component: "Column", children: ["h", "c1", "c2", "c3", "sl", "tf", "go"] },
      { id: "h", component: "Text", text: "アップロード前の確認項目を選んでください" },
      { id: "c1", component: "CheckBox", label: "シェイプキーを点検", value: { "@path": "/chk/shape" } },
      { id: "c2", component: "CheckBox", label: "マテリアルを点検", value: { "@path": "/chk/mat" } },
      { id: "c3", component: "CheckBox", label: "テクスチャ容量を点検", value: { "@path": "/chk/tex" } },
      { id: "sl", component: "Slider", label: "テクスチャの品質", min: 0, max: 100, value: { "@path": "/quality" } },
      { id: "tf", component: "TextField", label: "メモ", value: { "@path": "/note" } },
      { id: "got", component: "Text", text: "この条件で進める" },
      {
        id: "go", component: "Button", variant: "primary", child: "got",
        action: { event: { name: "send", context: { シェイプキー: { "@path": "/chk/shape" }, マテリアル: { "@path": "/chk/mat" }, テクスチャ: { "@path": "/chk/tex" }, 品質: { "@path": "/quality" }, メモ: { "@path": "/note" } } } },
      },
    ],
  },
};
const BAD_COMPONENT = { version: "1.0", createSurface: { surfaceId: "x", catalogId: "x", components: [{ id: "root", component: "Image", url: "https://evil.example/a.png" }] } };
const BAD_ACTION = { version: "1.0", createSurface: { surfaceId: "x", catalogId: "x", components: [{ id: "root", component: "Button", child: "t", action: { event: { name: "delete_all" } } }, { id: "t", component: "Text", text: "x" }] } };
const fence = (o: unknown) => "```unibridge-a2ui\n" + JSON.stringify(o) + "\n```";

export default function A2uiTrialPage() {
  const [log, setLog] = useState<string[]>([]);
  const host = { send: (t: string) => setLog((l) => [...l, t]), focusInput: () => {}, answerable: true, answer: null };
  return (
    <div style={{ padding: 16, maxWidth: 560 }}>
      <ChoicesHostContext.Provider value={host}>
        <AssistantMarkdown text={"これは試験ページです。\n\n" + fence(GOOD) + "\n\n許可しないコンポーネント:\n\n" + fence(BAD_COMPONENT) + "\n\n許可しない action:\n\n" + fence(BAD_ACTION)} />
      </ChoicesHostContext.Provider>
      <pre data-testid="sent">{log.join("\n---\n")}</pre>
    </div>
  );
}
