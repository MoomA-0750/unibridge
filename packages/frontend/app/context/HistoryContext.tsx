"use client";

import { createContext, useCallback, useContext, useState } from "react";

// ---------------------------------------------------------------------------
// 操作履歴の「取り直しの合図」だけを持つprovider。
//
// 履歴の中身はパネルが `GET /api/history` で取る。ここが持つのは版数だけ。
// **ポーリングはしない**（非表示タブでの通信を増やさない方針）。
// 代わりに、編集・追加・削除が成功した側から `bumpHistory()` を呼ぶ。
//
// パネルの中に置けないのは AutoPreviewContext と同じ理由で、
// 履歴パネルのタブを開いていないとマウントされないため。
//
// T2で `lastRevert` を足した。**巻き戻したあとの取り直し（Hierarchyの再ダンプと
// プレビューの撮り直し）は履歴パネルの外で起きる**ので、ここを経由して伝える。
// ---------------------------------------------------------------------------

/** 巻き戻しが成功したという合図 */
export type RevertSignal = {
  /** 巻き戻したファイル（プロジェクト相対） */
  assetPath: string;
  /** 同じファイルを続けて巻き戻しても別の合図になるようにするための連番 */
  seq: number;
};

type HistoryContextValue = {
  /** 操作が成功するたびに増える。履歴パネルはこれを見て取り直す */
  version: number;
  /** 「履歴が増えたはず」を知らせる */
  bumpHistory: () => void;
  /**
   * 直近の巻き戻し（まだ無ければ null）。
   * **Unityで編集する画面だけがこれを見て取り直す**（管理画面には
   * Hierarchyもプレビューも無く、そもそもUnityを起動しない画面のため）
   */
  lastRevert: RevertSignal | null;
  /** 巻き戻しが成功したことを知らせる */
  notifyReverted: (assetPath: string) => void;
};

const HistoryContext = createContext<HistoryContextValue | null>(null);

export function useHistory(): HistoryContextValue {
  const ctx = useContext(HistoryContext);
  if (!ctx) {
    throw new Error("useHistory must be used within HistoryProvider");
  }
  return ctx;
}

export function HistoryProvider({ children }: { children: React.ReactNode }) {
  const [version, setVersion] = useState(0);
  const [lastRevert, setLastRevert] = useState<RevertSignal | null>(null);

  const bumpHistory = useCallback(() => setVersion((v) => v + 1), []);

  const notifyReverted = useCallback((assetPath: string) => {
    setLastRevert((prev) => ({ assetPath, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  return (
    <HistoryContext.Provider
      value={{ version, bumpHistory, lastRevert, notifyReverted }}
    >
      {children}
    </HistoryContext.Provider>
  );
}
