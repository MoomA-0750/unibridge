import type { ComponentDetail } from "./types";

// ---------------------------------------------------------------------------
// Inspector のコンポーネントのうち、Unity の描画を待たずに自前で描くもの
//
// ★Unity の描画は、届くまで（選び直し・書き換え・広げ縮め）古いまま出る。自前で描けば
//   Transform と同じく手に付いて動く。描けるのは2通り:
//   1. 既定の並び（エディターが GenericInspector）で、どの欄も自前の部品で描ける型。
//      Unity が判定して `ownable` を立てる（PropertyDrawer や Header などの飾りがあれば描かない）
//   2. `OWN_MIRRORS` に挙げた型。Unity が描いた行（見えないが Unity にはある）を上から読み、
//      値の分かる行は自前の欄で書き、分からない行は Unity の部品の状態を映して押すと Unity の
//      部品を押す。並びと条件付きの行（Light の種類で変わる欄など）は Unity と同じになり、
//      型ごとに書くのは「行のラベル → 値の場所」の食い違いだけで済む。ここに足すと範囲が広がる
// 見出し（折り畳み・有効のチェック・⋮）は Unity の描画のまま押す
// ---------------------------------------------------------------------------

export type OwnMirror = {
  /**
   * 行のラベル → 値の場所（ラベルが値の表示名と違うもの。同じなら書かなくてよい）。
   * 小さなラベルと欄が組で並ぶ行の欄は「行のラベル 小さなラベル」（"Clipping Planes Near"）
   */
  alias?: Record<string, string>;
  /** スライダーで出す値の範囲（値の場所 → [最小, 最大]）。Unity の行にスライダーがあるとき使う */
  ranges?: Record<string, [number, number]>;
};

/**
 * 型ごとに Unity の行を映して描くもの（typeId → 食い違いの表）。画面で並びを確かめた型だけを足す
 * （MA Parameters は表の形が崩れ、ConstantForce は UI Toolkit で描く数の欄が部品として届かないので入れていない。
 * ParticleSystem・TrailRenderer は中身（曲線）を入れ子まで取らせると Unity が固まったので入れていない。
 * LODGroup は LOD の帯が崩れ、Projector・Skybox は UI Toolkit の欄が届かないので入れていない。
 * 2026-11-03 夜に手元の Unity で確かめて、LineRenderer は Width の曲線が数字の羅列になり、TextMesh は Text の欄が出ず、
 * PlayableDirector・LensFlare・Grid は中身が空、VRCHeadChop は欄が崩れたので入れていない。Cloth は頂点ごとの配列が
 * 大きく ParticleSystem と同じく固まるおそれがあるので試していない。Canvas・Image など uGUI の型は RectTransform の物に
 * 付き、そもそも見出しを自前で描かない（ownBodies が効かない）ので入れていない）
 */
export const OWN_MIRRORS: Record<string, OwnMirror> = {
  "UnityEngine.Animator, UnityEngine.AnimationModule": {},
  "UnityEngine.MeshFilter, UnityEngine.CoreModule": {},
  "UnityEngine.MeshRenderer, UnityEngine.CoreModule": {
    alias: { "Anchor Override": "m_ProbeAnchor", "Dynamic Occlusion": "m_DynamicOccludee" },
  },
  "UnityEngine.SkinnedMeshRenderer, UnityEngine.CoreModule": {},
  "UnityEngine.Camera, UnityEngine.CoreModule": {
    alias: {
      "Field of View": "field of view",
      "Clipping Planes Near": "near clip plane",
      Far: "far clip plane",
      Size: "orthographic size",
    },
    ranges: { "field of view": [1, 179] },
  },
  "nadena.dev.modular_avatar.core.ModularAvatarMenuItem, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarMaterialSetter, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarBlendshapeSync, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarShapeChanger, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarObjectToggle, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarMenuInstaller, nadena.dev.modular-avatar.core": {},
  "VRC.SDK3.Dynamics.Constraint.Components.VRCParentConstraint, VRC.SDK3.Dynamics.Constraint": {},
  "VRC.SDK3.Dynamics.Constraint.Components.VRCRotationConstraint, VRC.SDK3.Dynamics.Constraint": {},
  "UnityEngine.AudioSource, UnityEngine.AudioModule": {},
  "UnityEngine.SphereCollider, UnityEngine.PhysicsModule": {},
  "UnityEngine.Animations.ParentConstraint, UnityEngine.AnimationModule": {},
  "UnityEngine.Animations.PositionConstraint, UnityEngine.AnimationModule": {},
  "UnityEngine.Animations.RotationConstraint, UnityEngine.AnimationModule": {},
  "VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBone, VRC.SDK3.Dynamics.PhysBone": {},
  "VRC.SDK3.Dynamics.Contact.Components.VRCContactReceiver, VRC.SDK3.Dynamics.Contact": {},
  "VRC.SDK3.Dynamics.Contact.Components.VRCContactSender, VRC.SDK3.Dynamics.Contact": {},
  "nadena.dev.modular_avatar.core.ModularAvatarMergeAnimator, nadena.dev.modular-avatar.core": {},
  "nadena.dev.modular_avatar.core.ModularAvatarMergeArmature, nadena.dev.modular-avatar.core": {},
  "UnityEngine.BoxCollider, UnityEngine.PhysicsModule": {},
  "UnityEngine.CapsuleCollider, UnityEngine.PhysicsModule": {},
  "UnityEngine.MeshCollider, UnityEngine.PhysicsModule": {},
  "UnityEngine.Rigidbody, UnityEngine.PhysicsModule": {},
  "UnityEngine.CharacterJoint, UnityEngine.PhysicsModule": {},
  "UnityEngine.FixedJoint, UnityEngine.PhysicsModule": {},
  "UnityEngine.HingeJoint, UnityEngine.PhysicsModule": {},
  "UnityEngine.SpringJoint, UnityEngine.PhysicsModule": {},
  "UnityEngine.Animations.ScaleConstraint, UnityEngine.AnimationModule": {},
  "UnityEngine.Animations.AimConstraint, UnityEngine.AnimationModule": {},
  "UnityEngine.Animations.LookAtConstraint, UnityEngine.AnimationModule": {},
  "UnityEngine.Animation, UnityEngine.AnimationModule": {},
  "UnityEngine.ReflectionProbe, UnityEngine.CoreModule": {},
  "UnityEngine.LightProbeGroup, UnityEngine.CoreModule": {},
  "UnityEngine.FlareLayer, UnityEngine.CoreModule": {},
  "UnityEngine.Rendering.SortingGroup, UnityEngine.CoreModule": {},
  "UnityEngine.AudioReverbZone, UnityEngine.AudioModule": {},
  "UnityEngine.AudioLowPassFilter, UnityEngine.AudioModule": {},
  "UnityEngine.AudioHighPassFilter, UnityEngine.AudioModule": {},
  "UnityEngine.AudioEchoFilter, UnityEngine.AudioModule": {},
  "UnityEngine.AudioChorusFilter, UnityEngine.AudioModule": {},
  "UnityEngine.AudioDistortionFilter, UnityEngine.AudioModule": {},
  "UnityEngine.AudioReverbFilter, UnityEngine.AudioModule": {},
  "UnityEngine.WindZone, UnityEngine.WindModule": {
    alias: { Main: "m_WindMain", Turbulence: "m_WindTurbulence", "Pulse Magnitude": "m_WindPulseMagnitude", "Pulse Frequency": "m_WindPulseFrequency" },
  },
  "UnityEngine.OcclusionArea, UnityEngine.CoreModule": {},
  "UnityEngine.OcclusionPortal, UnityEngine.CoreModule": {},
  "UnityEngine.LightProbeProxyVolume, UnityEngine.CoreModule": {
    alias: { Quality: "m_QualityMode", Density: "m_ResolutionProbesPerUnit" },
  },
  "UnityEngine.ConfigurableJoint, UnityEngine.PhysicsModule": {},
  "UnityEngine.WheelCollider, UnityEngine.VehiclesModule": {},
  "UnityEngine.AI.NavMeshAgent, UnityEngine.AIModule": {
    alias: { "Agent Type": "m_AgentTypeID", Quality: "m_ObstacleAvoidanceType", Priority: "avoidancePriority", "Area Mask": "m_WalkableMask" },
  },
  "UnityEngine.SpriteRenderer, UnityEngine.CoreModule": {
    alias: { "Flip X": "m_FlipX", "Flip Y": "m_FlipY", Material: "m_Materials.Array.data[0]" },
  },
  "UnityEngine.SpriteMask, UnityEngine.SpriteMaskModule": {
    alias: { "Alpha Cutoff": "m_MaskAlphaCutoff", "Custom Range": "m_IsCustomRangeActive" },
    ranges: { m_MaskAlphaCutoff: [0, 1] },
  },
  "UnityEngine.BillboardRenderer, UnityEngine.CoreModule": {},
  "UnityEngine.ArticulationBody, UnityEngine.PhysicsModule": {
    alias: {
      "Automatic Center Of Mass": "m_ImplicitCom",
      "Automatic Tensor": "m_ImplicitTensor",
      "Collision Detection": "m_CollisionDetectionMode",
    },
  },
  "VRC.SDK3.Dynamics.PhysBone.Components.VRCPhysBoneCollider, VRC.SDK3.Dynamics.PhysBone": {
    alias: { "Global Collision": "globalCollisionFlags" },
  },
  "VRC.SDK3.Avatars.Components.VRCSpatialAudioSource, VRCSDK3A": {},
  "VRC.SDK3.Avatars.Components.VRCRaycast, VRCSDK3A": {},
  "VRC.SDK3.Avatars.Components.VRCStation, VRCSDK3A": {
    alias: {
      "Player Enter Location": "stationEnterPlayerLocation",
      "Player Exit Location": "stationExitPlayerLocation",
      "API Object": "controlsObject",
    },
  },
  "UnityEngine.Light, UnityEngine.CoreModule": {
    alias: {
      "Use color temperature mode": "m_UseColorTemperature",
      Mode: "m_Lightmapping",
      "Indirect Multiplier": "m_BounceIntensity",
      "Shadow Type": "m_Shadows.m_Type",
      Strength: "m_Shadows.m_Strength",
      Bias: "m_Shadows.m_Bias",
      "Normal Bias": "m_Shadows.m_NormalBias",
      "Near Plane": "m_Shadows.m_NearPlane",
      Size: "m_CookieSize",
    },
    ranges: {
      "m_Shadows.m_Strength": [0, 1],
      "m_Shadows.m_Bias": [0, 2],
      "m_Shadows.m_NormalBias": [0, 3],
      "m_Shadows.m_NearPlane": [0.1, 10],
    },
  },
};

/** 上の部分だけを取るときも中身（入れ子の中まで）を入れてもらう型 */
export const OWN_COMPONENT_TYPE_IDS: string[] = Object.keys(OWN_MIRRORS);

/** 自前で描けるか */
export function canDrawOwn(c: ComponentDetail): boolean {
  if (c.propertiesOmitted) return false;
  return !!c.ownable || OWN_COMPONENT_TYPE_IDS.includes(c.typeId ?? "");
}
