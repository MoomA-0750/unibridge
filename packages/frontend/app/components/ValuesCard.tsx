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
// ★写真の大きさは右下の角を引いて変えられる（端末ごとに覚える）。撮る大きさは見せる大きさ×画面の密度に合わせる
// ★書いている間も写真は暗くしない（暗くすると、離したあと元に戻るまでの間が「止まった」ように見えた）
// ★動かしている間も、写真はその場で変える: 動かしている途中の値を書かずに当てて小さく撮る
//   （preview/clips の overrides。シーンも .anim も変えない）。撮っている最中に動かした分は
//   最後の値だけを覚えておき、撮り終えたら続けて撮る（頼みを溜めない）
// ---------------------------------------------------------------------------

export type ValuesCardSpec = {
  /** material = マテリアルの値（色・lilToon の色相/彩度/明度/ガンマ）。clip にマテリアルの道筋が入る */
  target: "scene" | "clip" | "material";
  clip?: string;
  title?: string;
  values: ValueBinding[];
};

/** 返答の塊を読む。形が違えば null（書きかけの間も null） */
export function parseValuesSpec(text: string): ValuesCardSpec | null {
  try {
    const raw = JSON.parse(text) as Partial<ValuesCardSpec> & { kind?: string; material?: string };
    const target = raw.target ?? raw.kind;
    if (target === "material") {
      // マテリアルのカード: 値の path はマテリアル（書かずに当てて撮る・寄る先もそのマテリアルを使う物）
      const mat = typeof raw.material === "string" ? raw.material : raw.clip;
      if (!(typeof mat === "string" && /^Assets\/.+\.mat$/.test(mat))) return null;
      const values = (Array.isArray(raw.values) ? raw.values : [])
        .filter((v): v is ValueBinding => !!v && typeof v.property === "string" && v.property !== "")
        .map((v) => ({ path: mat, type: "Material", property: v.property }))
        .slice(0, 60);
      if (!values.length) return null;
      return { target: "material", clip: mat, title: typeof raw.title === "string" ? raw.title : undefined, values };
    }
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

const MIN_IMAGE = 96;
const MAX_IMAGE = 640;
const IMAGE_SIZE_KEY = "unibridge.valuesCard.imageSize";

function readImageSize(): number {
  try {
    const v = Number(window.localStorage.getItem(IMAGE_SIZE_KEY));
    if (Number.isFinite(v) && v >= MIN_IMAGE && v <= MAX_IMAGE) return v;
  } catch {
    // 覚えておけなくても既定の大きさで出す
  }
  return 160;
}

function writeImageSize(v: number) {
  try {
    window.localStorage.setItem(IMAGE_SIZE_KEY, String(v));
  } catch {
    // 覚えておけなくてもよい
  }
}

/** 見せる大きさ（CSS の px）を、画面の密度に合わせた撮る大きさにする（64 刻み・上限つき） */
function shotPixels(cssSize: number, cap: number): number {
  const dpr = typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
  return Math.max(128, Math.min(cap, Math.ceil((cssSize * dpr) / 64) * 64));
}

/** 行の名前（blendShape. を外す。Body 以外の物は道筋も添える） */
function rowLabel(b: ValueBinding): { name: string; where: string } {
  // マテリアル: lilToon の色の調整と色の成分は、Unity の Inspector と同じ呼び名にする
  if (b.type === "Material") {
    const hsvg: Record<string, string> = { x: "Hue", y: "Saturation", z: "Value", w: "Gamma" };
    const m = /^(.*)HSVG\.([xyzw])$/.exec(b.property);
    if (m) return { name: `${hsvg[m[2]]}${m[1] && m[1] !== "_MainTex" ? ` (${m[1].replace(/^_/, "")})` : ""}`, where: "" };
    const c = /^(.*)\.([rgba])$/.exec(b.property);
    if (c) return { name: `${c[1].replace(/^_/, "")} ${c[2].toUpperCase()}`, where: "" };
    return { name: b.property.replace(/^_/, ""), where: "" };
  }
  const name = b.property.replace(/^blendShape\./, "");
  return { name, where: b.path && b.path !== "Body" ? b.path : "" };
}

/**
 * 写真はカードの値が変える場所に寄る（体のシェイプキー・靴の表示なども写る）。
 * ★以前は顔に固定で、体のつまみを動かしても写真で確かめられなかった（2026-11-13、本人の指摘）
 */
function focusOf(s: ValuesCardSpec): { framing: "focus"; focus: ValueBinding[] } {
  return { framing: "focus", focus: s.values.map(({ path, type, property }) => ({ path, ...(type ? { type } : {}), property })) };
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
  /** 撮る元（表情の .anim が撮れなければ当てない顔）。shoot が決める */
  const baseRef = useRef<string>("(none)");
  /** 動かしている途中の値（その場の撮影が読む。state は描くため、こちらは最新を読むため） */
  const draftsRef = useRef<Record<number, number>>({});
  /** その場の撮影: 撮っている最中か・撮り終えたらもう一度撮るか・古い絵を捨てる番号 */
  const live = useRef({ busy: false, again: false, gen: 0 });
  /** 写真を見せる大きさ（CSS の px）。右下の角を引いて変える */
  const [imageSize, setImageSize] = useState(readImageSize);
  const imageSizeRef = useRef(imageSize);
  useEffect(() => {
    imageSizeRef.current = imageSize;
  }, [imageSize]);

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
      const gen = ++live.current.gen;
      const first = s.target === "clip" && s.clip ? s.clip : "(none)";
      const px = shotPixels(imageSizeRef.current, 768);
      const res = await previewClips({ clips: [first], width: px, height: px, ...focusOf(s) });
      const it = res.items[0];
      if (it?.ok && it.image) {
        baseRef.current = first;
        if (gen === live.current.gen) setImage(`data:image/jpeg;base64,${it.image}`);
      } else if (s.target === "clip") {
        baseRef.current = "(none)";
        const base = await previewClips({ clips: ["(none)"], width: px, height: px, ...focusOf(s) });
        if (gen === live.current.gen && base.items[0]?.ok && base.items[0].image) setImage(`data:image/jpeg;base64,${base.items[0].image}`);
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

  /** 動かしている途中の値で、書かずに撮る（撮っている最中なら、終わってから最新の値でもう一度） */
  const shootLive = () => {
    const l = live.current;
    if (l.busy) {
      l.again = true;
      return;
    }
    l.busy = true;
    l.again = false;
    const gen = ++l.gen;
    const overrides = Object.entries(draftsRef.current).map(([i, value]) => ({ ...spec.values[Number(i)], value }));
    // 動かしている間は速さを優先して小さめに撮る（見せる大きさの 3/4、512 まで）
    const px = shotPixels(imageSizeRef.current * 0.75, 512);
    previewClips({ clips: [baseRef.current], width: px, height: px, quality: 70, overrides, ...focusOf(spec) })
      .then((res) => {
        const it = res.items[0];
        if (gen === live.current.gen && it?.ok && it.image) setImage(`data:image/jpeg;base64,${it.image}`);
      })
      .catch(() => {
        // 撮れなくても値は直せる
      })
      .finally(() => {
        live.current.busy = false;
        if (live.current.again) shootLive();
      });
  };

  /** 動かしている途中の値を置く（描く・その場で撮る） */
  const setDraft = (index: number, value: number) => {
    draftsRef.current = { ...draftsRef.current, [index]: value };
    setDrafts(draftsRef.current);
    shootLive();
  };

  /** 書き終えた・やめた値を、途中の値から外す */
  const clearDraft = (index: number) => {
    const next = { ...draftsRef.current };
    delete next[index];
    draftsRef.current = next;
    setDrafts(next);
  };

  /** 1つ書く。続けて動かしたときは順番に書く。値が変わっていなければ書かない（押して離しただけ） */
  const commit = (index: number, value: number, remove = false) => {
    const b = spec.values[index];
    const st = states?.[index];
    if (!remove && st?.exists && st.value === value) {
      clearDraft(index);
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
        clearDraft(index);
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
          <div className={styles.valuesCardImageWrap} style={{ width: imageSize }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Unity が撮った絵をそのまま出す */}
            <img src={image} alt={title} className={styles.valuesCardImage} draggable={false} />
            <span
              className={styles.valuesCardResize}
              role="separator"
              aria-label={t("values.resize_image")}
              title={t("values.resize_image")}
              onPointerDown={(e) => {
                e.preventDefault();
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                const start = { x: e.clientX, y: e.clientY, size: imageSizeRef.current };
                // カードの幅より大きくしない
                const max = Math.max(MIN_IMAGE, (el.closest("section")?.clientWidth ?? 640) - 26);
                const move = (ev: PointerEvent) => {
                  const d = Math.max(ev.clientX - start.x, ev.clientY - start.y);
                  setImageSize(Math.round(Math.min(max, MAX_IMAGE, Math.max(MIN_IMAGE, start.size + d))));
                };
                const up = () => {
                  el.removeEventListener("pointermove", move);
                  el.removeEventListener("pointerup", up);
                  el.removeEventListener("pointercancel", up);
                  writeImageSize(imageSizeRef.current);
                  // 大きくしたら、その大きさで撮り直す（動かしている途中の値があればそれで）
                  if (Object.keys(draftsRef.current).length) shootLive();
                  else void shoot();
                };
                el.addEventListener("pointermove", move);
                el.addEventListener("pointerup", up);
                el.addEventListener("pointercancel", up);
              }}
            />
          </div>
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
                        // 動かしている間は書かずに写真だけ変える
                        onChange={(e) => setDraft(i, Number(e.target.value))}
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
                      onChange={(e) => setDraft(i, Number(e.target.value))}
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
