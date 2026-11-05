"use client";

import { useEffect, useState } from "react";

// ---------------------------------------------------------------------------
// Scene の表示（Unity の Scene ビューの上の「描き方」「グリッド」「空」と、ギズモのスナップ）。
// 見ている人ごとの好みとして端末に覚える。描き方・グリッド・空は Unity に頼む絵に効き、
// スナップはギズモで動かした値を丸める（Ctrl・⌘ を押している間も丸める。Unity と同じ）
// ---------------------------------------------------------------------------

export type SceneDrawMode = "shaded" | "wire" | "shadedWire";
/** ギズモ（コライダー・ライトの範囲・PhysBone など）を描く物。Unity と同じく既定は選んでいる物 */
export type SceneGizmoMode = "selected" | "all" | "off";

export type SceneViewOptions = {
  drawMode: SceneDrawMode;
  grid: boolean;
  skybox: boolean;
  gizmos: SceneGizmoMode;
  /** ギズモの軸を世界の向きにする（Unity の Global。false は Local） */
  globalSpace: boolean;
  /** ギズモを Renderer の範囲の中心に置く（Unity の Center。false は Pivot） */
  pivotCenter: boolean;
  snap: boolean;
  /** スナップの刻み（移動 m・回転 度・拡大の倍率） */
  snapMove: number;
  snapRotate: number;
  snapScale: number;
};

export const DEFAULT_SCENE_VIEW: SceneViewOptions = {
  drawMode: "shaded",
  grid: false,
  skybox: true,
  gizmos: "selected",
  globalSpace: false,
  pivotCenter: false,
  snap: false,
  snapMove: 0.25,
  snapRotate: 15,
  snapScale: 0.1,
};

const KEY = "unibridge.scene.view";
const listeners = new Set<(v: SceneViewOptions) => void>();

export function readSceneView(): SceneViewOptions {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SCENE_VIEW;
    const v = JSON.parse(raw) as Partial<SceneViewOptions>;
    const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : d);
    return {
      drawMode: v.drawMode === "wire" || v.drawMode === "shadedWire" ? v.drawMode : "shaded",
      grid: v.grid === true,
      skybox: v.skybox !== false,
      gizmos: v.gizmos === "all" || v.gizmos === "off" ? v.gizmos : "selected",
      globalSpace: v.globalSpace === true,
      pivotCenter: v.pivotCenter === true,
      snap: v.snap === true,
      snapMove: num(v.snapMove, DEFAULT_SCENE_VIEW.snapMove),
      snapRotate: num(v.snapRotate, DEFAULT_SCENE_VIEW.snapRotate),
      snapScale: num(v.snapScale, DEFAULT_SCENE_VIEW.snapScale),
    };
  } catch {
    return DEFAULT_SCENE_VIEW;
  }
}

export function writeSceneView(v: SceneViewOptions): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // 覚えられなくても、この画面の間は効く
  }
  for (const l of listeners) l(v);
}

/** Unity に渡す表示の指定（backend の sceneViewFlags と同じ語）。ふつうなら空 */
export function sceneViewFlags(v: SceneViewOptions): string {
  const flags: string[] = [];
  if (v.drawMode === "wire") flags.push("wire");
  if (v.drawMode === "shadedWire") flags.push("shadedWire");
  if (v.grid) flags.push("grid");
  if (!v.skybox) flags.push("noSkybox");
  if (v.gizmos === "selected") flags.push("gizmos");
  if (v.gizmos === "all") flags.push("gizmosAll");
  return flags.sort().join(",");
}

/** いまの表示の指定（撮影の仕事など、描くたびに読むところ用） */
export function currentSceneViewFlags(): string {
  if (typeof window === "undefined") return "";
  return sceneViewFlags(readSceneView());
}

export function useSceneView(): [SceneViewOptions, (v: SceneViewOptions) => void] {
  const [v, setV] = useState<SceneViewOptions>(DEFAULT_SCENE_VIEW);
  useEffect(() => {
    const timer = window.setTimeout(() => setV(readSceneView()), 0);
    listeners.add(setV);
    return () => {
      window.clearTimeout(timer);
      listeners.delete(setV);
    };
  }, []);
  return [v, writeSceneView];
}

/** 値を刻みに丸める */
export function snapTo(value: number, step: number): number {
  if (!(step > 0)) return value;
  return Math.round(value / step) * step;
}
