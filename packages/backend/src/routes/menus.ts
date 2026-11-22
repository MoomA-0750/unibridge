import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { getWantedMode } from "../unity/daemon.js";
import { listMenuOutcomes } from "../menus/outcomes.js";

// ---------------------------------------------------------------------------
// /api/menus
//
// Unity側 ListMenuItems / RunMenuItem が出力したJSONを返す
// （routes/component-types.ts と同じ設計）。操作自体は
// POST /api/jobs { name: "menu-items" | "menu-run" } で起動する。
//
// **一覧は選択状態に依存する**（component-types と決定的に違うところ）。
// 検証関数は `Selection` を読むので、どのGameObjectを選んで作った一覧かで
// `enabled` が変わる（実測: 選択なし89件 → アバター選択103件。findings F19-2）。
// だから `menu-items.json` には `targetId` / `targetName` が入っている。
// frontendは「今選んでいるものと一致しているか」を確かめてから使うこと。
// ---------------------------------------------------------------------------

export const menusRouter = new Hono();

function readJsonFile(fileName: string, code: "menu_items_not_listed" | "menu_run_no_result") {
  const jsonPath = path.join(config.screenshotDir, fileName);
  if (!fs.existsSync(jsonPath)) return { status: 404 as const, body: apiError(code) };
  try {
    return { status: 200 as const, body: JSON.parse(fs.readFileSync(jsonPath, "utf-8")) };
  } catch (e) {
    return {
      status: 500 as const,
      body: apiError("parse_failed", { file: fileName, detail: String(e) }),
    };
  }
}

menusRouter.get("/items", (c) => {
  const r = readJsonFile("menu-items.json", "menu_items_not_listed");
  if (r.status !== 200) return c.json(r.body, r.status);

  // **一覧を作った時のモードと、今のモードが違うことがある**（7.5）。
  // `MenuItemCatalog` は `mode` を持っているのに、ここは今まで素通しだった。
  // 一覧の `enabled` / `checkedNow` は測った時のモードの値なので、
  // 食い違ったまま見せると「押せると書いてあるのに固まる」になる。
  // **判定はfrontendにさせる**（画面に出す文章はfrontendの側にしかない）
  return c.json({ ...(r.body as object), currentMode: getWantedMode() });
});

/**
 * 直近のメニュー実行の結果。
 *
 * ★**読む側は `jobId` を自分のジョブと突き合わせること**（F44-2b）。
 *   結果ファイルは1本しか無く、消しているのはワーカーの中だけなので、
 *   **ワーカーに届く前に断られた実行**の後は前回のものがそのまま残る。
 *   身元を見ずに出すと「断られたのに前回の成功が出る」になる。
 *   レシピ（L4）の中のメニュー実行が書いたものは `jobId` が空——
 *   これも「自分のものだと確かめられない」側に倒れる。
 */
menusRouter.get("/run-result", (c) => {
  const r = readJsonFile("menu-run.json", "menu_run_no_result");
  return c.json(r.body, r.status);
});

// 「この項目をこのモードで実行したら何が起きたか」の蓄積（D10''）。
// 押す前の警告に使う。**巻き戻しには使えない**（menus/outcomes.ts の頭を参照）
menusRouter.get("/outcomes", (c) => c.json({ outcomes: listMenuOutcomes() }));
