import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { apiError } from "../api-errors";
import { listToolAdapters } from "../tools/adapters.js";
import { listToolAdapterOutcomes } from "../tools/adapter-outcomes.js";
import type { ToolAdapterRunResult } from "@unibridge/shared";

// ---------------------------------------------------------------------------
// /api/tool-adapters（L4）
//
// ★**読めなかったものも必ず返す**（plan.md 5章）。
//   4つの状態（`ok` / `unresolved` / `invalid` / `parse-error`）をそのまま出す。
//   「解決できないものは出さない」実装にすると、レシピを書いた本人が
//   唯一のデバッガなのに、typo 1つで一覧から消えて**消えたことに気づけない**。
//
//   plan.mdの要求は3分類（読めた／型が解決できなかった／JSONが壊れている）だが、
//   「読めなかった理由」を **文法として壊れている（`parse-error`）** と
//   **形が違う（`invalid`）** に割った。直し方が違う——前者はエディタが赤線を
//   引いてくれるが、後者は引かないので、こちらが場所を言うしかない。
//
// 実行は POST /api/jobs { name: "tool-adapter-run" }（他の操作と同じ）。
// ---------------------------------------------------------------------------

export const toolAdaptersRouter = new Hono();

toolAdaptersRouter.get("/", (c) => c.json(listToolAdapters()));

/** 「このレシピをこのモードで実行したら何が起きたか」の蓄積（D26） */
toolAdaptersRouter.get("/outcomes", (c) =>
  c.json({ outcomes: listToolAdapterOutcomes() })
);

/**
 * 直近の実行結果。
 *
 * ジョブの戻り値としても返るが、**画面を開き直した後にも読めるように**
 * ファイルにも残す（メニュー実行の `menu-run.json` と同じ形）。
 */
toolAdaptersRouter.get("/run-result", (c) => {
  const file = path.join(config.screenshotDir, "tool-adapter-run.json");
  if (!fs.existsSync(file)) return c.json(apiError("tool_adapter_step_no_result"), 404);
  try {
    return c.json(JSON.parse(fs.readFileSync(file, "utf-8")) as ToolAdapterRunResult);
  } catch (e) {
    return c.json(
      apiError("parse_failed", { file: "tool-adapter-run.json", detail: String(e) }),
      500
    );
  }
});
