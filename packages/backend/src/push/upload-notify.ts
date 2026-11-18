// アップロードの出来事をブラウザへ知らせる（push/web-push.ts）。upload-requests.ts・upload-flows.ts から呼ぶ
import { clip, notify } from "./web-push.js";

const projectUrl = (projectId: string) => `/project/${encodeURIComponent(projectId)}`;

/** 本人の同意（確認のカード・ダイアログ）を待っている */
export function notifyUploadConfirm(projectId: string, target: string, id: string): void {
  notify("upload_confirm", (lang) => ({
    title: lang === "en" ? "Upload is waiting for your confirmation" : "アップロードの確認を待っています",
    body: clip(`${projectId}${target ? ` / ${target}` : ""}`),
    url: projectUrl(projectId),
    tag: `upload-confirm-${id}`,
  }));
}

/** アップロードが終わった・失敗した */
export function notifyUploadResult(projectId: string, target: string, ok: boolean, message: string | undefined, tag: string): void {
  notify("upload_result", (lang) => ({
    title: ok
      ? lang === "en" ? "Upload finished" : "アップロードが終わりました"
      : lang === "en" ? "Upload failed" : "アップロードに失敗しました",
    body: clip(`${projectId}${target ? ` / ${target}` : ""}${!ok && message ? ` — ${message}` : ""}`),
    url: projectUrl(projectId),
    tag,
  }));
}
