import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  MigrationApplyResult,
  MigrationApplySectionResult,
  MigrationBundleV1,
  MigrationMergeMode,
  MigrationPreview,
  MigrationPreviewSection,
  MigrationSectionId,
} from "@unibridge/shared";
import { CodedError } from "../api-errors.js";
import { LibraryStore, normalizeTags, type Installs, type Links, type MetaFile, type UserData } from "../booth/library-store.js";
import { downloadsDir } from "../browser/session.js";
import { readBrowserSettings } from "../browser/settings.js";
import { config } from "../config.js";
import { layoutsFilePath, isLayoutScope, type SavedLayout } from "../layouts/store.js";
import { pushLog, reportLog } from "../logs/bus.js";
import { clearOutdatedCache } from "../routes/vpm.js";
import { toolDataDir } from "../tools/tool-data.js";
import { clearAllCaches, loadVccUserRepos } from "../vpm/registry.js";
import { VrcgetTimeoutError, assertSafeRepoArgs, isVrcgetAvailable, vrcgetRepoAdd, vrcgetRepoUrls } from "../vpm/vrcget.js";
import { buildMigrationChecklist } from "./export.js";
import {
  ALL_MIGRATION_SECTIONS,
  MAX_LAYOUTS_PER_SCOPE,
  MAX_LAYOUT_GRID_BYTES,
  MAX_TOOL_DATA_FILES,
  MAX_TOOL_DATA_FILE_BYTES,
  MAX_TOOL_DATA_TOTAL_BYTES,
  MIGRATION_SCHEMA_VERSION,
  MigrationBundleV1Schema,
  assertContainedNoSymlink,
  assertSafeRelativePath,
  isValidFitProjectAndName,
  normalizeLibraryPathKey,
  sanitizeUrlNoCredentials,
  writeFileAtomic,
} from "./types.js";

const BACKUP_KEEP_COUNT = 10;

type WarningItem = { code: string; params?: Record<string, string | number> };

function parseAndValidateBundle(rawBundle: unknown): MigrationBundleV1 {
  if (!rawBundle || typeof rawBundle !== "object" || Array.isArray(rawBundle)) {
    throw new CodedError("migration_invalid_bundle", { detail: "Expected a JSON object" });
  }
  const maybeVer = (rawBundle as { schemaVersion?: unknown }).schemaVersion;
  if (typeof maybeVer === "number" && maybeVer !== MIGRATION_SCHEMA_VERSION) {
    throw new CodedError("migration_unsupported_version", { version: String(maybeVer) });
  }

  const parsed = MigrationBundleV1Schema.safeParse(rawBundle);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const detail = first ? `${first.path.join(".") || "root"}: ${first.message}` : "schema validation failed";
    throw new CodedError("migration_invalid_bundle", { detail });
  }
  if (parsed.data.schemaVersion !== MIGRATION_SCHEMA_VERSION) {
    throw new CodedError("migration_unsupported_version", { version: String(parsed.data.schemaVersion) });
  }

  // パス・サイズ・名前に危険な値があれば preview/apply のどちらでも即座に弾く
  if (parsed.data.toolData) {
    if (parsed.data.toolData.length > MAX_TOOL_DATA_FILES) {
      throw new CodedError("migration_invalid_bundle", { detail: "Too many tool-data files" });
    }
    let totalBytes = 0;
    const tDir = toolDataDir();
    for (const item of parsed.data.toolData) {
      assertSafeRelativePath(item.relPath);
      assertContainedNoSymlink(tDir, item.relPath);
      const rawBuf =
        item.encoding === "base64"
          ? Buffer.from(item.content, "base64")
          : Buffer.from(item.content, "utf-8");
      if (rawBuf.byteLength > MAX_TOOL_DATA_FILE_BYTES) {
        throw new CodedError("migration_invalid_bundle", { detail: `tool-data file too large: ${item.relPath}` });
      }
      totalBytes += rawBuf.byteLength;
      if (totalBytes > MAX_TOOL_DATA_TOTAL_BYTES) {
        throw new CodedError("migration_invalid_bundle", { detail: "Total tool-data size exceeds limit" });
      }
    }
  }

  if (parsed.data.fitReferences) {
    const fitRoot = path.join(config.configDir, "fit-references");
    for (const ref of parsed.data.fitReferences) {
      if (!isValidFitProjectAndName(ref.projectId, ref.name)) {
        throw new CodedError("migration_invalid_path", { path: `${ref.projectId}/${ref.name}.json` });
      }
      assertContainedNoSymlink(fitRoot, `${ref.projectId}/${ref.name}.json`);
    }
  }

  if (parsed.data.layouts) {
    for (const l of parsed.data.layouts) {
      const size = Buffer.byteLength(JSON.stringify(l.grid), "utf-8");
      if (size > MAX_LAYOUT_GRID_BYTES) {
        throw new CodedError("migration_invalid_bundle", { detail: `Layout too large: ${l.name}` });
      }
    }
  }

  return parsed.data as MigrationBundleV1;
}

function readExistingLayouts(): SavedLayout[] {
  try {
    const raw = JSON.parse(fs.readFileSync(layoutsFilePath(), "utf-8")) as { layouts?: SavedLayout[] };
    const list = Array.isArray(raw.layouts) ? raw.layouts : [];
    return list.filter(
      (l): l is SavedLayout =>
        Boolean(l && typeof l.id === "string" && typeof l.name === "string" && isLayoutScope(l.scope) && l.grid),
    );
  } catch {
    return [];
  }
}

async function existingVpmUrls(): Promise<Set<string>> {
  const urls = new Set<string>();
  try {
    for (const u of await vrcgetRepoUrls()) urls.add(sanitizeUrlNoCredentials(u));
  } catch {
    for (const r of loadVccUserRepos()) {
      if (r.url) urls.add(sanitizeUrlNoCredentials(r.url));
    }
  }
  return urls;
}

function hasSectionData(bundle: MigrationBundleV1, id: MigrationSectionId): boolean {
  switch (id) {
    case "vpmRepos":
      return bundle.vpmRepos !== undefined;
    case "layouts":
      return bundle.layouts !== undefined;
    case "browserSettings":
      return bundle.browserSettings !== undefined;
    case "library":
      return bundle.library !== undefined;
    case "librarySnapshot":
      return bundle.librarySnapshot !== undefined;
    case "toolData":
      return bundle.toolData !== undefined;
    case "fitReferences":
      return bundle.fitReferences !== undefined;
  }
}

function downloadsHasAnyFiles(): boolean {
  try {
    const entries = fs.readdirSync(downloadsDir());
    return entries.some((name) => !name.startsWith("."));
  } catch {
    return false;
  }
}

/** 読み取り専用でインポート内容の差分・衝突・警告をプレビューする */
export async function previewMigrationImport(
  rawBundle: unknown,
  opts: { mode: MigrationMergeMode; sections?: MigrationSectionId[] },
): Promise<MigrationPreview> {
  const bundle = parseAndValidateBundle(rawBundle);
  const selectedSet = new Set<MigrationSectionId>(
    opts.sections ?? ALL_MIGRATION_SECTIONS.filter((id) => hasSectionData(bundle, id)),
  );
  const vrcgetAvailable = await isVrcgetAvailable();
  const environmentWarnings: WarningItem[] = [];

  if (bundle.sourcePlatform !== process.platform) {
    environmentWarnings.push({
      code: "cross_platform",
      params: { from: bundle.sourcePlatform, to: process.platform },
    });
  }
  if (bundle.vpmLocalOnlyWarnings && bundle.vpmLocalOnlyWarnings.length > 0) {
    environmentWarnings.push({
      code: "vpm_local_only_skipped",
      params: { count: bundle.vpmLocalOnlyWarnings.length },
    });
  }
  if (!downloadsHasAnyFiles() && Object.keys(bundle.library?.links?.files ?? {}).length > 0) {
    environmentWarnings.push({ code: "library_downloads_missing" });
  }
  if (bundle.checklist.gitAccounts.length > 0 || bundle.checklist.hasEnvGiteaToken) {
    environmentWarnings.push({ code: "git_tokens_reregister" });
  }
  if (bundle.checklist.webPush.configured) {
    environmentWarnings.push({ code: "web_push_reregister" });
  }

  const store = new LibraryStore(path.join(config.configDir, "library"));
  const existingVpm = await existingVpmUrls();
  const sections: MigrationPreviewSection[] = [];

  for (const id of ALL_MIGRATION_SECTIONS) {
    const includedInBundle = hasSectionData(bundle, id);
    const selected = includedInBundle && selectedSet.has(id);
    const warnings: WarningItem[] = [];
    const conflicts: string[] = [];
    let addCount = 0;
    let overwriteCount = 0;
    let skipCount = 0;

    if (includedInBundle) {
      switch (id) {
        case "vpmRepos": {
          const repos = bundle.vpmRepos ?? [];
          if (!vrcgetAvailable) {
            warnings.push({ code: "vrcget_missing" });
            skipCount = repos.length;
          } else {
            for (const r of repos) {
              try {
                assertSafeRepoArgs(r.url, r.name);
              } catch {
                warnings.push({ code: "invalid_repo_url", params: { url: r.url } });
                skipCount++;
                continue;
              }
              const clean = sanitizeUrlNoCredentials(r.url);
              if (existingVpm.has(clean)) {
                skipCount++;
              } else {
                addCount++;
              }
            }
          }
          break;
        }
        case "layouts": {
          const incoming = bundle.layouts ?? [];
          const existing = readExistingLayouts();
          const existingKeys = new Set(existing.map((l) => `${l.scope}:${l.name}`));
          const scopeCount: Record<"manage" | "editor", number> = {
            manage: existing.filter((l) => l.scope === "manage").length,
            editor: existing.filter((l) => l.scope === "editor").length,
          };
          let overLimit = 0;
          for (const l of incoming) {
            const key = `${l.scope}:${l.name}`;
            if (existingKeys.has(key)) {
              conflicts.push(key);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else {
              if (scopeCount[l.scope] >= MAX_LAYOUTS_PER_SCOPE) {
                overLimit++;
                skipCount++;
              } else {
                scopeCount[l.scope]++;
                addCount++;
              }
            }
          }
          if (overLimit > 0) {
            warnings.push({ code: "layouts_limit_reached", params: { count: overLimit, max: MAX_LAYOUTS_PER_SCOPE } });
          }
          break;
        }
        case "browserSettings": {
          const exists = fs.existsSync(path.join(config.configDir, "browser-settings.json"));
          if (!exists) {
            addCount = 1;
          } else if (opts.mode === "overwrite") {
            overwriteCount = 1;
            conflicts.push("browser-settings.json");
          } else {
            skipCount = 1;
            conflicts.push("browser-settings.json");
          }
          break;
        }
        case "library": {
          const lib = bundle.library ?? {};
          const curUser = store.user().items;
          for (const k of Object.keys(lib.user?.items ?? {})) {
            if (k in curUser) {
              conflicts.push(`user:${k}`);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else addCount++;
          }
          const curMeta = store.meta();
          for (const k of Object.keys(lib.boothMeta ?? {})) {
            if (k in curMeta) {
              conflicts.push(`meta:${k}`);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else addCount++;
          }
          const curLinks = store.links().files;
          for (const rawK of Object.keys(lib.links?.files ?? {})) {
            const k = normalizeLibraryPathKey(rawK);
            if (k in curLinks) {
              conflicts.push(`link:${k}`);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else addCount++;
          }
          const curInstalls = store.installs();
          for (const [proj, map] of Object.entries(lib.installs ?? {})) {
            for (const rawK of Object.keys(map)) {
              const k = normalizeLibraryPathKey(rawK);
              if (curInstalls[proj]?.[k]) {
                conflicts.push(`install:${proj}/${k}`);
                if (opts.mode === "overwrite") overwriteCount++;
                else skipCount++;
              } else addCount++;
            }
          }
          break;
        }
        case "librarySnapshot": {
          const exists = fs.existsSync(path.join(store.dir, "snapshot.json"));
          const count = bundle.librarySnapshot?.items.length ?? 0;
          if (!exists) {
            addCount = count;
          } else if (opts.mode === "overwrite") {
            overwriteCount = count;
            conflicts.push("snapshot.json");
          } else {
            skipCount = count;
            conflicts.push("snapshot.json");
            warnings.push({ code: "snapshot_kept_existing" });
          }
          break;
        }
        case "toolData": {
          const tDir = toolDataDir();
          for (const item of bundle.toolData ?? []) {
            const safeRel = assertSafeRelativePath(item.relPath);
            const dest = path.join(tDir, ...safeRel.split("/"));
            if (fs.existsSync(dest)) {
              conflicts.push(safeRel);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else {
              addCount++;
            }
          }
          break;
        }
        case "fitReferences": {
          const fitRoot = path.join(config.configDir, "fit-references");
          let missingProjects = 0;
          const checkedProjects = new Set<string>();
          for (const ref of bundle.fitReferences ?? []) {
            if (
              ref.projectId !== "_" &&
              !checkedProjects.has(ref.projectId) &&
              !fs.existsSync(path.join(config.projectsRoot, ref.projectId, "Assets"))
            ) {
              missingProjects++;
            }
            checkedProjects.add(ref.projectId);
            const dest = path.join(fitRoot, ref.projectId, `${ref.name}.json`);
            if (fs.existsSync(dest)) {
              conflicts.push(`${ref.projectId}/${ref.name}`);
              if (opts.mode === "overwrite") overwriteCount++;
              else skipCount++;
            } else {
              addCount++;
            }
          }
          if (missingProjects > 0) {
            warnings.push({ code: "fit_projects_missing", params: { count: missingProjects } });
          }
          break;
        }
      }
    }

    sections.push({
      id,
      includedInBundle,
      selected,
      addCount,
      overwriteCount,
      skipCount,
      conflictItems: conflicts.slice(0, 20),
      warnings,
    });
  }

  return {
    bundleSchemaVersion: bundle.schemaVersion,
    exportedAt: bundle.exportedAt,
    sourcePlatform: bundle.sourcePlatform,
    targetPlatform: process.platform,
    vrcgetAvailable,
    mode: opts.mode,
    sections,
    environmentWarnings,
    checklist: bundle.checklist,
  };
}

function makeBackupDir(
  selected: Set<MigrationSectionId>,
  bundle: MigrationBundleV1,
  mode: MigrationMergeMode,
): string {
  const backupsRoot = path.join(config.configDir, "migration-backups");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dirName = `${stamp}-${crypto.randomBytes(2).toString("hex")}`;
  const backupDir = path.join(backupsRoot, dirName);

  try {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(backupDir, 0o700);
    } catch {
      // ignore on Windows
    }

    const targets: { rel: string; abs: string }[] = [];
    if (selected.has("layouts")) {
      targets.push({ rel: "layouts.json", abs: layoutsFilePath() });
    }
    if (selected.has("browserSettings")) {
      targets.push({ rel: "browser-settings.json", abs: path.join(config.configDir, "browser-settings.json") });
    }
    if (selected.has("library")) {
      const libDir = path.join(config.configDir, "library");
      for (const name of ["user.json", "booth-meta.json", "links.json", "installs.json"]) {
        targets.push({ rel: `library/${name}`, abs: path.join(libDir, name) });
      }
    }
    if (selected.has("librarySnapshot")) {
      targets.push({
        rel: "library/snapshot.json",
        abs: path.join(config.configDir, "library", "snapshot.json"),
      });
    }
    if (selected.has("toolData")) {
      const tDir = toolDataDir();
      for (const item of bundle.toolData ?? []) {
        const safeRel = assertSafeRelativePath(item.relPath);
        targets.push({ rel: `tool-data/${safeRel}`, abs: path.join(tDir, ...safeRel.split("/")) });
      }
    }
    if (selected.has("fitReferences")) {
      const fitRoot = path.join(config.configDir, "fit-references");
      for (const ref of bundle.fitReferences ?? []) {
        targets.push({
          rel: `fit-references/${ref.projectId}/${ref.name}.json`,
          abs: path.join(fitRoot, ref.projectId, `${ref.name}.json`),
        });
      }
    }

    const manifestFiles: { rel: string; existed: boolean }[] = [];
    for (const t of targets) {
      const existed = fs.existsSync(t.abs);
      manifestFiles.push({ rel: t.rel, existed });
      if (existed) {
        const dest = path.join(backupDir, ...t.rel.split("/"));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(t.abs, dest);
      }
    }

    writeFileAtomic(
      path.join(backupDir, "manifest.json"),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          mode,
          sections: [...selected],
          files: manifestFiles,
        },
        null,
        2,
      ),
    );

    // 古いバックアップは最新 BACKUP_KEEP_COUNT 件だけ残す
    const allBackups = fs
      .readdirSync(backupsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .reverse();
    for (const old of allBackups.slice(BACKUP_KEEP_COUNT)) {
      fs.rmSync(path.join(backupsRoot, old), { recursive: true, force: true });
    }
  } catch (e) {
    throw new CodedError("migration_backup_failed", {
      detail: e instanceof Error ? e.message : String(e),
    });
  }

  return backupDir;
}

function newLayoutId(existing: SavedLayout[]): string {
  for (;;) {
    const id = `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!existing.some((l) => l.id === id)) return id;
  }
}

/** バックアップを作成したうえで選択セクションを順次適用する */
export async function applyMigrationImport(
  rawBundle: unknown,
  opts: {
    mode: MigrationMergeMode;
    sections: MigrationSectionId[];
    onStep?: (step: { section: MigrationSectionId; phase: string; current?: number; total?: number }) => Promise<void> | void;
  },
): Promise<MigrationApplyResult> {
  const bundle = parseAndValidateBundle(rawBundle);
  const selected = new Set<MigrationSectionId>(opts.sections.filter((id) => hasSectionData(bundle, id)));
  const backupDir = makeBackupDir(selected, bundle, opts.mode);
  const results: MigrationApplySectionResult[] = [];
  const store = new LibraryStore(path.join(config.configDir, "library"));

  for (const id of opts.sections) {
    if (!hasSectionData(bundle, id)) continue;
    await opts.onStep?.({ section: id, phase: "applying" });
    const res: MigrationApplySectionResult = {
      id,
      status: "applied",
      added: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      warnings: [],
      errors: [],
    };

    try {
      switch (id) {
        case "layouts": {
          const existing = readExistingLayouts();
          const out = [...existing];
          const scopeCount: Record<"manage" | "editor", number> = {
            manage: out.filter((l) => l.scope === "manage").length,
            editor: out.filter((l) => l.scope === "editor").length,
          };

          for (const l of bundle.layouts ?? []) {
            const idx = out.findIndex((x) => x.scope === l.scope && x.name === l.name);
            if (idx >= 0) {
              if (opts.mode === "overwrite") {
                out[idx] = {
                  ...out[idx],
                  grid: l.grid,
                  savedWidth: l.savedWidth,
                  savedAt: l.savedAt || new Date().toISOString(),
                };
                res.updated++;
              } else {
                res.skipped++;
              }
            } else {
              if (scopeCount[l.scope] >= MAX_LAYOUTS_PER_SCOPE) {
                res.skipped++;
                continue;
              }
              const nextId = out.some((x) => x.id === l.id) ? newLayoutId(out) : l.id;
              out.push({
                id: nextId,
                name: l.name,
                scope: l.scope,
                savedAt: l.savedAt || new Date().toISOString(),
                savedWidth: l.savedWidth,
                grid: l.grid,
              });
              scopeCount[l.scope]++;
              res.added++;
            }
          }
          if (res.added + res.updated > 0) {
            writeFileAtomic(layoutsFilePath(), JSON.stringify({ layouts: out }, null, 2));
          }
          break;
        }
        case "browserSettings": {
          const file = path.join(config.configDir, "browser-settings.json");
          const exists = fs.existsSync(file);
          if (!exists || opts.mode === "overwrite") {
            const current = readBrowserSettings();
            const next = { ...current, autoExtractZip: bundle.browserSettings!.autoExtractZip };
            writeFileAtomic(file, JSON.stringify(next, null, 2));
            if (exists) res.updated = 1;
            else res.added = 1;
          } else {
            res.skipped = 1;
          }
          break;
        }
        case "library": {
          const lib = bundle.library ?? {};
          fs.mkdirSync(store.dir, { recursive: true });

          if (lib.user?.items) {
            const u: UserData = store.user();
            let changed = false;
            for (const [k, v] of Object.entries(lib.user.items)) {
              const exists = k in u.items;
              if (exists && opts.mode !== "overwrite") {
                res.skipped++;
                continue;
              }
              const tags = normalizeTags(v.tags ?? []);
              const memo = (v.memo ?? "").slice(0, 2000);
              if (tags.length === 0 && !memo) {
                if (exists) {
                  delete u.items[k];
                  res.updated++;
                  changed = true;
                } else {
                  res.skipped++;
                }
              } else {
                u.items[k] = { ...(tags.length ? { tags } : {}), ...(memo ? { memo } : {}) };
                if (exists) res.updated++;
                else res.added++;
                changed = true;
              }
            }
            if (changed) writeFileAtomic(path.join(store.dir, "user.json"), JSON.stringify(u));
          }

          if (lib.boothMeta) {
            const m: MetaFile = store.meta();
            let changed = false;
            for (const [k, v] of Object.entries(lib.boothMeta)) {
              const exists = k in m;
              if (exists && opts.mode !== "overwrite") {
                res.skipped++;
                continue;
              }
              m[k] = v as MetaFile[string];
              if (exists) res.updated++;
              else res.added++;
              changed = true;
            }
            if (changed) writeFileAtomic(path.join(store.dir, "booth-meta.json"), JSON.stringify(m));
          }

          if (lib.links?.files) {
            const l: Links = store.links();
            let changed = false;
            for (const [rawK, v] of Object.entries(lib.links.files)) {
              const k = normalizeLibraryPathKey(rawK);
              const exists = k in l.files;
              if (exists && opts.mode !== "overwrite") {
                res.skipped++;
                continue;
              }
              l.files[k] = v;
              if (exists) res.updated++;
              else res.added++;
              changed = true;
            }
            if (changed) writeFileAtomic(path.join(store.dir, "links.json"), JSON.stringify(l));
          }

          if (lib.installs) {
            const ins: Installs = store.installs();
            let changed = false;
            for (const [proj, map] of Object.entries(lib.installs)) {
              for (const [rawK, v] of Object.entries(map)) {
                const k = normalizeLibraryPathKey(rawK);
                const exists = Boolean(ins[proj]?.[k]);
                if (exists && opts.mode !== "overwrite") {
                  res.skipped++;
                  continue;
                }
                (ins[proj] ??= {})[k] = v;
                if (exists) res.updated++;
                else res.added++;
                changed = true;
              }
            }
            if (changed) writeFileAtomic(path.join(store.dir, "installs.json"), JSON.stringify(ins));
          }
          break;
        }
        case "librarySnapshot": {
          const snapFile = path.join(store.dir, "snapshot.json");
          const exists = fs.existsSync(snapFile);
          const count = bundle.librarySnapshot?.items.length ?? 0;
          if (!exists || opts.mode === "overwrite") {
            writeFileAtomic(snapFile, JSON.stringify(bundle.librarySnapshot));
            if (exists) res.updated = count;
            else res.added = count;
          } else {
            res.skipped = count;
            res.warnings.push({ code: "snapshot_kept_existing" });
          }
          break;
        }
        case "toolData": {
          const tDir = toolDataDir();
          fs.mkdirSync(tDir, { recursive: true });
          for (const item of bundle.toolData ?? []) {
            const safeRel = assertSafeRelativePath(item.relPath);
            const dest = assertContainedNoSymlink(tDir, safeRel);
            const exists = fs.existsSync(dest);
            if (exists && opts.mode !== "overwrite") {
              res.skipped++;
              continue;
            }
            const buf =
              item.encoding === "base64"
                ? Buffer.from(item.content, "base64")
                : Buffer.from(item.content, "utf-8");
            writeFileAtomic(dest, buf);
            if (exists) res.updated++;
            else res.added++;
          }
          break;
        }
        case "fitReferences": {
          const fitRoot = path.join(config.configDir, "fit-references");
          fs.mkdirSync(fitRoot, { recursive: true });
          for (const ref of bundle.fitReferences ?? []) {
            const dest = assertContainedNoSymlink(fitRoot, `${ref.projectId}/${ref.name}.json`);
            const exists = fs.existsSync(dest);
            if (exists && opts.mode !== "overwrite") {
              res.skipped++;
              continue;
            }
            writeFileAtomic(dest, JSON.stringify(ref.data, null, 1));
            if (exists) res.updated++;
            else res.added++;
          }
          break;
        }
        case "vpmRepos": {
          const repos = bundle.vpmRepos ?? [];
          if (!(await isVrcgetAvailable())) {
            res.status = "skipped";
            res.skipped = repos.length;
            res.warnings.push({ code: "vrcget_missing" });
            break;
          }
          const existing = await existingVpmUrls();
          let uncertain = false;
          for (let i = 0; i < repos.length; i++) {
            const r = repos[i];
            await opts.onStep?.({ section: "vpmRepos", phase: "adding_repo", current: i + 1, total: repos.length });
            const clean = sanitizeUrlNoCredentials(r.url);
            if (existing.has(clean)) {
              res.skipped++;
              continue;
            }
            try {
              assertSafeRepoArgs(clean, r.name);
              await vrcgetRepoAdd(clean, r.name, (line) => pushLog("vpm", line));
              existing.add(clean);
              res.added++;
            } catch (e) {
              if (e instanceof VrcgetTimeoutError) {
                uncertain = true;
                res.failed++;
                res.errors.push(`${clean}: ${e.message}`);
              } else {
                res.failed++;
                res.errors.push(`${clean}: ${e instanceof Error ? e.message : String(e)}`);
              }
            }
          }
          clearAllCaches();
          clearOutdatedCache();
          if (uncertain) res.status = "uncertain";
          else if (res.failed > 0 && res.added > 0) res.status = "partial";
          else if (res.failed > 0) res.status = "failed";
          break;
        }
      }
    } catch (e) {
      res.status = "failed";
      res.errors.push(e instanceof Error ? e.message : String(e));
      reportLog("system", `[Migration] section ${id} failed: ${res.errors[0]}`, "error");
    }

    if (
      res.status === "applied" &&
      res.added === 0 &&
      res.updated === 0 &&
      res.failed === 0 &&
      res.skipped > 0
    ) {
      res.status = "skipped";
    }

    results.push(res);
  }

  const ok = results.every((r) => r.status === "applied" || r.status === "skipped");
  pushLog(
    "system",
    `[Migration] インポート完了 (${opts.mode}): ${results.map((r) => `${r.id}:${r.status}`).join(", ")}`,
  );

  return {
    ok,
    mode: opts.mode,
    backupDir,
    appliedAt: new Date().toISOString(),
    sections: results,
    checklist: buildMigrationChecklist(),
  };
}
