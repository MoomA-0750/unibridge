import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// /api/component-types
//
// Unity側 ListComponentTypes が出力した component-types.json を返す
// （routes/inspector.ts・routes/structural-edit.ts と同じ設計）。
// 一覧を作る操作自体は POST /api/jobs { name: "component-types" } で起動する。
//
// **一覧は平坦。ツリーは作らない**（D1）。`[AddComponentMenu]` のパスで木を組むと
// Unity本体のフォールバック規則を再実装することになるうえ、実測では
// 一覧に出る388件のうち285件がそもそも属性を持っていなかった（findings F15-1）。
//
// **`excluded` を一緒に返すのが要点**（D23）。「なぜあのコンポーネントが
// 出ないのか」を後から調べられないと、パッケージ更新で静かに消えたときに
// 気づけない。理由はコードで返し、日本語はfrontendが当てる。
// ---------------------------------------------------------------------------

export const componentTypesRouter = new Hono();

componentTypesRouter.get("/", (c) => {
  const jsonPath = path.join(config.screenshotDir, "component-types.json");

  if (!fs.existsSync(jsonPath)) {
    // まだ一度も作っていない。frontendはジョブを投げてから取り直す
    return c.json(apiError("component_types_not_listed"), 404);
  }

  try {
    return c.json(JSON.parse(fs.readFileSync(jsonPath, "utf-8")));
  } catch (e) {
    return c.json(
      apiError("parse_failed", { file: "component-types.json", detail: String(e) }),
      500
    );
  }
});
