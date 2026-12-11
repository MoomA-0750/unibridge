import fs from "fs";
import path from "path";
import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import { config } from "../config.js";
import { streamSSEUnbuffered } from "./sse.js";
import { operationSSE, type OperationStream } from "../operations.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { pushLog, reportLog } from "../logs/bus.js";
import {
  allRegistries,
  registryEntries,
  addRegistry,
  removeRegistry,
  fetchRegistry,
  clearCache,
  latestVersion,
} from "../vpm/registry.js";
import {
  installedPackages,
  collectPackageProblems,
} from "../vpm/manifest.js";
import { buildCatalog } from "../vpm/catalog.js";
import {
  VRCGET_INSTALL_HINT,
  VrcgetMissingError,
  isVrcgetAvailable,
  resetVrcgetCache,
  vrcgetOutdated,
  vrcgetInstall,
  vrcgetRemove,
  vrcgetUpdate,
  vrcgetRepoUpdate,
  VPM_PACKAGE_ID,
  VPM_VERSION,
} from "../vpm/vrcget.js";
import { requireCurrentProjectPath, ProjectNotOpenError } from "../projects/manager.js";
import { stopUnityDaemonSaving } from "../unity/daemon.js";

export const vpmRouter = new Hono();

// ---------------------------------------------------------------------------
// SSEに書く時は必ずこの2つを通す。
//
// **SSEにだけ書くと、接続が切れた瞬間にログが消える。** VPMの操作は
// 画面上でも「終わった瞬間に表示が消える」作りになっていて、
// いちばん読みたい失敗の理由が読めなかった（dev/done/log-panel/context.md 2章B）。
// 集約バスに同じ行を流しておけば、パネルを閉じても後から追える
// ---------------------------------------------------------------------------

/** SSEの1行を集約ログにも流す */
function sseLog(stream: OperationStream, line: string): Promise<void> {
  pushLog("vpm", line);
  if (stream.closed) return Promise.resolve();
  return stream.writeSSE({ event: "log", data: line });
}

/**
 * `done` を書く。
 *
 * **`success` は必ず入れる。** 画面はこれだけを見て成否を出すので、
 * 載せ忘れると成功しても「[失敗] unknown error」と表示される（実機で発生した）。
 * 失敗の理由は集約ログにも残す
 */
function sseDone(
  stream: OperationStream,
  payload: { success: boolean; error?: string } & Record<string, unknown>
): Promise<void> {
  if (!payload.success) {
    pushLog("vpm", `[失敗] ${payload.error ?? "unknown error"}`, "error");
  }
  if (stream.closed) return Promise.resolve();
  return stream.writeSSE({ event: "done", data: JSON.stringify(payload) });
}

/**
 * vrc-getの書き込み系操作（install/remove/upgrade）の前に常駐Unityを落とす。
 * vrc-getはPackages配下を丸ごと書き換える。常駐Unityが抱えている
 * AssetDatabaseは古くなるので落としておく（write系はすべてここを通る）。
 * 書き換える前なので、未保存のシーンは保存してから止める（黙って消えていた）
 */
async function withUnityStopped<T>(fn: () => Promise<T>): Promise<T> {
  await stopUnityDaemonSaving("VPMでパッケージ構成が変わるため");
  return fn();
}

// ProjectNotOpenError / VrcgetMissingError を 409 に変換、その他は 500 でメッセージを返す
vpmRouter.onError((err, c) => {
  if (err instanceof ProjectNotOpenError) return c.json(err.body(), 409);
  // 「操作に失敗した」ではなく「前提が揃っていない」。画面は導入の案内を出す
  if (err instanceof VrcgetMissingError) {
    return c.json({ ...err.body(), vrcgetMissing: true }, 409);
  }
  reportLog("vpm", `[VPM] error: ${err instanceof Error ? err.stack ?? err.message : err}`, "error");
  return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
});

// ---------------------------------------------------------------------------
// GET /api/vpm/tools
// vrc-get など利用可能なツールの状態を返す
// ---------------------------------------------------------------------------
vpmRouter.get("/tools", async (c) => {
  const vrcget = await isVrcgetAvailable();
  return c.json({
    vrcget: {
      available: vrcget,
      description: VRCGET_INSTALL_HINT,
    },
  });
});

// ---------------------------------------------------------------------------
// POST /api/vpm/tools/recheck
//
// **導入を促した以上、入れた直後に効くようにする。** 探索結果は
// プロセスが生きている間ずっと握られるので、これが無いと
// 「入れたのに見つからない」ままbackendの再起動を強いることになる
// ---------------------------------------------------------------------------
vpmRouter.post("/tools/recheck", async (c) => {
  resetVrcgetCache();
  const vrcget = await isVrcgetAvailable();
  pushLog("vpm", `[VPM] vrc-getを再確認: ${vrcget ? "見つかりました" : "見つかりません"}`);
  return c.json({
    vrcget: { available: vrcget, description: VRCGET_INSTALL_HINT },
  });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/registries
//
// `source` で「vrc-getが知っているか」を返す。**知らないリポジトリは
// パッケージの解決に使われない**ので、一覧に混ぜるだけだと嘘になる
// ---------------------------------------------------------------------------
vpmRouter.get("/registries", async (c) => {
  const registries = registryEntries();
  return c.json({
    registries,
    // vrc-getが無いと「登録しても解決には効かない」。画面がそう言えるようにする
    vrcgetAvailable: await isVrcgetAvailable(),
  });
});

// ---------------------------------------------------------------------------
// POST /api/vpm/registries  — SSE でログ配信
//
// `vrc-get repo add` は**レジストリJSONを実際に取りに行って検証する**ので
// 数秒かかることがあり、URLが間違っていればここで落ちる。
// 待ち時間と失敗の理由をそのまま画面に出したいのでSSEにしている
// ---------------------------------------------------------------------------
vpmRouter.post(
  "/registries",
  zValidator("json", z.object({
    // 名前は任意。省略するとvrc-getがレジストリJSONのnameを使う
    name: z.string().optional(),
    url: z.string().url(),
  })),
  async (c) => {
    const { name, url } = c.req.valid("json");
    return streamSSEUnbuffered(c, async (stream) => {
      try {
        await addRegistry(url, name?.trim() || undefined, (line) => sseLog(stream, line));
        await sseDone(stream, { success: true, registries: registryEntries() });
      } catch (e) {
        await sseDone(stream, {
          success: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// DELETE /api/vpm/registries
// ---------------------------------------------------------------------------
vpmRouter.delete(
  "/registries",
  zValidator("json", z.object({ url: z.string().url() })),
  async (c) => {
    const { url } = c.req.valid("json");
    await removeRegistry(url);
    return c.json({ registries: registryEntries() });
  }
);

// ---------------------------------------------------------------------------
// POST /api/vpm/registries/update-cache
//
// `vrc-get update` でレジストリのキャッシュを更新する。
// **HTTPで取り直すフォールバックは廃止した。** unibridgeが自分で取り直しても
// vrc-getのキャッシュは古いままなので、「更新した」と言いながら
// 更新可否の判定は変わらない、という嘘の成功になっていた
// ---------------------------------------------------------------------------
/**
 * 実行中の `vrc-get update`。
 *
 * **VPMパネルは何枚でも開けて、開いた時に自動で更新する。** 2枚同時に開くと
 * 同じ共有ディレクトリ（ALCOM/VCCと共有の `Repos/`）へ2つのvrc-getが
 * 同時に書きに行くことになるので、後から来た方は同じ処理の完了を待つ
 */
let updateInFlight: Promise<void> | null = null;

vpmRouter.post("/registries/update-cache", async (c) => {
  return streamSSEUnbuffered(c, async (stream) => {
    // 画面は done の success を見て成否を出す。ここに success を載せ忘れると
    // **成功しても「[失敗] unknown error」と出る**（実機で発生した）ので、
    // どの経路でも必ず success を入れる
    try {
      // 先に前提を確かめる。**「実行中」と書いてから落ちると、
      // 走っていないコマンドが走ったように読める**
      if (!(await isVrcgetAvailable())) throw new VrcgetMissingError();

      if (updateInFlight) {
        // 走っていないコマンドを「実行中」と書かない。待っているだけだと言う
        await sseLog(stream, "他の画面が実行中の vrc-get update の完了を待っています...");
        await updateInFlight;
      } else {
        await sseLog(stream, "vrc-get update を実行中...");
        updateInFlight = vrcgetRepoUpdate((line) => sseLog(stream, line));
        try {
          await updateInFlight;
        } finally {
          updateInFlight = null;
        }
      }
      clearCache(); // インメモリキャッシュもクリア
      await sseDone(stream, { success: true, method: "vrc-get" });
    } catch (e) {
      await sseDone(stream, {
        success: false,
        error: e instanceof Error ? e.message : String(e),
        vrcgetMissing: e instanceof VrcgetMissingError,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/packages?registry=<url>
// ---------------------------------------------------------------------------
vpmRouter.get("/packages", async (c) => {
  const registryUrl = c.req.query("registry");
  if (!registryUrl) return c.json({ error: "registry query param is required" }, 400);

  const reg = allRegistries().find((r) => r.url === registryUrl);
  const registry = await fetchRegistry(registryUrl, reg?.localPath);

  const packages = Object.entries(registry.packages).map(([id, pkg]) => {
    const latest = latestVersion(pkg);
    const info = pkg.versions[latest];
    return {
      id,
      displayName: info?.displayName ?? id,
      latestVersion: latest,
      description: info?.description,
      url: info?.url,
      unity: info?.unity,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));

  return c.json({ registryName: registry.name, count: packages.length, packages });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/packages/:id/versions?registry=<url>
// ---------------------------------------------------------------------------
vpmRouter.get("/packages/:id/versions", async (c) => {
  const packageId = c.req.param("id");
  const registryUrl = c.req.query("registry");
  if (!registryUrl) return c.json({ error: "registry query param is required" }, 400);

  const reg = allRegistries().find((r) => r.url === registryUrl);
  const registry = await fetchRegistry(registryUrl, reg?.localPath);
  const pkg = registry.packages[packageId];
  if (!pkg) return c.json({ error: `Package not found: ${packageId}` }, 404);

  const versions = Object.entries(pkg.versions)
    .map(([ver, info]) => ({
      version: ver,
      url: info.url,
      unity: info.unity,
      dependencies: info.dependencies,
    }))
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));

  return c.json({ id: packageId, versions });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/installed
// ---------------------------------------------------------------------------
vpmRouter.get("/installed", (c) => {
  const projectPath = requireCurrentProjectPath();
  const map = installedPackages(projectPath);
  const packages = [...map.entries()].map(([id, version]) => ({ id, version }));
  return c.json({ count: packages.length, packages });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/status
//
// vrc-get の outdated が唯一の判定経路。
// **HTTP比較のフォールバックは廃止した**（`engine: "http"`）。依存解決をしない
// 単純なバージョン比較なので、同じ画面に別物の数字が出るだけだった。
// vrc-getが無い時は数字を作らず、`vrcgetMissing` だけを返して導入を促す
// ---------------------------------------------------------------------------
/**
 * `vrc-get outdated` の結果を、入っているもの（manifest）とレジストリのキャッシュが
 * 変わるまで使い回す。**開くたびに vrc-get を起動していた**（tofu で約0.3秒）。
 * 入れる・外す・更新・キャッシュの更新はどれもどちらかのファイルを書き換えるので、
 * その後は必ず読み直す
 */
let outdatedCache: { key: string; value: Promise<Awaited<ReturnType<typeof vrcgetOutdated>>> } | null = null;

async function outdatedKey(projectPath: string): Promise<string> {
  const files = [
    path.join(projectPath, "Packages", "vpm-manifest.json"),
    path.join(projectPath, "Packages", "manifest.json"),
    ...allRegistries().map((r) => r.localPath).filter((p): p is string => !!p),
  ];
  const parts = await Promise.all(
    files.map(async (f) => {
      const st = await fs.promises.stat(f).catch(() => null);
      return `${f}:${st ? `${st.mtimeMs}:${st.size}` : "-"}`;
    }),
  );
  return `${projectPath}|${parts.join("|")}`;
}

/**
 * 結果をディスクにも残す（プロジェクトごと、同じ鍵の間だけ使う）。
 * ★控えが1つだけで backend の中にしかなく、起動し直したあと・プロジェクトを切り替えたあとの最初の 1 回は
 *   vrc-get を起こしていた（tofu で 1.7 秒。--offline なので結果はファイルの中身だけで決まる）
 */
type OutdatedResult = Awaited<ReturnType<typeof vrcgetOutdated>>;
const OUTDATED_DISK_MAX = 30;
function outdatedDiskPath(): string {
  return path.join(config.configDir, "cache", "vpm-outdated.json");
}

function readOutdatedDisk(): Record<string, { key: string; value: OutdatedResult; at: number }> {
  try {
    return JSON.parse(fs.readFileSync(outdatedDiskPath(), "utf8"));
  } catch {
    return {};
  }
}

function writeOutdatedDisk(projectPath: string, key: string, value: OutdatedResult): void {
  try {
    const file = outdatedDiskPath();
    const all = readOutdatedDisk();
    all[projectPath] = { key, value, at: Date.now() };
    const kept = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, OUTDATED_DISK_MAX);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)));
    fs.renameSync(tmp, file);
  } catch {
    // 残せなくても次に vrc-get を起こすだけ
  }
}

/** outdated のメモリキャッシュとディスクキャッシュを破棄する（VPM リポジトリのインポート後など） */
export function clearOutdatedCache(): void {
  outdatedCache = null;
  try {
    fs.rmSync(outdatedDiskPath(), { force: true });
  } catch {
    // 無ければ何もしない
  }
}

async function cachedOutdated(projectPath: string): Promise<OutdatedResult> {
  const key = await outdatedKey(projectPath);
  if (outdatedCache?.key === key) return outdatedCache.value;
  const onDisk = readOutdatedDisk()[projectPath];
  if (onDisk?.key === key && Array.isArray(onDisk.value?.entries)) {
    outdatedCache = { key, value: Promise.resolve(onDisk.value) };
    return onDisk.value;
  }
  const value = vrcgetOutdated(projectPath);
  const entry = { key, value };
  outdatedCache = entry;
  void value.then((v) => writeOutdatedDisk(projectPath, key, v), () => undefined);
  // 失敗は持たない（次に頼まれたらもう一度走らせる）
  value.catch(() => {
    if (outdatedCache === entry) outdatedCache = null;
  });
  return value;
}

vpmRouter.get("/status", async (c) => {
  const projectPath = requireCurrentProjectPath();

  if (!(await isVrcgetAvailable())) {
    // ここで installed: 0 のような数字を返さない。
    // 「0件」と「分からない」は別物で、混ぜると画面が嘘をつく
    return c.json({ engine: "none", vrcgetMissing: true, hint: VRCGET_INSTALL_HINT });
  }

  // vrc-get outdated は依存解決済みの正確な比較をしてくれる。
  // ここで握り潰すと「更新0件」という嘘を返す(Phase 0で実際に発生したバグ)ため、
  // 失敗したらそのままthrowしてonErrorハンドラでエラーとして返す
  const [{ entries: outdated, unresolved }, installed] = await Promise.all([
    cachedOutdated(projectPath),
    installedPackages(projectPath),
  ]);

  // レジストリから displayName を取得（ALCOM ローカルキャッシュがあれば即時）
  const displayNames = new Map<string, string>();
  await Promise.allSettled(
    allRegistries().map(async (reg) => {
      try {
        const registry = await fetchRegistry(reg.url, reg.localPath);
        for (const [pkgId, pkgEntry] of Object.entries(registry.packages)) {
          if (!displayNames.has(pkgId)) {
            const latest = latestVersion(pkgEntry);
            const info = pkgEntry.versions[latest];
            if (info?.displayName) displayNames.set(pkgId, info.displayName);
          }
        }
      } catch { /* ネットワーク不可などはスキップ */ }
    })
  );

  const outdatedMap = new Map(
    outdated.map((e) => [e.package_name, e.newer_version])
  );

  // vrc-getもmanifestを見ているだけなので、空フォルダは「入っている」と答える。
  // ディスク側はこちらで確かめる
  const { problems, healthById } = collectPackageProblems(projectPath, installed);

  // 「更新可能◯件」は、照合できたパッケージの中での話でしかない。
  // 照合できなかったものを黙って落とすと「全部最新」に見えてしまうので、
  // 問題として並べて件数の意味を画面から分かるようにする
  const unresolvedSet = new Set(unresolved);
  for (const id of unresolved) {
    problems.push({
      id,
      health: "no-registry",
      ...(({ error, code, params }) => ({ message: error, code, params }))(
        apiError("vpm_no_registry"),
      ),
    });
  }
  problems.sort((a, b) => a.id.localeCompare(b.id));

  const packages = [...installed.entries()].map(([id, version]) => ({
    id,
    displayName: displayNames.get(id) ?? id,
    installedVersion: version,
    latestVersion: outdatedMap.get(id) ?? version,
    updateAvailable: outdatedMap.has(id),
    installed: true,
    source: "vpm" as const,
    engine: "vrc-get",
    ...(healthById.get(id) ??
      (unresolvedSet.has(id)
        ? { health: "no-registry" as const }
        : { health: "ok" as const })),
  }));

  return c.json({
    engine: "vrc-get",
    installed: packages.length,
    updatable: outdated.length,
    unresolved,
    packages,
    problems,
  });
});

// ---------------------------------------------------------------------------
// GET /api/vpm/catalog
//
// 登録済みリポジトリの中にある「入れられるもの」。
// **更新可否はここでは返さない**（`/status` の vrc-get outdated が正）。
// ---------------------------------------------------------------------------
vpmRouter.get("/catalog", async (c) => {
  const projectPath = requireCurrentProjectPath();

  if (!(await isVrcgetAvailable())) {
    // 一覧を作ること自体はできるが、**押しても入れられない一覧**になる。
    // `/status` と同じ形で返して、画面は導入の案内だけを出す
    return c.json({ vrcgetMissing: true, hint: VRCGET_INSTALL_HINT });
  }

  const catalog = await buildCatalog(projectPath);
  return c.json(catalog);
});

// ---------------------------------------------------------------------------
// POST /api/vpm/install  — SSE でログ配信
// ---------------------------------------------------------------------------
vpmRouter.post(
  "/install",
  zValidator("json", z.object({
    packageId: z.string().regex(VPM_PACKAGE_ID),
    version: z.string().regex(VPM_VERSION).refine((v) => !v.trimStart().startsWith("-")).optional(),
  })),
  async (c) => {
    const { packageId, version } = c.req.valid("json");
    const projectPath = requireCurrentProjectPath();
    const hasVrcget = await isVrcgetAvailable();

    // ★操作の記録つき・1つずつ（`operations.ts`）。ページを更新しても続きが読め、二重には走らない
    return operationSSE(c, "vpm", `install ${packageId}${version ? ` ${version}` : ""}`, async (stream) => {
      await stream.writeSSE({
        event: "start",
        data: JSON.stringify({ packageId, version, engine: "vrc-get" }),
      });
      // 何を始めたのかが分からないと、後からログパネルを見ても読めない
      pushLog("vpm", `[VPM] インストール: ${packageId}${version ? ` ${version}` : ""}`);

      if (!hasVrcget) {
        await sseDone(stream, {
          success: false,
          error: new VrcgetMissingError().message,
          vrcgetMissing: true,
        });
        return;
      }

      try {
        await withUnityStopped(() =>
          vrcgetInstall(projectPath, packageId, version, (line) => sseLog(stream, line))
        );
        await sseDone(stream, { success: true, engine: "vrc-get" });
      } catch (e) {
        await sseDone(stream, {
          success: false,
          error: e instanceof Error ? e.message : String(e),
          vrcgetMissing: e instanceof VrcgetMissingError,
        });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// POST /api/vpm/install-many  — 選んだものをまとめて入れる（SSE）
//
// **1件ずつ別リクエストにしない。** install はその都度ファイル監視と常駐Unityを
// 止めて再開するので、5件選ぶとUnityが5回落ちる。ここは1回の停止で回す。
// ---------------------------------------------------------------------------
vpmRouter.post(
  "/install-many",
  zValidator("json", z.object({
    packageIds: z.array(z.string().regex(VPM_PACKAGE_ID)).min(1),
  })),
  async (c) => {
    const { packageIds } = c.req.valid("json");
    const projectPath = requireCurrentProjectPath();

    return operationSSE(c, "vpm", `install ${packageIds.join(", ")}`, async (stream) => {
      pushLog("vpm", `[VPM] まとめてインストール: ${packageIds.join(", ")}`);

      const installed: string[] = [];
      const failed: { id: string; error: string }[] = [];
      // 依存として一緒に入ったので、自分では入れなかったもの
      const skipped: { id: string; by: string }[] = [];

      try {
        if (!(await isVrcgetAvailable())) throw new VrcgetMissingError();

        await withUnityStopped(async () => {
          const remaining = [...packageIds];
          while (remaining.length > 0) {
            const packageId = remaining.shift()!;

            try {
              // 版は指定しない。**指定するとカタログを作った時点の版で固定される**が、
              // 実際に何が入るかを決めるのは vrc-get の解決（依存も含む）
              await vrcgetInstall(projectPath, packageId, undefined, (line) =>
                sseLog(stream, line)
              );
              installed.push(packageId);
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              await sseLog(stream, `[失敗] ${packageId}: ${message}`);
              failed.push({ id: packageId, error: message });
              continue;
            }

            if (remaining.length === 0) break;

            // **1件入れると、その依存も一緒に入る。** すでに入ったものを
            // 名指しで入れ直そうとする形は避ける（`vrc-get upgrade` で同じ形を踏み、
            // 成功したものを失敗として報告していた）。manifestを読み直して確かめる
            const nowInstalled = installedPackages(projectPath);
            for (const id of [...remaining]) {
              if (nowInstalled.has(id)) {
                remaining.splice(remaining.indexOf(id), 1);
                skipped.push({ id, by: packageId });
                await sseLog(stream, `${id} も ${packageId} の依存パッケージとしてインストールされました`);
              }
            }
          }
        });

        await sseDone(stream, {
          // 1件でも失敗したなら成功とは言わない
          success: failed.length === 0,
          error:
            failed.length > 0
              ? `Install failed: ${failed.map((f) => f.id).join(", ")}`
              : undefined,
          installed,
          failed,
          skipped,
        });
      } catch (e) {
        await sseDone(stream, {
          success: false,
          error: e instanceof Error ? e.message : String(e),
          vrcgetMissing: e instanceof VrcgetMissingError,
          installed,
          failed,
          skipped,
        });
      }
    });
  }
);

// ---------------------------------------------------------------------------
// DELETE /api/vpm/packages/:id  — パッケージを削除（vrc-get 必須）
// ---------------------------------------------------------------------------
vpmRouter.delete("/packages/:id", async (c) => {
  const packageId = c.req.param("id");
  if (!VPM_PACKAGE_ID.test(packageId)) return c.json({ error: `Invalid package id: ${packageId}` }, 400);
  const projectPath = requireCurrentProjectPath();

  return operationSSE(c, "vpm", `remove ${packageId}`, async (stream) => {
    pushLog("vpm", `[VPM] 削除: ${packageId}`);
    try {
      await withUnityStopped(() =>
        vrcgetRemove(projectPath, packageId, (line) => sseLog(stream, line))
      );
      await sseDone(stream, { success: true, packageId });
    } catch (e) {
      await sseDone(stream, {
        success: false,
        error: e instanceof Error ? e.message : String(e),
        vrcgetMissing: e instanceof VrcgetMissingError,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/vpm/update-all  — 全パッケージを更新（vrc-get 必須）
// ---------------------------------------------------------------------------
vpmRouter.post("/update-all", async (c) => {
  const projectPath = requireCurrentProjectPath();

  return operationSSE(c, "vpm", "update all", async (stream) => {
    pushLog("vpm", "[VPM] すべて更新");
    try {
      const result = await withUnityStopped(() =>
        vrcgetUpdate(projectPath, (line) => sseLog(stream, line))
      );
      await sseDone(stream, {
        // 1件でも更新に失敗したなら成功とは言わない
        success: result.failed.length === 0,
        error:
          result.failed.length > 0
            ? `Update failed: ${result.failed.map((f) => f.id).join(", ")}`
            : undefined,
        ...result,
      });
    } catch (e) {
      await sseDone(stream, {
        success: false,
        error: e instanceof Error ? e.message : String(e),
        vrcgetMissing: e instanceof VrcgetMissingError,
      });
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/vpm/cache/clear
// ---------------------------------------------------------------------------
vpmRouter.post("/cache/clear", (c) => {
  const url = c.req.query("registry");
  clearCache(url);
  return c.json({ cleared: url ?? "all" });
});
