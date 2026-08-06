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
// ---------------------------------------------------------------------------

type HistoryContextValue = {
  /** 操作が成功するたびに増える。履歴パネルはこれを見て取り直す */
  version: number;
  /** 「履歴が増えたはず」を知らせる */
  bumpHistory: () => void;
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
  const bumpHistory = useCallback(() => setVersion((v) => v + 1), []);

  return (
    <HistoryContext.Provider value={{ version, bumpHistory }}>
      {children}
    </HistoryContext.Provider>
  );
}
