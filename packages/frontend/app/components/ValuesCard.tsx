"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  previewClips,
  readBindingValues,
  submitValuesEdit,
  type BindingValueState,
  type ValueBinding,
} from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import { useUnityStatusFeed } from "@/lib/unity-status-feed";
import { useSeen } from "@/lib/useSeen";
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
  /** suggested は Claude が提示した値（「提示した値に戻す」の行き先。無い行もある） */
  values: (ValueBinding & { suggested?: number })[];
};

/** 提示した値（カードの JSON の value）を読む */
function suggestedOf(v: { value?: unknown }): { suggested?: number } {
  const n = typeof v.value === "number" ? v.value : typeof v.value === "string" && v.value.trim() !== "" ? Number(v.value) : NaN;
  return Number.isFinite(n) ? { suggested: n } : {};
}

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
        .filter((v): v is ValueBinding & { value?: unknown } => !!v && typeof v.property === "string" && v.property !== "")
        .map((v) => ({ path: mat, type: "Material", property: v.property, ...suggestedOf(v) }))
        .slice(0, 60);
      if (!values.length) return null;
      return { target: "material", clip: mat, title: typeof raw.title === "string" ? raw.title : undefined, values };
    }
    if (target !== "scene" && target !== "clip") return null;
    if (target === "clip" && !(typeof raw.clip === "string" && /^Assets\/.+\.anim$/.test(raw.clip))) return null;
    const values = (Array.isArray(raw.values) ? raw.values : [])
      .filter((v): v is ValueBinding & { value?: unknown } => !!v && typeof v.property === "string" && v.property !== "")
      .map((v) => ({ path: typeof v.path === "string" ? v.path : "", type: typeof v.type === "string" ? v.type : undefined, property: v.property, ...suggestedOf(v) }))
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

/**
 * 写真の向き。yaw は回り込み（度）、pitch は見下ろす角度（度、省けば既定）、zoom は寄り。
 * fromFront: yaw をアバターの正面から数える。省けば寄る向きから（背中側の物は後ろから写すので、後ろが 0）
 * ★「正面」のボタンで、背中のメッシュのカードは後ろが写った（寄る向きから数えていた。2026-11-18）
 */
type CardView = { yaw: number; pitch?: number; zoom: number; fromFront?: boolean };
const FRONT_VIEW: CardView = { yaw: 0, zoom: 1 };
/** 決まった向き（アバターの正面から数える） */
const PRESET_VIEWS: { key: "front" | "right" | "back" | "left" | "top"; view: CardView }[] = [
  { key: "front", view: { yaw: 0, zoom: 1, fromFront: true } },
  { key: "right", view: { yaw: -90, zoom: 1, fromFront: true } },
  { key: "back", view: { yaw: 180, zoom: 1, fromFront: true } },
  { key: "left", view: { yaw: 90, zoom: 1, fromFront: true } },
  { key: "top", view: { yaw: 0, pitch: 80, zoom: 1, fromFront: true } },
];
const DEFAULT_PITCH = 5;

function viewArgs(v: CardView): { yaw?: number; pitch?: number; zoom?: number; yawFrom?: "front" } {
  return {
    ...(v.fromFront ? { yawFrom: "front" as const } : {}),
    ...(v.yaw ? { yaw: Math.round(v.yaw) } : {}),
    ...(v.pitch !== undefined ? { pitch: Math.round(v.pitch) } : {}),
    ...(v.zoom !== 1 ? { zoom: Math.round(v.zoom * 100) / 100 } : {}),
  };
}

function sameView(a: CardView, b: CardView): boolean {
  const norm = (y: number) => ((Math.round(y) % 360) + 360) % 360;
  return !!a.fromFront === !!b.fromFront && norm(a.yaw) === norm(b.yaw) && (a.pitch ?? DEFAULT_PITCH) === (b.pitch ?? DEFAULT_PITCH);
}

/** 見せる大きさ（CSS の px）を、画面の密度に合わせた撮る大きさにする（64 刻み・上限つき） */
function shotPixels(cssSize: number, cap: number): number {
  // ★画素密度 3 の画面（スマホ）でも細かく撮る（2026-11-18。前は 2 まで）
  const dpr = typeof window === "undefined" ? 1 : Math.min(3, window.devicePixelRatio || 1);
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
function focusOf(s: { values: ValueBinding[] }): { framing: "focus"; focus: ValueBinding[] } {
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
  /** カードに足したシェイプキー（「シェイプキーを足す」。この画面の間だけ） */
  const [extra, setExtra] = useState<ValueBinding[]>([]);
  const values = useMemo<ValuesCardSpec["values"]>(() => [...spec.values, ...extra], [spec.values, extra]);
  const card = useMemo<ValuesCardSpec>(() => ({ ...spec, values }), [spec, values]);
  const specKey = JSON.stringify(card);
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
  /** 写真の向き（写真を引いて回す・下のボタンで決まった向き）。書く値には関係ない */
  const [view, setView] = useState<CardView>(FRONT_VIEW);
  const viewRef = useRef<CardView>(FRONT_VIEW);
  const changeView = (v: CardView, live = false) => {
    viewRef.current = v;
    setView(v);
    if (live) shootLive();
    else if (Object.keys(draftsRef.current).length) shootLive();
    else void shoot();
  };

  const load = useCallback(async () => {
    const s = JSON.parse(specKey) as ValuesCardSpec;
    try {
      const res = await readBindingValues({
        kind: s.target,
        clipPath: s.clip,
        bindings: s.values.map(({ path, type, property }) => ({ path, ...(type ? { type } : {}), property })),
      });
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
      const px = shotPixels(imageSizeRef.current, 1280);
      const res = await previewClips({ clips: [first], width: px, height: px, ...focusOf(s), ...viewArgs(viewRef.current) });
      const it = res.items[0];
      if (it?.ok && it.image) {
        baseRef.current = first;
        if (gen === live.current.gen) setImage(`data:image/jpeg;base64,${it.image}`);
      } else if (s.target === "clip") {
        baseRef.current = "(none)";
        const base = await previewClips({ clips: ["(none)"], width: px, height: px, ...focusOf(s), ...viewArgs(viewRef.current) });
        if (gen === live.current.gen && base.items[0]?.ok && base.items[0].image) setImage(`data:image/jpeg;base64,${base.items[0].image}`);
      }
    } catch {
      // 撮れなくても値は直せる
    }
  }, [specKey]);

  // 値と写真は、カードが画面に入ってから取る（隠れた Claude タブで Unity の仕事を走らせない）
  const rootRef = useRef<HTMLElement>(null);
  const seen = useSeen(rootRef);
  useEffect(() => {
    if (!seen) return;
    const timer = window.setTimeout(() => {
      void load();
      void shoot();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load, shoot, seen]);

  // ★Unity が止まっていると、写真とスライダーが要素ごと消え、起きても読み直さなかった（2026-11-20、本人の iPhone）。
  //   止まっている間は薄い仮の写真・スライダーを置き、Unity が起きたら値と写真を取り直す
  const [unityUp, setUnityUp] = useState(true);
  const unityUpRef = useRef<boolean | null>(null);
  const missingRef = useRef({ states: true, image: true });
  const seenRef = useRef(false);
  useEffect(() => {
    seenRef.current = seen;
  }, [seen]);
  useEffect(() => {
    missingRef.current = { states: !states, image: !image };
  }, [states, image]);
  useUnityStatusFeed((s) => {
    const up = s?.state === "running";
    const was = unityUpRef.current;
    unityUpRef.current = up;
    setUnityUp(up);
    if (up && was === false && seenRef.current) {
      if (missingRef.current.states) void load();
      if (missingRef.current.image) void shoot();
    }
  });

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
    const overrides = Object.entries(draftsRef.current).map(([i, value]) => {
      const { path, type, property } = values[Number(i)];
      return { path, ...(type ? { type } : {}), property, value };
    });
    // 動かしている間は速さを優先して小さめに撮る（見せる大きさの 3/4、512 まで）
    const px = shotPixels(imageSizeRef.current * 0.75, 768);
    previewClips({ clips: [baseRef.current], width: px, height: px, quality: 70, overrides, ...focusOf(card), ...viewArgs(viewRef.current) })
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
    const { path, type, property } = values[index];
    const b: ValueBinding = { path, ...(type ? { type } : {}), property };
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

  /**
   * 提示した値に戻す（動かしたあと、Claude が出した値へまとめて戻す。1回の操作で、操作履歴の1件）。
   * ★戻す手段が無く、動かしたら元の値を覚えておくしかなかった（2026-11-19、本人の頼み）
   */
  const resetTargets = values
    .map((v, i) => ({ v, i, st: states?.[i] }))
    .filter(({ v, st }) => v.suggested !== undefined && !!st && !st.error && (!st.exists || Math.abs(st.value - v.suggested) > 1e-4));
  const resetToSuggested = () => {
    if (!resetTargets.length) return;
    queue.current = queue.current.then(async () => {
      setBusy(true);
      setError(null);
      try {
        const job = await submitValuesEdit({
          kind: spec.target,
          clipPath: spec.clip,
          values: resetTargets.map(({ v }) => ({ path: v.path, ...(v.type ? { type: v.type } : {}), property: v.property, value: v.suggested! })),
          label: t("values.label_reset"),
        });
        await awaitJobDone(job.id, "values.save_failed");
        notifyUnityContentChanged();
        bumpHistory();
        draftsRef.current = {};
        setDrafts({});
        await load();
        await shoot();
      } catch (e) {
        setError(e);
        await load();
      } finally {
        setBusy(false);
      }
    });
  };

  // ★マテリアルのカードにも「ふだんの顔／シーンの値」と出ていた（2026-11-18）
  const fileName = (spec.clip ?? "").split("/").pop() ?? "";
  const title =
    spec.title ??
    (spec.target === "clip"
      ? t("values.title_clip", { clip: fileName.replace(/\.anim$/, "") })
      : spec.target === "material"
        ? t("values.title_material", { material: fileName.replace(/\.mat$/, "") })
        : t("values.title_scene"));
  const kindLabel = spec.target === "clip" ? t("values.kind_clip") : spec.target === "material" ? t("values.kind_material") : t("values.kind_scene");

  /** 写真の下の向き・寄りのボタン（写真がまだ無い間も、並びが跳ばないように押せない形で置く） */
  const viewButtons = (off: boolean) => (
          <div className={styles.valuesCardViews} role="group" aria-label={t("values.view")} style={{ width: imageSize }}>
            {PRESET_VIEWS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={styles.valuesCardViewButton}
                aria-pressed={sameView(view, p.view)}
                disabled={off}
                // 寄りはそのまま（向きだけ変える）
                onClick={() => changeView({ ...p.view, zoom: view.zoom })}
              >
                {t(`values.view_${p.key}`)}
              </button>
            ))}
            <span className={styles.valuesCardViewZoom}>
              <button
                type="button"
                className={styles.valuesCardViewButton}
                aria-label={t("values.zoom_out")}
                title={t("values.zoom_out")}
                disabled={off || view.zoom <= 0.5}
                onClick={() => changeView({ ...view, zoom: Math.max(0.5, Math.round((view.zoom / 1.25) * 100) / 100) })}
              >
                −
              </button>
              <button
                type="button"
                className={styles.valuesCardViewButton}
                aria-label={t("values.zoom_in")}
                title={t("values.zoom_in")}
                disabled={off || view.zoom >= 4}
                onClick={() => changeView({ ...view, zoom: Math.min(4, Math.round(view.zoom * 1.25 * 100) / 100) })}
              >
                +
              </button>
            </span>
          </div>
  );

  return (
    <section ref={rootRef} className={styles.valuesCard} aria-busy={busy}>
      <header className={styles.valuesCardHead}>
        <span className={styles.valuesCardTitle}>{title}</span>
        <span className={styles.muted}>{kindLabel}</span>
      </header>
      <div className={styles.valuesCardBody}>
        {!image && (
          <div className={styles.valuesCardImageCol}>
            {/* 写真が撮れるまでの仮の置き場（大きさは写真と同じ。消すと値の並びが跳ぶ） */}
            <div
              className={`${styles.valuesCardImage} ${styles.valuesCardImagePlaceholder}`}
              style={{ width: imageSize }}
              role="img"
              aria-label={unityUp ? t("values.image_loading") : t("values.image_waiting_unity")}
            >
              <span>{unityUp ? t("values.image_loading") : t("values.image_waiting_unity")}</span>
            </div>
            {viewButtons(true)}
          </div>
        )}
        {image && (
          <div className={styles.valuesCardImageCol}>
          <div className={styles.valuesCardImageWrap} style={{ width: imageSize }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Unity が撮った絵をそのまま出す */}
            <img
              src={image}
              alt={title}
              className={`${styles.valuesCardImage} ${styles.valuesCardImageTurn}`}
              draggable={false}
              title={t("values.turn_hint")}
              // 写真を引くと回り込む（横で向き、縦で見下ろす角度）。動かしている間は小さく撮り、離したら撮り直す
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                const start = { x: e.clientX, y: e.clientY, view: viewRef.current };
                let moved = false;
                const move = (ev: PointerEvent) => {
                  const dx = ev.clientX - start.x;
                  const dy = ev.clientY - start.y;
                  if (!moved && Math.hypot(dx, dy) < 4) return;
                  moved = true;
                  const pitch = Math.max(-80, Math.min(85, (start.view.pitch ?? DEFAULT_PITCH) + dy * 0.4));
                  changeView({ ...start.view, yaw: start.view.yaw - dx * 0.6, pitch }, true);
                };
                const up = () => {
                  el.removeEventListener("pointermove", move);
                  el.removeEventListener("pointerup", up);
                  el.removeEventListener("pointercancel", up);
                  if (moved && !Object.keys(draftsRef.current).length) void shoot();
                };
                el.addEventListener("pointermove", move);
                el.addEventListener("pointerup", up);
                el.addEventListener("pointercancel", up);
              }}
            />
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
          {viewButtons(false)}
          </div>
        )}
        <ul className={styles.valuesList}>
          {values.map((b, i) => {
            const st = states?.[i];
            const { name, where } = rowLabel(b);
            const value = drafts[i] ?? st?.value ?? 0;
            const missing = !!st && !st.exists;
            const broken = !!st?.error;
            const hasRange = st?.min !== undefined && st?.max !== undefined;
            // ★色は 0〜1 なのに 1 刻みで、0 か 1 しか選べなかった。HDR の色（1 を超える）は端に貼り付いた（2026-11-18）
            const sliderMax = hasRange ? Math.max(st!.max!, Math.ceil(value)) : 0;
            const sliderStep = hasRange && sliderMax - st!.min! <= 10 ? 0.01 : 1;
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
                    {!st && (
                      // 値が読めるまでの仮のスライダー（薄く、触れない）
                      <input
                        type="range"
                        className={`${styles.valuesSlider} ${styles.valuesSliderPlaceholder}`}
                        min={0}
                        max={100}
                        value={0}
                        disabled
                        readOnly
                        aria-hidden="true"
                        tabIndex={-1}
                      />
                    )}
                    {hasRange && (
                      <input
                        type="range"
                        className={styles.valuesSlider}
                        min={st!.min}
                        max={sliderMax}
                        step={sliderStep}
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
                      // ★読み込む前に「0」と出していた（今の値が 0 に見えた。2026-11-18）
                      value={(missing || !st) && drafts[i] === undefined ? "" : Math.round(value * 100) / 100}
                      // ★欄が狭く「Not set」が「Not se」で切れた（2026-11-19）。欄には「—」、意味は添え書きで出す
                      placeholder={missing ? "—" : !st ? "…" : undefined}
                      title={missing ? t("values.unset") : undefined}
                      aria-label={missing ? `${name}: ${t("values.unset")}` : name}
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
      {(spec.target !== "material" || resetTargets.length > 0) && (
        <div className={styles.valuesCardActions}>
          {spec.target !== "material" && (
            <AddShapeKey
              target={spec.target}
              clip={spec.clip}
              values={values}
              onAdd={(b) => setExtra((xs) => [...xs, b])}
            />
          )}
          {values.some((v) => v.suggested !== undefined) && (
            <button
              type="button"
              className={`${styles.button} ${styles.buttonSm}`}
              disabled={!states || busy || resetTargets.length === 0}
              title={t("values.reset_hint")}
              onClick={resetToSuggested}
            >
              {t("values.reset")}
            </button>
          )}
        </div>
      )}
      {error ? <ErrorNotice error={error} /> : null}
    </section>
  );
}

/**
 * 「シェイプキーを足す」: カードに無いシェイプキーを、同じメッシュ（無ければ Body）から探して足す。
 * ★カードには Claude が選んだ値しか出ず、ほかのシェイプキーを動かせなかった（2026-11-19、本人の頼み）
 */
function AddShapeKey({
  target,
  clip,
  values,
  onAdd,
}: {
  target: ValuesCardSpec["target"];
  clip?: string;
  values: ValueBinding[];
  onAdd: (b: ValueBinding) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /**
   * 並べるシェイプキーと、今のプレビューの顔を作っている値の元。プレビューは、ふだんの顔（シーンの値 base）の上に
   * 表情の .anim の値（clip。無ければ undefined）を重ねて撮る。controlledBy は Modular Avatar が上書きする物の名前
   */
  const [all, setAll] = useState<(ValueBinding & { clip?: number; base: number; controlledBy?: string })[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const meshes = useMemo(() => {
    const paths = [...new Set(values.filter((v) => v.property.startsWith("blendShape.")).map((v) => v.path))];
    return paths.length ? paths : ["Body"];
  }, [values]);
  useEffect(() => {
    if (!open || all) return;
    let alive = true;
    readBindingValues({ kind: "scene", bindings: meshes.map((path) => ({ path, type: "SkinnedMeshRenderer", property: "blendShape.*" })) })
      .then(async (res) => {
        if (!alive) return;
        // blendShape.* を広げると、各行に道筋と名前が付いて返る
        const items = (res.items as (BindingValueState & { path?: string; property?: string; controlledBy?: string })[])
          .filter((x) => typeof x.property === "string" && x.property.startsWith("blendShape.") && x.property !== "blendShape.*")
          .map((x) => ({
            path: x.path ?? "",
            type: "SkinnedMeshRenderer",
            property: x.property!,
            base: x.value,
            ...(x.controlledBy ? { controlledBy: x.controlledBy } : {}),
          }));
        // ★今の値も並べる（2026-11-19、本人の頼み）。表情のカードは .anim の値（無い行はふだんの顔の値を添える）
        if (target === "clip" && clip && items.length) {
          const inClip = await readBindingValues({
            kind: "clip",
            clipPath: clip,
            bindings: items.map(({ path, type, property }) => ({ path, type, property })),
          }).catch(() => null);
          if (!alive) return;
          setAll(items.map((x, i) => ({ ...x, clip: inClip?.items[i]?.exists ? inClip.items[i].value : undefined })));
          return;
        }
        setAll(items);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [open, all, meshes, target, clip]);
  const have = new Set(values.map((v) => `${v.path}/${v.property}`));
  const needle = q.trim().toLowerCase();
  const shown = (all ?? [])
    .filter((b) => !have.has(`${b.path}/${b.property}`))
    // 区切りのためのシェイプキー（「------VRCHAT------」など）は動かしても意味が無いので出さない
    .filter((b) => !/^blendShape\.[\s\-=_~＝ー─━*]{3,}/.test(b.property))
    .filter((b) => !needle || b.property.toLowerCase().includes(needle))
    // プレビューの顔に効いている（0 でない）ものを上に（並びは元のまま）
    .map((b, i) => ({ b, i, on: (target === "clip" && b.clip !== undefined ? b.clip : b.base) !== 0 }))
    .sort((x, y) => Number(y.on) - Number(x.on) || x.i - y.i)
    .map(({ b }) => b)
    .slice(0, 80);
  if (!open) {
    return (
      <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => setOpen(true)}>
        {t("values.add_shape")}
      </button>
    );
  }
  return (
    <div className={styles.valuesAdd}>
      <div className={styles.valuesAddHead}>
        <input
          type="search"
          className={styles.field}
          placeholder={t("values.add_shape_search")}
          aria-label={t("values.add_shape_search")}
          value={q}
          autoFocus
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="button" className={`${styles.button} ${styles.buttonSm}`} onClick={() => setOpen(false)}>
          {t("values.add_shape_close")}
        </button>
      </div>
      {failed ? (
        <p className={styles.muted}>{t("values.add_shape_failed")}</p>
      ) : !all ? (
        <p className={styles.muted}>{t("common.loading")}</p>
      ) : shown.length === 0 ? (
        <p className={styles.muted}>{t("values.add_shape_none")}</p>
      ) : (
        <ul className={styles.valuesAddList}>
          {shown.map((b) => (
            <li key={`${b.path}/${b.property}`}>
              <button type="button" className={styles.valuesAddItem} onClick={() => onAdd({ path: b.path, type: b.type, property: b.property })}>
                <span className={styles.valuesAddName}>
                  {b.property.replace(/^blendShape\./, "")}
                  {meshes.length > 1 && <span className={styles.muted}> {b.path}</span>}
                </span>
                <ShapeSources item={b} clipCard={target === "clip"} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 1行の値の元: プレビューに出る値（太字）と、それを作っている値（.anim の値・ふだんの顔の値）、Modular Avatar の上書き。
 * ★.anim の値だけでは、プレビューの顔がどの値でできているか分からなかった（2026-11-19、本人の頼み）
 */
function ShapeSources({ item, clipCard }: { item: { clip?: number; base: number; controlledBy?: string }; clipCard: boolean }) {
  const t = useT();
  const shown = clipCard && item.clip !== undefined ? item.clip : item.base;
  return (
    <span className={styles.valuesAddSources}>
      {item.controlledBy && (
        <span className={styles.valuesAddSource} title={t("values.src_ma_hint", { by: item.controlledBy })}>
          {t("values.src_ma", { by: item.controlledBy })}
        </span>
      )}
      {clipCard && (
        <>
          <span className={item.clip !== undefined ? styles.valuesAddSourceUsed : styles.valuesAddSource} title={t("values.src_clip_hint")}>
            {t("values.src_clip", { value: item.clip !== undefined ? round2(item.clip) : "—" })}
          </span>
          <span className={item.clip === undefined ? styles.valuesAddSourceUsed : styles.valuesAddSource} title={t("values.src_base_hint")}>
            {t("values.src_base", { value: round2(item.base) })}
          </span>
        </>
      )}
      <span className={shown !== 0 ? styles.valuesAddValueOn : styles.valuesAddValue} title={t("values.src_shown_hint")}>
        {clipCard ? `→ ${round2(shown)}` : round2(shown)}
      </span>
    </span>
  );
}
