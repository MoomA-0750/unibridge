import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

// ---------------------------------------------------------------------------
// 頭に付ける物の合い具合（UnibridgeFit.cs の測った値）を、基準として残し、別のアバターでの値と比べる。
//
// ★「素のソルトではぴったり、おちびではずれている」を、Claude は毎回目で見て「合いました」としていた
//   （2026-11-18）。合っている状態の値を基準に残し、頭の大きさの比で割り戻して差を出す。
// 基準はプロジェクトごとに ~/.unibridge/fit-references/<プロジェクト>/<名前>.json
// ---------------------------------------------------------------------------

export type FitMeasure = {
  avatar: string;
  eyes: boolean;
  head: { heightMm: number; widthMm: number; depthMm: number };
  target: {
    path: string;
    minMm: number[];
    maxMm: number[];
    centerMm: number[];
    topGapMm: number;
    frontGapMm: number;
    backGapMm: number;
    leftGapMm: number;
    rightGapMm: number;
    hasBangs: boolean;
    bangsBottomMm: number;
    insideCount: number;
    insideRatio: number;
    insideDeepestMm: number;
    headBone: string;
    headBoneOffsetMm: number[];
  };
};

export type FitItem = { metric: string; currentMm: number; expectedMm: number; deltaMm: number; off: boolean };

const NAME = /^[\w.\-ぁ-んァ-ヶ一-龠ー]{1,60}$/u;

export function validReferenceName(name: string): boolean {
  return name !== "." && name !== ".." && !name.startsWith(".") && NAME.test(name);
}

function dirFor(projectId: string): string {
  return path.join(config.configDir, "fit-references", projectId || "_");
}

export function saveReference(projectId: string, name: string, m: FitMeasure): string {
  const dir = dirFor(projectId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify({ savedAt: new Date().toISOString(), measure: m }, null, 1));
  return file;
}

export function loadReference(projectId: string, name: string): { savedAt: string; measure: FitMeasure } | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dirFor(projectId), `${name}.json`), "utf-8"));
  } catch {
    return null;
  }
}

export function listReferences(projectId: string): string[] {
  try {
    return fs
      .readdirSync(dirFor(projectId))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5));
  } catch {
    return [];
  }
}

/**
 * 今の値と基準を比べる。比べるのは、両目の真ん中から見た付けた物の位置（てっぺん・前・後ろ・左右の端・中心・
 * 前髪の下端・中の頭の骨のずれ）。基準の mm は頭の幅の比で割り戻す（頭の大きいアバターでは位置も外へ出てよい）。
 * ★頭頂からの隙間で比べていたが、髪で隠れる頭のてっぺんの面が素体に無いアバター（おちびちゃんズ）では、
 *   頭頂が目の 28mm 上になり、割り戻しも隙間も当てにならなかった。幅は耳・頭頂に左右されない
 * 差が 2mm か頭の幅の 3% のどちらか大きい方を超えたら off
 */
export function compareFit(current: FitMeasure, reference: FitMeasure): { scale: number; tolerateMm: number; items: FitItem[]; offCount: number } {
  const k = reference.head.widthMm > 0 ? current.head.widthMm / reference.head.widthMm : 1;
  const tolerate = Math.max(2, current.head.widthMm * 0.03);
  const items: FitItem[] = [];
  const add = (metric: string, cur: number | undefined, ref: number | undefined) => {
    if (typeof cur !== "number" || typeof ref !== "number") return;
    const expected = ref * k;
    const delta = cur - expected;
    items.push({ metric, currentMm: round(cur), expectedMm: round(expected), deltaMm: round(delta), off: Math.abs(delta) > tolerate });
  };
  const c = current.target;
  const r = reference.target;
  add("top (highest point, above the eyes)", c.maxMm?.[1], r.maxMm?.[1]);
  if (c.hasBangs && r.hasBangs) add("bangsBottom (fringe bottom, above the eyes)", c.bangsBottomMm, r.bangsBottomMm);
  add("front (furthest forward)", c.maxMm?.[2], r.maxMm?.[2]);
  add("back (furthest back)", c.minMm?.[2], r.minMm?.[2]);
  add("left", c.minMm?.[0], r.minMm?.[0]);
  add("right", c.maxMm?.[0], r.maxMm?.[0]);
  ["x", "y", "z"].forEach((axis, i) => add(`center.${axis}`, c.centerMm?.[i], r.centerMm?.[i]));
  if (c.headBoneOffsetMm?.length === 3 && r.headBoneOffsetMm?.length === 3) {
    ["x", "y", "z"].forEach((axis, i) => add(`headBoneOffset.${axis}`, c.headBoneOffsetMm[i], r.headBoneOffsetMm[i]));
  }
  // 頭にめり込んでいる頂点の割合は mm ではないので、割合の差で見る（5 ポイント以上の増減を off）
  items.push({
    metric: "insideRatio(%)",
    currentMm: round(c.insideRatio * 100),
    expectedMm: round(r.insideRatio * 100),
    deltaMm: round((c.insideRatio - r.insideRatio) * 100),
    off: Math.abs(c.insideRatio - r.insideRatio) > 0.05,
  });
  return { scale: round(k, 3), tolerateMm: round(tolerate), items, offCount: items.filter((i) => i.off).length };
}

function round(v: number, d = 1): number {
  const f = 10 ** d;
  return Math.round(v * f) / f;
}
