"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchPreviewMeta, fetchScenes, previewImageUrl } from "@/lib/api";
import type { SceneEntry } from "@/lib/types";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

export function PreviewPanel() {
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  const [selectedScene, setSelectedScene] = useState("");
  const [error, setError] = useState<unknown>(null);
  // 既に撮影済みの画像があるかどうか（マウント時のmetaで判定）。
  // 値はキャッシュバスターの基準時刻も兼ねる
  const [imageBase, setImageBase] = useState<number | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  // 撮影の実行・ログ・トグルはprovider側にある（プレビュータブを閉じている間も
  // 自動再撮影を動かすため）。ここは投入と表示だけを受け持つ
  const {
    enabled,
    setEnabled,
    capture,
    capturing,
    captureVersion,
    log,
    error: captureError,
  } = useAutoPreview();

  const load = useCallback(async () => {
    setError(null);
    try {
      const [scenesRes, meta] = await Promise.all([
        fetchScenes(),
        fetchPreviewMeta(),
      ]);
      setScenes(scenesRes.scenes);
      setSelectedScene((prev) => prev || scenesRes.scenes[0]?.assetPath || "");
      if (meta.available) setImageBase(Date.now());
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

  // タブを閉じている間に自動再撮影が走っていても、開き直した時点のcaptureVersionが
  // 0より大きければ画像はある。キャッシュバスターにも混ぜて毎回取り直す
  const hasImage = imageBase !== null || captureVersion > 0;
  const cacheBust = `${imageBase ?? 0}.${captureVersion}`;

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={selectedScene}
          onChange={(e) => setSelectedScene(e.target.value)}
          disabled={capturing || scenes.length === 0}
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
          onClick={() => capture(selectedScene || undefined)}
          disabled={capturing}
        >
          {capturing ? "撮影中…" : "撮影"}
        </button>
      </div>

      <label className={styles.toggleLabel}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        編集したら自動で撮り直す
      </label>

      {error ? <ErrorNotice error={error} onRetry={() => void load()} /> : null}
      {captureError ? <ErrorNotice error={captureError} /> : null}

      {(capturing || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}

      {hasImage ? (
        // backendの/api/previewをそのまま表示するだけなのでnext/imageの最適化は不要
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className={styles.previewImage}
          src={previewImageUrl(cacheBust)}
          alt="プレビュー"
        />
      ) : (
        !capturing && <p className={styles.muted}>まだ撮影されていません。</p>
      )}
    </div>
  );
}
