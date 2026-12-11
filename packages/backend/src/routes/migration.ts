import { Hono, type Context } from "hono";
import { z } from "zod";
import { apiError, CodedError } from "../api-errors.js";
import { inspectAllProjectsSafety, verifyProjectRemote } from "../git/safety.js";
import { stopBlockers } from "../lifecycle.js";
import { buildMigrationBundle, getMigrationInventory } from "../migration/export.js";
import { applyMigrationImport, previewMigrationImport } from "../migration/import.js";
import {
  ExportRequestSchema,
  ImportApplyRequestSchema,
  ImportPreviewRequestSchema,
  MAX_BUNDLE_BYTES,
} from "../migration/types.js";
import { operationSSE } from "../operations.js";
import { reportLog } from "../logs/bus.js";

export const migrationRouter = new Hono();

const VerifyRemoteRequestSchema = z.object({
  projectId: z.string().min(1).max(200),
  remote: z.string().min(1).max(100).optional(),
});

function statusForCodedError(code: string): 400 | 404 | 409 | 413 | 500 {
  switch (code) {
    case "migration_bundle_too_large":
      return 413;
    case "migration_invalid_bundle":
    case "migration_unsupported_version":
    case "migration_invalid_path":
    case "migration_remote_local_only":
    case "migration_invalid_repo_url":
    case "bad_body":
      return 400;
    case "project_not_found":
    case "migration_remote_not_found":
      return 404;
    case "operation_busy":
    case "migration_busy_tasks":
      return 409;
    default:
      return 500;
  }
}

migrationRouter.onError((err, c) => {
  if (err instanceof CodedError) {
    const status = statusForCodedError(err.code);
    if (status >= 500) {
      reportLog("system", `[Migration] ${c.req.method} ${c.req.path}: ${err.message}`, "error");
    }
    return c.json(err.body(), status);
  }
  reportLog(
    "system",
    `[Migration] ${c.req.method} ${c.req.path}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
    "error",
  );
  return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
});

async function readJsonLimited(c: Context, maxBytes: number): Promise<unknown> {
  const maxMb = Math.round(maxBytes / (1024 * 1024));
  const contentLength = c.req.header("content-length");
  if (contentLength !== undefined) {
    const n = Number(contentLength);
    if (Number.isFinite(n) && n > maxBytes) {
      throw new CodedError("migration_bundle_too_large", { maxMb });
    }
  }
  let rawText: string;
  try {
    rawText = await c.req.text();
  } catch {
    throw new CodedError("migration_invalid_bundle", { detail: "Could not read request body" });
  }
  if (Buffer.byteLength(rawText, "utf-8") > maxBytes) {
    throw new CodedError("migration_bundle_too_large", { maxMb });
  }
  try {
    return JSON.parse(rawText);
  } catch {
    throw new CodedError("migration_invalid_bundle", { detail: "Invalid JSON" });
  }
}

function parseSchema<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const detail = first ? `${first.path.join(".") || "body"}: ${first.message}` : "invalid request";
    throw new CodedError("migration_invalid_bundle", { detail });
  }
  return parsed.data;
}

/** GET /api/migration/safety — 全プロジェクトの移行前安全チェック（読み取り専用） */
migrationRouter.get("/safety", async (c) => {
  const report = await inspectAllProjectsSafety();
  return c.json(report);
});

/** POST /api/migration/safety/verify-remote — 任意プロジェクトの読み取り専用 ls-remote 実照合 */
migrationRouter.post("/safety/verify-remote", async (c) => {
  const raw = await readJsonLimited(c, 64 * 1024);
  const parsed = VerifyRemoteRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(apiError("bad_body"), 400);
  }
  const result = await verifyProjectRemote(parsed.data.projectId, parsed.data.remote);
  return c.json(result);
});

/** GET /api/migration/export/inventory — 移行対象の件数・サイズとチェックリスト */
migrationRouter.get("/export/inventory", async (c) => {
  const inventory = await getMigrationInventory();
  return c.json(inventory);
});

/** POST /api/migration/export — 環境移行バンドル（秘密情報なし）を生成 */
migrationRouter.post("/export", async (c) => {
  const raw = await readJsonLimited(c, 64 * 1024);
  const body = parseSchema(ExportRequestSchema, raw);
  const bundle = buildMigrationBundle(body.sections);
  const serialized = JSON.stringify(bundle);
  if (Buffer.byteLength(serialized, "utf-8") > MAX_BUNDLE_BYTES) {
    throw new CodedError("migration_bundle_too_large", {
      maxMb: Math.round(MAX_BUNDLE_BYTES / (1024 * 1024)),
    });
  }
  return c.json(bundle);
});

/** POST /api/migration/import/preview — 事前ドライラン（副作用なし） */
migrationRouter.post("/import/preview", async (c) => {
  const raw = await readJsonLimited(c, MAX_BUNDLE_BYTES);
  const body = parseSchema(ImportPreviewRequestSchema, raw);
  const preview = await previewMigrationImport(body.bundle, {
    mode: body.mode,
    sections: body.sections,
  });
  return c.json(preview);
});

/** POST /api/migration/import/apply — バックアップ作成＋SSEでインポート実行 */
migrationRouter.post("/import/apply", async (c) => {
  const raw = await readJsonLimited(c, MAX_BUNDLE_BYTES);
  const body = parseSchema(ImportApplyRequestSchema, raw);

  // 事前検証（不正パス等を SSE に入る前に 400 で弾く）
  await previewMigrationImport(body.bundle, {
    mode: body.mode,
    sections: body.sections,
  });

  const blockers = await stopBlockers();
  if (blockers.length > 0) {
    return c.json(apiError("migration_busy_tasks"), 409);
  }

  return operationSSE(c, "migration", `import (${body.mode})`, async (stream) => {
    try {
      const totalSections = Math.max(1, body.sections.length);
      let stepIdx = 0;
      const result = await applyMigrationImport(body.bundle, {
        mode: body.mode,
        sections: body.sections,
        onStep: async (s) => {
          if (s.phase === "applying") stepIdx++;
          const overall =
            s.current && s.total
              ? Math.min(0.99, (stepIdx - 1 + s.current / s.total) / totalSections)
              : Math.min(0.95, stepIdx / totalSections);
          await stream.writeSSE({
            event: "step",
            data: JSON.stringify({
              step: s.phase,
              section: s.section,
              current: s.current,
              total: s.total,
              overall,
            }),
          });
        },
      });
      await stream.writeSSE({
        event: "done",
        data: JSON.stringify({ success: result.ok, result }),
      });
    } catch (e) {
      const coded = e instanceof CodedError ? e : null;
      await stream.writeSSE({
        event: "done",
        data: JSON.stringify({
          success: false,
          ...(coded ? { code: coded.code, params: coded.params } : {}),
          error: e instanceof Error ? e.message : String(e),
        }),
      });
    }
  });
});
