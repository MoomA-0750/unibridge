"use client";

import { useEffect } from "react";

/**
 * 立っている間、ページを閉じる・更新しようとするとブラウザの「このページを離れますか」を出す。
 * 更新すると取り戻せない作業（ファイルの送信は、選んだファイルが消えて続きを送れない）に使う
 */
export function useLeaveWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
