import type { PropertyEntry } from "./types";
// ---------------------------------------------------------------------------
// Animator・Animation・Timeline のパネルが読む中身（backend の /api/animation、
// Unity 側は UnibridgeAnimation.cs）。読むだけ
// ---------------------------------------------------------------------------

export type AnimSource = { label: string; assetPath: string; name: string };

export type AnimParam = {
  name: string;
  type: "Float" | "Int" | "Bool" | "Trigger" | string;
  defaultFloat: number;
  defaultInt: number;
  defaultBool: boolean;
};

export type AnimCondition = { parameter: string; mode: string; threshold: number };

export type AnimTransition = {
  toKind: "state" | "machine" | "exit" | "";
  toId: string;
  toName: string;
  conditions: AnimCondition[];
  hasExitTime: boolean;
  exitTime: number;
  duration: number;
  fixedDuration: boolean;
  mute: boolean;
  solo: boolean;
};

export type AnimState = {
  id: string;
  name: string;
  x: number;
  y: number;
  motion: string;
  motionKind: "" | "AnimationClip" | "BlendTree";
  motionPath: string;
  speed: number;
  speedParameter: string;
  tag: string;
  writeDefaults: boolean;
  isDefault: boolean;
  behaviours: string[];
  /** Behaviour の中身（型と欄） */
  behaviourDetails?: AnimBehaviour[];
  /** モーションがブレンドツリーなら、その id（AnimatorDump.blendTrees を引く） */
  blendTreeId?: string;
  transitions: AnimTransition[];
};

export type AnimBehaviour = { typeName: string; fullTypeName: string; properties: PropertyEntry[] };

export type AnimBlendChild = {
  motion: string;
  motionKind: "" | "AnimationClip" | "BlendTree";
  motionPath: string;
  treeId: string;
  threshold: number;
  x: number;
  y: number;
  timeScale: number;
  directParameter: string;
};

export type AnimBlendTree = {
  id: string;
  name: string;
  blendType: string;
  blendParameter: string;
  blendParameterY: string;
  children: AnimBlendChild[];
};

export type AnimMachine = {
  id: string;
  name: string;
  parentId: string;
  entryX: number;
  entryY: number;
  anyX: number;
  anyY: number;
  exitX: number;
  exitY: number;
  parentX: number;
  parentY: number;
  defaultStateId: string;
  states: AnimState[];
  machines: { id: string; name: string; x: number; y: number }[];
  anyTransitions: AnimTransition[];
  entryTransitions: AnimTransition[];
  machineTransitions: { fromId: string; transition: AnimTransition }[];
  behaviours: string[];
  behaviourDetails?: AnimBehaviour[];
};

export type AnimLayer = {
  name: string;
  defaultWeight: number;
  blendingMode: string;
  syncedLayerIndex: number;
  ikPass: boolean;
  avatarMask: string;
  avatarMaskPath?: string;
  rootMachineId: string;
  machines: AnimMachine[];
};

export type AnimatorDump = {
  ok: boolean;
  targetName?: string;
  sources: AnimSource[];
  sourceIndex: number;
  controllerName?: string;
  controllerPath?: string;
  parameters?: AnimParam[];
  layers?: AnimLayer[];
  clips?: { name: string; assetPath: string; length: number }[];
  blendTrees?: AnimBlendTree[];
  /** 足せる Behaviour の型 */
  behaviourTypes?: { name: string; fullName: string }[];
};

export type AnimCurve = {
  path: string;
  type: string;
  property: string;
  isObject: boolean;
  times: number[];
  values: number[];
  objects: string[];
};

export type AnimClipDump = {
  ok: boolean;
  name: string;
  assetPath: string;
  length: number;
  frameRate: number;
  loop: boolean;
  legacy: boolean;
  truncated: boolean;
  curves: AnimCurve[];
  events: number[];
};

export type TimelineDump = {
  ok: boolean;
  targetName?: string;
  assetName?: string;
  assetPath?: string;
  hasDirector: boolean;
  duration: number;
  frameRate: number;
  time: number;
  tracks: {
    name: string;
    type: string;
    muted: boolean;
    locked: boolean;
    depth: number;
    binding: string;
    clips: { name: string; start: number; duration: number; assetType: string }[];
  }[];
};

/** Animator の図からクリップを開くとき、Animation パネルに知らせる */
const OPEN_CLIP_EVENT = "unibridge:open-animation-clip";

/**
 * ★Animation パネルがまだ無いときは、開いてから読み込まれるまでの間に知らせが来て落ちていた。
 *   控えておき、パネルが聞き始めたときに渡す
 */
let pendingClip: string | null = null;

export function requestOpenClip(assetPath: string): void {
  pendingClip = assetPath;
  window.dispatchEvent(new CustomEvent(OPEN_CLIP_EVENT, { detail: assetPath }));
}

export function onOpenClip(handler: (assetPath: string) => void): () => void {
  if (pendingClip) {
    const p = pendingClip;
    pendingClip = null;
    queueMicrotask(() => handler(p));
  }
  const fn = (e: Event) => {
    pendingClip = null;
    handler((e as CustomEvent<string>).detail);
  };
  window.addEventListener(OPEN_CLIP_EVENT, fn);
  return () => window.removeEventListener(OPEN_CLIP_EVENT, fn);
}
