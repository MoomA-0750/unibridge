// Run against the frontend with no Unity or backend required:
// node dev/checks/unity-startup.e2e.mjs http://127.0.0.1:3198
import { createRequire } from "node:module";
import fs from "node:fs";
import assert from "node:assert/strict";

const pwDir = process.env.PW_CORE ?? fs.readdirSync(`${process.env.HOME}/.npm/_npx`)
  .map((d) => `${process.env.HOME}/.npm/_npx/${d}/node_modules/`)
  .find((d) => fs.existsSync(`${d}playwright-core`));
const { chromium } = createRequire(pwDir)("playwright-core");
const front = process.argv[2] ?? "http://127.0.0.1:3198";
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "ja-JP" });
  let state = "starting";
  const project = {
    id: "startup-fixture", name: "Startup Fixture", path: "/tmp/startup-fixture",
    hasGit: false, lastModified: "2026-12-22T00:00:00Z", toolsReady: true, uploadToolsReady: true,
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/unity/status") {
      return route.fulfill({ json: { state, projectName: project.name, background: 0, mode: "batch", playState: "edit" } });
    }
    if (path === "/api/projects") return route.fulfill({ json: { currentId: project.id, count: 1, projects: [project] } });
    if (path.endsWith("/close-preview")) return route.fulfill({ json: { preview: null } });
    if (path === "/api/projects/current/open") return route.fulfill({ json: { jobId: "fixture", current: project } });
    if (path === "/api/files") return route.fulfill({ json: { entries: [], path: "Assets" } });
    if (path === "/api/layouts") return route.fulfill({ json: { layouts: [] } });
    // Deliberately fail the live Unity requests. They should remain in the mounted panel,
    // hidden by the waiting screen, and become available once startup ends.
    return route.fulfill({ status: 404, json: { error: "Fixture endpoint unavailable" } });
  });
  await page.goto(`${front}/project/${project.id}`, { waitUntil: "domcontentloaded" });
  const notice = page.getByText("Unity の起動を待っています。起動が完了すると表示されます。", { exact: true });
  await notice.first().waitFor({ timeout: 90000 });
  assert.equal(await notice.count(), 3, "Hierarchy, Scene and Inspector show the wait screen");
  assert.equal(await page.locator("[class*=unityStartupContent][inert]").count(), 3);
  assert.equal(await page.locator("[class*=unityStartupPanel]").count(), 3, "File panel stays independent");
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });

  const started = Date.now();
  state = "running";
  await notice.first().waitFor({ state: "detached", timeout: 10000 });
  assert.equal(await notice.count(), 0);
  assert.equal(await page.locator("[class*=unityStartupContent][inert]").count(), 0);
  console.log(`Unity startup notices cleared in ${Date.now() - started}ms`);

  // Starting again and then failing must also remove the wait screen.
  state = "starting";
  await notice.first().waitFor({ timeout: 10000 });
  state = "stopped";
  await notice.first().waitFor({ state: "detached", timeout: 10000 });
  assert.equal(await page.locator("[class*=unityStartupContent][inert]").count(), 0);
  console.log("Unity startup: OK");
} finally {
  await browser.close();
}
