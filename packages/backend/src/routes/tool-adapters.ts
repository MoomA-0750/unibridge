import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { apiError } from "../api-errors.js";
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
 * ★**失敗したレシピの結果を読む唯一の経路**（F35-8）。
 *   `routes/jobs.ts` はジョブが `completed` のときしか `returnvalue` を渡さない
 *   （BullMQ自体、例外を投げたジョブの戻り値を残さない）ので、
 *   途中で落ちたレシピの「どこまで進んだか」はここからしか取れない。
 *   だから `jobs/worker.ts` は **throw する前に**このファイルを書いている。
 *   順序を入れ替えると静かに壊れる。
 *
 * 画面はここを**実行が失敗した直後にだけ**読み、`jobId` が自分のものか
 * 確かめてから出す（確かめないと前回の成功が今回の結果として出る＝F35-10）。
 * 「開き直した後にも読める」ようには**していない**——どのジョブのものか
 * 分からない結果を画面に置くと、今の操作の結果に見えるため。
 */
toolAdaptersRouter.get("/run-result", (c) => {
  const file = path.join(config.screenshotDir, "tool-adapter-run.json");
  if (!fs.existsSync(file)) return c.json(apiError("tool_adapter_no_run_result"), 404);
  try {
    return c.json(JSON.parse(fs.readFileSync(file, "utf-8")) as ToolAdapterRunResult);
  } catch (e) {
    return c.json(
      apiError("parse_failed", { file: "tool-adapter-run.json", detail: String(e) }),
      500
    );
  }
});
