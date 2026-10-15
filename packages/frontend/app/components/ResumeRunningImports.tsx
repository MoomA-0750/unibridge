"use client";

import { useEffect, useRef } from "react";
import { fetchRunningJobs } from "@/lib/api";
import { notifyAssetsChanged } from "@/lib/assets-changed";
import { awaitJobDone } from "@/lib/jobs";
import { toast } from "@/lib/toast";
import { useT } from "../context/LocaleContext";

// ---------------------------------------------------------------------------
// ページを開いたとき、走っている unitypackage の取り込みがあれば、終わるまで追って知らせる。
//
// ★取り込みは選ぶダイアログの中で追っていたので、ページを更新するとダイアログごと消え、
//   終わっても Project が読み直されず、知らせも出なかった。画面は何も出さずに追い、
//   始まったこと・終わったことだけを画面の下で知らせる（上部の「Unity: 取り込み中」で今の状態も分かる）
// ---------------------------------------------------------------------------

export function ResumeRunningImports() {
  const t = useT();
  // 言語を切り替えても追い直さない（知らせが二重に出る）
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  });
  useEffect(() => {
    const t = tRef.current;
    let alive = true;
    void (async () => {
      let jobs;
      try {
        jobs = (await fetchRunningJobs()).filter((j) => j.name === "package-import");
      } catch {
        return;
      }
      if (!alive || jobs.length === 0) return;
      const names = jobs.map((j) => String(j.data.packageName ?? "")).filter(Boolean);
      toast(t("import.resumed", { name: names.join(t("import.name_join")) }), "info");
      for (const j of jobs) {
        const name = String(j.data.packageName ?? "");
        try {
          await awaitJobDone(j.id, "files.import_failed");
          if (alive) toast(t("import.done", { name }));
        } catch {
          if (alive) toast(t("files.import_failed", { name }), "error");
        }
        if (alive) notifyAssetsChanged();
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  return null;
}
