// 環境移行（export / preview / apply / routes）の自動テスト。
//   cd packages/backend && npx tsx ../../dev/checks/migration-bundle.check.mts
// 一時ディレクトリと偽 vrc-get を使い、本物のデータには一切触れない。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ub-mig-bundle-"));
const srcConfig = path.join(tmp, "src-config");
const dstConfig = path.join(tmp, "dst-config");
const srcProjects = path.join(tmp, "src-projects");
const dstProjects = path.join(tmp, "dst-projects");
const fakeBinDir = path.join(tmp, "bin");
const alcomDir = path.join(tmp, "xdg-data", "VRChatCreatorCompanion");

for (const d of [srcConfig, dstConfig, srcProjects, dstProjects, fakeBinDir, alcomDir]) {
  fs.mkdirSync(d, { recursive: true });
}

// 偽 vrc-get スクリプトを用意（settings.json を読み書きする）
const vrcgetLogFile = path.join(tmp, "vrcget-calls.log");
const fakeVrcget = path.join(fakeBinDir, "vrc-get");
fs.writeFileSync(
  fakeVrcget,
  `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(vrcgetLogFile)};
const settingsFile = path.join(process.env.XDG_DATA_HOME, "VRChatCreatorCompanion", "settings.json");
fs.appendFileSync(logFile, JSON.stringify(args) + "\\n");
if (args[0] === "--version") { console.log("vrc-get 1.8.0"); process.exit(0); }
if (args[0] === "repo" && args[1] === "export") {
  let s = { userRepos: [] };
  try { s = JSON.parse(fs.readFileSync(settingsFile, "utf8")); } catch {}
  for (const r of s.userRepos || []) { if (r.url) console.log(r.url); }
  process.exit(0);
}
if (args[0] === "repo" && args[1] === "add") {
  const url = args[2];
  const name = args[3] || url;
  let s = { userRepos: [] };
  try { s = JSON.parse(fs.readFileSync(settingsFile, "utf8")); } catch {}
  s.userRepos = s.userRepos || [];
  s.userRepos.push({ url, name, id: name });
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2));
  process.exit(0);
}
process.exit(0);
`,
  { mode: 0o755 },
);

process.env.PATH = `${fakeBinDir}:${process.env.PATH ?? ""}`;
process.env.XDG_DATA_HOME = path.join(tmp, "xdg-data");
process.env.XDG_CONFIG_HOME = path.join(tmp, "xdg-config");
process.env.UNIBRIDGE_CONFIG_DIR = srcConfig;
process.env.PROJECTS_ROOT = srcProjects;
process.env.UNITY_EDITOR_PATH = "/nonexistent";
process.env.REDIS_PORT = "6399";
process.env.GITEA_TOKEN = "SECRET-GITEA-TOKEN-DO-NOT-EXPORT";
process.env.REDIS_PASSWORD = "SECRET-REDIS-PASSWORD";
process.env.GITEA_BASE_URL = "https://user:pass-secret@gitea.example.com:3000";

const { config } = await import("../../packages/backend/src/config.ts");
const { getMigrationInventory, buildMigrationBundle } = await import(
  "../../packages/backend/src/migration/export.ts"
);
const { previewMigrationImport, applyMigrationImport } = await import(
  "../../packages/backend/src/migration/import.ts"
);
const { MAX_BUNDLE_BYTES } = await import("../../packages/backend/src/migration/types.ts");
const { migrationRouter } = await import("../../packages/backend/src/routes/migration.ts");
const { CodedError } = await import("../../packages/backend/src/api-errors.ts");
const { startTask, finishTask } = await import("../../packages/backend/src/tasks/registry.ts");
const { toolDataSeedDir } = await import("../../packages/backend/src/tools/tool-data.ts");

function setRuntimeConfig(cfgDir: string, projDir: string) {
  // config.ts は const オブジェクトなのでテスト用にプロパティを差し替える
  (config as unknown as { configDir: string }).configDir = cfgDir;
  (config as unknown as { projectsRoot: string }).projectsRoot = projDir;
  (config as unknown as { browserDir: string }).browserDir = path.join(cfgDir, "browser");
}

try {
  // ---- 1. エクスポート元データの構築 ----
  fs.writeFileSync(
    path.join(alcomDir, "settings.json"),
    JSON.stringify({
      userRepos: [
        { name: "VPM A", url: "https://u:tok@vpm.example.com/a.json", localPath: "C:\\Users\\me\\Repos\\a.json" },
        { name: "Local Only", localPath: "C:\\Users\\me\\LocalRepo" },
      ],
    }),
  );

  fs.writeFileSync(
    path.join(srcConfig, "layouts.json"),
    JSON.stringify({
      layouts: [
        { id: "l-1", name: "Main", scope: "manage", savedAt: "2026-12-01T00:00:00Z", savedWidth: 1280, grid: { root: {} } },
      ],
    }),
  );
  fs.writeFileSync(path.join(srcConfig, "browser-settings.json"), JSON.stringify({ autoExtractZip: true }));

  const srcLib = path.join(srcConfig, "library");
  fs.mkdirSync(srcLib, { recursive: true });
  fs.writeFileSync(path.join(srcLib, "user.json"), JSON.stringify({ items: { "101": { tags: ["cute"], memo: "memo1" } } }));
  fs.writeFileSync(path.join(srcLib, "links.json"), JSON.stringify({ files: { "Sub\\Pkg.zip": { itemId: 101, downloadableId: 50, at: 1000 } } }));
  fs.writeFileSync(path.join(srcLib, "installs.json"), JSON.stringify({ "proj-1": { "Sub\\Pkg.zip": { at: 2000, source: "import" } } }));
  fs.writeFileSync(path.join(srcLib, "snapshot.json"), JSON.stringify({ at: 12345, items: [{ id: 101, name: "Item", shop: "Shop", url: "https://booth.pm/ja/items/101", thumbnail: "", files: [] }] }));

  // tool-data: 未変更シードファイル + カスタムファイル
  const srcToolData = path.join(srcConfig, "tool-data");
  fs.mkdirSync(path.join(srcToolData, "adapters"), { recursive: true });
  const seedFile = path.join(toolDataSeedDir(), "known-tools.json");
  if (fs.existsSync(seedFile)) {
    fs.copyFileSync(seedFile, path.join(srcToolData, "known-tools.json"));
  }
  fs.writeFileSync(path.join(srcToolData, "adapters", "custom-recipe.json"), JSON.stringify({ schemaVersion: 1, name: "Custom" }));

  // fit-references
  const srcFit = path.join(srcConfig, "fit-references", "proj-1");
  fs.mkdirSync(srcFit, { recursive: true });
  fs.writeFileSync(path.join(srcFit, "hair-ref.json"), JSON.stringify({ savedAt: "2026-12-01T00:00:00Z", measure: {} }));

  // 秘密ファイル群（これらは一切バンドルへ漏れないこと）
  fs.writeFileSync(
    path.join(srcConfig, "git-accounts.json"),
    JSON.stringify([{ id: "acc-1", kind: "github", baseUrl: "https://github.com", username: "example-user", token: "SECRET-GITHUB-PAT", source: "settings" }]),
  );
  fs.writeFileSync(
    path.join(srcConfig, "web-push.json"),
    JSON.stringify({ vapid: { publicKey: "PUB", privateKeyPem: "SECRET-VAPID-PRIVATE-KEY" }, subscriptions: [{ endpoint: "https://push.invalid/1", keys: { p256dh: "p", auth: "a" }, events: ["upload_result"] }] }),
  );

  // ---- 2. インベントリ & エクスポート検証 ----
  const inv = await getMigrationInventory();
  assert.equal(inv.vrcgetAvailable, true);
  assert.equal(inv.sections.find((s) => s.id === "vpmRepos")?.count, 1);
  assert.equal(inv.sections.find((s) => s.id === "toolData")?.count, 1, "未変更の known-tools.json は除外されカスタムのみ");

  const bundle = buildMigrationBundle([
    "vpmRepos",
    "layouts",
    "browserSettings",
    "library",
    "librarySnapshot",
    "toolData",
    "fitReferences",
  ]);
  const bundleJson = JSON.stringify(bundle);
  assert.ok(!bundleJson.includes("SECRET-GITHUB-PAT"), "GitHub トークンを含まない");
  assert.ok(!bundleJson.includes("SECRET-VAPID-PRIVATE-KEY"), "VAPID 秘密鍵を含まない");
  assert.ok(!bundleJson.includes("SECRET-GITEA-TOKEN-DO-NOT-EXPORT"), ".env GITEA_TOKEN を含まない");
  assert.ok(!bundleJson.includes("SECRET-REDIS-PASSWORD"), ".env REDIS_PASSWORD を含まない");
  assert.ok(!bundleJson.includes("pass-secret"), "URL 埋込パスワードを含まない");
  assert.ok(!bundleJson.includes("u:tok@"), "VPM URL の資格情報を除く");
  assert.equal(bundle.vpmRepos?.[0].url, "https://vpm.example.com/a.json");
  assert.equal(bundle.vpmLocalOnlyWarnings?.length, 1);
  assert.ok("Sub/Pkg.zip" in (bundle.library?.links?.files ?? {}), "Windows の \\ キーが / に正規化される");
  assert.equal(bundle.checklist.gitAccounts[0].username, "example-user");
  assert.equal(bundle.checklist.hasEnvGiteaToken, true);
  assert.equal(bundle.checklist.webPush.configured, true);
  assert.equal(bundle.checklist.webPush.subscriptionCount, 1);

  // ---- 3. 異常入力・パストラバーサル・symlink 脱出拒否検証 ----
  setRuntimeConfig(dstConfig, dstProjects);
  // 移行先側の ALCOM settings を空にしておく
  fs.writeFileSync(path.join(alcomDir, "settings.json"), JSON.stringify({ userRepos: [] }));

  await assert.rejects(
    previewMigrationImport({ ...bundle, schemaVersion: 99 }, { mode: "merge" }),
    (e: unknown) => e instanceof CodedError && e.code === "migration_unsupported_version",
  );
  await assert.rejects(
    previewMigrationImport(
      { ...bundle, toolData: [{ relPath: "../escape.txt", encoding: "utf8", content: "x" }] },
      { mode: "merge" },
    ),
    (e: unknown) => e instanceof CodedError && e.code === "migration_invalid_path",
  );
  await assert.rejects(
    previewMigrationImport(
      { ...bundle, toolData: [{ relPath: "C:\\Windows\\win.ini", encoding: "utf8", content: "x" }] },
      { mode: "merge" },
    ),
    (e: unknown) => e instanceof CodedError && e.code === "migration_invalid_path",
  );
  await assert.rejects(
    previewMigrationImport(
      { ...bundle, fitReferences: [{ projectId: "proj-1", name: "..", data: {} }] },
      { mode: "merge" },
    ),
    (e: unknown) => e instanceof CodedError && e.code === "migration_invalid_path",
  );
  // 既存 symlink 親ディレクトリ経由の脱出拒否
  const outsideTarget = path.join(tmp, "outside-target");
  fs.mkdirSync(outsideTarget, { recursive: true });
  fs.mkdirSync(path.join(dstConfig, "tool-data"), { recursive: true });
  fs.symlinkSync(outsideTarget, path.join(dstConfig, "tool-data", "symdir"));
  await assert.rejects(
    previewMigrationImport(
      { ...bundle, toolData: [{ relPath: "symdir/evil.json", encoding: "utf8", content: "{}" }] },
      { mode: "merge" },
    ),
    (e: unknown) => e instanceof CodedError && e.code === "migration_invalid_path",
  );

  // ---- 4. 移行先へのプレビュー＆適用（merge と overwrite とバックアップ） ----
  fs.writeFileSync(
    path.join(dstConfig, "layouts.json"),
    JSON.stringify({
      layouts: [
        { id: "l-dst", name: "Main", scope: "manage", savedAt: "2026-12-01T00:00:00Z", savedWidth: 800, grid: { keep: true } },
      ],
    }),
  );

  const previewMerge = await previewMigrationImport(bundle, { mode: "merge" });
  assert.equal(previewMerge.sections.find((s) => s.id === "layouts")?.skipCount, 1);
  assert.equal(previewMerge.sections.find((s) => s.id === "vpmRepos")?.addCount, 1);
  assert.ok(previewMerge.environmentWarnings.some((w) => w.code === "library_downloads_missing"));

  const applyMerge = await applyMigrationImport(bundle, {
    mode: "merge",
    sections: ["vpmRepos", "layouts", "browserSettings", "library", "librarySnapshot", "toolData", "fitReferences"],
  });
  assert.equal(applyMerge.ok, true);
  assert.ok(fs.existsSync(path.join(applyMerge.backupDir, "manifest.json")), "バックアップ manifest が作られる");
  // merge では既存の Main レイアウトが保持される
  const mergedLayouts = JSON.parse(fs.readFileSync(path.join(dstConfig, "layouts.json"), "utf8")) as { layouts: { grid: { keep?: boolean } }[] };
  assert.equal(mergedLayouts.layouts[0].grid.keep, true);
  // VPM リポジトリが偽 vrc-get に登録されている
  const dstAlcom = JSON.parse(fs.readFileSync(path.join(alcomDir, "settings.json"), "utf8")) as { userRepos: { url: string }[] };
  assert.equal(dstAlcom.userRepos[0].url, "https://vpm.example.com/a.json");
  // tool-data・fit-references が書き込まれている
  assert.ok(fs.existsSync(path.join(dstConfig, "tool-data", "adapters", "custom-recipe.json")));
  assert.ok(fs.existsSync(path.join(dstConfig, "fit-references", "proj-1", "hair-ref.json")));

  // overwrite モードでは既存 Main レイアウトが上書きされる
  const applyOverwrite = await applyMigrationImport(bundle, {
    mode: "overwrite",
    sections: ["layouts"],
  });
  assert.equal(applyOverwrite.ok, true);
  const overwrittenLayouts = JSON.parse(fs.readFileSync(path.join(dstConfig, "layouts.json"), "utf8")) as { layouts: { grid: { root?: unknown } }[] };
  assert.ok("root" in overwrittenLayouts.layouts[0].grid);

  // ---- 5. Hono ルーター結合テスト（400 / 409 / 413） ----
  const rBad = await migrationRouter.request("/import/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{invalid",
  });
  assert.equal(rBad.status, 400);

  const rTooBig = await migrationRouter.request("/import/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": String(MAX_BUNDLE_BYTES + 1) },
    body: "{}",
  });
  assert.equal(rTooBig.status, 413);

  const task = startTask("extract", "busy.zip");
  try {
    const rBusy = await migrationRouter.request("/import/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bundle, mode: "merge", sections: ["browserSettings"] }),
    });
    assert.equal(rBusy.status, 409);
    const busyBody = (await rBusy.json()) as { code?: string };
    assert.equal(busyBody.code, "migration_busy_tasks");
  } finally {
    finishTask(task, {});
  }

  console.log("migration-bundle: ok");
} finally {
  const { redis } = await import("../../packages/backend/src/redis.ts");
  redis.disconnect();
  fs.rmSync(tmp, { recursive: true, force: true });
}
