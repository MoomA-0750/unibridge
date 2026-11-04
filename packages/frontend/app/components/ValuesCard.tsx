"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  previewClips,
  readBindingValues,
  submitValuesEdit,
  type BindingValueState,
  type ValueBinding,
} from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Claude の返答に埋める「値のカード」。返答の ```unibridge-values の塊（JSON）から出す:
//   {"target":"scene"|"clip", "clip":"Assets/….anim", "title":"…", "values":[{"path":"Body","property":"blendShape.x"}]}
//
// - scene: シーンの今の値（ふだんの顔）。動かすとシーンが変わる
// - clip:  アニメーション（.anim）の値（表情）。無い値を動かすと足し、「外す」で消す。無い .anim は作る
//
// ★値は書いた時点のものではなく、開いたときの今の値を読む（返答のあとに変わっていることがある）。
// ★スライダーを離したら書く（動かしている間は書かない。1回が操作履歴の1件になる）。
//   書いたら顔を撮り直して、カードの上に出す（Scene パネルを開いていなくても結果が見える）
// ---------------------------------------------------------------------------

export type ValuesCardSpec = {
  target: "scene" | "clip";
  clip?: string;
  title?: string;
  values: ValueBinding[];
};

/** 返答の塊を読む。形が違えば null（書きかけの間も null） */
export function parseValuesSpec(text: string): ValuesCardSpec | null {
  try {
    const raw = JSON.parse(text) as Partial<ValuesCardSpec> & { kind?: string };
    const target = raw.target ?? raw.kind;
    if (target !== "scene" && target !== "clip") return null;
    if (target === "clip" && !(typeof raw.clip === "string" && /^Assets\/.+\.anim$/.test(raw.clip))) return null;
    const values = (Array.isArray(raw.values) ? raw.values : [])
      .filter((v): v is ValueBinding => !!v && typeof v.property === "string" && v.property !== "")
      .map((v) => ({ path: typeof v.path === "string" ? v.path : "", type: typeof v.type === "string" ? v.type : undefined, property: v.property }))
      .slice(0, 60);
    if (!values.length) return null;
    return { target, clip: raw.clip, title: typeof raw.title === "string" ? raw.title : undefined, values };
  } catch {
    return null;
  }
}

/** 行の名前（blendShape. を外す。Body 以外の物は道筋も添える） */
function rowLabel(b: ValueBinding): { name: string; where: string } {
  const name = b.property.replace(/^blendShape\./, "");
  return { name, where: b.path && b.path !== "Body" ? b.path : "" };
}

export function ValuesCard({ spec }: { spec: ValuesCardSpec }) {
  const t = useT();
  const { bumpHistory } = useHistory();
  const [states, setStates] = useState<BindingValueState[] | null>(null);
  /** 動かしている途中の値（離すまで書かない） */
  const [drafts, setDrafts] = useState<Record<number, number>>({});
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const specKey = JSON.stringify(spec);

  const load = useCallback(async () => {
    const s = JSON.parse(specKey) as ValuesCardSpec;
    try {
      const res = await readBindingValues({ kind: s.target, clipPath: s.clip, bindings: s.values });
      setStates(res.items);
    } catch (e) {
      setError(e);
    }
  }, [specKey]);

  const shoot = useCallback(async () => {
    const s = JSON.parse(specKey) as ValuesCardSpec;
    try {
      // 新しい表情（まだ無い .anim）は撮れないので、当てない顔を撮る
      const res = await previewClips({ clips: [s.target === "clip" && s.clip ? s.clip : "(none)"], width: 256, height: 256 });
      const it = res.items[0];
      if (it?.ok && it.image) setImage(`data:image/jpeg;base64,${it.image}`);
      else if (s.target === "clip") {
        const base = await previewClips({ clips: ["(none)"], width: 256, height: 256 });
        if (base.items[0]?.ok && base.items[0].image) setImage(`data:image/jpeg;base64,${base.items[0].image}`);
      }
    } catch {
      // 撮れなくても値は直せる
    }
  }, [specKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
      void shoot();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load, shoot]);

  /** 1つ書く。続けて動かしたときは順番に書く。値が変わっていなければ書かない（押して離しただけ） */
  const commit = (index: number, value: number, remove = false) => {
    const b = spec.values[index];
    const st = states?.[index];
    if (!remove && st?.exists && st.value === value) {
      setDrafts((d) => {
        const next = { ...d };
        delete next[index];
        return next;
      });
      return;
    }
    queue.current = queue.current.then(async () => {
      setBusy(true);
      setError(null);
      try {
        const { name } = rowLabel(b);
        const job = await submitValuesEdit({
          kind: spec.target,
          clipPath: spec.clip,
          values: [{ ...b, value, ...(remove ? { remove: true } : {}) }],
          label: remove
            ? t("values.label_remove", { name })
            : t("values.label_set", { name, value: Math.round(value * 100) / 100 }),
        });
        await awaitJobDone(job.id, "values.save_failed");
        notifyUnityContentChanged();
        bumpHistory();
        await load();
        setDrafts((d) => {
          const next = { ...d };
          delete next[index];
          return next;
        });
        await shoot();
      } catch (e) {
        setError(e);
        await load();
      } finally {
        setBusy(false);
      }
    });
  };

  const title =
    spec.title ??
    (spec.target === "clip"
      ? t("values.title_clip", { clip: (spec.clip ?? "").split("/").pop()?.replace(/\.anim$/, "") ?? "" })
      : t("values.title_scene"));

  return (
    <section className={styles.valuesCard} aria-busy={busy}>
      <header className={styles.valuesCardHead}>
        <span className={styles.valuesCardTitle}>{title}</span>
        <span className={styles.muted}>{spec.target === "clip" ? t("values.kind_clip") : t("values.kind_scene")}</span>
      </header>
      <div className={styles.valuesCardBody}>
        {image && (
          // eslint-disable-next-line @next/next/no-img-element -- Unity が撮った絵をそのまま出す
          <img src={image} alt={title} className={`${styles.valuesCardImage} ${busy ? styles.valuesCardImageBusy : ""}`} />
        )}
        <ul className={styles.valuesList}>
          {spec.values.map((b, i) => {
            const st = states?.[i];
            const { name, where } = rowLabel(b);
            const value = drafts[i] ?? st?.value ?? 0;
            const missing = !!st && !st.exists;
            const broken = !!st?.error;
            const hasRange = st?.min !== undefined && st?.max !== undefined;
            return (
              <li key={`${b.path}/${b.property}`} className={`${styles.valuesRow} ${missing ? styles.valuesRowMissing : ""}`}>
                <span className={styles.valuesName} title={`${b.path} / ${b.property}`}>
                  {name}
                  {where && <span className={styles.muted}> {where}</span>}
                </span>
                {broken ? (
                  <span className={styles.menuResultBad}>{st?.error}</span>
                ) : st?.kind === "bool" ? (
                  <input
                    type="checkbox"
                    checked={value > 0.5}
                    disabled={!states}
                    onChange={(e) => commit(i, e.target.checked ? 1 : 0)}
                  />
                ) : (
                  <>
                    {hasRange && (
                      <input
                        type="range"
                        className={styles.valuesSlider}
                        min={st!.min}
                        max={st!.max}
                        step={1}
                        value={value}
                        disabled={!states}
                        aria-label={name}
                        onChange={(e) => setDrafts((d) => ({ ...d, [i]: Number(e.target.value) }))}
                        // 離したら書く（指・マウス・キー操作のどれでも）
                        onPointerUp={(e) => commit(i, Number((e.target as HTMLInputElement).value))}
                        onKeyUp={(e) => commit(i, Number((e.target as HTMLInputElement).value))}
                      />
                    )}
                    <input
                      type="number"
                      className={`${styles.field} ${styles.valuesNumber}`}
                      value={missing && drafts[i] === undefined ? "" : Math.round(value * 100) / 100}
                      placeholder={missing ? t("values.unset") : undefined}
                      disabled={!states}
                      onChange={(e) => setDrafts((d) => ({ ...d, [i]: Number(e.target.value) }))}
                      onBlur={(e) => {
                        if (drafts[i] !== undefined && e.target.value !== "") commit(i, Number(e.target.value));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </>
                )}
                {spec.target === "clip" && st?.exists && (
                  <button type="button" className={styles.valuesRemove} title={t("values.remove")} onClick={() => commit(i, 0, true)}>
                    {t("values.remove")}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {error ? <ErrorNotice error={error} /> : null}
    </section>
  );
}
