/**
 * Scene のギズモの計算。Unity と同じ決まりで、ローカルの値（Hierarchy の位置・回転・拡大率）から
 * ワールドの位置と向きを組み立て、プレビューのカメラで画面に投影する。
 *
 * - 回転は Unity の Euler（度）。Quaternion.Euler(x, y, z) = Y回転 * X回転 * Z回転
 * - プレビューのカメラ: 縦の画角 60 度、向き Euler(pitch, yaw, 0)、
 *   位置 = 注視点 - 向き * (0, 0, 1) * 距離（UnibridgeTools.ApplyPose と同じ）
 * - Unity のカメラは +Z を向き、+Y が上
 */
import type { GameObjectNode, PreviewPose } from "./types";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w

const DEG = Math.PI / 180;
export const PREVIEW_FOV_DEG = 60;

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const mulv = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export const quatInv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function quatAxisAngle(axis: Vec3, deg: number): Quat {
  const [x, y, z] = norm(axis);
  const h = (deg * DEG) / 2;
  const s = Math.sin(h);
  return [x * s, y * s, z * s, Math.cos(h)];
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const p: Quat = [v[0], v[1], v[2], 0];
  const r = quatMul(quatMul(q, p), quatInv(q));
  return [r[0], r[1], r[2]];
}

/** Unity の Quaternion.Euler(x, y, z)（度） */
export function quatFromEuler(e: Vec3): Quat {
  const qx = quatAxisAngle([1, 0, 0], e[0]);
  const qy = quatAxisAngle([0, 1, 0], e[1]);
  const qz = quatAxisAngle([0, 0, 1], e[2]);
  return quatMul(quatMul(qy, qx), qz);
}

/** Unity の Quaternion.eulerAngles（度、0〜360） */
export function eulerFromQuat(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  const sinX = Math.max(-1, Math.min(1, 2 * (w * x - y * z)));
  let ex = Math.asin(sinX);
  let ey: number;
  let ez: number;
  if (Math.abs(sinX) > 0.9999) {
    // 真上・真下を向いたとき（Y と Z が同じ軸になる）。Z を 0 に寄せる
    ey = Math.atan2(2 * (w * y - x * z), 1 - 2 * (y * y + z * z));
    ez = 0;
  } else {
    ey = Math.atan2(2 * (w * y + x * z), 1 - 2 * (x * x + y * y));
    ez = Math.atan2(2 * (w * z + x * y), 1 - 2 * (x * x + z * z));
  }
  const wrap = (r: number) => {
    let d = r / DEG;
    d = ((d % 360) + 360) % 360;
    return Math.abs(d - 360) < 1e-4 ? 0 : d;
  };
  ex = wrap(ex);
  return [ex, wrap(ey), wrap(ez)];
}

export type WorldTransform = {
  position: Vec3;
  rotation: Quat;
  /** 拡大率（傾き無しとして親から掛け合わせたもの。Unity の lossyScale 相当） */
  scale: Vec3;
};

const IDENTITY: WorldTransform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/** 親の世界の変換に、子のローカルの値を重ねる */
export function compose(parent: WorldTransform, node: GameObjectNode): WorldTransform {
  return {
    position: add(parent.position, rotate(parent.rotation, mulv(parent.scale, node.position))),
    rotation: quatMul(parent.rotation, quatFromEuler(node.rotation)),
    scale: mulv(parent.scale, node.scale),
  };
}

/** ルートから id の物までの道筋（見つからなければ null） */
export function pathTo(roots: GameObjectNode[], id: string): GameObjectNode[] | null {
  for (const n of roots) {
    if (n.id === id) return [n];
    const sub = pathTo(n.children, id);
    if (sub) return [n, ...sub];
  }
  return null;
}

/** 物の親の世界の変換と、物自身の世界の変換 */
export function worldOf(roots: GameObjectNode[], id: string): { parent: WorldTransform; self: WorldTransform } | null {
  const path = pathTo(roots, id);
  if (!path) return null;
  let parent = IDENTITY;
  for (let i = 0; i < path.length - 1; i++) parent = compose(parent, path[i]);
  return { parent, self: compose(parent, path[path.length - 1]) };
}

export type Camera = {
  position: Vec3;
  rotation: Quat;
  width: number;
  height: number;
  /** 平行投影のときの写る高さの半分（透視なら null）。Unity 側と同じく distance * tan(画角/2) */
  orthoHalfHeight: number | null;
};

export function cameraOf(pose: PreviewPose, width: number, height: number): Camera {
  const rotation = quatFromEuler([pose.pitch, pose.yaw, 0]);
  const forward = rotate(rotation, [0, 0, 1]);
  const target: Vec3 = [pose.targetX, pose.targetY, pose.targetZ];
  return {
    position: sub(target, scale(forward, pose.distance)),
    rotation,
    width,
    height,
    orthoHalfHeight: pose.ortho ? pose.distance * Math.tan((PREVIEW_FOV_DEG * DEG) / 2) : null,
  };
}

/** 世界の点を画面の座標へ（カメラの後ろなら null）。z はカメラからの奥行き */
export function project(cam: Camera, p: Vec3): { x: number; y: number; z: number } | null {
  const c = rotate(quatInv(cam.rotation), sub(p, cam.position));
  if (c[2] <= 0.001) return null;
  if (cam.orthoHalfHeight !== null) {
    // 平行投影: 奥行きで縮めない
    const aspect = cam.width / cam.height;
    const nx = c[0] / (cam.orthoHalfHeight * aspect);
    const ny = c[1] / cam.orthoHalfHeight;
    return { x: ((nx + 1) / 2) * cam.width, y: (1 - (ny + 1) / 2) * cam.height, z: c[2] };
  }
  const f = 1 / Math.tan((PREVIEW_FOV_DEG * DEG) / 2);
  const aspect = cam.width / cam.height;
  const nx = (c[0] * f) / aspect / c[2];
  const ny = (c[1] * f) / c[2];
  return { x: ((nx + 1) / 2) * cam.width, y: (1 - (ny + 1) / 2) * cam.height, z: c[2] };
}

/** 画面で px ピクセルになる、奥行き z での世界の長さ */
export function worldLengthForPixels(cam: Camera, z: number, px: number): number {
  if (cam.orthoHalfHeight !== null) return (px / cam.height) * 2 * cam.orthoHalfHeight;
  return (px / cam.height) * 2 * z * Math.tan((PREVIEW_FOV_DEG * DEG) / 2);
}

/** カメラから見た向き（カメラ座標の z。正ならカメラから遠ざかる向き） */
export function viewDepthOf(cam: Camera, dir: Vec3): number {
  return rotate(quatInv(cam.rotation), dir)[2];
}

/** 画面に入れる数値（Inspector の値と同じ「x,y,z」） */
export const fmt3 = (v: Vec3) => v.map((n) => Number(n.toFixed(5))).join(",");
