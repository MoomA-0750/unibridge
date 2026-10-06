import { fetchEditorWindows, openEditorWindow, setEditorWindowTarget } from "./api";
import { notifyUnityWindowChanged } from "./events";

/**
 * 選んだ物を Unity の Inspector で開く。開いている Inspector の窓があれば使い回し
 * （頼まれるたびに窓を増やさない）、対象を合わせる。開いた窓の id と題を返す
 */
export async function openUnityInspectorFor(targetId: string): Promise<{ id: number; title: string }> {
  const list = await fetchEditorWindows();
  let w = list.items.find((i) => i.type === "UnityEditor.InspectorWindow" && i.capturable);
  if (!w) {
    w = await openEditorWindow({ type: "UnityEditor.InspectorWindow", width: 460, height: 780 });
  }
  await setEditorWindowTarget(w.id, targetId);
  // すでにタブがあれば、そのタブが撮り直す
  notifyUnityWindowChanged(w.id);
  return { id: w.id, title: w.title || "Inspector" };
}

/** 窓の名前（タブの題）。題が無い窓は型の名前 */
export function unityWindowTitle(w: { title?: string; type: string }): string {
  return w.title || w.type.split(".").pop() || w.type;
}
