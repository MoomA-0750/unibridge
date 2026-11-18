/**
 * プレビューの視点（軌道カメラ）の計算。
 *
 * **視点を持っているのはこちら側で、Unityは受け取って描くだけ。**
 * Unityに持たせると、ドメインリロードや常駐の起動し直しで消えて、
 * 画面が指している視点と実際に描かれる視点が食い違う。
 *
 * 向きの決め方はUnityに合わせる（`Quaternion.Euler(pitch, yaw, 0)`）。
 * ここでの計算とUnity側の `ApplyPose` は同じものを表していなければならない。
 */

import type { PreviewPose } from "./types";

/** プレビュー専用カメラの画角。Unity側の `EnsurePreviewCamera` と揃える */
const FIELD_OF_VIEW = 60;

/** 近づきすぎ・離れすぎで何も見えなくなるのを防ぐ */
const MIN_DISTANCE = 0.05;
const MAX_DISTANCE = 500;

/** 見上げ・見下ろしの限界。±90を許すと真上で向きが飛ぶ */
const MAX_PITCH = 89;

type Vec3 = [number, number, number];

const rad = (deg: number) => (deg * Math.PI) / 180;

/** カメラの前・右・上（Unityの `Quaternion.Euler(pitch, yaw, 0)` と同じ並び） */
function axes(pose: PreviewPose): { forward: Vec3; right: Vec3; up: Vec3 } {
  const cp = Math.cos(rad(pose.pitch));
  const sp = Math.sin(rad(pose.pitch));
  const cy = Math.cos(rad(pose.yaw));
  const sy = Math.sin(rad(pose.yaw));

  return {
    forward: [sy * cp, -sp, cy * cp],
    right: [cy, 0, -sy],
    up: [sy * sp, cp, cy * sp],
  };
}

/** カメラの位置（注視点から前方向に距離のぶん下がったところ） */
export function cameraPosition(pose: PreviewPose): Vec3 {
  const { forward } = axes(pose);
  return [
    pose.targetX - forward[0] * pose.distance,
    pose.targetY - forward[1] * pose.distance,
    pose.targetZ - forward[2] * pose.distance,
  ];
}

const clampPitch = (v: number) => Math.min(MAX_PITCH, Math.max(-MAX_PITCH, v));
const clampDistance = (v: number) =>
  Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, v));

/**
 * 同じ視点とみなせるか。
 * 「自動フレーミングのままか、ユーザーが動かしたあとか」の判定に使う
 * （動かしていないのに「フレームに合わせる」を出しても押す意味がない）。
 */
export function samePose(a: PreviewPose | null, b: PreviewPose | null): boolean {
  if (a === null || b === null) return a === b;
  const near = (x: number, y: number) => Math.abs(x - y) < 1e-3;
  return (
    near(a.targetX, b.targetX) &&
    near(a.targetY, b.targetY) &&
    near(a.targetZ, b.targetZ) &&
    near(a.yaw, b.yaw) &&
    near(a.pitch, b.pitch) &&
    near(a.distance, b.distance) &&
    !!a.ortho === !!b.ortho
  );
}

/** 注視点を中心に回り込む（1画素あたり0.4度） */
export function orbit(pose: PreviewPose, dx: number, dy: number): PreviewPose {
  return {
    ...pose,
    yaw: pose.yaw + dx * 0.4,
    pitch: clampPitch(pose.pitch + dy * 0.4),
  };
}

/**
 * 見回す（カメラの位置を変えずに向きだけ変える）。
 * 注視点はカメラの前方の同じ距離のところへ付いていく。
 */
export function look(pose: PreviewPose, dx: number, dy: number): PreviewPose {
  const eye = cameraPosition(pose);
  const turned: PreviewPose = {
    ...pose,
    yaw: pose.yaw + dx * 0.2,
    pitch: clampPitch(pose.pitch + dy * 0.2),
  };
  const { forward } = axes(turned);
  return {
    ...turned,
    targetX: eye[0] + forward[0] * pose.distance,
    targetY: eye[1] + forward[1] * pose.distance,
    targetZ: eye[2] + forward[2] * pose.distance,
  };
}

/**
 * 平行移動。**掴んだものが指に付いてくる**ように動かす。
 * 1画素あたりの移動量は距離と画角で決まる（遠くにいるほど大きく動く）。
 */
export function pan(
  pose: PreviewPose,
  dx: number,
  dy: number,
  viewportHeight: number
): PreviewPose {
  const perPixel =
    (2 * pose.distance * Math.tan(rad(FIELD_OF_VIEW) / 2)) /
    Math.max(viewportHeight, 1);
  const { right, up } = axes(pose);
  return {
    ...pose,
    targetX: pose.targetX + (-right[0] * dx + up[0] * dy) * perPixel,
    targetY: pose.targetY + (-right[1] * dx + up[1] * dy) * perPixel,
    targetZ: pose.targetZ + (-right[2] * dx + up[2] * dy) * perPixel,
  };
}

/** 拡縮（1より小さいと近づく） */
export function zoom(pose: PreviewPose, factor: number): PreviewPose {
  return { ...pose, distance: clampDistance(pose.distance * factor) };
}

/**
 * 前後左右に歩く（本家Unity寄りの操作系のWASD）。
 * 注視点ごと動かすので、向きは変わらない。
 */
export function fly(
  pose: PreviewPose,
  forwardAmount: number,
  rightAmount: number,
  upAmount: number
): PreviewPose {
  const { forward, right, up } = axes(pose);
  // 1歩の大きさは距離に比例させる（近くを見ている時に飛びすぎない）
  const step = pose.distance * 0.08;
  return {
    ...pose,
    targetX:
      pose.targetX +
      (forward[0] * forwardAmount + right[0] * rightAmount + up[0] * upAmount) * step,
    targetY:
      pose.targetY +
      (forward[1] * forwardAmount + right[1] * rightAmount + up[1] * upAmount) * step,
    targetZ:
      pose.targetZ +
      (forward[2] * forwardAmount + right[2] * rightAmount + up[2] * upAmount) * step,
  };
}

/**
 * 水平に歩く（Scene の矢印キー。Unity と同じく、見下ろしていても高さは変えない）。
 * 量は fly と同じ単位（1 で距離の 8%）
 */
export function walk(pose: PreviewPose, forwardAmount: number, rightAmount: number): PreviewPose {
  const sy = Math.sin(rad(pose.yaw));
  const cy = Math.cos(rad(pose.yaw));
  const step = pose.distance * 0.08;
  return {
    ...pose,
    targetX: pose.targetX + (sy * forwardAmount + cy * rightAmount) * step,
    targetZ: pose.targetZ + (cy * forwardAmount - sy * rightAmount) * step,
  };
}
