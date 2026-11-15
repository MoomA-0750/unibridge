"use client";

import { useEffect, useRef, useState } from "react";
import { fetchSceneHandles, findNearestVertex, submitApplyEditJob, type SceneHandles } from "@/lib/api";
import type { PreviewPose, PropertyEdit } from "@/lib/types";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged, onUnityContentChanged } from "@/lib/events";
import {
  add,
  cameraOf,
  dot,
  eulerFromQuat,
  fmt3,
  mulv,
  project,
  quatAxisAngle,
  quatInv,
  quatMul,
  rotate,
  scale,
  sub,
  viewDepthOf,
  worldLengthForPixels,
  worldOf,
  type Camera,
  type Quat,
  type Vec3,
  type WorldTransform,
} from "@/lib/gizmo-math";
import { useHierarchyPick } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { snapTo, type SceneViewOptions } from "@/lib/sceneView";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Scene のギズモ（Unity と同じ W 移動 / E 回転 / R 拡大 / T 矩形）。プレビューの絵の上に重ねる。
//
// 位置・回転・拡大率は Hierarchy のローカルの値から組み立て、プレビューのカメラで投影する
// （lib/gizmo-math.ts）。引いている間はギズモだけが動き、放したら Inspector の保存と同じ
// apply-edit で書き込む（操作履歴に残る）。プレビューは撮り直しで追いつく。
//
// - Global/Local（X）: 移動・回転の軸を世界の向きにするか物の向きにするか。拡大はいつも物の向き
// - Pivot/Center（Z）: ギズモを物の原点に置くか、Renderer の範囲の中心に置くか（Unity と同じ。
//   Center で回す・全体を拡大すると、中心の周りで回る・広がるよう位置も動かす）
// - 矩形（T）: 画面に向いた枠。中を引くと画面の向きに動かし、角を引くと中心から全体を拡大する
// - V を押している間の移動: つかんだ頂点を、ほかの物の近い頂点に吸い付ける（Unity と同じ）
// - 取っ手: Avatar Descriptor の Viewpoint など、値が位置になっているものを青い点で出し、引いて動かす
// ---------------------------------------------------------------------------

export type GizmoTool = "view" | "move" | "rotate" | "scale" | "rect";

const TRANSFORM_TYPE_ID = "UnityEngine.Transform, UnityEngine.CoreModule";
const GIZMO_PX = 90;
const AXES: { axis: Vec3; color: string; name: "x" | "y" | "z" }[] = [
  { axis: [1, 0, 0], color: "#e8433a", name: "x" },
  { axis: [0, 1, 0], color: "#7bc043", name: "y" },
  { axis: [0, 0, 1], color: "#3a86e8", name: "z" },
];

type Drag = {
  kind: "move" | "rotate" | "scale" | "scaleAll" | "plane" | "rectScale" | "handle" | "vertex";
  axisIndex: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  /** Ctrl（⌘）を押している（スナップがオフでも刻みに合わせる。Unity と同じ） */
  ctrl: boolean;
};

type VertexSnap = { source: Vec3 | null; target: Vec3 | null };

export function SceneGizmo({
  pose,
  width,
  height,
  tool,
  snap,
}: {
  /** スナップ・Global/Local・Pivot/Center（Scene の「表示」）。無ければ丸めず、Local・Pivot */
  snap?: SceneViewOptions;
  pose: PreviewPose | null;
  /** 重ねる絵の画面上の大きさ */
  width: number;
  height: number;
  tool: GizmoTool;
}) {
  const t = useT();
  const { roots, selectedNode, dumpedScenePath, dumpedPrefabPath, pendingEdits } = useHierarchyPick(
    "roots",
    "selectedNode",
    "dumpedScenePath",
    "dumpedPrefabPath",
    "pendingEdits",
  );
  const { requestRecapture } = useAutoPreview();
  const { bumpHistory } = useHistory();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [handlesData, setHandlesData] = useState<{ id: string; data: SceneHandles } | null>(null);
  const [vKey, setVKey] = useState(false);
  const [vertex, setVertex] = useState<VertexSnap>({ source: null, target: null });
  const vertexRef = useRef<VertexSnap>({ source: null, target: null });
  const vertexBusy = useRef(false);
  const svgRef = useRef<SVGSVGElement>(null);
  /** 引いている最中の値（window の受け口から読む） */
  const dragRef = useRef<Drag | null>(null);
  /** 放したときの書き込み（つかんだ時点の値で作っておく） */
  const finishRef = useRef<((d: Drag) => void) | null>(null);
  /** 引いている間の動き（頂点の吸着で、指の下の頂点を探す） */
  const moveRef = useRef<((d: Drag) => void) | null>(null);
  const dragging = drag !== null;
  const selectedId = selectedNode?.id ?? null;
  const prefabOpen = !!dumpedPrefabPath;

  // 選んでいる物の取っ手と中心（Unity に聞く）。選び直したとき・中身が変わったときに取り直す
  useEffect(() => {
    if (!selectedId || prefabOpen) return;
    let alive = true;
    const load = () => {
      fetchSceneHandles([selectedId])
        .then((data) => {
          if (alive) setHandlesData({ id: selectedId, data });
        })
        .catch(() => {
          // 取れなくてもギズモは原点で出せる
        });
    };
    load();
    const off = onUnityContentChanged(() => load());
    return () => {
      alive = false;
      off();
    };
  }, [selectedId, prefabOpen]);

  // V を押している間は、移動の道具で頂点に吸着する（Unity と同じ）
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.key.toLowerCase() === "v" && !e.ctrlKey && !e.metaKey && !e.altKey) setVKey(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "v") setVKey(false);
    };
    const blur = () => setVKey(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // ★つかんだあとの動きは window で受ける。取っ手の外（枠は pointer-events: none）に出ると
  //   SVG には届かず、引いても変わらなかった
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const r = svgRef.current?.getBoundingClientRect();
      if (!r) return;
      const cur = dragRef.current;
      if (!cur) return;
      const next = { ...cur, curX: e.clientX - r.left, curY: e.clientY - r.top, ctrl: e.ctrlKey || e.metaKey };
      dragRef.current = next;
      setDrag(next);
      moveRef.current?.(next);
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (d) finishRef.current?.(d);
    };
    const cancel = () => {
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging]);

  if (!pose || !selectedNode || !roots || width < 10 || height < 10) return null;
  const world = worldOf(roots, selectedNode.id);
  if (!world) return null;
  const cam: Camera = cameraOf(pose, width, height);
  const node = selectedNode;
  const handlesInfo = handlesData && handlesData.id === node.id && !prefabOpen ? handlesData.data : null;
  const globalSpace = snap?.globalSpace === true;
  const useCenter = snap?.pivotCenter === true && !!handlesInfo?.hasCenter;
  const camRight = rotate(cam.rotation, [1, 0, 0]);
  const camUp = rotate(cam.rotation, [0, 1, 0]);

  /** 世界の位置を親から見た値に直す（親の回転を戻し、親の拡大率で割る） */
  const toLocal = (parent: WorldTransform, p: Vec3): Vec3 => {
    const d = rotate(quatInv(parent.rotation), sub(p, parent.position));
    const ps = parent.scale;
    return [d[0] / (ps[0] || 1), d[1] / (ps[1] || 1), d[2] / (ps[2] || 1)];
  };

  // ---- ギズモの置き場所と軸 -----------------------------------------------------

  /** ギズモの中心（Pivot なら物の原点、Center なら Renderer の範囲の中心） */
  const pivot0: Vec3 = useCenter ? handlesInfo!.center : world.self.position;
  const origin0 = project(cam, pivot0);
  const L = origin0 ? worldLengthForPixels(cam, origin0.z, GIZMO_PX) : 1;

  /** 移動・回転の軸（世界の向き）。Global なら世界の軸、Local なら物の軸 */
  const axisWorld = (i: number): Vec3 => (globalSpace ? AXES[i].axis : rotate(world.self.rotation, AXES[i].axis));
  /** 物自身の軸（拡大はいつも物の向き） */
  const localAxisWorld = (i: number): Vec3 => rotate(world.self.rotation, AXES[i].axis);

  /** 軸 d（世界）に沿った、画面上のドラッグ量を世界の長さに直す */
  const alongAxis = (d: Vec3, dx: number, dy: number): number => {
    const a = project(cam, pivot0);
    const b = project(cam, add(pivot0, scale(d, L)));
    if (!a || !b) return 0;
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const len2 = sx * sx + sy * sy;
    if (len2 < 1) return 0;
    return ((dx * sx + dy * sy) / len2) * L;
  };

  /** 画面の向きに dx, dy だけ動かす世界の量（奥行き z で） */
  const screenDelta = (z: number, dx: number, dy: number): Vec3 => {
    const k = worldLengthForPixels(cam, z, 1);
    return add(scale(camRight, dx * k), scale(camUp, -dy * k));
  };

  type Result = {
    position: Vec3;
    rotation: Quat;
    scale: Vec3;
    label: string;
    edits?: { path: string; type: string; value: string }[];
  };

  /** 世界の位置の変化を、Transform の m_LocalPosition の書き込みにする */
  const positionEdit = (p: Vec3) => ({ path: "m_LocalPosition", type: "Vector3", value: fmt3(toLocal(world.parent, p)) });

  /** v: 頂点の吸着の元と先（描くときは state の写し、放したときは ref の最新。描く間に ref を読まない） */
  const result = (d: Drag, v: VertexSnap): Result => {
    const dx = d.curX - d.startX;
    const dy = d.curY - d.startY;
    const snapping = !!snap && (snap.snap || d.ctrl);
    const self = world.self;
    if (d.kind === "move") {
      const dir = axisWorld(d.axisIndex);
      const tw = snapping ? snapTo(alongAxis(dir, dx, dy), snap!.snapMove) : alongAxis(dir, dx, dy);
      const worldPos = add(self.position, scale(dir, tw));
      return {
        position: worldPos,
        rotation: self.rotation,
        scale: self.scale,
        label: `${AXES[d.axisIndex].name.toUpperCase()} ${tw >= 0 ? "+" : ""}${tw.toFixed(3)}`,
        edits: [positionEdit(worldPos)],
      };
    }
    if (d.kind === "plane" || d.kind === "vertex") {
      let delta: Vec3;
      if (d.kind === "vertex") {
        delta = v.source && v.target ? sub(v.target, v.source) : [0, 0, 0];
      } else {
        delta = screenDelta(origin0?.z ?? 1, dx, dy);
        if (snapping) delta = delta.map((n) => snapTo(n, snap!.snapMove)) as Vec3;
      }
      const worldPos = add(self.position, delta);
      return {
        position: worldPos,
        rotation: self.rotation,
        scale: self.scale,
        label: fmt3(delta).split(",").map((n) => Number(n).toFixed(3)).join(", "),
        edits: [positionEdit(worldPos)],
      };
    }
    if (d.kind === "rotate") {
      // 画面上で、中心から見たマウスの角度の変わり方を回した角度にする（Unity と同じ）
      const o0 = origin0 ?? { x: 0, y: 0 };
      const a0 = Math.atan2(d.startY - o0.y, d.startX - o0.x);
      const a1 = Math.atan2(d.curY - o0.y, d.curX - o0.x);
      let deg = ((a1 - a0) * 180) / Math.PI;
      deg = ((deg + 540) % 360) - 180;
      const axisW = axisWorld(d.axisIndex);
      // 軸がカメラの方を向いているかで回る向きが逆になる
      const sign = viewDepthOf(cam, axisW) > 0 ? 1 : -1;
      const angle = snapping ? snapTo(-deg * sign, snap!.snapRotate) : -deg * sign;
      // 世界での回転（Global は世界の軸、Local は物の軸のまわり）
      const qWorld = quatAxisAngle(axisW, angle);
      const newWorldRot = quatMul(qWorld, self.rotation);
      const newLocal = quatMul(quatInv(world.parent.rotation), newWorldRot);
      const edits = [{ path: "m_LocalRotation", type: "Quaternion", value: fmt3(eulerFromQuat(newLocal)) }];
      let pos = self.position;
      if (useCenter) {
        // 中心のまわりで回すので、原点の位置も回す
        pos = add(pivot0, rotate(qWorld, sub(self.position, pivot0)));
        edits.push(positionEdit(pos));
      }
      return {
        position: pos,
        rotation: newWorldRot,
        scale: self.scale,
        label: `${AXES[d.axisIndex].name.toUpperCase()} ${angle >= 0 ? "+" : ""}${angle.toFixed(1)}°`,
        edits,
      };
    }
    // 拡大: 軸に沿って（1軸）、中心の箱で全体を、矩形の角で全体を
    let factor: Vec3 = [1, 1, 1];
    let all = 1;
    if (d.kind === "scaleAll" || d.kind === "rectScale") {
      let f: number;
      if (d.kind === "rectScale" && origin0) {
        const r0 = Math.hypot(d.startX - origin0.x, d.startY - origin0.y) || 1;
        f = Math.max(0.01, Math.hypot(d.curX - origin0.x, d.curY - origin0.y) / r0);
      } else f = Math.max(0.01, 1 + (dx - dy) / 150);
      if (snapping) f = Math.max(snap!.snapScale, snapTo(f, snap!.snapScale));
      factor = [f, f, f];
      all = f;
    } else {
      const tw = alongAxis(localAxisWorld(d.axisIndex), dx, dy);
      let f = Math.max(0.01, 1 + tw / L);
      if (snapping) f = Math.max(snap!.snapScale, snapTo(f, snap!.snapScale));
      factor[d.axisIndex] = f;
    }
    const local = mulv(node.scale, factor);
    const edits = [{ path: "m_LocalScale", type: "Vector3", value: fmt3(local) }];
    let pos = self.position;
    if (all !== 1 && (useCenter || d.kind === "rectScale")) {
      // 中心から広げるので、原点も中心から離す
      pos = add(pivot0, scale(sub(self.position, pivot0), all));
      edits.push(positionEdit(pos));
    }
    return {
      position: pos,
      rotation: self.rotation,
      scale: mulv(self.scale, factor),
      label:
        d.kind === "scaleAll" || d.kind === "rectScale"
          ? `× ${factor[0].toFixed(3)}`
          : `${AXES[d.axisIndex].name.toUpperCase()} × ${factor[d.axisIndex].toFixed(3)}`,
      edits,
    };
  };

  // ---- 押す・引く・放す --------------------------------------------------------

  const svgPoint = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const canStart = (): boolean => {
    if (busy) return false;
    if (pendingEdits.size > 0) {
      setError(new Error(t("gizmo.unsaved_edits")));
      return false;
    }
    setError(null);
    return true;
  };

  const writeJob = (edits: PropertyEdit[], what: string) => {
    setBusy(true);
    void (async () => {
      try {
        const job = await submitApplyEditJob(
          node.id,
          edits,
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
          t("gizmo.job_label", { name: node.name, what }),
        );
        await awaitJobDone(job.id, "hierarchy.job.save_failed");
        bumpHistory();
        // Hierarchy・Inspector を取り直し、プレビューを撮り直す
        notifyUnityContentChanged();
        requestRecapture(dumpedScenePath ?? undefined);
      } catch (err) {
        setError(err);
      } finally {
        setBusy(false);
      }
    })();
  };

  /** 放した: 書き込む（Inspector の保存と同じ apply-edit。操作履歴に残る） */
  const commit = (d: Drag) => {
    const r = result(d, vertexRef.current);
    const moved = Math.hypot(d.curX - d.startX, d.curY - d.startY) > 2;
    if (d.kind === "vertex") {
      const v = vertexRef.current;
      vertexRef.current = { source: null, target: null };
      setVertex({ source: null, target: null });
      if (!v.source || !v.target || !r.edits) return;
    } else if (!moved || !r.edits) return;
    writeJob(
      r.edits.map((e) => ({ componentIndex: 0, expectedTypeId: TRANSFORM_TYPE_ID, ...e })),
      r.label,
    );
  };

  /** 取っ手を押した（どの取っ手かは data-kind / data-axis に入れてある） */
  const onHandleDown = (e: React.PointerEvent<SVGElement>) => {
    const kind = e.currentTarget.dataset.kind as Drag["kind"];
    const axisIndex = Number(e.currentTarget.dataset.axis ?? 0);
    // 視点の操作（下の枠）に渡さない
    e.stopPropagation();
    e.preventDefault();
    if (!canStart()) return;
    const p = svgPoint(e);
    const first: Drag = { kind, axisIndex, startX: p.x, startY: p.y, curX: p.x, curY: p.y, ctrl: e.ctrlKey || e.metaKey };
    dragRef.current = first;
    finishRef.current = commit;
    moveRef.current = null;
    setDrag(first);
  };

  /** V を押しながら押した: つかむ頂点を探し、引いている間は吸い付く先を探す */
  const onVertexDown = (e: React.PointerEvent<SVGElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (!canStart()) return;
    const p = svgPoint(e);
    const first: Drag = { kind: "vertex", axisIndex: 0, startX: p.x, startY: p.y, curX: p.x, curY: p.y, ctrl: false };
    vertexRef.current = { source: null, target: null };
    setVertex({ source: null, target: null });
    const ask = (x: number, y: number, which: "source" | "target") => {
      if (vertexBusy.current) return;
      vertexBusy.current = true;
      findNearestVertex({
        x,
        y,
        width,
        height,
        pose,
        scenePath: dumpedScenePath ?? undefined,
        ...(which === "source" ? { onlyId: node.id } : { excludeId: node.id }),
      })
        .then((r) => {
          const next = { ...vertexRef.current, [which]: r.found ? r.world : which === "source" ? null : vertexRef.current.target };
          vertexRef.current = next;
          setVertex(next);
        })
        .catch((err) => setError(err))
        .finally(() => {
          vertexBusy.current = false;
        });
    };
    ask(p.x, p.y, "source");
    dragRef.current = first;
    finishRef.current = commit;
    moveRef.current = (d) => {
      if (vertexRef.current.source) ask(d.curX, d.curY, "target");
    };
    setDrag(first);
  };

  /** 位置の取っ手（Viewpoint など）を引く */
  const onPointHandleDown = (index: number) => (e: React.PointerEvent<SVGElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (!canStart()) return;
    const p = svgPoint(e);
    const first: Drag = { kind: "handle", axisIndex: index, startX: p.x, startY: p.y, curX: p.x, curY: p.y, ctrl: e.ctrlKey || e.metaKey };
    dragRef.current = first;
    moveRef.current = null;
    finishRef.current = (d) => {
      const h = handlesInfo?.handles[d.axisIndex];
      if (!h || Math.hypot(d.curX - d.startX, d.curY - d.startY) <= 2) return;
      const w = handleWorld(d);
      const origin: WorldTransform = { position: h.originPosition, rotation: h.originRotation, scale: h.originScale };
      writeJob(
        [{ componentIndex: h.componentIndex, expectedTypeId: h.typeId, path: h.property, type: "Vector3", value: fmt3(toLocal(origin, w)) }],
        h.label,
      );
    };
    setDrag(first);
  };

  /** 引いている取っ手の、今の世界の位置 */
  const handleWorld = (d: Drag): Vec3 => {
    const h = handlesInfo!.handles[d.axisIndex];
    const z = project(cam, h.world)?.z ?? 1;
    let delta = screenDelta(z, d.curX - d.startX, d.curY - d.startY);
    if (snap && (snap.snap || d.ctrl)) delta = delta.map((n) => snapTo(n, snap.snapMove)) as Vec3;
    return add(h.world, delta);
  };

  // ---- 描く --------------------------------------------------------------------

  const P = (v: Vec3) => project(cam, v);
  const handles: React.ReactNode[] = [];
  const transformDrag = drag && drag.kind !== "handle" ? drag : null;
  const shown = transformDrag
    ? result(transformDrag, vertex)
    : { position: world.self.position, rotation: world.self.rotation, scale: world.self.scale, label: "" };
  // ギズモの中心も、引いている間は一緒に動く
  const pivotShown: Vec3 = add(pivot0, sub(shown.position, world.self.position));
  const o = P(pivotShown);
  const Lw = o ? worldLengthForPixels(cam, o.z, GIZMO_PX) : L;
  const vertexMode = tool === "move" && vKey && !prefabOpen;

  if (o && !vertexMode && (tool === "move" || tool === "scale")) {
    AXES.forEach((a, i) => {
      const dir =
        tool === "move"
          ? globalSpace
            ? a.axis
            : rotate(shown.rotation, a.axis)
          : rotate(shown.rotation, a.axis);
      const tip = P(add(pivotShown, scale(dir, Lw)));
      if (!tip) return;
      const kind = tool === "move" ? "move" : "scale";
      const active = drag?.axisIndex === i && drag.kind === kind;
      handles.push(
        <g key={`${kind}-${i}`} data-kind={kind} data-axis={i} onPointerDown={onHandleDown} className={styles.gizmoHandle}>
          <line x1={o.x} y1={o.y} x2={tip.x} y2={tip.y} stroke="transparent" strokeWidth={18} />
          <line x1={o.x} y1={o.y} x2={tip.x} y2={tip.y} stroke={active ? "#ffd400" : a.color} strokeWidth={3} />
          {tool === "move" ? (
            <circle cx={tip.x} cy={tip.y} r={7} fill={active ? "#ffd400" : a.color} />
          ) : (
            <rect x={tip.x - 6} y={tip.y - 6} width={12} height={12} fill={active ? "#ffd400" : a.color} />
          )}
        </g>,
      );
    });
    if (tool === "move") {
      // 真ん中の四角: 画面の向きに自由に動かす（Unity の移動の道具の中心と同じ）
      const active = drag?.kind === "plane";
      handles.push(
        <rect
          key="move-plane"
          x={o.x - 7}
          y={o.y - 7}
          width={14}
          height={14}
          fill={active ? "#ffd400" : "rgba(220,220,220,0.55)"}
          stroke="#333"
          className={styles.gizmoHandle}
          data-kind="plane"
          data-axis={0}
          onPointerDown={onHandleDown}
        />,
      );
    }
    if (tool === "scale") {
      const active = drag?.kind === "scaleAll";
      handles.push(
        <rect
          key="scale-all"
          x={o.x - 8}
          y={o.y - 8}
          width={16}
          height={16}
          fill={active ? "#ffd400" : "#ddd"}
          stroke="#333"
          className={styles.gizmoHandle}
          data-kind="scaleAll"
          data-axis={0}
          onPointerDown={onHandleDown}
        />,
      );
    }
  }

  if (o && tool === "rotate") {
    AXES.forEach((a, i) => {
      const axisW = globalSpace ? a.axis : rotate(shown.rotation, a.axis);
      // 軸に垂直な2本の向き
      const helper: Vec3 = Math.abs(dot(axisW, [0, 1, 0])) > 0.9 ? [1, 0, 0] : [0, 1, 0];
      const u = (() => {
        const c: Vec3 = [
          axisW[1] * helper[2] - axisW[2] * helper[1],
          axisW[2] * helper[0] - axisW[0] * helper[2],
          axisW[0] * helper[1] - axisW[1] * helper[0],
        ];
        const l = Math.hypot(...c) || 1;
        return scale(c, 1 / l);
      })();
      const v: Vec3 = [
        axisW[1] * u[2] - axisW[2] * u[1],
        axisW[2] * u[0] - axisW[0] * u[2],
        axisW[0] * u[1] - axisW[1] * u[0],
      ];
      const pts: string[] = [];
      for (let k = 0; k <= 64; k++) {
        const th = (k / 64) * Math.PI * 2;
        const p = P(add(pivotShown, add(scale(u, Math.cos(th) * Lw), scale(v, Math.sin(th) * Lw))));
        if (p) pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      }
      const active = drag?.kind === "rotate" && drag.axisIndex === i;
      handles.push(
        <g key={`rot-${i}`} data-kind="rotate" data-axis={i} onPointerDown={onHandleDown} className={styles.gizmoHandle}>
          <polyline points={pts.join(" ")} fill="none" stroke="transparent" strokeWidth={14} />
          <polyline points={pts.join(" ")} fill="none" stroke={active ? "#ffd400" : a.color} strokeWidth={2.5} />
        </g>,
      );
    });
  }

  if (o && tool === "rect") {
    // 画面に向いた枠（Renderer の範囲を画面に写した四角。範囲が無ければギズモの大きさ）
    let x0 = o.x - GIZMO_PX / 2;
    let y0 = o.y - GIZMO_PX / 2;
    let x1 = o.x + GIZMO_PX / 2;
    let y1 = o.y + GIZMO_PX / 2;
    if (handlesInfo?.hasCenter) {
      const c = handlesInfo.center;
      const ex = handlesInfo.extents ?? [0, 0, 0];
      const off = sub(shown.position, world.self.position);
      const k = transformDrag && (transformDrag.kind === "rectScale" || transformDrag.kind === "scaleAll") ? shown.scale[0] / (world.self.scale[0] || 1) : 1;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < 8; i++) {
        const corner: Vec3 = [
          c[0] + (i & 1 ? 1 : -1) * ex[0] * k,
          c[1] + (i & 2 ? 1 : -1) * ex[1] * k,
          c[2] + (i & 4 ? 1 : -1) * ex[2] * k,
        ];
        const p = P(add(corner, off));
        if (p) {
          xs.push(p.x);
          ys.push(p.y);
        }
      }
      if (xs.length > 0) {
        x0 = Math.min(...xs);
        x1 = Math.max(...xs);
        y0 = Math.min(...ys);
        y1 = Math.max(...ys);
      }
    }
    const activeMove = drag?.kind === "plane";
    handles.push(
      <rect
        key="rect-body"
        x={x0}
        y={y0}
        width={Math.max(4, x1 - x0)}
        height={Math.max(4, y1 - y0)}
        fill={activeMove ? "rgba(255,212,0,0.12)" : "rgba(58,134,232,0.06)"}
        stroke={activeMove ? "#ffd400" : "#3a86e8"}
        strokeWidth={1.5}
        className={styles.gizmoHandle}
        data-kind="plane"
        data-axis={0}
        onPointerDown={onHandleDown}
      />,
    );
    [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ].forEach(([cx, cy], i) =>
      handles.push(
        <circle
          key={`rect-corner-${i}`}
          cx={cx}
          cy={cy}
          r={6}
          fill={drag?.kind === "rectScale" ? "#ffd400" : "#3a86e8"}
          stroke="#fff"
          className={styles.gizmoHandle}
          data-kind="rectScale"
          data-axis={0}
          onPointerDown={onHandleDown}
        />,
      ),
    );
  }

  if (vertexMode) {
    // V を押している間: 画面全体でつかむ（つかんだ頂点・吸い付く先を印で出す）
    handles.push(
      <rect
        key="vertex-capture"
        x={0}
        y={0}
        width={width}
        height={height}
        fill="transparent"
        className={styles.gizmoHandle}
        onPointerDown={onVertexDown}
      />,
    );
    const src = vertex.source ? P(vertex.source) : null;
    const dst = vertex.target ? P(vertex.target) : null;
    if (src) handles.push(<rect key="vsrc" x={src.x - 5} y={src.y - 5} width={10} height={10} fill="none" stroke="#ffd400" strokeWidth={2} />);
    if (dst) handles.push(<rect key="vdst" x={dst.x - 5} y={dst.y - 5} width={10} height={10} fill="#ffd400" stroke="#333" />);
    if (src && dst) handles.push(<line key="vline" x1={src.x} y1={src.y} x2={dst.x} y2={dst.y} stroke="#ffd400" strokeDasharray="4 3" />);
  }

  // 位置の取っ手（Viewpoint など）。視点の道具のときも出す（値を合わせる作業でよく使う）
  if (handlesInfo && !vertexMode) {
    handlesInfo.handles.forEach((h, i) => {
      const w = drag?.kind === "handle" && drag.axisIndex === i ? handleWorld(drag) : h.world;
      const p = P(w);
      if (!p) return;
      const active = drag?.kind === "handle" && drag.axisIndex === i;
      handles.push(
        <g key={`point-${i}`} className={styles.gizmoHandle} onPointerDown={onPointHandleDown(i)}>
          <circle cx={p.x} cy={p.y} r={14} fill="transparent" />
          <circle cx={p.x} cy={p.y} r={7} fill={active ? "#ffd400" : "#5a9bff"} stroke="#fff" strokeWidth={1.5} />
          <text x={p.x + 10} y={p.y - 10} className={styles.gizmoLabel}>
            {h.label}
          </text>
        </g>,
      );
    });
  }

  if (tool === "view" && handles.length === 0) return null;
  const labelAt = o ?? { x: 12, y: 24 };

  return (
    <>
      <svg ref={svgRef} className={styles.gizmoLayer} width={width} height={height}>
        {handles}
        {drag && drag.kind !== "handle" && shown.label && (
          <text x={labelAt.x + 12} y={labelAt.y - 12} className={styles.gizmoLabel}>
            {shown.label}
          </text>
        )}
        {busy && (
          <text x={labelAt.x + 12} y={labelAt.y - 12} className={styles.gizmoLabel}>
            {t("gizmo.applying")}
          </text>
        )}
        {vertexMode && !drag && (
          <text x={12} y={height - 12} className={styles.gizmoLabel}>
            {t("gizmo.vertex_hint")}
          </text>
        )}
      </svg>
      {error ? (
        <div className={styles.gizmoError}>
          <ErrorNotice error={error} />
        </div>
      ) : null}
    </>
  );
}
