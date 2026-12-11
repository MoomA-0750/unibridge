import fs from "node:fs";
import path from "node:path";
import type {
  MigrationBundleV1,
  MigrationChecklist,
  MigrationEnvEntry,
  MigrationInventory,
  MigrationInventorySection,
  MigrationLibraryData,
  MigrationSavedLayout,
  MigrationSectionId,
} from "@unibridge/shared";
import { LibraryStore } from "../booth/library-store.js";
import { readBrowserSettings } from "../browser/settings.js";
import { config } from "../config.js";
import { listGitAccounts } from "../git/accounts.js";
import { layoutsFilePath, isLayoutScope, type SavedLayout } from "../layouts/store.js";
import { isValidProjectId } from "../projects/scope.js";
import { toolDataDir, toolDataSeedDir } from "../tools/tool-data.js";
import { validReferenceName } from "../unity/fit-compare.js";
import { loadVccUserRepos, vccSettingsPath } from "../vpm/registry.js";
import { isVrcgetAvailable } from "../vpm/vrcget.js";
import {
  EXCLUDED_DIRS,
  MAX_TOOL_DATA_FILES,
  MAX_TOOL_DATA_FILE_BYTES,
  MAX_TOOL_DATA_TOTAL_BYTES,
  MIGRATION_SCHEMA_VERSION,
  isValidFitProjectAndName,
  normalizeLibraryPathKey,
  sanitizeUrlNoCredentials,
} from "./types.js";

type EnvKeySpec = {
  key: string;
  kind: "path" | "secret" | "value";
  defaultValue?: string;
};

/** 移行先で参照・再設定するための許可リスト（秘密値・生パスは絶対に出さない） */
const ENV_SPECS: readonly EnvKeySpec[] = [
  { key: "PROJECTS_ROOT", kind: "path" },
  { key: "UNITY_EDITOR_PATH", kind: "path" },
  { key: "UNIBRIDGE_CONFIG_DIR", kind: "path" },
  { key: "BROWSER_EXECUTABLE", kind: "path" },
  { key: "UNIBRIDGE_MIRRORS_DIR", kind: "path" },
  { key: "UNIBRIDGE_BLM_DB", kind: "path" },
  { key: "GITEA_TOKEN", kind: "secret" },
  { key: "REDIS_PASSWORD", kind: "secret" },
  { key: "GITEA_BASE_URL", kind: "value", defaultValue: "http://localhost:3000" },
  { key: "REDIS_HOST", kind: "value", defaultValue: "127.0.0.1" },
  { key: "REDIS_PORT", kind: "value", defaultValue: "6379" },
  { key: "UNITY_MAX_DAEMONS", kind: "value", defaultValue: "3" },
  { key: "UNITY_DAEMON_IDLE_MS", kind: "value", defaultValue: "600000" },
  { key: "UNITY_DAEMON_MODE", kind: "value", defaultValue: "batch" },
  { key: "UNIBRIDGE_UPLOAD_MIRROR", kind: "value", defaultValue: "true" },
  { key: "UNIBRIDGE_UPLOAD_PARALLEL", kind: "value", defaultValue: "false" },
  { key: "HISTORY_MAX_ENTRIES", kind: "value", defaultValue: "200" },
  { key: "LOG_MAX_ENTRIES", kind: "value", defaultValue: "2000" },
];

function collectEnvEntries(): MigrationEnvEntry[] {
  return ENV_SPECS.map((spec) => {
    const raw = process.env[spec.key];
    const configured = raw !== undefined && raw !== "";
    const origin = configured ? ("env" as const) : ("default" as const);
    if (spec.kind === "secret" || spec.kind === "path") {
      return { key: spec.key, origin, kind: spec.kind, configured };
    }
    const rawValue = configured ? raw! : spec.defaultValue;
    const value =
      spec.key === "GITEA_BASE_URL" && rawValue
        ? sanitizeUrlNoCredentials(rawValue)
        : rawValue;
    return { key: spec.key, origin, kind: "value", configured, value };
  });
}

/** サイドエフェクトなしで web-push.json の存在と件数だけを読む */
function readWebPushMetaReadOnly(): { configured: boolean; subscriptionCount: number } {
  const file = path.join(config.configDir, "web-push.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as {
      vapid?: { publicKey?: string; privateKeyPem?: string };
      subscriptions?: unknown[];
    };
    const subscriptionCount = Array.isArray(raw?.subscriptions) ? raw.subscriptions.length : 0;
    return { configured: subscriptionCount > 0, subscriptionCount };
  } catch {
    return { configured: false, subscriptionCount: 0 };
  }
}

export function buildMigrationChecklist(): MigrationChecklist {
  const gitAccounts = listGitAccounts()
    .filter((a) => a.source === "settings")
    .map((a) => ({
      kind: a.kind,
      baseUrl: sanitizeUrlNoCredentials(a.baseUrl),
      username: a.username,
    }));

  return {
    gitAccounts,
    hasEnvGiteaToken: Boolean(config.giteaToken),
    webPush: readWebPushMetaReadOnly(),
    envEntries: collectEnvEntries(),
  };
}

function collectVpmRepos(): {
  repos: { name?: string; url: string }[];
  localOnlyWarnings: { name: string; pathHint: string }[];
} {
  const repos: { name?: string; url: string }[] = [];
  const localOnlyWarnings: { name: string; pathHint: string }[] = [];
  const seen = new Set<string>();

  for (const r of loadVccUserRepos()) {
    if (r.builtin || !r.url) continue;
    if (/^file:/i.test(r.url) || !/^https?:\/\//i.test(r.url)) {
      localOnlyWarnings.push({ name: r.name || r.url, pathHint: r.localPath || r.url });
      continue;
    }
    const cleanUrl = sanitizeUrlNoCredentials(r.url);
    if (seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    repos.push({
      ...(r.name && r.name !== r.url ? { name: r.name } : {}),
      url: cleanUrl,
    });
  }

  // settings.json に URL 無し・localPath のみの項目があれば警告用に拾う
  const settingsFile = vccSettingsPath();
  if (settingsFile) {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsFile, "utf-8")) as {
        userRepos?: { name?: string; url?: string; localPath?: string }[];
      };
      for (const r of raw.userRepos ?? []) {
        if (!r.url && r.localPath) {
          localOnlyWarnings.push({ name: r.name || path.basename(r.localPath), pathHint: r.localPath });
        }
      }
    } catch {
      // 読めない場合はスキップ
    }
  }

  return { repos, localOnlyWarnings };
}

function readLayoutsForExport(): MigrationSavedLayout[] {
  try {
    const raw = JSON.parse(fs.readFileSync(layoutsFilePath(), "utf-8")) as { layouts?: SavedLayout[] };
    const list = Array.isArray(raw.layouts) ? raw.layouts : [];
    return list.filter(
      (l): l is MigrationSavedLayout =>
        Boolean(
          l &&
            typeof l.id === "string" &&
            typeof l.name === "string" &&
            isLayoutScope(l.scope) &&
            typeof l.grid === "object" &&
            l.grid !== null,
        ),
    );
  } catch {
    return [];
  }
}

function normalizeLibraryForExport(store: LibraryStore): MigrationLibraryData | undefined {
  const userFile = path.join(store.dir, "user.json");
  const metaFile = path.join(store.dir, "booth-meta.json");
  const linksFile = path.join(store.dir, "links.json");
  const installsFile = path.join(store.dir, "installs.json");

  const out: MigrationLibraryData = {};
  let hasAny = false;

  if (fs.existsSync(userFile)) {
    const u = store.user();
    if (Object.keys(u.items).length > 0) {
      out.user = u;
      hasAny = true;
    }
  }
  if (fs.existsSync(metaFile)) {
    const m = store.meta();
    if (Object.keys(m).length > 0) {
      out.boothMeta = m;
      hasAny = true;
    }
  }
  if (fs.existsSync(linksFile)) {
    const l = store.links();
    const files: NonNullable<MigrationLibraryData["links"]>["files"] = {};
    for (const [k, v] of Object.entries(l.files)) {
      files[normalizeLibraryPathKey(k)] = v;
    }
    if (Object.keys(files).length > 0) {
      out.links = { files };
      hasAny = true;
    }
  }
  if (fs.existsSync(installsFile)) {
    const ins = store.installs();
    const normalized: NonNullable<MigrationLibraryData["installs"]> = {};
    for (const [proj, map] of Object.entries(ins)) {
      const m: Record<string, { at: number; source: "import" | "scan" }> = {};
      for (const [k, v] of Object.entries(map)) {
        m[normalizeLibraryPathKey(k)] = v;
      }
      if (Object.keys(m).length > 0) normalized[proj] = m;
    }
    if (Object.keys(normalized).length > 0) {
      out.installs = normalized;
      hasAny = true;
    }
  }

  return hasAny ? out : undefined;
}

function isProbablyUtf8(buf: Buffer): boolean {
  // NUL バイトを含まず、UTF-8 往復で一致すればテキストとみなす
  if (buf.includes(0)) return false;
  const text = buf.toString("utf-8");
  return Buffer.from(text, "utf-8").equals(buf);
}

function collectCustomToolData(): { relPath: string; encoding: "utf8" | "base64"; content: string; bytes: number }[] {
  const dir = toolDataDir();
  const seed = toolDataSeedDir();
  if (!fs.existsSync(dir)) return [];

  const out: { relPath: string; encoding: "utf8" | "base64"; content: string; bytes: number }[] = [];
  let totalBytes = 0;

  const walk = (absDir: string, relPrefix: string, depth: number) => {
    if (depth > 2 || out.length >= MAX_TOOL_DATA_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const abs = path.join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel, depth + 1);
      } else if (entry.isFile()) {
        let buf: Buffer;
        try {
          buf = fs.readFileSync(abs);
        } catch {
          continue;
        }
        // 配布元の既定ファイルと完全に同じ中身なら移行しない（移行先で新しい既定値を潰さないため）
        const seedFile = path.join(seed, rel);
        if (fs.existsSync(seedFile)) {
          try {
            const seedBuf = fs.readFileSync(seedFile);
            if (seedBuf.equals(buf)) continue;
          } catch {
            // 読めなければカスタム扱い
          }
        }
        if (buf.byteLength > MAX_TOOL_DATA_FILE_BYTES) continue;
        if (totalBytes + buf.byteLength > MAX_TOOL_DATA_TOTAL_BYTES) continue;
        if (out.length >= MAX_TOOL_DATA_FILES) break;
        totalBytes += buf.byteLength;
        if (isProbablyUtf8(buf)) {
          out.push({ relPath: rel, encoding: "utf8", content: buf.toString("utf-8"), bytes: buf.byteLength });
        } else {
          out.push({ relPath: rel, encoding: "base64", content: buf.toString("base64"), bytes: buf.byteLength });
        }
      }
    }
  };

  walk(dir, "", 0);
  return out;
}

function collectFitReferences(): { projectId: string; name: string; data: Record<string, unknown>; bytes: number }[] {
  const root = path.join(config.configDir, "fit-references");
  if (!fs.existsSync(root)) return [];

  const out: { projectId: string; name: string; data: Record<string, unknown>; bytes: number }[] = [];
  let projEntries: fs.Dirent[];
  try {
    projEntries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const pe of projEntries) {
    if (!pe.isDirectory() || pe.isSymbolicLink()) continue;
    const projectId = pe.name;
    if (projectId !== "_" && !isValidProjectId(projectId)) continue;
    const pDir = path.join(root, projectId);
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(pDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const fe of files) {
      if (!fe.isFile() || fe.isSymbolicLink() || !fe.name.endsWith(".json")) continue;
      const name = fe.name.slice(0, -5);
      if (!validReferenceName(name) || !isValidFitProjectAndName(projectId, name)) continue;
      try {
        const rawText = fs.readFileSync(path.join(pDir, fe.name), "utf-8");
        const data = JSON.parse(rawText) as Record<string, unknown>;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          out.push({ projectId, name, data, bytes: Buffer.byteLength(rawText, "utf-8") });
        }
      } catch {
        // 壊れた JSON はスキップ
      }
    }
  }
  return out;
}

/** 移行可能な項目の現状件数とおおよそのサイズを返す */
export async function getMigrationInventory(): Promise<MigrationInventory> {
  const vrcgetAvailable = await isVrcgetAvailable();
  const { repos } = collectVpmRepos();
  const layouts = readLayoutsForExport();
  const browserSettingsExists = fs.existsSync(path.join(config.configDir, "browser-settings.json"));
  const browserSettings = readBrowserSettings();
  const store = new LibraryStore(path.join(config.configDir, "library"));
  const libraryData = normalizeLibraryForExport(store);
  const snapshot = store.snapshot();
  const toolData = collectCustomToolData();
  const fitRefs = collectFitReferences();

  const libCount =
    Object.keys(libraryData?.user?.items ?? {}).length +
    Object.keys(libraryData?.boothMeta ?? {}).length +
    Object.keys(libraryData?.links?.files ?? {}).length +
    Object.values(libraryData?.installs ?? {}).reduce((acc, m) => acc + Object.keys(m).length, 0);

  const sections: MigrationInventorySection[] = [
    {
      id: "vpmRepos",
      count: repos.length,
      bytes: Buffer.byteLength(JSON.stringify(repos), "utf-8"),
      available: repos.length > 0,
    },
    {
      id: "layouts",
      count: layouts.length,
      bytes: Buffer.byteLength(JSON.stringify(layouts), "utf-8"),
      available: layouts.length > 0,
    },
    {
      id: "browserSettings",
      count: browserSettingsExists ? 1 : 0,
      bytes: browserSettingsExists ? Buffer.byteLength(JSON.stringify(browserSettings), "utf-8") : 0,
      available: browserSettingsExists,
    },
    {
      id: "library",
      count: libCount,
      bytes: libraryData ? Buffer.byteLength(JSON.stringify(libraryData), "utf-8") : 0,
      available: libCount > 0,
    },
    {
      id: "librarySnapshot",
      count: snapshot?.items.length ?? 0,
      bytes: snapshot ? Buffer.byteLength(JSON.stringify(snapshot), "utf-8") : 0,
      available: Boolean(snapshot && snapshot.items.length > 0),
    },
    {
      id: "toolData",
      count: toolData.length,
      bytes: toolData.reduce((acc, f) => acc + f.bytes, 0),
      available: toolData.length > 0,
    },
    {
      id: "fitReferences",
      count: fitRefs.length,
      bytes: fitRefs.reduce((acc, f) => acc + f.bytes, 0),
      available: fitRefs.length > 0,
    },
  ];

  return {
    platform: process.platform,
    vrcgetAvailable,
    sections,
    excludedDirs: [...EXCLUDED_DIRS],
    checklist: buildMigrationChecklist(),
  };
}

/** 選択されたセクションから環境移行バンドル（秘密情報なし）を生成する */
export function buildMigrationBundle(selectedSections: MigrationSectionId[]): MigrationBundleV1 {
  const selected = new Set<MigrationSectionId>(selectedSections);
  const store = new LibraryStore(path.join(config.configDir, "library"));

  const bundle: MigrationBundleV1 = {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    sourcePlatform: process.platform,
    checklist: buildMigrationChecklist(),
  };

  if (selected.has("vpmRepos")) {
    const { repos, localOnlyWarnings } = collectVpmRepos();
    bundle.vpmRepos = repos;
    if (localOnlyWarnings.length > 0) {
      bundle.vpmLocalOnlyWarnings = localOnlyWarnings;
    }
  }
  if (selected.has("layouts")) {
    bundle.layouts = readLayoutsForExport();
  }
  if (selected.has("browserSettings")) {
    bundle.browserSettings = readBrowserSettings();
  }
  if (selected.has("library")) {
    bundle.library = normalizeLibraryForExport(store) ?? {};
  }
  if (selected.has("librarySnapshot")) {
    const snap = store.snapshot();
    if (snap) {
      bundle.librarySnapshot = snap;
    }
  }
  if (selected.has("toolData")) {
    bundle.toolData = collectCustomToolData().map(({ relPath, encoding, content }) => ({
      relPath,
      encoding,
      content,
    }));
  }
  if (selected.has("fitReferences")) {
    bundle.fitReferences = collectFitReferences().map(({ projectId, name, data }) => ({
      projectId,
      name,
      data,
    }));
  }

  return bundle;
}
