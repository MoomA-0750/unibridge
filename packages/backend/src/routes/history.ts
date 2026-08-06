import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { getCurrentProject } from "../projects/manager.js";
import { listHistory, snapshotAbsPath } from "../history/store.js";

// ---------------------------------------------------------------------------
// /api/history
//
// 記録そのものは worker が行う（history/store.ts）。ここは読み出しだけ。
//
// **T1では巻き戻しのエンドポイントを置かない。** 記録と表示だけに絞り、
// 「戻せる」と読めるものを画面にもAPIにも出さない。
// ---------------------------------------------------------------------------

export const historyRouter = new Hono();

/** 現在のプロジェクトの操作履歴（新しい順） */
historyRouter.get("/", (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json({ error: "プロジェクトが開かれていません" }, 409);
  }

  const limitRaw = Number(c.req.query("limit") ?? 100);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 500) : 100;

  return c.json(listHistory(project.id, project.path, limit));
});

/**
 * 控えたファイルそのものをダウンロードする。
 * 巻き戻す前に中身を確かめられるようにしておくためのもの（T2の保険にもなる）。
 */
historyRouter.get("/:id/snapshot", (c) => {
  const project = getCurrentProject();
  if (!project) {
    return c.json({ error: "プロジェクトが開かれていません" }, 409);
  }

  const id = c.req.param("id");
  const abs = snapshotAbsPath(project.id, id);
  if (!abs) {
    return c.json({ error: "この操作の控えはありません" }, 404);
  }

  // シーン・PrefabはテキストのYAMLだが、ブラウザに解釈させる必要はないので
  // そのままバイト列として返す
  const body = fs.readFileSync(abs);
  c.header("Content-Type", "application/octet-stream");
  c.header(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`,
  );
  return c.body(new Uint8Array(body));
});
