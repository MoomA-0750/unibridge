"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchPreviewMeta,
  fetchScenes,
  previewImageUrl,
  submitScreenshotJob,
} from "@/lib/api";
import type { SceneEntry } from "@/lib/types";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

export function PreviewPanel() {
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  const [selectedScene, setSelectedScene] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [imageVersion, setImageVersion] = useState<number | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [scenesRes, meta] = await Promise.all([
        fetchScenes(),
        fetchPreviewMeta(),
      ]);
      setScenes(scenesRes.scenes);
      setSelectedScene((prev) => prev || scenesRes.scenes[0]?.assetPath || "");
      if (meta.available) setImageVersion(Date.now());
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  const capture = async () => {
    setRunning(true);
    setError(null);
    setLog([
      "撮影を開始します（常駐中のUnityが応答すれば1秒以内。常駐が落ちている場合は起動に20秒ほどかかります）…",
    ]);

    try {
      const job = await submitScreenshotJob(selectedScene || undefined);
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
            setImageVersion(Date.now());
            resolve();
          } else {
            reject(new Error(data.reason ?? "撮影ジョブが失敗しました"));
          }
        });
        es.addEventListener("error", () => {
          es.close();
          reject(new Error("ジョブの進捗ストリームが切断されました"));
        });
      });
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
          onClick={() => void capture()}
          disabled={running}
        >
          {running ? "撮影中…" : "撮影"}
        </button>
      </div>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}

      {(running || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}

      {imageVersion !== null ? (
        // backendの/api/previewをそのまま表示するだけなのでnext/imageの最適化は不要
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className={styles.previewImage}
          src={previewImageUrl(imageVersion)}
          alt="プレビュー"
        />
      ) : (
        !running && <p className={styles.muted}>まだ撮影されていません。</p>
      )}
    </div>
  );
}
