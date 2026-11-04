"use client";

import { useEffect, useRef, useState } from "react";
import type { PreviewPose } from "@/lib/types";
import { submitApplyEditJob } from "@/lib/api";
import { awaitJobDone } from "@/lib/jobs";
import { notifyUnityContentChanged } from "@/lib/events";
import {
  add,
  cameraOf,
  dot,
  eulerFromQuat,
  fmt3,
  mulv,
  project,
  quatAxisAngle,
  quatFromEuler,
  quatInv,
  quatMul,
  rotate,
  scale,
  viewDepthOf,
  worldLengthForPixels,
  worldOf,
  type Camera,
  type Quat,
  type Vec3,
} from "@/lib/gizmo-math";
import { useHierarchy } from "../context/HierarchyContext";
import { useAutoPreview } from "../context/AutoPreviewContext";
import { useHistory } from "../context/HistoryContext";
import { useT } from "../context/LocaleContext";
import { ErrorNotice } from "./ErrorNotice";
import { snapTo, type SceneViewOptions } from "@/lib/sceneView";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Scene のギズモ（Unity と同じ W 移動 / E 回転 / R 拡大）。プレビューの絵の上に重ねる。
//
// 位置・回転・拡大率は Hierarchy のローカルの値から組み立て、プレビューのカメラで投影する
// （lib/gizmo-math.ts）。引いている間はギズモだけが動き、放したら Inspector の保存と同じ
// apply-edit で書き込む（操作履歴に残る）。プレビューは撮り直しで追いつく。
// ---------------------------------------------------------------------------

export type GizmoTool = "view" | "move" | "rotate" | "scale";

const TRANSFORM_TYPE_ID = "UnityEngine.Transform, UnityEngine.CoreModule";
const GIZMO_PX = 90;
const AXES: { axis: Vec3; color: string; name: "x" | "y" | "z" }[] = [
  { axis: [1, 0, 0], color: "#e8433a", name: "x" },
  { axis: [0, 1, 0], color: "#7bc043", name: "y" },
  { axis: [0, 0, 1], color: "#3a86e8", name: "z" },
];

type Drag = {
  kind: "move" | "rotate" | "scale" | "scaleAll";
  axisIndex: number;
  startX: number;
  startY: number;
  curX: number;
  curY: number;
  /** Ctrl（⌘）を押している（スナップがオフでも刻みに合わせる。Unity と同じ） */
  ctrl: boolean;
};

export function SceneGizmo({
  pose,
  width,
  height,
  tool,
  snap,
}: {
  /** スナップ（Scene の「表示」）。無ければ丸めない */
  snap?: SceneViewOptions;
  pose: PreviewPose | null;
  /** 重ねる絵の画面上の大きさ */
  width: number;
  height: number;
  tool: GizmoTool;
}) {
  const t = useT();
  const { roots, selectedNode, dumpedScenePath, dumpedPrefabPath, pendingEdits } = useHierarchy();
  const { requestRecapture } = useAutoPreview();
  const { bumpHistory } = useHistory();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  /** 引いている最中の値（window の受け口から読む） */
  const dragRef = useRef<Drag | null>(null);
  /** 放したときの書き込み（つかんだ時点の値で作っておく） */
  const finishRef = useRef<((d: Drag) => void) | null>(null);
  const dragging = drag !== null;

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

  if (tool === "view" || !pose || !selectedNode || !roots || width < 10 || height < 10) return null;
  const world = worldOf(roots, selectedNode.id);
  if (!world) return null;
  const cam: Camera = cameraOf(pose, width, height);
  const node = selectedNode;
  const localRot = quatFromEuler(node.rotation);

  // ---- 引いている間の見た目（ゴースト）と、書き込む値 -----------------------------

  const origin0 = project(cam, world.self.position);
  if (!origin0) return null;
  const L = worldLengthForPixels(cam, origin0.z, GIZMO_PX);

  /** 軸 d（世界）に沿った、画面上のドラッグ量を世界の長さに直す */
  const alongAxis = (d: Vec3, dx: number, dy: number): number => {
    const a = project(cam, world.self.position);
    const b = project(cam, add(world.self.position, scale(d, L)));
    if (!a || !b) return 0;
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const len2 = sx * sx + sy * sy;
    if (len2 < 1) return 0;
    return ((dx * sx + dy * sy) / len2) * L;
  };

  /** 物自身の軸（世界の向き） */
  const localAxisWorld = (i: number): Vec3 => rotate(world.self.rotation, AXES[i].axis);

  type Result = { position: Vec3; rotation: Quat; scale: Vec3; label: string; edit?: { path: string; type: string; value: string } };
  const result = (d: Drag): Result => {
    const dx = d.curX - d.startX;
    const dy = d.curY - d.startY;
    const snapping = !!snap && (snap.snap || d.ctrl);
    if (d.kind === "move") {
      const dir = AXES[d.axisIndex].axis;
      const tw = snapping ? snapTo(alongAxis(dir, dx, dy), snap!.snapMove) : alongAxis(dir, dx, dy);
      const worldPos = add(world.self.position, scale(dir, tw));
      // 親から見た値に直す（親の回転を戻し、親の拡大率で割る）
      const deltaLocal = rotate(quatInv(world.parent.rotation), scale(dir, tw));
      const ps = world.parent.scale;
      const local: Vec3 = [
        node.position[0] + deltaLocal[0] / (ps[0] || 1),
        node.position[1] + deltaLocal[1] / (ps[1] || 1),
        node.position[2] + deltaLocal[2] / (ps[2] || 1),
      ];
      return {
        position: worldPos,
        rotation: world.self.rotation,
        scale: world.self.scale,
        label: `${AXES[d.axisIndex].name.toUpperCase()} ${tw >= 0 ? "+" : ""}${tw.toFixed(3)}`,
        edit: { path: "m_LocalPosition", type: "Vector3", value: fmt3(local) },
      };
    }
    if (d.kind === "rotate") {
      // 画面上で、中心から見たマウスの角度の変わり方を回した角度にする（Unity と同じ）
      const a0 = Math.atan2(d.startY - origin0.y, d.startX - origin0.x);
      const a1 = Math.atan2(d.curY - origin0.y, d.curX - origin0.x);
      let deg = ((a1 - a0) * 180) / Math.PI;
      deg = ((deg + 540) % 360) - 180;
      // 軸がカメラの方を向いているかで回る向きが逆になる
      const sign = viewDepthOf(cam, localAxisWorld(d.axisIndex)) > 0 ? 1 : -1;
      const angle = snapping ? snapTo(-deg * sign, snap!.snapRotate) : -deg * sign;
      const newLocal = quatMul(localRot, quatAxisAngle(AXES[d.axisIndex].axis, angle));
      return {
        position: world.self.position,
        rotation: quatMul(world.self.rotation, quatAxisAngle(AXES[d.axisIndex].axis, angle)),
        scale: world.self.scale,
        label: `${AXES[d.axisIndex].name.toUpperCase()} ${angle >= 0 ? "+" : ""}${angle.toFixed(1)}°`,
        edit: { path: "m_LocalRotation", type: "Quaternion", value: fmt3(eulerFromQuat(newLocal)) },
      };
    }
    // 拡大: 軸に沿って（1軸）、または中心の箱で全体を
    let factor: Vec3 = [1, 1, 1];
    if (d.kind === "scaleAll") {
      let f = Math.max(0.01, 1 + (dx - dy) / 150);
      if (snapping) f = Math.max(snap!.snapScale, snapTo(f, snap!.snapScale));
      factor = [f, f, f];
    } else {
      const tw = alongAxis(localAxisWorld(d.axisIndex), dx, dy);
      let f = Math.max(0.01, 1 + tw / L);
      if (snapping) f = Math.max(snap!.snapScale, snapTo(f, snap!.snapScale));
      factor = [1, 1, 1];
      factor[d.axisIndex] = f;
    }
    const local = mulv(node.scale, factor);
    return {
      position: world.self.position,
      rotation: world.self.rotation,
      scale: mulv(world.self.scale, factor),
      label: d.kind === "scaleAll" ? `× ${factor[0].toFixed(3)}` : `${AXES[d.axisIndex].name.toUpperCase()} × ${factor[d.axisIndex].toFixed(3)}`,
      edit: { path: "m_LocalScale", type: "Vector3", value: fmt3(local) },
    };
  };

  const shown = drag ? result(drag) : { position: world.self.position, rotation: world.self.rotation, scale: world.self.scale, label: "" };
  const o = project(cam, shown.position);
  if (!o) return null;

  // ---- 押す・引く・放す --------------------------------------------------------

  const svgPoint = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** 取っ手を押した（どの取っ手かは data-kind / data-axis に入れてある） */
  const onHandleDown = (e: React.PointerEvent<SVGElement>) => {
    const kind = e.currentTarget.dataset.kind as Drag["kind"];
    const axisIndex = Number(e.currentTarget.dataset.axis ?? 0);
    // 視点の操作（下の枠）に渡さない
    e.stopPropagation();
    e.preventDefault();
    if (busy) return;
    if (pendingEdits.size > 0) {
      setError(new Error(t("gizmo.unsaved_edits")));
      return;
    }
    setError(null);
    const p = svgPoint(e);
    const first: Drag = { kind, axisIndex, startX: p.x, startY: p.y, curX: p.x, curY: p.y, ctrl: e.ctrlKey || e.metaKey };
    dragRef.current = first;
    finishRef.current = commit;
    setDrag(first);
  };

  /** 放した: 書き込む（Inspector の保存と同じ apply-edit。操作履歴に残る） */
  const commit = (d: Drag) => {
    const r = result(d);
    const moved = Math.hypot(d.curX - d.startX, d.curY - d.startY) > 2;
    if (!moved || !r.edit) return;
    setBusy(true);
    void (async () => {
      try {
        const job = await submitApplyEditJob(
          node.id,
          [{ componentIndex: 0, expectedTypeId: TRANSFORM_TYPE_ID, ...r.edit! }],
          dumpedScenePath ?? undefined,
          dumpedPrefabPath ?? undefined,
          t("gizmo.job_label", { name: node.name, what: r.label }),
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

  // ---- 描く --------------------------------------------------------------------

  const P = (v: Vec3) => project(cam, v);
  const handles: React.ReactNode[] = [];
  const Lw = worldLengthForPixels(cam, o.z, GIZMO_PX);

  if (tool === "move" || tool === "scale") {
    AXES.forEach((a, i) => {
      const dir = tool === "move" ? a.axis : rotate(shown.rotation, a.axis);
      const tip = P(add(shown.position, scale(dir, Lw)));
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
          data-kind="scaleAll" data-axis={0} onPointerDown={onHandleDown}
        />,
      );
    }
  }

  if (tool === "rotate") {
    AXES.forEach((a, i) => {
      const axisW = rotate(shown.rotation, a.axis);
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
        const p = P(add(shown.position, add(scale(u, Math.cos(th) * Lw), scale(v, Math.sin(th) * Lw))));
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

  return (
    <>
      <svg
        ref={svgRef}
        className={styles.gizmoLayer}
        width={width}
        height={height}
      >
        {handles}
        {drag && (
          <text x={o.x + 12} y={o.y - 12} className={styles.gizmoLabel}>
            {shown.label}
          </text>
        )}
        {busy && (
          <text x={o.x + 12} y={o.y - 12} className={styles.gizmoLabel}>
            {t("gizmo.applying")}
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
