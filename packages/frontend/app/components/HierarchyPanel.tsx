"use client";

import { useCallback, useEffect, useState } from "react";
import {
  fetchHierarchy,
  fetchScenes,
  submitHierarchyDumpJob,
} from "@/lib/api";
import type { GameObjectNode, SceneEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

function TreeNode({ node, depth }: { node: GameObjectNode; depth: number }) {
  // 深い階層（ボーン構造等）はデフォルトで畳んでおく。上位2階層だけ開いておけば
  // アバターのルートや主要なGameObjectはひと目で見える
  const [expanded, setExpanded] = useState(depth < 2);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div
        className={styles.hierarchyRow}
        style={{ paddingLeft: depth * 16 }}
      >
        {hasChildren ? (
          <button
            type="button"
            className={styles.hierarchyToggle}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "▾" : "▸"}
          </button>
        ) : (
          <span className={styles.hierarchyToggle} />
        )}
        <span
          className={node.active ? styles.hierarchyName : styles.hierarchyNameInactive}
          title={node.components.join(", ")}
        >
          {node.name}
        </span>
        <span className={styles.hierarchyComponentCount}>
          {node.components.length}
        </span>
      </div>
      {hasChildren && expanded && (
        <ul className={styles.hierarchyChildren}>
          {node.children.map((child) => (
            <TreeNode key={child.id} node={child} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function HierarchyPanel() {
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  const [selectedScene, setSelectedScene] = useState("");
  const [roots, setRoots] = useState<GameObjectNode[] | null>(null);
  const [dumpedScenePath, setDumpedScenePath] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  const loadScenes = useCallback(async () => {
    try {
      const res = await fetchScenes();
      setScenes(res.scenes);
      setSelectedScene((prev) => prev || res.scenes[0]?.assetPath || "");
    } catch (e) {
      setError(e);
    }
  }, []);

  const loadHierarchy = useCallback(async () => {
    try {
      const res = await fetchHierarchy();
      setRoots(res.roots);
      setDumpedScenePath(res.scenePath);
    } catch {
      // まだダンプされていない場合は404。エラー扱いにはしない（初回は当然未生成）
      setRoots(null);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadScenes();
    void loadHierarchy();
  }, [loadScenes, loadHierarchy]);

  const refresh = async () => {
    setRunning(true);
    setError(null);
    setLog([
      "Hierarchyを取得します（初回はUnity起動込みで約5分、2回目以降は約25秒かかります）…",
    ]);

    try {
      const job = await submitHierarchyDumpJob(selectedScene || undefined);
      const es = new EventSource(`/api/jobs/${job.id}/logs/stream`);

      await new Promise<void>((resolve, reject) => {
        es.addEventListener("log", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as { line: string };
          setLog((prev) => [...prev, data.line]);
        });
        es.addEventListener("done", (ev) => {
          const data = JSON.parse((ev as MessageEvent).data) as {
            state: "completed" | "failed";
            reason?: string;
          };
          es.close();
          if (data.state === "completed") {
            resolve();
          } else {
            reject(new Error(data.reason ?? "Hierarchy取得ジョブが失敗しました"));
          }
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new Error("ジョブの進捗ストリームが切断されました"));
        });
      });
      await loadHierarchy();
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={selectedScene}
          onChange={(e) => setSelectedScene(e.target.value)}
          disabled={running || scenes.length === 0}
        >
          {scenes.length === 0 && <option value="">シーンが見つかりません</option>}
          {scenes.map((s) => (
            <option key={s.assetPath} value={s.assetPath}>
              {s.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={styles.uploadButton}
          onClick={() => void refresh()}
          disabled={running}
        >
          {running ? "取得中…" : "更新"}
        </button>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void refresh()} /> : null}

      {(running || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}

      {dumpedScenePath && (
        <p className={styles.muted}>シーン: {dumpedScenePath}</p>
      )}

      {roots === null && !running && !error && (
        <p className={styles.muted}>
          まだHierarchyが取得されていません。「更新」を押してください。
        </p>
      )}

      {roots !== null && roots.length > 0 && (
        <ul className={styles.hierarchyRoot}>
          {roots.map((node) => (
            <TreeNode key={node.id} node={node} depth={0} />
          ))}
        </ul>
      )}
    </div>
  );
}
