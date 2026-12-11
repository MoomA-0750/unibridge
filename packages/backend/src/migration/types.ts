import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { MigrationSectionId } from "@unibridge/shared";
import { CodedError } from "../api-errors.js";
import { isValidProjectId } from "../projects/scope.js";
import { validReferenceName } from "../unity/fit-compare.js";

export const MIGRATION_SCHEMA_VERSION = 1;
export const MAX_BUNDLE_BYTES = 16 * 1024 * 1024;
export const MAX_TOOL_DATA_FILE_BYTES = 1 * 1024 * 1024;
export const MAX_TOOL_DATA_TOTAL_BYTES = 5 * 1024 * 1024;
export const MAX_TOOL_DATA_FILES = 100;
export const MAX_LAYOUT_GRID_BYTES = 512 * 1024;
export const MAX_LAYOUTS_PER_SCOPE = 50;

export const ALL_MIGRATION_SECTIONS: readonly MigrationSectionId[] = [
  "vpmRepos",
  "layouts",
  "browserSettings",
  "library",
  "librarySnapshot",
  "toolData",
  "fitReferences",
] as const;

export const EXCLUDED_DIRS: readonly string[] = [
  "mirrors",
  "cache",
  "upload-build-cache",
  "browser/profile",
  "browser/downloads",
  "thumbnails",
  "history",
  "booth-images",
  "x-images",
  "assistant",
  "library/blm-backups",
  "library/blm-sync.json",
  "migration-backups",
];

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export const MigrationSectionSchema = z.enum([
  "vpmRepos",
  "layouts",
  "browserSettings",
  "library",
  "librarySnapshot",
  "toolData",
  "fitReferences",
]);

export const MigrationMergeModeSchema = z.enum(["merge", "overwrite"]);

const EnvEntrySchema = z.object({
  key: z.string().min(1).max(100),
  origin: z.enum(["env", "default"]),
  kind: z.enum(["path", "secret", "value"]),
  configured: z.boolean(),
  value: z.string().max(500).optional(),
});

const ChecklistSchema = z.object({
  gitAccounts: z
    .array(
      z.object({
        kind: z.enum(["github", "gitea"]),
        baseUrl: z.string().max(300),
        username: z.string().max(150),
      }),
    )
    .max(100),
  hasEnvGiteaToken: z.boolean(),
  webPush: z.object({
    configured: z.boolean(),
    subscriptionCount: z.number().int().min(0),
  }),
  envEntries: z.array(EnvEntrySchema).max(100),
});

export const MigrationBundleV1Schema = z.object({
  schemaVersion: z.number().int(),
  exportedAt: z.string().min(1).max(60),
  sourcePlatform: z.string().min(1).max(40),
  vpmRepos: z
    .array(
      z.object({
        name: z.string().max(200).optional(),
        url: z.string().min(1).max(1000),
      }),
    )
    .max(500)
    .optional(),
  vpmLocalOnlyWarnings: z
    .array(
      z.object({
        name: z.string().max(200),
        pathHint: z.string().max(500),
      }),
    )
    .max(200)
    .optional(),
  layouts: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().min(1).max(60),
        scope: z.enum(["manage", "editor"]),
        savedAt: z.string().max(60),
        savedWidth: z.number().nullable(),
        grid: z.record(z.unknown()),
      }),
    )
    .max(200)
    .optional(),
  browserSettings: z
    .object({
      autoExtractZip: z.boolean(),
    })
    .optional(),
  library: z
    .object({
      user: z
        .object({
          items: z.record(
            z.object({
              tags: z.array(z.string().max(100)).max(50).optional(),
              memo: z.string().max(5000).optional(),
            }),
          ),
        })
        .optional(),
      boothMeta: z.record(z.unknown()).optional(),
      links: z
        .object({
          files: z.record(
            z.object({
              itemId: z.number().nullable(),
              downloadableId: z.number(),
              at: z.number(),
            }),
          ),
        })
        .optional(),
      installs: z
        .record(
          z.record(
            z.object({
              at: z.number(),
              source: z.enum(["import", "scan"]),
            }),
          ),
        )
        .optional(),
    })
    .optional(),
  librarySnapshot: z
    .object({
      at: z.number(),
      items: z.array(z.unknown()),
    })
    .optional(),
  toolData: z
    .array(
      z.object({
        relPath: z.string().min(1).max(300),
        encoding: z.enum(["utf8", "base64"]),
        content: z.string(),
      }),
    )
    .max(MAX_TOOL_DATA_FILES)
    .optional(),
  fitReferences: z
    .array(
      z.object({
        projectId: z.string().min(1).max(200),
        name: z.string().min(1).max(100),
        data: z.record(z.unknown()),
      }),
    )
    .max(1000)
    .optional(),
  checklist: ChecklistSchema,
});

export const ExportRequestSchema = z.object({
  sections: z.array(MigrationSectionSchema).min(1),
});

export const ImportPreviewRequestSchema = z.object({
  bundle: z.unknown(),
  mode: MigrationMergeModeSchema,
  sections: z.array(MigrationSectionSchema).optional(),
});

export const ImportApplyRequestSchema = z.object({
  bundle: z.unknown(),
  mode: MigrationMergeModeSchema,
  sections: z.array(MigrationSectionSchema).min(1),
});

/** ライブラリのファイルキーの `\` を `/` に揃え、先頭の `/` を外す */
export function normalizeLibraryPathKey(raw: string): string {
  if (raw.startsWith("blm:")) {
    return "blm:" + raw.slice("blm:".length).replace(/\\/g, "/").replace(/^\/+/, "");
  }
  return raw.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** 相対パスが安全か検証し、`/` 区切りに正規化して返す */
export function assertSafeRelativePath(relPath: string): string {
  if (!relPath || relPath.includes("\0")) {
    throw new CodedError("migration_invalid_path", { path: relPath });
  }
  const replaced = relPath.replace(/\\/g, "/");
  if (replaced.startsWith("/") || /^[A-Za-z]:/.test(replaced)) {
    throw new CodedError("migration_invalid_path", { path: relPath });
  }
  const parts = replaced.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || WINDOWS_RESERVED_RE.test(p))) {
    throw new CodedError("migration_invalid_path", { path: relPath });
  }
  return parts.join("/");
}

/**
 * `rootDir` 内の安全な書込先フルパスを返す。
 * 既存の親ディレクトリ・ターゲットにシンボリックリンクがある場合や `rootDir` 外へ抜ける場合は拒否する。
 */
export function assertContainedNoSymlink(rootDir: string, relPath: string): string {
  const safeRel = assertSafeRelativePath(relPath);
  const segs = safeRel.split("/");
  const absRoot = path.resolve(rootDir);

  if (fs.existsSync(absRoot)) {
    const st = fs.lstatSync(absRoot);
    if (st.isSymbolicLink()) {
      throw new CodedError("migration_invalid_path", { path: relPath });
    }
  }

  let cur = absRoot;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    if (fs.existsSync(cur)) {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        throw new CodedError("migration_invalid_path", { path: relPath });
      }
    }
  }

  const resolvedTarget = path.resolve(absRoot, ...segs);
  if (resolvedTarget !== absRoot && !resolvedTarget.startsWith(absRoot + path.sep)) {
    throw new CodedError("migration_invalid_path", { path: relPath });
  }

  // 存在する最深祖先が rootReal 配下にあることも確認する
  if (fs.existsSync(absRoot)) {
    const rootReal = fs.realpathSync(absRoot);
    let ancestor = resolvedTarget;
    while (!fs.existsSync(ancestor) && ancestor !== absRoot) {
      ancestor = path.dirname(ancestor);
    }
    const ancReal = fs.realpathSync(ancestor);
    if (ancReal !== rootReal && !ancReal.startsWith(rootReal + path.sep)) {
      throw new CodedError("migration_invalid_path", { path: relPath });
    }
  }

  return resolvedTarget;
}

/** fitReferences の projectId と参照名を検証する */
export function isValidFitProjectAndName(projectId: string, name: string): boolean {
  const projectOk = projectId === "_" || isValidProjectId(projectId);
  return projectOk && validReferenceName(name);
}

/** URL に埋め込まれた資格情報（user:pass@）を除く */
export function sanitizeUrlNoCredentials(raw: string): string {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    u.username = "";
    u.password = "";
    return u.toString().replace(/\/+$/, trimmed.endsWith("/") ? "/" : "");
  } catch {
    return trimmed;
  }
}

/** 同一ディレクトリへの一時ファイル書込 + rename で原子的にファイルを書き換える */
export function writeFileAtomic(filePath: string, content: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
  try {
    if (mode !== undefined) {
      fs.writeFileSync(tmp, content, { mode });
      try {
        fs.chmodSync(tmp, mode);
      } catch {
        // Windows 等では効かないことがある
      }
    } else {
      fs.writeFileSync(tmp, content);
    }
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw e;
  }
}
