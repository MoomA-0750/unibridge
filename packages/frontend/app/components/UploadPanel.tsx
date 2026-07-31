"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchScenes } from "@/lib/api";
import type { SceneEntry } from "@/lib/types";
import { useUpload } from "../context/UploadContext";
import { ErrorNotice } from "./ErrorNotice";
import { UploadErrorNotice } from "./UploadErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// VRChatアバターのアップロード（Phase 3 タスク3の器）
//
// **このパネルは同意導線を動かすための最小構成**。対象GameObjectの選択、
// 説明・公開範囲・タグの入力、サムネイルの差し替えはタスク5でここに足す。
//
// 状態と実行はUploadProviderにある（executeは3分近くかかり、dockviewの
// タブを切り替えるとこのパネルはアンマウントされるため）。
// ---------------------------------------------------------------------------

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}秒`;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function UploadPanel() {
  const [scenes, setScenes] = useState<SceneEntry[]>([]);
  const [selectedScene, setSelectedScene] = useState("");
  const [name, setName] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  const { stage, prepare, log, progress, executed, failure, error, reset } =
    useUpload();

  const busy = stage === "preparing" || stage === "executing";
  // 確認ダイアログが出ている間も入力を止める。開いてから内容を変えられると
  // 「確認した内容」と「送られる内容」がずれるため（送る内容はprepare時に確定済み）
  const locked = busy || stage === "confirming";

  const loadScenes = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetchScenes();
      setScenes(res.scenes);
      setSelectedScene((prev) => prev || res.scenes[0]?.assetPath || "");
    } catch (e) {
      setLoadError(e);
    }
  }, []);

  useEffect(() => {
    // マウント時のデータ取得。eslint-config-nextの`set-state-in-effect`は
    // 標準的なfetch-on-mountパターンも一律で検知するため無効化する
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadScenes();
  }, [loadScenes]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [log]);

  const startPrepare = () => {
    prepare({
      scenePath: selectedScene || undefined,
      info: { name: name.trim() || undefined },
    });
  };

  return (
    <div className={styles.fileBrowser}>
      <div className={styles.fileBrowserToolbar}>
        <select
          value={selectedScene}
          onChange={(e) => setSelectedScene(e.target.value)}
          disabled={locked || scenes.length === 0}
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
          onClick={startPrepare}
          disabled={locked}
        >
          {stage === "preparing" ? "下調べ中…" : "アップロードの確認"}
        </button>
      </div>

      <label className={styles.uploadField}>
        アバター名
        <input
          type="text"
          value={name}
          disabled={locked}
          placeholder="新規作成には必須（上書きなら空欄で現在の名前のまま）"
          onChange={(e) => setName(e.target.value)}
        />
      </label>

      <p className={styles.muted}>
        「アップロードの確認」を押すと、対象のアバターとログイン状態を調べて
        確認画面を出します（読み取りだけで、VRChat側には何も作られません。30秒ほど）。
        実際のアップロードは確認画面で同意してから始まります。
      </p>

      {loadError ? (
        <ErrorNotice error={loadError} onRetry={() => void loadScenes()} />
      ) : null}
      {error ? <ErrorNotice error={error} /> : null}
      {failure ? (
        <UploadErrorNotice failure={failure} onReprepare={startPrepare} />
      ) : null}

      {stage === "executing" && (
        <div className={styles.uploadProgress}>
          <div
            className={
              progress?.percent == null
                ? `${styles.uploadProgressBar} ${styles.uploadProgressIndeterminate}`
                : styles.uploadProgressBar
            }
            style={{ width: progress?.percent == null ? "100%" : `${progress.percent}%` }}
          />
          <span>
            {progress == null
              ? "Unityを起動しています…（GUIモードのため1分ほどかかります）"
              : progress.kind === "build"
                ? `ビルド中: ${progress.status}`
                : `アップロード中 ${progress.percent}%: ${progress.status}`}
          </span>
        </div>
      )}

      {(busy || log.length > 0) && (
        <div className={styles.vpmLog}>
          {log.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}

      {stage === "succeeded" && executed && (
        <div className={styles.uploadResult}>
          <p className={styles.uploadResultTitle}>アップロードしました</p>
          <dl className={styles.modalFacts}>
            <dt>アバター</dt>
            <dd>
              {executed.targetName}（ver {executed.version}）
            </dd>
            <dt>URL</dt>
            <dd>
              <a href={executed.avatarUrl} target="_blank" rel="noreferrer noopener">
                {executed.avatarUrl}
              </a>
            </dd>
            <dt>サイズ</dt>
            <dd>{megabytes(executed.bundleBytes)}</dd>
            <dt>所要</dt>
            <dd>
              合計 {seconds(executed.totalMs)}（ビルド {seconds(executed.buildMs)} /
              送信 {seconds(executed.uploadMs)}）
            </dd>
          </dl>
          {executed.blueprintIdSaved && (
            <p className={styles.muted}>
              新しいBlueprint IDをシーンに保存しました（{executed.blueprintId}）。
              次回からは同じアバターへの上書きになります。
              保存によりシーンのYAMLが大きく書き換わるため、Gitパネルの差分は膨らみます。
            </p>
          )}
          <button type="button" className={styles.retry} onClick={reset}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}
