"use client";

import { useEffect, type RefObject } from "react";
import { isSearchKey } from "@/lib/shortcuts";

/**
 * `/` または Cmd+F で、**そのパネルの検索欄**に飛ばす。
 *
 * 「今どのパネルを見ているか」は、**フォーカスがこのパネルの中にあるか**で
 * 決める。dockviewのDOM構造には触らない（クラス名に依存すると、
 * dockviewを上げた時に黙って効かなくなる）。
 *
 * 飛ばす先は `data-search` の付いた最初の入力欄。Inspectorのように
 * 検索欄が開いた配列の数だけ増える画面もあるので、**位置ではなく印で拾う**。
 *
 * **飛ばす先が無いパネルでは `preventDefault` しない。** Cmd+Fは
 * ブラウザの検索なので、こちらが使わないなら渡す。
 */
export function useSearchShortcut(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSearchKey(e)) return;
      const container = ref.current;
      if (!container) return;
      // フォーカスがこのパネルの外（別のパネル、あるいはbody）なら何もしない
      if (!container.contains(document.activeElement)) return;

      const input = container.querySelector<HTMLInputElement>("input[data-search]");
      if (!input) return;

      e.preventDefault();
      input.focus();
      input.select();
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}
