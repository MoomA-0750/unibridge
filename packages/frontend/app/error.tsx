"use client";

import { PanelCrashNotice } from "./components/PanelErrorBoundary";

/**
 * パネルの外（dockview の外枠など）で落ちたときの受け皿。パネルの中は `PanelErrorBoundary` が止める。
 * ★無いと、画面全体が Next.js のエラーになって何も押せなくなる
 */
export default function Error({ error, unstable_retry }: { error: Error; unstable_retry: () => void }) {
  return <PanelCrashNotice error={error} onRetry={unstable_retry} />;
}
