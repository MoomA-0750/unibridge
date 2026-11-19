// unibridge: 頭に付ける物（髪・帽子・耳など）が頭のどこに乗っているかを数で測る。シーンは変えない。
//
// ★Claude は髪を付けたあと、Scene を撮って目で見て「ぴったり合いました」と言い、同じずれのまま
//   セットアップを続けた（2026-11-18、おちびちゃんズに Milk Tea Twintails を付けたとき）。
//   体の貫通は check_clipping で測れたが、髪と頭の合い具合を測る道具が無かった。
//
// 呼び出し: -executeMethod UnibridgeTools.MeasureFit -targetId <GlobalObjectId>
//           [-avatarId <GlobalObjectId>] [-headPaths "Body;Body_base"] [-scenePath ...]
// 結果は 1 行の "[UnibridgeFit] result {json}"、失敗は "[UnibridgeFit] error ..."。
//
// 座標は両目の真ん中を原点に、アバターの向き（右 x・上 y・前 z）で取り、mm で返す。
// 頭の高さ（目から頭頂）も返すので、頭の大きさの違うアバター同士でも割り戻して比べられる
// （基準との比べは backend の /api/preview/fit が行う）。

using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;

public static partial class UnibridgeTools
{
    [Serializable]
    private class FitHead
    {
        public float heightMm, widthMm, depthMm;
        public float topMm, foreheadFrontMm, backMm, leftMm, rightMm;
        public int vertices;
        public string[] meshes;
    }

    [Serializable]
    private class FitTarget
    {
        public string path;
        public int vertices;
        public float[] minMm, maxMm, centerMm;
        /// <summary>頭頂より上に出ている高さ（負なら頭頂より下で終わっている）</summary>
        public float topGapMm;
        /// <summary>額の前にどれだけ出ているか（目の高さから頭頂までの帯で）</summary>
        public float frontGapMm;
        /// <summary>後頭部の後ろにどれだけ出ているか</summary>
        public float backGapMm;
        public float leftGapMm, rightGapMm;
        /// <summary>顔の前の真ん中の帯の、いちばん下（前髪の下端）。目の高さからの上下（負なら目より下）</summary>
        public bool hasBangs;
        public float bangsBottomMm;
        /// <summary>頭の面より内側に入っている頂点（2mm 以上）</summary>
        public int insideCount;
        public float insideRatio, insideDeepestMm;
        /// <summary>付けた物の中の頭の骨（同じ名前）。アバターの頭の骨からのずれ</summary>
        public string headBone;
        public float[] headBoneOffsetMm;
        public float headBoneAngleDeg;
    }

    [Serializable]
    private class FitResult
    {
        public string avatar;
        public FitHead head;
        public FitTarget target;
        public bool eyes;
    }

    public static void MeasureFit()
    {
        try
        {
            TryLoadScene(out string _);
            string targetId = GetArg("-targetId");
            if (string.IsNullOrEmpty(targetId) || !GlobalObjectId.TryParse(targetId, out GlobalObjectId tgid)
                || !(GlobalObjectId.GlobalObjectIdentifierToObjectSlow(tgid) is GameObject target))
            {
                Debug.LogError("[UnibridgeFit] error the target was not found in the scene");
                Done(1);
                return;
            }

            GameObject avatar = null;
            string avatarId = GetArg("-avatarId");
            if (!string.IsNullOrEmpty(avatarId))
            {
                if (GlobalObjectId.TryParse(avatarId, out GlobalObjectId agid)) avatar = GlobalObjectId.GlobalObjectIdentifierToObjectSlow(agid) as GameObject;
            }
            else
            {
                // 付けた物を含む Humanoid のアバター
                for (Transform t = target.transform; t != null && avatar == null; t = t.parent)
                {
                    var a = t.GetComponent<Animator>();
                    if (a != null && a.avatar != null && a.avatar.isHuman) avatar = t.gameObject;
                }
            }
            Animator anim = avatar != null ? avatar.GetComponent<Animator>() : null;
            if (anim == null || anim.avatar == null || !anim.avatar.isHuman)
            {
                Debug.LogError("[UnibridgeFit] error no humanoid avatar for the target; put the target under the avatar or pass the avatar path");
                Done(1);
                return;
            }
            Transform headBone = anim.GetBoneTransform(HumanBodyBones.Head);
            if (headBone == null) { Debug.LogError("[UnibridgeFit] error the avatar has no Head bone"); Done(1); return; }
            Transform eyeL = anim.GetBoneTransform(HumanBodyBones.LeftEye);
            Transform eyeR = anim.GetBoneTransform(HumanBodyBones.RightEye);
            bool eyes = eyeL != null && eyeR != null;
            Vector3 origin = eyes ? (eyeL.position + eyeR.position) * 0.5f : headBone.position;
            Transform frame = avatar.transform;
            Vector3 Local(Vector3 world)
            {
                Vector3 d = world - origin;
                return new Vector3(Vector3.Dot(d, frame.right), Vector3.Dot(d, frame.up), Vector3.Dot(d, frame.forward));
            }

            // --- 頭の形 ---
            // 頭の形に数えるのは、頭・目・顎の骨に載る頂点だけ。★頭の骨の下の骨すべてを数えると、アホ毛・耳・
            //   髪の揺れものの骨に載る頂点まで入り、目から頭頂が 476mm になった（おちびちゃんズ。2026-11-18）
            var headTree = new HashSet<Transform>(new[] { HumanBodyBones.Head, HumanBodyBones.LeftEye, HumanBodyBones.RightEye, HumanBodyBones.Jaw }
                .Select(b => anim.GetBoneTransform(b)).Where(t => t != null));
            string headPaths = GetArg("-headPaths");
            List<SkinnedMeshRenderer> headMeshes;
            if (!string.IsNullOrEmpty(headPaths))
            {
                headMeshes = headPaths.Split(';').Select(p => avatar.transform.Find(p.Trim()))
                    .Where(t => t != null).Select(t => t.GetComponent<SkinnedMeshRenderer>()).Where(s => s != null).ToList();
            }
            else
            {
                // 素体・顔・頭の名前のメッシュ（付けた物の下は除く）
                headMeshes = avatar.GetComponentsInChildren<SkinnedMeshRenderer>(false)
                    .Where(s => s.enabled && s.sharedMesh != null && !s.transform.IsChildOf(target.transform)
                                && System.Text.RegularExpressions.Regex.IsMatch(s.name, "body|face|head", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                    .ToList();
            }
            if (headMeshes.Count == 0) { Debug.LogError("[UnibridgeFit] error no head mesh found; pass headPaths (e.g. Body)"); Done(1); return; }

            var headIndex = new ClothIndex { cell = 0.01f };
            var headLocal = new List<Vector3>();
            foreach (SkinnedMeshRenderer smr in headMeshes)
            {
                BoneWeight[] w = smr.sharedMesh.boneWeights;
                Transform[] bones = smr.bones;
                FitBake(smr, out Vector3[] verts, out Vector3[] normals);
                for (int i = 0; i < verts.Length && i < w.Length; i++)
                {
                    int bi = w[i].boneIndex0;
                    if (bi < 0 || bi >= bones.Length || bones[bi] == null || !headTree.Contains(bones[bi])) continue;
                    headIndex.Add(verts[i], i < normals.Length ? normals[i] : Vector3.zero);
                    headLocal.Add(Local(verts[i]));
                }
            }
            if (headLocal.Count == 0) { Debug.LogError("[UnibridgeFit] error the head mesh has no vertices on the Head bone; pass headPaths"); Done(1); return; }

            // 頭頂は、頭の真ん中の柱（左右の真ん中・前後の真ん中寄り）のいちばん上で取る。
            // ★頭の骨に直接載るうさ耳まで頭頂に数え、目から頭頂が 476mm になった（ソルト。2026-11-18）。
            //   耳・角は頭の真ん中の柱から外れているので、柱で測れば頭蓋の頂上になる
            float rawLeft = headLocal.Min(p => p.x), rawRight = headLocal.Max(p => p.x);
            float rawBack = headLocal.Min(p => p.z), rawFront = headLocal.Max(p => p.z);
            float colX = (rawRight - rawLeft) * 0.1f;
            float colZ0 = rawBack + (rawFront - rawBack) * 0.2f, colZ1 = rawFront - (rawFront - rawBack) * 0.2f;
            var column = headLocal.Where(p => Mathf.Abs(p.x) < colX && p.z > colZ0 && p.z < colZ1).ToList();
            float top = column.Count > 0 ? column.Max(p => p.y) : headLocal.Max(p => p.y);
            // 左右・後ろ・前は、頭頂より下の頂点で（耳の先・角を入れない）
            var skull = headLocal.Where(p => p.y <= top).ToList();
            float back = skull.Min(p => p.z);
            float left = skull.Min(p => p.x);
            float right = skull.Max(p => p.x);
            float front = skull.Max(p => p.z);
            float height = Mathf.Max(top, 0.001f);
            // 額: 目の高さから頭頂までの帯の、真ん中寄りの前端（鼻・口は入れない）
            var foreheadBand = headLocal.Where(p => p.y > height * 0.15f && p.y < height * 0.8f && Mathf.Abs(p.x) < (right - left) * 0.25f).ToList();
            float foreheadFront = foreheadBand.Count > 0 ? foreheadBand.Max(p => p.z) : front;
            var head = new FitHead
            {
                heightMm = FitMm(height),
                widthMm = FitMm(right - left),
                depthMm = FitMm(front - back),
                topMm = FitMm(top),
                foreheadFrontMm = FitMm(foreheadFront),
                backMm = FitMm(back),
                leftMm = FitMm(left),
                rightMm = FitMm(right),
                vertices = headLocal.Count,
                meshes = headMeshes.Select(s => s.name).ToArray(),
            };

            // --- 付けた物の形 ---
            var targetWorld = new List<Vector3>();
            foreach (Renderer r in target.GetComponentsInChildren<Renderer>(false))
            {
                if (!r.enabled) continue;
                if (r is SkinnedMeshRenderer smr && smr.sharedMesh != null)
                {
                    FitBake(smr, out Vector3[] verts, out Vector3[] _);
                    targetWorld.AddRange(verts);
                }
                else if (r is MeshRenderer mr)
                {
                    var mf = mr.GetComponent<MeshFilter>();
                    if (mf == null || mf.sharedMesh == null) continue;
                    Matrix4x4 m = mr.transform.localToWorldMatrix;
                    foreach (Vector3 v in mf.sharedMesh.vertices) targetWorld.Add(m.MultiplyPoint3x4(v));
                }
            }
            if (targetWorld.Count == 0) { Debug.LogError("[UnibridgeFit] error the target has no visible mesh"); Done(1); return; }
            var tl = targetWorld.Select(Local).ToList();
            Vector3 min = new Vector3(tl.Min(p => p.x), tl.Min(p => p.y), tl.Min(p => p.z));
            Vector3 max = new Vector3(tl.Max(p => p.x), tl.Max(p => p.y), tl.Max(p => p.z));
            Vector3 center = Vector3.zero;
            foreach (Vector3 p in tl) center += p;
            center /= tl.Count;

            var foreBandT = tl.Where(p => p.y > height * 0.15f && p.y < height * 0.8f).ToList();
            float frontGap = foreBandT.Count > 0 ? foreBandT.Max(p => p.z) - foreheadFront : max.z - foreheadFront;
            // 前髪: 額より前寄り・真ん中の帯（目と目の幅のあたり）の頂点を、上からつながっている所までたどった下端
            float midBand = (right - left) * 0.2f;
            var bangs = tl.Where(p => Mathf.Abs(p.x) < midBand && p.z > foreheadFront - (front - back) * 0.25f).ToList();

            // 頭の面より内側に入っている頂点（近い頭の頂点の法線で裏か表か）
            int inside = 0;
            float deepest = 0f;
            foreach (Vector3 p in targetWorld)
            {
                if (!headIndex.Nearest(p, 0.03f, out Vector3 at, out Vector3 n) || n == Vector3.zero) continue;
                float d = Vector3.Dot(p - at, n);
                if (d < -0.002f)
                {
                    inside++;
                    if (-d > deepest) deepest = -d;
                }
            }

            // 付けた物の中の頭の骨（アバターの頭の骨と同じ名前、無ければ "Head"）
            Transform tHead = target.GetComponentsInChildren<Transform>(true).FirstOrDefault(t => t != target.transform && t.name == headBone.name)
                              ?? target.GetComponentsInChildren<Transform>(true).FirstOrDefault(t => t != target.transform && t.name == "Head");
            var result = new FitResult
            {
                avatar = avatar.name,
                eyes = eyes,
                head = head,
                target = new FitTarget
                {
                    path = FitPathFrom(avatar.transform, target.transform),
                    vertices = tl.Count,
                    minMm = FitMmArr(min),
                    maxMm = FitMmArr(max),
                    centerMm = FitMmArr(center),
                    topGapMm = FitMm(max.y - top),
                    frontGapMm = FitMm(frontGap),
                    backGapMm = FitMm(back - min.z),
                    leftGapMm = FitMm(left - min.x),
                    rightGapMm = FitMm(max.x - right),
                    hasBangs = bangs.Count > 0,
                    bangsBottomMm = bangs.Count > 0 ? FitMm(BangsBottom(bangs)) : 0f,
                    insideCount = inside,
                    insideRatio = (float)Math.Round((double)inside / targetWorld.Count, 4),
                    insideDeepestMm = FitMm(deepest),
                    headBone = tHead != null ? FitPathFrom(target.transform, tHead) : "",
                    headBoneOffsetMm = tHead != null ? FitMmArr(Local(tHead.position) - Local(headBone.position)) : new float[0],
                    headBoneAngleDeg = tHead != null ? (float)Math.Round(Quaternion.Angle(tHead.rotation, headBone.rotation), 2) : 0f,
                },
            };
            Debug.Log("[UnibridgeFit] result " + JsonUtility.ToJson(result));
            Done(0);
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeFit] error {e.Message}");
            Done(1);
        }
    }

    /// <summary>
    /// 今の形を世界の位置に焼く。★BakeMesh(useScale) と Renderer の位置・向きだけでは、親（アバターの根）の
    /// 縮小が掛からず、根を 0.65 倍にしたおちびで頭が 35cm 上にずれた（骨の位置と混ぜて使うと食い違う）。
    /// 縮小なしで焼き、Renderer の localToWorldMatrix（縮小込み）を掛ける
    /// </summary>
    private static void FitBake(SkinnedMeshRenderer smr, out Vector3[] verts, out Vector3[] normals)
    {
        var mesh = new Mesh();
        try
        {
            smr.BakeMesh(mesh, false);
            Matrix4x4 m = Matrix4x4.TRS(smr.transform.position, smr.transform.rotation, smr.transform.lossyScale);
            verts = mesh.vertices;
            normals = mesh.normals;
            for (int i = 0; i < verts.Length; i++) verts[i] = m.MultiplyPoint3x4(verts[i]);
            for (int i = 0; i < normals.Length; i++) normals[i] = m.MultiplyVector(normals[i]).normalized;
        }
        finally
        {
            UnityEngine.Object.DestroyImmediate(mesh);
        }
    }

    /// <summary>
    /// 前髪の下端。顔の前の真ん中の帯の頂点を上からたどり、8mm 以上の切れ目の手前で止める。
    /// ★帯のいちばん下を取っていたので、前に垂れた房・リボン（目の 5〜9cm 下の、前髪とつながっていない塊）を
    ///   前髪の下端にして、目の 86mm 下と出た（Milk Tea Twintails。2026-11-18）
    /// </summary>
    private static float BangsBottom(List<Vector3> band)
    {
        var ys = band.Select(p => p.y).OrderByDescending(v => v).ToList();
        float bottom = ys[0];
        for (int i = 1; i < ys.Count; i++)
        {
            if (bottom - ys[i] > 0.008f) break;
            bottom = ys[i];
        }
        return bottom;
    }

    private static float FitMm(float meters) => (float)Math.Round(meters * 1000.0, 1);
    private static float[] FitMmArr(Vector3 v) => new[] { FitMm(v.x), FitMm(v.y), FitMm(v.z) };

    private static string FitPathFrom(Transform root, Transform t)
    {
        var names = new List<string>();
        for (Transform c = t; c != null && c != root; c = c.parent) names.Add(c.name);
        names.Reverse();
        return string.Join("/", names);
    }
}
