"use client";

import type { PreviewPose } from "@/lib/types";
import { quatFromEuler, quatInv, rotate, type Vec3 } from "@/lib/gizmo-math";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Scene ビュー右上の向きのギズモ（Unity と同じ）。
//
// 今のカメラの向きで X・Y・Z の軸を描く。軸を押すとその側から見る向きになり、平行投影（Iso）に
// なる。真ん中を押すと透視（Persp）と平行（Iso）を切り替える。下に今の投影を出す。
// ---------------------------------------------------------------------------

type Axis = { key: string; dir: Vec3; label: string; color: string };

const AXES: Axis[] = [
  { key: "+x", dir: [1, 0, 0], label: "X", color: "#e2504c" },
  { key: "-x", dir: [-1, 0, 0], label: "", color: "#e2504c" },
  { key: "+y", dir: [0, 1, 0], label: "Y", color: "#7cc444" },
  { key: "-y", dir: [0, -1, 0], label: "", color: "#7cc444" },
  { key: "+z", dir: [0, 0, 1], label: "Z", color: "#3d8ee6" },
  { key: "-z", dir: [0, 0, -1], label: "", color: "#3d8ee6" },
];

/** 軸の側から原点を見る向き（カメラの yaw・pitch）。上下は今の yaw を保つ */
function snapFor(key: string, yaw: number): { yaw: number; pitch: number } {
  switch (key) {
    case "+x":
      return { yaw: -90, pitch: 0 };
    case "-x":
      return { yaw: 90, pitch: 0 };
    case "+z":
      return { yaw: 180, pitch: 0 };
    case "-z":
      return { yaw: 0, pitch: 0 };
    case "+y":
      return { yaw, pitch: 89 };
    default:
      return { yaw, pitch: -89 };
  }
}

const SIZE = 84;
const C = SIZE / 2;
const R = 26;

export function ViewGizmo({
  pose,
  onSnap,
  onToggleOrtho,
}: {
  pose: PreviewPose;
  onSnap: (yaw: number, pitch: number) => void;
  onToggleOrtho: () => void;
}) {
  const t = useT();
  const inv = quatInv(quatFromEuler([pose.pitch, pose.yaw, 0]));
  const snap = (key: string) => {
    const s = snapFor(key, pose.yaw);
    onSnap(s.yaw, s.pitch);
  };
  // カメラから見た軸の向き。z が小さい（手前）ものほど後に描いて上に重ねる
  const placed = AXES.map((a) => {
    const c = rotate(inv, a.dir);
    return { ...a, x: C + c[0] * R, y: C - c[1] * R, z: c[2] };
  }).sort((p, q) => q.z - p.z);

  return (
    <div className={styles.viewGizmo}>
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-label={t("viewgizmo.label")} role="group">
        {placed.map((a) =>
          a.label ? (
            <g key={a.key} className={styles.viewGizmoAxis} onClick={() => snap(a.key)}>
              <title>{t(`viewgizmo.${a.key}` as "viewgizmo.+x")}</title>
              <line x1={C} y1={C} x2={a.x} y2={a.y} stroke={a.color} strokeWidth={3} strokeLinecap="round" />
              <circle cx={a.x} cy={a.y} r={8} fill={a.color} />
              <text x={a.x} y={a.y + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#fff">
                {a.label}
              </text>
            </g>
          ) : (
            <g key={a.key} className={styles.viewGizmoAxis} onClick={() => snap(a.key)}>
              <title>{t(`viewgizmo.${a.key}` as "viewgizmo.+x")}</title>
              <circle cx={a.x} cy={a.y} r={5} fill="#9aa0a8" stroke={a.color} strokeWidth={1.5} />
            </g>
          ),
        )}
        <g className={styles.viewGizmoAxis} onClick={onToggleOrtho}>
          <title>{pose.ortho ? t("viewgizmo.to_persp") : t("viewgizmo.to_iso")}</title>
          <rect x={C - 6} y={C - 6} width={12} height={12} rx={2} fill="#d8dce2" stroke="#6b7280" strokeWidth={1} />
        </g>
      </svg>
      <button type="button" className={styles.viewGizmoMode} onClick={onToggleOrtho}>
        {pose.ortho ? t("viewgizmo.iso") : t("viewgizmo.persp")}
      </button>
    </div>
  );
}
