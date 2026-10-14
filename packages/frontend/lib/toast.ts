// ---------------------------------------------------------------------------
// 画面の下に数秒だけ出る知らせ。終わったこと（取り込みが終わった等）を、出していた窓を閉じたあとで伝える。
// どこからでも呼べるように、window のイベントで Toaster（layout に1つ）へ渡す
// ---------------------------------------------------------------------------

export type ToastKind = "ok" | "error" | "info";
export type ToastDetail = { text: string; kind: ToastKind };

export const TOAST_EVENT = "unibridge:toast";

export function toast(text: string, kind: ToastKind = "ok") {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail: { text, kind } }));
}
