"use client";

import { Component, type ComponentType, type ReactNode } from "react";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

/**
 * パネル1枚の中で起きた描画の失敗を、そのパネルの中に止める。
 *
 * ★境界がどこにも無く、開いたときに読むパネル（`next/dynamic`）の chunk が1つ取れなかっただけで
 *   画面全体が Next.js のエラーになり、エディターが使えなくなっていた（2026-11-02、
 *   `ChunkLoadError` が BrowserPanel・UploadPanel で出ていた）。
 *
 * **chunk の失敗は同じページの中ではやり直せない。** Turbopack は失敗した chunk の Promise を
 * 覚えたままにするので、import し直しても同じ失敗が返る。だから「再試行」ではなく
 * ページを読み込み直すボタンを出す。それ以外の失敗は「再試行」で境界を戻す。
 */
export class PanelErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error == null) return this.props.children;
    return <PanelCrashNotice error={error} onRetry={() => this.setState({ error: null })} />;
  }
}

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && error.name === "ChunkLoadError";
}

export function PanelCrashNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  return (
    <div className={styles.dockPanelBody}>
      {isChunkLoadError(error) ? (
        <div className={styles.error} role="alert">
          <span className={styles.errorDetail}>{t("panel_crash.chunk")}</span>
          <button type="button" className={styles.retry} onClick={() => window.location.reload()}>
            {t("panel_crash.reload")}
          </button>
        </div>
      ) : (
        <ErrorNotice error={error} onRetry={onRetry} />
      )}
    </div>
  );
}

/** パネルの中身を境界で包む。dockview に渡す一覧（`panelComponents`）を丸ごと包むのに使う */
export function withPanelBoundary<P extends object>(Inner: ComponentType<P>): ComponentType<P> {
  function Guarded(props: P) {
    return (
      <PanelErrorBoundary>
        <Inner {...props} />
      </PanelErrorBoundary>
    );
  }
  Guarded.displayName = `Guarded(${Inner.displayName ?? Inner.name})`;
  return Guarded;
}
