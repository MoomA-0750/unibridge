"use client";

import { useEffect, useRef, useState } from "react";

/**
 * ページを更新しても残る文字列の state（このタブの中だけ。sessionStorage）。
 * 入力途中の文（Claude への質問・コミットメッセージ）を、更新で消さないために使う。
 *
 * ★読むのは描画のあと（サーバーで描いた最初の画面と食い違わないように）。読めない・書けないときは
 *   ただの state として動く
 */
export function useSessionState(key: string, initial = ""): [string, (v: string) => void] {
  const [value, setValue] = useState(initial);
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 保存しておいた値を開いた直後に戻す
      if (saved !== null) setValue(saved);
    } catch {
      // 覚えていなくても動く
    }
    loaded.current = true;
  }, [key]);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {
      // 覚えられなくても、この画面の中では保てる
    }
  }, [key, value]);
  return [value, setValue];
}
