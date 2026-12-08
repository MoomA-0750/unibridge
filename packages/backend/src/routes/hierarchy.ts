import crypto from "node:crypto";
import type { Context } from "hono";
import { Hono } from "hono";
import { apiError } from "../api-errors.js";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { isUnityRunning, runUnityJob } from "../unity/process.js";
import { CodedError } from "../api-errors.js";

// ---------------------------------------------------------------------------
// /api/hierarchy
//
// Unity側UnibridgeTools.DumpHierarchyが出力したhierarchy.jsonを返す。
// ダンプ自体はPOST /api/jobs { name: "hierarchy-dump" } で起動する
// （既存のjobs/*・SSEログストリーミングをそのまま使う。Phase 1のpreviewと同じ設計）。
// ---------------------------------------------------------------------------

export const hierarchyRouter = new Hono();

// ---------------------------------------------------------------------------
// Unity側は木構造ではなく「DFS順のフラット配列 + parentIndex」を出力する。
// JsonUtilityがネスト10段までしかシリアライズできず、それより深い階層を
// 例外も出さずに落としていたため（VRChatアバターの髪・耳・指ボーンは普通に
// 10段を超える）。木への組み立てはここで行い、APIのレスポンス形状は
// 従来どおり roots[] + children[] に保つ（frontendは変更不要）。
// ---------------------------------------------------------------------------

type FlatNode = {
  id: string;
  name: string;
  active: boolean;
  components: string[];
  position: number[];
  rotation: number[];
  scale: number[];
  parentIndex: number;
};

type TreeNode = Omit<FlatNode, "parentIndex"> & { children: TreeNode[] };

/**
 * フラット配列から木を組み立てる。
 * Unity側がDFS順（親は必ず自分より前）で出力するので前から1パスで済む。
 * ただし壊れたparentIndex（範囲外・自己参照・前方参照）が来ても
 * 落とさずルート扱いにフォールバックする。
 */
function buildTree(nodes: FlatNode[]): TreeNode[] {
  const built: TreeNode[] = nodes.map((n) => ({
    id: n.id,
    name: n.name,
    active: n.active,
    components: n.components,
    position: n.position,
    rotation: n.rotation,
    scale: n.scale,
    children: [],
  }));

  const roots: TreeNode[] = [];
  nodes.forEach((n, i) => {
    const p = n.parentIndex;
    if (p >= 0 && p < i) {
      built[p].children.push(built[i]);
    } else {
      roots.push(built[i]);
    }
  });

  return roots;
}

/** 最後にダンプしたHierarchyのJSONを返す */
/** 直近に組み立てた木（ダンプのファイルが変わっていなければ使い回す） */
// ★ダンプの置き場はプロジェクトごとなので、どのファイルの木かも覚える（違うプロジェクトの木を返さない）
let treeCache: { path: string; mtimeMs: number; size: number; body: unknown; etag: string } | null = null;

/**
 * 中身が前と同じなら 304（本文を送らない）。★開いた直後の自動の読み直しで、同じ木（生で 248KB）を2回送っていた
 * （2026-11-20 の計測）。読み直すとファイルは書き直されるので、時刻ではなく中身の hash で比べる
 */
function sendTree(c: Context, body: unknown, etag: string) {
  c.header("ETag", etag);
  c.header("Cache-Control", "no-cache");
  if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
  return c.json(body);
}

hierarchyRouter.get("/", (c) => {
  const jsonPath = path.join(config.screenshotDir, "hierarchy.json");

  if (!fs.existsSync(jsonPath)) {
    return c.json(
      apiError("hierarchy_not_dumped"),
      404,
    );
  }

  try {
    // ★同じダンプなら組み立てた木を使い回す（画面は書いたあとの読み直しなどで続けて取りに来る。
    //   1MB を超える JSON を読んで組み立て直していた）
    const stat = fs.statSync(jsonPath);
    if (treeCache && treeCache.path === jsonPath && treeCache.mtimeMs === stat.mtimeMs && treeCache.size === stat.size) {
      return sendTree(c, treeCache.body, treeCache.etag);
    }
    const raw = fs.readFileSync(jsonPath, "utf-8");
    const dump = JSON.parse(raw);

    // 旧形式（roots に木がそのまま入っている）のダンプが残っていても壊れないようにする。
    // 深い階層が欠けたままではあるが、再ダンプすれば新形式になる
    if (!Array.isArray(dump.nodes)) {
      return c.json(dump);
    }

    const body = {
      scenePath: dump.scenePath,
      prefabPath: dump.prefabPath,
      roots: buildTree(dump.nodes as FlatNode[]),
      // **ツリーには出てこないもの**（Prefabインスタンスから削除されたGameObject）。
      // Unity側のダンプに相乗りしているので、ツリーと必ず同じ瞬間の状態になる。
      // このフィールドを持たない古いダンプでも落ちないよう空配列に倒す
      removedGameObjects: Array.isArray(dump.removedGameObjects)
        ? dump.removedGameObjects
        : [],
      // 同じく、隠しているコンポーネント（`m_RemovedComponents`）
      removedComponents: Array.isArray(dump.removedComponents)
        ? dump.removedComponents
        : [],
      // 重ねて開いているシーン（Additive。アクティブなシーンのほか）
      extraScenes: Array.isArray(dump.extraScenes)
        ? (dump.extraScenes as { path: string; name: string; dirty: boolean; nodes: FlatNode[] }[]).map((x) => ({
            path: x.path,
            name: x.name,
            dirty: !!x.dirty,
            roots: buildTree(Array.isArray(x.nodes) ? x.nodes : []),
          }))
        : [],
    };
    const etag = `"${crypto.createHash("sha1").update(JSON.stringify(body)).digest("base64url")}"`;
    treeCache = { path: jsonPath, mtimeMs: stat.mtimeMs, size: stat.size, body, etag };
    return sendTree(c, body, etag);
  } catch (e) {
    return c.json(apiError("parse_failed", { file: "hierarchy.json", detail: String(e) }), 500);
  }
});

// ---------------------------------------------------------------------------
// GET  /api/hierarchy/visibility            → { hidden: id[], unpickable: id[] }
// POST /api/hierarchy/visibility { ids, what: "hidden"|"picking", value, children? }
//
// Hierarchy の目（Scene で隠す）と、押せなくする印（Unity の SceneVisibilityManager）。
// シーンのファイルは変えない（Unity が Library に覚える）ので、操作履歴には載せない
// ---------------------------------------------------------------------------
const VIS_LINE = /^\[UnibridgeVisibility\] (\{.*\})$/;

hierarchyRouter.get("/visibility", async (c) => {
  // 止まっていれば起こさない（目の印は表示だけ。起きたら画面が読み直す）
  if (!isUnityRunning()) return c.json({ hidden: [], unpickable: [], unityStopped: true });
  let got: { hidden?: string[]; unpickable?: string[] } | null = null;
  const lines: string[] = [];
  try {
    await runUnityJob({ executeMethod: "UnibridgeTools.GetSceneVisibility", idempotent: true, failInModal: true }, (line) => {
      lines.push(line);
      const m = VIS_LINE.exec(line);
      if (m) got = JSON.parse(m[1]);
    });
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  const g = got as { hidden?: string[]; unpickable?: string[] } | null;
  return c.json({ hidden: g?.hidden ?? [], unpickable: g?.unpickable ?? [] });
});

// ---------------------------------------------------------------------------
// GET /api/hierarchy/handles?ids=a,b → { hasCenter, center, handles: [...] }
//
// Scene の取っ手（Avatar Descriptor の Viewpoint など、値が位置になっているもの）と、選んでいる物の
// Renderer の範囲の中心（ギズモの Pivot/Center の Center）。読むだけ
// ---------------------------------------------------------------------------
const HANDLES_LINE = /^\[UnibridgeHandles\] (\{.*\})$/;

hierarchyRouter.get("/handles", async (c) => {
  const ids = (c.req.query("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) return c.json({ hasCenter: false, center: [0, 0, 0], handles: [] });
  // 止まっていれば起こさない（取っ手は表示だけ）
  if (!isUnityRunning()) return c.json({ hasCenter: false, center: [0, 0, 0], handles: [], unityStopped: true });
  let got: unknown = null;
  const lines: string[] = [];
  try {
    await runUnityJob(
      { executeMethod: "UnibridgeTools.GetSceneHandles", idempotent: true, failInModal: true, extraArgs: ["-ids", ids.join(",")] },
      (line) => {
        lines.push(line);
        const m = HANDLES_LINE.exec(line);
        if (m) got = JSON.parse(m[1]);
      },
    );
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json(got ?? { hasCenter: false, center: [0, 0, 0], handles: [] });
});

hierarchyRouter.post("/visibility", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string" && x !== "") : [];
  const what = body.what;
  if (ids.length === 0 || (what !== "hidden" && what !== "picking") || typeof body.value !== "boolean") {
    return c.json({ error: "ids, what (hidden|picking) and value (boolean) are required" }, 400);
  }
  const lines: string[] = [];
  try {
    await runUnityJob(
      {
        executeMethod: "UnibridgeTools.SetSceneVisibility",
        extraArgs: [
          "-ids", ids.join(","),
          "-what", what,
          "-value", body.value ? "1" : "0",
          "-children", body.children === false ? "0" : "1",
        ],
      },
      (line) => lines.push(line),
    );
  } catch (e) {
    if (e instanceof CodedError) return c.json(e.body(), 409);
    return c.json({ error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) }, 500);
  }
  return c.json({ ok: true });
});


// ---------------------------------------------------------------------------
// GET /api/hierarchy/references?assetPath=..|targetId=..  → { ids }   そのアセット・その物を参照しているシーンの物
// GET /api/hierarchy/dependencies?assetPath=..|targetId=.. → { paths } そのアセット・その物が使っているアセット
// （Unity の Find References In Scene・Select Dependencies。読むだけ）
// ---------------------------------------------------------------------------
async function referenceQuery(method: string, tag: string, c: { req: { query: (k: string) => string | undefined } }) {
  const assetPath = (c.req.query("assetPath") ?? "").trim();
  const targetId = (c.req.query("targetId") ?? "").trim();
  if ((!assetPath && !targetId) || assetPath.includes("..")) return { status: 400 as const, body: { error: "assetPath or targetId is required" } };
  const re = new RegExp(`^\\[${tag}\\] (\\{.*\\})$`);
  let got: unknown = null;
  const lines: string[] = [];
  try {
    await runUnityJob(
      { executeMethod: `UnibridgeTools.${method}`, idempotent: true, failInModal: true, extraArgs: assetPath ? ["-assetPath", assetPath] : ["-targetId", targetId] },
      (line) => {
        lines.push(line);
        const m = re.exec(line);
        if (m) got = JSON.parse(m[1]);
      },
    );
  } catch (e) {
    if (e instanceof CodedError) return { status: 409 as const, body: e.body() };
    return { status: 500 as const, body: { error: e instanceof Error ? e.message : String(e), logs: lines.slice(-10) } };
  }
  return { status: 200 as const, body: got ?? {} };
}

hierarchyRouter.get("/references", async (c) => {
  const r = await referenceQuery("FindSceneReferences", "UnibridgeRefs", c);
  return c.json(r.body, r.status);
});

hierarchyRouter.get("/dependencies", async (c) => {
  const r = await referenceQuery("ListDependencies", "UnibridgeDeps", c);
  return c.json(r.body, r.status);
});
