import { Hono } from "hono";
import { apiError } from "../api-errors";
import fs from "fs";
import path from "path";
import { config } from "../config.js";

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
let treeCache: { mtimeMs: number; size: number; body: unknown } | null = null;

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
    if (treeCache && treeCache.mtimeMs === stat.mtimeMs && treeCache.size === stat.size) {
      return c.json(treeCache.body);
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
    };
    treeCache = { mtimeMs: stat.mtimeMs, size: stat.size, body };
    return c.json(body);
  } catch (e) {
    return c.json(apiError("parse_failed", { file: "hierarchy.json", detail: String(e) }), 500);
  }
});
