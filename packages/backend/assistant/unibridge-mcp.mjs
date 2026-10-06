#!/usr/bin/env node
// =============================================================================
// unibridge-mcp.mjs
//
// 画面の「Claude」パネルから起動する Claude Code に渡す MCP サーバー（stdio）。
// 開いている Unity プロジェクトを、unibridge の API 越しに読み書きする道具だけを出す。
//
// ★渡すのは unibridge の仕事の列を通る操作だけ。どれも操作履歴に載るので戻せる。
//   アップロード・git・ファイルの書き換え・パッケージの増減は出さない（外へ出る・戻せない）。
//
// 依存を増やさないため、MCP（JSON-RPC 2.0、1行1メッセージ）を手で話す。
// 起動: node unibridge-mcp.mjs（UNIBRIDGE_URL で backend の場所を変えられる）
// =============================================================================

import readline from "node:readline";

const BASE = process.env.UNIBRIDGE_URL || "http://localhost:3001";
const LABEL_PREFIX = "Claude: ";

// -----------------------------------------------------------------------------
// backend との通信
// -----------------------------------------------------------------------------

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = data && typeof data === "object" ? data.error || data.code || text : text;
    throw new Error(`${method} ${path} -> ${res.status}: ${msg}`);
  }
  return data;
}

/** 仕事を積んで、終わるまで待つ（Unity の起動を含めると数十秒かかることがある） */
async function runJob(data) {
  const { id } = await api("POST", "/api/jobs", data);
  const deadline = Date.now() + 15 * 60_000;
  for (;;) {
    const job = await api("GET", `/api/jobs/${id}`);
    if (job.state === "completed") return job;
    if (job.state === "failed") throw new Error(job.failedReason || "job failed");
    if (Date.now() > deadline) throw new Error("timed out waiting for Unity");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function currentScenePath(scenePath) {
  if (scenePath) return scenePath;
  const h = await api("GET", "/api/hierarchy").catch(() => null);
  if (h?.scenePath) return h.scenePath;
  const scenes = await api("GET", "/api/scenes");
  const first = scenes?.scenes?.[0]?.assetPath;
  if (!first) throw new Error("no scene in this project");
  return first;
}

/** シーンを読み直し、木を返す */
async function loadTree(scenePath) {
  const sp = await currentScenePath(scenePath);
  await runJob({ name: "hierarchy-dump", scenePath: sp });
  const h = await api("GET", "/api/hierarchy");
  return { scenePath: sp, roots: h.roots ?? [] };
}

function walk(nodes, visit, prefix = "", depth = 0) {
  for (const n of nodes) {
    const path = prefix ? `${prefix}/${n.name}` : n.name;
    visit(n, path, depth);
    walk(n.children ?? [], visit, path, depth + 1);
  }
}

/** "Plum/Armature/Hips" のような道筋から GameObject を引く */
async function resolve(path, scenePath) {
  const tree = await loadTree(scenePath);
  const hits = [];
  walk(tree.roots, (n, p) => {
    if (p === path) hits.push(n);
  });
  if (hits.length === 0) throw new Error(`no GameObject at "${path}" (use get_hierarchy to see the paths)`);
  return { node: hits[0], scenePath: tree.scenePath, ambiguous: hits.length > 1 };
}

async function loadInspector(node, scenePath) {
  await runJob({ name: "inspector-dump", targetId: node.id, scenePath });
  const insp = await api("GET", "/api/inspector");
  // 控えは1つのファイル。画面の Inspector が間に読みに来ると別の物になっている
  if (insp?.id && insp.id !== node.id) throw new Error("the inspector was read by someone else meanwhile; try again");
  return insp;
}

// -----------------------------------------------------------------------------
// 道具
// -----------------------------------------------------------------------------

const scenePathProp = {
  scenePath: {
    type: "string",
    description: "Scene asset path (e.g. Assets/Scenes/SampleScene.unity). Omit to use the scene shown in unibridge.",
  },
};
const goPathProp = {
  path: {
    type: "string",
    description: 'GameObject path from the scene root, names joined by "/" (e.g. "Plum/Armature/Hips"), as listed by get_hierarchy.',
  },
};

const tools = [
  {
    // Claude Code の --permission-prompt-tool。許可が要る場面で Claude Code が呼ぶ。
    // 画面に「許可 / 拒否」を出し、押されるまで待つ
    name: "approve",
    description: "Internal: asks the unibridge user for permission. Do not call this yourself.",
    inputSchema: {
      type: "object",
      properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
      required: ["tool_name"],
    },
    run: async ({ tool_name, input }) => {
      const { id } = await api("POST", "/api/assistant/permission", { tool_name, input: input ?? {} });
      for (;;) {
        const r = await api("GET", `/api/assistant/permission/${encodeURIComponent(id)}`);
        if (r.decided) {
          return r.allow
            ? { behavior: "allow", updatedInput: input ?? {} }
            : { behavior: "deny", message: "The user declined this in unibridge." };
        }
        await new Promise((res) => setTimeout(res, 700));
      }
    },
  },
  {
    name: "get_status",
    description: "Whether Unity is running for this project, its mode, and which scenes have unsaved changes.",
    inputSchema: { type: "object", properties: {} },
    run: async () => api("GET", "/api/unity/status"),
  },
  {
    name: "list_scenes",
    description: "Scenes in the project.",
    inputSchema: { type: "object", properties: {} },
    run: async () => (await api("GET", "/api/scenes")).scenes?.map((s) => s.assetPath),
  },
  {
    name: "list_prefabs",
    description: "Prefabs under Assets (avatars, outfits, tool prefabs). Use the asset path with add_prefab.",
    inputSchema: {
      type: "object",
      properties: { filter: { type: "string", description: "Substring to filter by (case-insensitive)." } },
    },
    run: async ({ filter }) => {
      const list = (await api("GET", "/api/prefabs")).prefabs ?? [];
      const q = (filter || "").toLowerCase();
      return list.map((p) => p.assetPath).filter((p) => !q || p.toLowerCase().includes(q));
    },
  },
  {
    name: "get_hierarchy",
    description:
      "Read the scene's GameObject tree from Unity. Returns indented lines: name, (inactive), [components]. " +
      "Bone hierarchies are deep, so the depth is limited by default; use find to search by name.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        maxDepth: { type: "number", description: "Deepest level to list (0 = roots only). Default 2." },
        under: { type: "string", description: "Only list below this GameObject path." },
        find: { type: "string", description: "List only GameObjects whose name contains this (any depth), with full paths." },
      },
    },
    run: async ({ scenePath, maxDepth = 2, under, find }) => {
      const tree = await loadTree(scenePath);
      const lines = [`scene: ${tree.scenePath}`];
      const q = (find || "").toLowerCase();
      walk(tree.roots, (n, p, depth) => {
        const comps = (n.components ?? []).filter((c) => c !== "Transform");
        const desc = `${n.active === false ? " (inactive)" : ""}${comps.length ? ` [${comps.join(", ")}]` : ""}`;
        if (q) {
          if (n.name.toLowerCase().includes(q)) lines.push(`${p}${desc}`);
          return;
        }
        if (under) {
          if (!p.startsWith(under + "/") && p !== under) return;
          const rel = p === under ? 0 : p.slice(under.length + 1).split("/").length;
          if (rel > maxDepth) return;
          lines.push(`${"  ".repeat(rel)}${n.name}${desc}`);
          return;
        }
        if (depth > maxDepth) return;
        lines.push(`${"  ".repeat(depth)}${n.name}${desc}`);
      });
      return lines.join("\n");
    },
  },
  {
    name: "get_inspector",
    description:
      "Read a GameObject's components and serialized properties from Unity. Each property shows its propertyPath, " +
      "type, current value and, when editable, the value format to pass to set_property.",
    inputSchema: { type: "object", properties: { ...goPathProp, ...scenePathProp }, required: ["path"] },
    run: async ({ path, scenePath }) => {
      const { node, scenePath: sp, ambiguous } = await resolve(path, scenePath);
      const insp = await loadInspector(node, sp);
      const out = [];
      if (ambiguous) out.push(`note: several GameObjects share the path "${path}"; showing the first`);
      out.push(`GameObject: ${insp.name}`);
      (insp.components ?? []).forEach((c, i) => {
        out.push(`\n[${i}] ${c.type}${c.removable ? "" : " (cannot be removed)"}`);
        let shownInArray = 0;
        for (const p of c.properties ?? []) {
          if ((p.depth ?? 0) > 0) {
            if (++shownInArray > 30) continue;
          } else {
            shownInArray = 0;
          }
          const indent = "  ".repeat((p.depth ?? 0) + 1);
          const edit = p.editable ? ` | edit: ${p.editValue ?? ""}${p.options?.length ? ` options: ${p.options.join(" / ")}` : ""}` : "";
          const arr = p.isArray ? ` (array, ${p.arraySize} items${p.arraySize > 30 ? ", first 30 shown" : ""})` : "";
          out.push(`${indent}${p.name} = ${p.value}  {path: ${p.path}, type: ${p.type}}${arr}${edit}`);
        }
      });
      return out.join("\n");
    },
  },
  {
    name: "set_property",
    description:
      "Change one serialized property and save the scene (recorded in unibridge's history, so it can be undone). " +
      "Pass value in the same format get_inspector shows after \"edit:\".",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        ...scenePathProp,
        componentIndex: { type: "number", description: "Index in brackets from get_inspector. -1 for the GameObject itself (m_IsActive, m_Name)." },
        propertyPath: { type: "string", description: "The property's path from get_inspector (e.g. m_LocalPosition)." },
        value: { type: "string" },
      },
      required: ["path", "componentIndex", "propertyPath", "value"],
    },
    run: async ({ path, scenePath, componentIndex, propertyPath, value }) => {
      const { node, scenePath: sp } = await resolve(path, scenePath);
      const insp = await loadInspector(node, sp);
      const comp = componentIndex === -1 ? insp.gameObject : insp.components?.[componentIndex];
      if (!comp) throw new Error(`no component at index ${componentIndex}`);
      const prop = comp.properties?.find((p) => p.path === propertyPath);
      if (!prop) throw new Error(`no property "${propertyPath}" on ${comp.type ?? "GameObject"}`);
      if (!prop.editable) throw new Error(`"${propertyPath}" cannot be edited here`);
      await runJob({
        name: "apply-edit",
        targetId: node.id,
        scenePath: sp,
        edits: [
          {
            componentIndex,
            path: propertyPath,
            type: prop.type,
            value,
            expectedTypeId: componentIndex === -1 ? "UnityEngine.GameObject, UnityEngine.CoreModule" : comp.typeId,
          },
        ],
        label: `${LABEL_PREFIX}${insp.name} の ${prop.name}`,
      });
      return `set ${insp.name} ${prop.name} = ${value} (saved)`;
    },
  },
  {
    name: "add_prefab",
    description: "Place a prefab in the scene, at the root or under a GameObject, and save (undoable from history).",
    inputSchema: {
      type: "object",
      properties: {
        prefabPath: { type: "string", description: "Asset path from list_prefabs." },
        parentPath: { type: "string", description: "GameObject path to place it under. Omit for the scene root." },
        ...scenePathProp,
      },
      required: ["prefabPath"],
    },
    run: async ({ prefabPath, parentPath, scenePath }) => {
      let parentId = "";
      let sp = await currentScenePath(scenePath);
      if (parentPath) {
        const r = await resolve(parentPath, sp);
        parentId = r.node.id;
        sp = r.scenePath;
      }
      const name = prefabPath.split("/").pop()?.replace(/\.prefab$/, "") ?? prefabPath;
      await runJob({
        name: "structural-edit",
        op: "add-prefab",
        parentId,
        addPrefabPath: prefabPath,
        scenePath: sp,
        label: `${LABEL_PREFIX}${name} を置く`,
      });
      return `placed ${name}${parentPath ? ` under ${parentPath}` : " at the root"} (saved)`;
    },
  },
  {
    name: "delete_gameobject",
    description: "Delete a GameObject (and its children) and save. Undoable from unibridge's history.",
    inputSchema: { type: "object", properties: { ...goPathProp, ...scenePathProp }, required: ["path"] },
    run: async ({ path, scenePath }) => {
      const { node, scenePath: sp } = await resolve(path, scenePath);
      await runJob({
        name: "structural-edit",
        op: "delete-gameobject",
        targetId: node.id,
        scenePath: sp,
        label: `${LABEL_PREFIX}${node.name} を消す`,
      });
      return `deleted ${path} (saved)`;
    },
  },
  {
    name: "remove_component",
    description: "Remove a component (by its index from get_inspector) and save. Undoable from history.",
    inputSchema: {
      type: "object",
      properties: { ...goPathProp, ...scenePathProp, componentIndex: { type: "number" } },
      required: ["path", "componentIndex"],
    },
    run: async ({ path, scenePath, componentIndex }) => {
      const { node, scenePath: sp } = await resolve(path, scenePath);
      const insp = await loadInspector(node, sp);
      const comp = insp.components?.[componentIndex];
      if (!comp) throw new Error(`no component at index ${componentIndex}`);
      await runJob({
        name: "structural-edit",
        op: "remove-component",
        targetId: node.id,
        componentIndex,
        expectedTypeId: comp.typeId,
        scenePath: sp,
        label: `${LABEL_PREFIX}${insp.name} から ${comp.type} を外す`,
      });
      return `removed ${comp.type} from ${path} (saved)`;
    },
  },
  {
    name: "list_menu_items",
    description:
      "Unity menu items that tools add (e.g. setup commands), and whether each can run for the given GameObject.",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        ...scenePathProp,
        filter: { type: "string", description: "Substring of the menu path to filter by." },
      },
    },
    run: async ({ path, scenePath, filter }) => {
      let targetId;
      let sp = await currentScenePath(scenePath);
      if (path) {
        const r = await resolve(path, sp);
        targetId = r.node.id;
        sp = r.scenePath;
      }
      await runJob({ name: "menu-items", targetId, scenePath: sp });
      const cat = await api("GET", "/api/menus/items");
      const q = (filter || "").toLowerCase();
      return (cat.items ?? [])
        .filter((e) => !q || e.path.toLowerCase().includes(q))
        .map((e) => `${e.path}${e.enabled ? "" : "  (not available for this target)"}`)
        .join("\n");
    },
  },
  {
    name: "run_menu_item",
    description:
      "Run a Unity menu item (from list_menu_items) with a GameObject selected. The result is NOT saved; " +
      "call save_scene afterwards to keep it.",
    inputSchema: {
      type: "object",
      properties: { menuPath: { type: "string" }, ...goPathProp, ...scenePathProp },
      required: ["menuPath"],
    },
    run: async ({ menuPath, path, scenePath }) => {
      let targetId;
      let sp = await currentScenePath(scenePath);
      if (path) {
        const r = await resolve(path, sp);
        targetId = r.node.id;
        sp = r.scenePath;
      }
      await runJob({ name: "menu-items", targetId, scenePath: sp });
      const cat = await api("GET", "/api/menus/items");
      const entry = (cat.items ?? []).find((e) => e.path === menuPath);
      if (!entry) throw new Error(`no menu item "${menuPath}"`);
      if (!entry.enabled) throw new Error(`"${menuPath}" is not available for this target`);
      const job = await runJob({ name: "menu-run", menuPath, expectedMethod: entry.method, targetId, scenePath: sp });
      const result = await api("GET", "/api/menus/run-result");
      if (result.jobId && String(result.jobId) !== String(job.id)) return "ran it (result details unavailable)";
      return {
        ran: true,
        sceneChanged: result.sceneDirty,
        addedToScene: result.addedSceneRoots?.map((r) => r.name),
        createdAssets: result.createdAssets,
        errors: result.errors?.map((e) => e.message),
        note: "Not saved yet. Call save_scene to keep it.",
      };
    },
  },
  {
    name: "save_scene",
    description: "Save the scene's unsaved changes (recorded in unibridge's history).",
    inputSchema: { type: "object", properties: { ...scenePathProp } },
    run: async ({ scenePath }) => {
      const sp = await currentScenePath(scenePath);
      await runJob({ name: "scene-save", scenePath: sp, label: `${LABEL_PREFIX}保存` });
      return `saved ${sp}`;
    },
  },
  {
    name: "list_history",
    description: "Recent operations recorded by unibridge (newest first). Each can be undone by the user from the History panel.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    run: async ({ limit = 10 }) => {
      const h = await api("GET", `/api/history?limit=${limit}`);
      return (h.entries ?? h.items ?? h).slice?.(0, limit) ?? h;
    },
  },
];

// -----------------------------------------------------------------------------
// MCP（JSON-RPC 2.0 over stdio、1行1メッセージ）
// -----------------------------------------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "unibridge", version: "1.0.0" },
      },
    });
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") {
    return send({
      jsonrpc: "2.0",
      id,
      result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) },
    });
  }
  if (method === "tools/call") {
    const tool = tools.find((t) => t.name === params?.name);
    if (!tool) {
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
    }
    try {
      const out = await tool.run(params?.arguments ?? {});
      const text = typeof out === "string" ? out : JSON.stringify(out, null, 2);
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    } catch (e) {
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true },
      });
    }
  }
  // 通知（id なし）には返さない。知らない要求には「無い」と返す
  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
}

// ★道具は1つずつ動かす。Claude は何件も同時に呼んでくるが、Hierarchy・Inspector の控えは
//   1つのファイルなので、並べると別の物の中身を取り違える（実際に1件失敗した）
let chain = Promise.resolve();

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  // 許可を待つ approve は列に入れない（待っている間、ほかの道具を止めない）
  if (msg.method === "tools/call" && msg.params?.name !== "approve") {
    chain = chain.then(() => handle(msg)).catch(() => {});
  } else {
    void handle(msg);
  }
});
