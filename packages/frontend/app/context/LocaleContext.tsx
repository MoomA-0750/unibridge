"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { localizeReason, translate, translateCode } from "@/lib/i18n";
import type { MessageKey, MessageParams } from "@/lib/i18n";
import {
  resolveLocale,
  writeLocaleChoice,
  type Locale,
  type LocaleChoice,
} from "@/lib/i18n/locale";

// ---------------------------------------------------------------------------
// 表示言語を配るprovider。
//
// **最初の値はサーバーから渡してもらう**（`layout.tsx` がcookieと
// `Accept-Language` から決める）。ここで `navigator.language` を読んで
// 決め直すと、サーバーが描いたHTMLと食い違ってhydrationが壊れる。
// 端末の設定を見るのは、ユーザーが「端末に合わせる」を選び直した時だけでよい。
//
// providerは `layout.tsx` に置く。管理画面と編集画面で別々に置くと、
// 画面をまたいだ時に言語が飛ぶ（`HistoryProvider` が両方に要るのとは逆の理由）。
// ---------------------------------------------------------------------------

type LocaleContextValue = {
  /** 実際に当たっている言語 */
  locale: Locale;
  /** 設定パネルでの選択（"system" を含む） */
  choice: LocaleChoice;
  /** 選択を変える（cookieに保存し、その場で切り替わる） */
  setChoice: (choice: LocaleChoice) => void;
  /** 辞書を引く */
  t: (key: MessageKey, params?: MessageParams) => string;
  /** backendのエラーコードを引く（辞書に無ければ null） */
  tCode: (code: string, params?: MessageParams) => string | null;
  /** 文字列で来た失敗の理由（`ub:<code>{…} 英語` の形）を訳す。形でなければそのまま */
  tReason: (text: string) => string;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    throw new Error("useLocale must be used within LocaleProvider");
  }
  return ctx;
}

/** 文言を引くだけの用途。`const t = useT();` と書ける */
export function useT(): (key: MessageKey, params?: MessageParams) => string {
  return useLocale().t;
}

export function LocaleProvider({
  initialLocale,
  initialChoice,
  children,
}: {
  initialLocale: Locale;
  initialChoice: LocaleChoice;
  children: React.ReactNode;
}) {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [choice, setChoiceState] = useState<LocaleChoice>(initialChoice);

  const setChoice = useCallback((next: LocaleChoice) => {
    writeLocaleChoice(next);
    const resolved = resolveLocale(next);
    setChoiceState(next);
    setLocale(resolved);
    // `<html lang>` も合わせる。読み上げと、ブラウザの翻訳の提案がこれを見る
    document.documentElement.lang = resolved;
  }, []);

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      choice,
      setChoice,
      t: (key, params) => translate(locale, key, params),
      tCode: (code, params) => translateCode(locale, code, params),
      tReason: (text) => localizeReason(locale, text),
    }),
    [locale, choice, setChoice],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}
