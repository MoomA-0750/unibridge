using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using UnityEngine;
using UnityEditor;

// =============================================================================
// 体の貫通を、姿勢ごとに数で測る（Claude の check_clipping）。シーンは変えない（当てて測って戻す）。
//
// ★着せ替えの貫通を、Claude は撮った絵を見て判断していた。絵の向き・大きさで見落とし、片足だけの
//   ニーハイを「設定漏れ」と取り違えて、見えている脚まで細らせた（2026-11-13、tofu の salt-avatar）。
//   ほかの AI 改変ツール（Unity AI Agent の OutfitFittingTools、OpenForge の重なりの検出、
//   felixchaos のスキルの「歩きのアニメで見る」）に倣い、姿勢を当てて数で測る。
//
// 測るもの（姿勢ごと、体の部位ごと）:
//   - poking: 素体が衣装の面より外に出ている頂点の数と、いちばん深いところ（mm）
//     衣装の頂点が近く（3cm 以内）にあり、立ち姿で服に覆われている素体の頂点だけを見る（素肌の部分・服の外の腕や手は貫通ではない）
//   - exposedHidden: 素体を隠す・縮めるもの（Modular Avatar の Shape Changer、素体の *OFF*・shrink・hide の
//     シェイプキー）で動いた素体の頂点のうち、周り 14 方向のうち 4 方向以上から服にも体にも遮られずに見えるもの。隠したところが見えている
//     （細った脚・穴が見える）
//
// 形は NDMF のプレビューの仮の Renderer があればそれで測る（Modular Avatar の削除・シェイプキーが入った形）。
// 衣装の骨は、Modular Avatar の Merge Armature の衣装なら、名前で対応する素体の骨に付いていく
// （シーンでは衣装の骨は別の木で、素体に姿勢を当てても衣装は動かない）。
//
// 呼び出し: -executeMethod UnibridgeTools.MeasureClipping -out <接頭辞> [-avatarId ..] [-poses rest,arms_down,..]
//           [-bodyPath ..] [-clothPaths a;b] [-without a;b] [-with a;b] [-images 1] [-width 512 -height 512]
// -without: その物（と子）を脱いだつもりで測る。衣装に数えず、その下の Shape Changer も効いていないことにする。
//   素体に直接入った *OFF*・shrink の値は残るので、服の切り替えを作ったときに「脱いだら細い腕が見える」が
//   exposedHidden に出る（2026-11-20、パーカーを脱いでも腕が細いままだった）
// 結果は1行で: [UnibridgeClipping] result {...}
// =============================================================================
public static partial class UnibridgeTools
{
    /// <summary>この数の方向から見えたら「見えている」（服の口の隙間から1〜2方向だけ抜けるものは数えない）</summary>
    private const int SeenFromDirections = 4;

    /// <summary>見る人の方向（上下左右前後と斜め8つ）。縮めた頂点が、このどれかから遮られずに見えるか</summary>
    private static readonly Vector3[] ViewDirections = new[]
    {
        Vector3.forward, Vector3.back, Vector3.left, Vector3.right, Vector3.up, Vector3.down,
        new Vector3(1, 1, 1), new Vector3(1, 1, -1), new Vector3(1, -1, 1), new Vector3(1, -1, -1),
        new Vector3(-1, 1, 1), new Vector3(-1, 1, -1), new Vector3(-1, -1, 1), new Vector3(-1, -1, -1),
    }.Select(v => v.normalized).ToArray();

    private static readonly string[] DefaultClippingPoses = { "rest", "arms_down", "walk", "crouch" };

    /// <summary>姿勢の名前 → Humanoid の筋肉の値（名前は HumanTrait.MuscleName）。書いていない筋肉は今のまま</summary>
    private static Dictionary<string, float> ClippingPoseMuscles(string pose)
    {
        var m = new Dictionary<string, float>();
        switch (pose)
        {
            case "arms_down":
                m["Left Arm Down-Up"] = -0.55f; m["Right Arm Down-Up"] = -0.55f;
                m["Left Arm Front-Back"] = 0.1f; m["Right Arm Front-Back"] = 0.1f;
                m["Left Forearm Stretch"] = 1f; m["Right Forearm Stretch"] = 1f;
                break;
            case "arms_up":
                m["Left Arm Down-Up"] = 1f; m["Right Arm Down-Up"] = 1f;
                m["Left Shoulder Down-Up"] = 0.6f; m["Right Shoulder Down-Up"] = 0.6f;
                break;
            case "walk":
                m["Left Arm Down-Up"] = -0.55f; m["Right Arm Down-Up"] = -0.55f;
                m["Left Arm Front-Back"] = -0.3f; m["Right Arm Front-Back"] = 0.4f;
                m["Left Upper Leg Front-Back"] = 0.45f; m["Left Lower Leg Stretch"] = 0.4f;
                m["Right Upper Leg Front-Back"] = -0.35f; m["Right Lower Leg Stretch"] = 0.1f;
                break;
            case "crouch":
                m["Left Arm Down-Up"] = -0.4f; m["Right Arm Down-Up"] = -0.4f;
                m["Left Upper Leg Front-Back"] = 0.9f; m["Right Upper Leg Front-Back"] = 0.9f;
                m["Left Lower Leg Stretch"] = -0.9f; m["Right Lower Leg Stretch"] = -0.9f;
                m["Left Foot Up-Down"] = 0.4f; m["Right Foot Up-Down"] = 0.4f;
                m["Spine Front-Back"] = 0.3f;
                break;
            case "sit":
                m["Left Arm Down-Up"] = -0.5f; m["Right Arm Down-Up"] = -0.5f;
                m["Left Upper Leg Front-Back"] = 0.6f; m["Right Upper Leg Front-Back"] = 0.6f;
                m["Left Lower Leg Stretch"] = -0.6f; m["Right Lower Leg Stretch"] = -0.6f;
                break;
            case "legs_open":
                m["Left Arm Down-Up"] = -0.5f; m["Right Arm Down-Up"] = -0.5f;
                m["Left Upper Leg In-Out"] = 0.7f; m["Right Upper Leg In-Out"] = 0.7f;
                break;
        }
        return m;
    }

    public static void MeasureClipping()
    {
        var restore = new List<Action>();
        try
        {
            string outPrefix = GetArg("-out") ?? "";
            TryLoadScene(out string _);
            GameObject avatar = ResolveClipAvatar(out string avatarError);
            if (avatar == null) { Debug.LogError($"[UnibridgeClipping] error {avatarError}"); Done(1); return; }
            Animator anim = avatar.GetComponent<Animator>();
            if (anim == null || anim.avatar == null || !anim.avatar.isHuman)
            {
                Debug.LogError("[UnibridgeClipping] error the avatar is not humanoid (poses need a humanoid Animator)");
                Done(1);
                return;
            }
            string[] poses = (GetArg("-poses") ?? "").Split(',').Select(p => p.Trim()).Where(p => p.Length > 0).ToArray();
            if (poses.Length == 0) poses = DefaultClippingPoses;
            bool images = GetArg("-images") == "1";
            int width = Mathf.Clamp(ParseIntArg("-width", 512), 64, 1280);
            int height = Mathf.Clamp(ParseIntArg("-height", 512), 64, 1280);

            // -with: 今は出していない物（着脱で既定が「脱いでいる」服など）を、測る間だけ出す（その Shape Changer も効く）。
            //   終わったら元に戻す（シーンには残らない）
            foreach (string w in (GetArg("-with") ?? "").Split(';').Select(x => x.Trim()).Where(x => x.Length > 0))
            {
                Transform t = avatar.transform.Find(w);
                if (t == null) continue;
                for (Transform a = t; a != null && a != avatar.transform; a = a.parent)
                {
                    if (a.gameObject.activeSelf) continue;
                    GameObject g = a.gameObject;
                    g.SetActive(true);
                    restore.Add(() => { if (g != null) g.SetActive(false); });
                }
            }
            SkinnedMeshRenderer body = PickBody(avatar, GetArg("-bodyPath"));
            if (body == null) { Debug.LogError("[UnibridgeClipping] error no body mesh found; pass bodyPath"); Done(1); return; }
            var follow = MergeArmatureFollowers(avatar);
            var mergedTo = new Dictionary<Transform, Transform>();
            foreach (var f in follow) mergedTo[f.bone] = f.target;
            var without = (GetArg("-without") ?? "").Split(';').Select(x => x.Trim()).Where(x => x.Length > 0)
                .Select(x => avatar.transform.Find(x)).Where(t => t != null).ToList();
            bool Removed(Transform t) => without.Any(w => t == w || t.IsChildOf(w));
            List<SkinnedMeshRenderer> cloth = PickCloth(avatar, body, GetArg("-clothPaths"), mergedTo).Where(c => !Removed(c.transform)).ToList();
            if (cloth.Count == 0) { Debug.LogError("[UnibridgeClipping] error no clothing mesh found; pass clothPaths"); Done(1); return; }

            List<Renderer> sceneRenderers = CollectSceneRenderers();
            SkinnedMeshRenderer ProxyOf(SkinnedMeshRenderer smr)
            {
                foreach (Renderer r in sceneRenderers)
                    if (IsPreviewProxy(r) && r is SkinnedMeshRenderer p && PreviewProxyOriginal(r, sceneRenderers) == smr) return p;
                return null;
            }

            // 骨の今の形を控える（最後に戻す）
            var saved = avatar.GetComponentsInChildren<Transform>(true)
                .Select(t => (t, t.localPosition, t.localRotation, t.localScale)).ToList();
            restore.Add(() =>
            {
                foreach (var (t, p, r, s) in saved)
                {
                    if (t == null) continue;
                    t.localPosition = p; t.localRotation = r; t.localScale = s;
                }
            });

            var boneToHuman = new Dictionary<Transform, HumanBodyBones>();
            foreach (HumanBodyBones hb in Enum.GetValues(typeof(HumanBodyBones)))
            {
                if (hb == HumanBodyBones.LastBone) continue;
                Transform t = anim.GetBoneTransform(hb);
                if (t != null && !boneToHuman.ContainsKey(t)) boneToHuman[t] = hb;
            }
            Transform headBone = anim.GetBoneTransform(HumanBodyBones.Head);
            Transform neckBone = anim.GetBoneTransform(HumanBodyBones.Neck);
            var hidingShapes = HidingShapes(avatar, body, Removed);
            // ★Modular Avatar のプレビュー（NDMF の仮の Renderer）が無いとき（裏で動く Unity ではよく無い）、Shape Changer の
            //   縮めは素体の形に入らず、縮めたはずの胸が元の大きさのまま測られて「服から見えている」と出た（2026-11-20、
            //   トップスの縮めを Shape Changer に移した後に 21 頂点）。測る間だけ素体に同じ値を入れる。
            //   「見えているか」は元の素体の形で測るので、プレビューがあるときも入れる（プレビューの形は別の Renderer）
            {
                foreach (var h in hidingShapes)
                {
                    if (h.owner == null || h.delete || h.index >= body.sharedMesh.blendShapeCount) continue;
                    float was = body.GetBlendShapeWeight(h.index);
                    float want = Mathf.Max(was, h.applied * 100f);
                    if (Mathf.Approximately(was, want)) continue;
                    body.SetBlendShapeWeight(h.index, want);
                    int idx = h.index;
                    restore.Add(() => { if (body != null) body.SetBlendShapeWeight(idx, was); });
                }
            }

            var handler = new HumanPoseHandler(anim.avatar, avatar.transform);
            var rest = new HumanPose();
            handler.GetHumanPose(ref rest);

            var poseJson = new List<string>();
            var sheetCells = new List<Color32[]>();
            var ci = CultureInfo.InvariantCulture;
            // ★立ち姿（シーンのままの姿勢）で服に覆われている素体の頂点だけを、姿勢を変えたときの「出ている」の対象にする。
            //   服の外にもともとある腕・手（下ろした腕がトップスの脇の近く、袖口から出ている指）まで数えていた（2026-11-20）。
            //   覆われている = 肌の外向きに 3cm 以内で服に当たる、または肌のすぐ内側に服の面がある（立ち姿で既に出ている所）
            bool[] coveredAtRest = null;
            {
                foreach (var f in follow) f.Apply();
                SkinnedMeshRenderer restBody = ProxyOf(body) ?? body;
                using (var restCloth = ClothColliders.Of(cloth.Select(c => ProxyOf(c) ?? c).ToList(), 29))
                using (var rb = BakedWorld.Of(restBody))
                {
                    coveredAtRest = new bool[rb.verts.Length];
                    for (int v = 0; v < rb.verts.Length && v < rb.normals.Length; v++)
                    {
                        Vector3 p0 = rb.verts[v], n0 = rb.normals[v];
                        coveredAtRest[v] = restCloth.Hit(p0 - n0 * 0.001f, n0, 0.03f, true) || restCloth.Hit(p0, -n0, 0.03f);
                    }
                }
            }
            for (int pi = 0; pi < poses.Length; pi++)
            {
                string pose = poses[pi];
                // 毎回、控えた形から当て直す
                foreach (var (t, p, r, s) in saved) { if (t != null) { t.localPosition = p; t.localRotation = r; t.localScale = s; } }
                if (pose != "rest")
                {
                    var hp = new HumanPose { bodyPosition = rest.bodyPosition, bodyRotation = rest.bodyRotation, muscles = (float[])rest.muscles.Clone() };
                    foreach (var kv in ClippingPoseMuscles(pose))
                    {
                        int mi = Array.IndexOf(HumanTrait.MuscleName, kv.Key);
                        if (mi >= 0) hp.muscles[mi] = kv.Value;
                    }
                    handler.SetHumanPose(ref hp);
                    // SetHumanPose は腰の位置も動かすので、アバターの置き場は元のまま
                    avatar.transform.localPosition = saved[0].localPosition;
                    avatar.transform.localRotation = saved[0].localRotation;
                }
                foreach (var f in follow) f.Apply();

                // 測る形（NDMF のプレビューの形があればそれ）
                SkinnedMeshRenderer bodyProxy = ProxyOf(body);
                SkinnedMeshRenderer bodyShape = bodyProxy ?? body;
                var clothShapes = cloth.Select(c => ProxyOf(c) ?? c).ToList();
                ClothIndex index = BuildClothIndex(clothShapes);
                // 衣装の面に当たるかを光線で見る（縁の外にある手・足は「面の外」なので貫通ではない）
                ClothColliders colliders = ClothColliders.Of(clothShapes);
                restore.Add(colliders.Dispose);
                // 素体だけの当たり（別の層）。服の外にある別の部位（下ろした腕など）を「出ている」と数えないために使う
                ClothColliders bodySelf = ClothColliders.Of(new List<SkinnedMeshRenderer> { bodyShape }, 30);
                restore.Add(bodySelf.Dispose);
                // プレビューの形が無いときは、Shape Changer が消す頂点を外す（ビルドでは消える）
                bool[] deletedMask = null;
                if (bodyProxy == null)
                {
                    deletedMask = new bool[body.sharedMesh.vertexCount];
                    foreach (var h in hidingShapes.Where(h => h.delete))
                        for (int v = 0; v < h.deltas.Length; v++)
                            if (h.deltas[v].sqrMagnitude > 1e-8f) deletedMask[v] = true;
                }
                var poking = new Dictionary<string, (int count, float max, Bounds bounds)>();
                int checkedHidden = 0, coveredNear = 0, coveredRay = 0, seenBeforeShrink = 0;
                // 縮めた頂点が何方向から見えたかの内訳（0〜14）。判定の閾値を確かめるため
                var clearHist = new int[ViewDirections.Length + 1];
                string occluderNames = "";
                bool probeShoulder = GetArg("-probe") == "shoulder";
                var probeCandidates = new List<(int v, Vector3 p)>();
                string probeJson = "";
                var exposed = new Dictionary<string, (int count, Bounds bounds)>();

                using (var bodyBake = BakedWorld.Of(bodyShape))
                {
                    for (int v = 0; v < bodyBake.verts.Length; v++)
                    {
                        if (deletedMask != null && v < deletedMask.Length && deletedMask[v]) continue;
                        if (coveredAtRest != null && v < coveredAtRest.Length && !coveredAtRest[v]) continue;
                        Vector3 p = bodyBake.verts[v];
                        if (!index.Nearest(p, 0.03f, out Vector3 cp, out Vector3 cn)) continue;
                        float d = Vector3.Dot(p - cp, cn);
                        if (d <= 0.0008f) continue;
                        // 体の方を向いた面（袖口・襟の裏地）は外側の面ではない
                        if (v < bodyBake.normals.Length && Vector3.Dot(cn, bodyBake.normals[v]) < 0.2f) continue;
                        // 内へ向かって衣装の面を表から通るか（通れば、素体は面の外に出ている）
                        if (!colliders.Hit(p, -cn, d + 0.006f)) continue;
                        // ★服へ向かう途中に自分の体（腕の反対側の肌など）があれば、服の外にある別の部位で、出ているのではない。
                        //   下ろした腕がトップスの脇の近くにあるだけで 73 頂点・約 30mm「出ている」と出ていた（2026-11-20）
                        if (bodySelf.Hit(p - cn * 0.002f, -cn, Mathf.Max(0f, d - 0.002f), true)) continue;
                        string region = RegionOf(bodyShape, bodyBake.mesh, v, boneToHuman);
                        poking.TryGetValue(region, out var cur);
                        var b = cur.count == 0 ? new Bounds(p, Vector3.zero) : cur.bounds;
                        b.Encapsulate(p);
                        poking[region] = (cur.count + 1, Mathf.Max(cur.max, d), b);
                    }
                }

                // 隠したところが見えていないか:
                //   - 縮めた（*OFF*・shrink のシェイプキーで動いた）頂点が、周りのどこかから服にも体にも遮られずに見えるか
                //     （覆われていなければ、細った脚などが見えている）
                //   - Shape Changer の Delete で消える頂点は、消えたあとに残る切り口（消える頂点と面を共にする頂点）が
                //     覆われているか。★消える物そのもの（靴からはみ出すつま先）は見えないので数えない
                if (hidingShapes.Count > 0)
                {
                    using (var now = BakedWorld.Of(body))
                    {
                        int n = body.sharedMesh.vertexCount;
                        var deleted = new bool[n];
                        var shrunk = new bool[n];
                        foreach (var h in hidingShapes)
                        {
                            if (h.applied <= 0f) continue;
                            for (int v = 0; v < h.deltas.Length && v < n; v++)
                            {
                                if (h.delete) { if (h.deltas[v].sqrMagnitude > 1e-8f) deleted[v] = true; }
                                else if (h.deltas[v].sqrMagnitude * h.applied * h.applied > 1e-6f) shrunk[v] = true;
                            }
                        }
                        var check = new HashSet<int>();
                        for (int v = 0; v < n; v++) if (shrunk[v] && !deleted[v]) check.Add(v);
                        if (deleted.Any(x => x))
                        {
                            int[] tris = body.sharedMesh.triangles;
                            for (int t = 0; t + 2 < tris.Length; t += 3)
                            {
                                int a = tris[t], b2 = tris[t + 1], c2 = tris[t + 2];
                                bool da = deleted[a], db = deleted[b2], dc = deleted[c2];
                                if (!(da || db || dc) || (da && db && dc)) continue;
                                if (!da) check.Add(a);
                                if (!db) check.Add(b2);
                                if (!dc) check.Add(c2);
                            }
                        }
                        // ★見えるかは「外から見て、間に何も無いか」で決める（2026-11-20）。縮めた頂点から外へ向かう面の向きで
                        //   服を探していたが、胸ごと中心へ潰す Chest_OFF では向きが当てにならず、トップスの下の胸が 1337 頂点
                        //   「見えている」と出た（絵では覆われていた）。アバターの周り 14 方向から頂点へ線を引き、服にも体にも
                        //   遮られない方向が1つでもあれば見えている。体（縮めた今の形）も遮る物に入れる（体の中へ潰した頂点は
                        //   体の他の肌に隠れる）
                        // 遮る物は、測る服のほかにアバターの見えている物すべて（素体・髪・頭・付属。髪や頭が上からの視線を遮る）
                        var occluders = avatar.GetComponentsInChildren<SkinnedMeshRenderer>(false)
                            .Where(r => r.enabled && r.sharedMesh != null && !cloth.Contains(r) && !Removed(r.transform))
                            // ★髪（頭に付いた物）は房の間から肌が見えるので遮る物にしない。肩に掛かった髪が、平たく潰れた
                            //   肩を「見えていない」にしていた（2026-11-20 の試験。絵では潰れが見えた）
                            .Where(r => r == body || !MostlyOnHead(r, headBone, neckBone, mergedTo))
                            .Select(r => ProxyOf(r) ?? r).ToList();
                        if (!occluders.Contains(body)) occluders.Add(body);
                        occluderNames = string.Join(",", occluders.Select(r => "\"" + EscapeJson(AnimationUtility.CalculateTransformPath(r.transform, avatar.transform)) + "\""));
                        // ★縮める前の形も焼く（縮めのシェイプキーだけ 0 にして）。縮めた後の位置で見ると、肩出しの服の開いた所で
                        //   縮めた肌が服の内側（黒く見える所）に隠れ「覆われている」と数えていた（2026-11-20、パーカーの UpperArm_OFF が
                        //   肩の上を平たく潰していたのを 8040 頂点中 0 と出した。絵では首の左右が黒く抜けていた）。
                        //   縮める前の肌が外から見えていた所を縮めたら、見た目が変わる＝見えている
                        BakedWorld before = null;
                        {
                            var undo = new List<(int idx, float was)>();
                            foreach (var h in hidingShapes)
                            {
                                if (h.delete || h.applied <= 0f || h.index >= body.sharedMesh.blendShapeCount) continue;
                                float was = body.GetBlendShapeWeight(h.index);
                                if (was <= 0f) continue;
                                undo.Add((h.index, was));
                                body.SetBlendShapeWeight(h.index, 0f);
                            }
                            if (undo.Count > 0)
                            {
                                try { before = BakedWorld.Of(body); }
                                finally { foreach (var (idx, was) in undo) body.SetBlendShapeWeight(idx, was); }
                            }
                        }
                        using (before)
                        using (var bodyOcc = ClothColliders.Of(occluders))
                        {
                            foreach (int v in check)
                            {
                                if (v >= now.verts.Length) continue;
                                Vector3 p = now.verts[v];
                                checkedHidden++;
                                int clear = 0;
                                foreach (Vector3 d in ViewDirections)
                                {
                                    // 頂点のすぐ外から見る人の方へ（自分の面に当たらないよう 3mm 離す）
                                    if (!colliders.Hit(p + d * 0.003f, d, 2f, true)) clear++;
                                }
                                clearHist[clear]++;
                                if (probeShoulder) probeCandidates.Add((v, p));
                                // 服の口（靴の履き口・襟ぐり）の隙間から1〜2方向だけ抜けるのは、覗き込んだときだけ見える所なので数えない
                                if (clear < SeenFromDirections && !SeenBeforeShrink(before, v, p, index, colliders)) { coveredRay++; continue; }
                                if (clear < SeenFromDirections) seenBeforeShrink++;
                                string region = RegionOf(body, now.mesh, v, boneToHuman);
                                exposed.TryGetValue(region, out var cur);
                                var bb = cur.count == 0 ? new Bounds(p, Vector3.zero) : cur.bounds;
                                bb.Encapsulate(p);
                                exposed[region] = (cur.count + 1, bb);
                            }
                            // -probe shoulder: 上腕の縮めた頂点のうち高い所（肩の上）から、各方向に何が当たるか
                            if (probeShoulder)
                            {
                                var top = probeCandidates
                                    .Where(c => RegionOf(body, now.mesh, c.v, boneToHuman).Contains("UpperArm") || RegionOf(body, now.mesh, c.v, boneToHuman).Contains("Shoulder"))
                                    .OrderByDescending(c => c.p.y).Take(4).ToList();
                                probeJson = string.Join(",", top.Select(c => "{\"v\":" + c.v + ",\"region\":\"" + RegionOf(body, now.mesh, c.v, boneToHuman) + "\",\"hits\":[" +
                                    string.Join(",", ViewDirections.Select(d => "\"" + EscapeJson(colliders.HitWhat(c.p + d * 0.003f, d, 2f) ?? "-") + "\"")) + "]}"));
                            }
                        }
                    }
                }

                // 1〜2 頂点は測りの誤差として出さない（面の継ぎ目・薄い所で拾う）
                foreach (var k in poking.Where(k => k.Value.count < 3).Select(k => k.Key).ToList()) poking.Remove(k);
                foreach (var k in exposed.Where(k => k.Value.count < 3).Select(k => k.Key).ToList()) exposed.Remove(k);

                // 絵: いちばん多いところに寄って、姿勢を当てた形を撮る
                string imagePath = "";
                if (images && !string.IsNullOrEmpty(outPrefix))
                {
                    // 数のいちばん多いところ（出ている・見えているのどちらでも）
                    Bounds? focus = null;
                    int most = 0;
                    foreach (var k in poking) if (k.Value.count > most) { most = k.Value.count; focus = k.Value.bounds; }
                    foreach (var k in exposed) if (k.Value.count > most) { most = k.Value.count; focus = k.Value.bounds; }
                    imagePath = "";
                    var shotRestore = new List<Action>();
                    try
                    {
                        foreach (var smr in avatar.GetComponentsInChildren<SkinnedMeshRenderer>(false))
                        {
                            // 脱いだつもりの物は写さない。素体は、脱いだ物の Shape Changer が入ったプレビューの形ではなく
                            // シーンの形（素体に直接入った縮めは残る）で写す
                            if (without.Count > 0 && (Removed(smr.transform) || smr == body))
                            {
                                // 写す間だけ、元とプレビューの仮の物を消す（元は NDMF が隠していることもある）
                                foreach (Renderer hide in new Renderer[] { smr, ProxyOf(smr) })
                                {
                                    if (hide == null || !hide.enabled) continue;
                                    hide.enabled = false;
                                    Renderer h = hide;
                                    shotRestore.Add(() => h.enabled = true);
                                }
                                if (smr == body)
                                {
                                    // BakeForPreview は消えた物を焼かないので、写す間だけ戻して焼く（焼いたあとまた消す）
                                    body.enabled = true;
                                    BakeForPreview(body, shotRestore);
                                }
                                continue;
                            }
                            BakeForPreview(ProxyOf(smr) ?? smr, shotRestore);
                        }
                        EnsurePreviewCamera().aspect = (float)width / height;
                        PreviewPose shot = focus.HasValue ? FramePose(avatar, focus.Value, hipsOf(anim)) : ClipPreviewPose(avatar, "body");
                        sheetCells.Add(RenderPreviewTexture(shot, width, height).GetPixels32());
                    }
                    finally
                    {
                        for (int r = shotRestore.Count - 1; r >= 0; r--) { try { shotRestore[r](); } catch (Exception) { } }
                    }
                }

                var sb = new StringBuilder();
                sb.Append($"{{\"pose\":\"{EscapeJson(pose)}\",\"poking\":[");
                sb.Append(string.Join(",", poking.OrderByDescending(k => k.Value.count).Select(k =>
                    $"{{\"region\":\"{EscapeJson(k.Key)}\",\"vertices\":{k.Value.count},\"maxMm\":{(k.Value.max * 1000f).ToString("0.0", ci)}}}")));
                sb.Append("],\"exposedHidden\":[");
                sb.Append(string.Join(",", exposed.OrderByDescending(k => k.Value.count).Select(k =>
                    $"{{\"region\":\"{EscapeJson(k.Key)}\",\"vertices\":{k.Value.count}}}")));
                sb.Append($"],\"hiddenChecked\":{checkedHidden},\"coveredNear\":{coveredNear},\"coveredRay\":{coveredRay},\"seenBeforeShrink\":{seenBeforeShrink},\"colliders\":{colliders.Count}");
                sb.Append($",\"seenFrom\":[{string.Join(",", clearHist)}],\"occluders\":[{occluderNames}],\"probe\":[{probeJson}]");
                sb.Append($",\"image\":\"{EscapeJson(imagePath)}\"}}");
                poseJson.Add(sb.ToString());
                // 次の姿勢では今の当たりを使わない（同じ層に古い形が残ると、光線が古い服に当たる）
                colliders.Dispose();
                bodySelf.Dispose();
            }

            string sheetPath = "";
            if (sheetCells.Count > 0 && !string.IsNullOrEmpty(outPrefix))
            {
                sheetPath = $"{outPrefix}-sheet.jpg";
                WriteContactSheet(sheetCells, width, height, sheetPath, 85);
            }
            bool preview = ProxyOf(body) != null;
            int proxies = sceneRenderers.Count(r => IsPreviewProxy(r));
            Debug.Log("[UnibridgeClipping] result {"
                + $"\"avatar\":\"{EscapeJson(avatar.name)}\","
                + $"\"body\":\"{EscapeJson(AnimationUtility.CalculateTransformPath(body.transform, avatar.transform))}\","
                + $"\"clothing\":[{string.Join(",", cloth.Select(c => $"\"{EscapeJson(AnimationUtility.CalculateTransformPath(c.transform, avatar.transform))}\""))}],"
                + $"\"hidingShapes\":[{string.Join(",", hidingShapes.Where(h => h.applied > 0f).Select(h => $"\"{EscapeJson(h.name)}\""))}],"
                + $"\"hidingSources\":[{string.Join(",", hidingShapes.Where(h => h.applied > 0f).Select(h => "{" + $"\"name\":\"{EscapeJson(h.name)}\",\"scene\":{h.sceneValue.ToString("0.#", ci)}" + (h.owner != null ? $",\"shapeChanger\":\"{EscapeJson(h.owner)}\"" : "") + (h.delete ? ",\"delete\":true" : "") + "}"))}],"
                + $"\"without\":[{string.Join(",", without.Select(w => $"\"{EscapeJson(AnimationUtility.CalculateTransformPath(w, avatar.transform))}\""))}],"
                + $"\"modularAvatarPreview\":{(preview ? "true" : "false")},"
                + $"\"previewRenderers\":{proxies},"
                + $"\"mergeArmatureBones\":{follow.Count},"
                + $"\"sheet\":\"{EscapeJson(sheetPath)}\","
                + $"\"poses\":[{string.Join(",", poseJson)}]"
                + "}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeClipping] error {e.Message}");
            Debug.LogError($"[UnibridgeTools] MeasureClipping failed: {e}");
            Done(1);
            return;
        }
        finally
        {
            for (int r = restore.Count - 1; r >= 0; r--) { try { restore[r](); } catch (Exception) { } }
        }
        Done(0);
    }

    private static Transform hipsOf(Animator anim) => anim.GetBoneTransform(HumanBodyBones.Hips);

    /// <summary>範囲が収まるように、正面（背中側なら後ろ）から写す</summary>
    private static PreviewPose FramePose(GameObject avatar, Bounds bounds, Transform hips)
    {
        Vector3 forward = avatar.transform.forward;
        forward.y = 0f;
        if (forward.sqrMagnitude < 1e-6f) forward = Vector3.forward;
        forward.Normalize();
        Vector3 center = hips != null ? hips.position : avatar.transform.position;
        Vector3 flat = bounds.center - center;
        flat.y = 0f;
        Vector3 view = Vector3.Dot(flat, forward) < -0.1f ? -forward : forward;
        Camera cam = EnsurePreviewCamera();
        float radius = Mathf.Max(bounds.extents.magnitude, 0.12f);
        float halfFov = Mathf.Deg2Rad * Mathf.Max(5f, Mathf.Min(cam.fieldOfView, Camera.VerticalToHorizontalFieldOfView(cam.fieldOfView, cam.aspect)) * 0.5f);
        return new PreviewPose
        {
            target = bounds.center,
            distance = radius / Mathf.Sin(halfFov) * 1.1f,
            yaw = Mathf.Atan2(-view.x, -view.z) * Mathf.Rad2Deg,
            pitch = 5f,
        };
    }

    // -------------------------------------------------------------------------
    // 素体と衣装を選ぶ
    // -------------------------------------------------------------------------

    private static readonly System.Text.RegularExpressions.Regex NotClothing =
        new System.Text.RegularExpressions.Regex("hair|ear|tail|eye|face|head|teeth|tongue|kemono|mimi|shippo", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static SkinnedMeshRenderer PickBody(GameObject avatar, string path)
    {
        if (!string.IsNullOrEmpty(path))
        {
            Transform t = avatar.transform.Find(path);
            return t != null ? t.GetComponent<SkinnedMeshRenderer>() : null;
        }
        return avatar.GetComponentsInChildren<SkinnedMeshRenderer>(false)
            .Where(s => s.sharedMesh != null && s.name.IndexOf("body", StringComparison.OrdinalIgnoreCase) >= 0 && s.transform.parent == avatar.transform)
            .OrderByDescending(s => s.sharedMesh.vertexCount)
            .FirstOrDefault();
    }

    private static List<SkinnedMeshRenderer> PickCloth(GameObject avatar, SkinnedMeshRenderer body, string paths, Dictionary<Transform, Transform> mergedTo)
    {
        if (!string.IsNullOrEmpty(paths))
        {
            var list = new List<SkinnedMeshRenderer>();
            foreach (string p in paths.Split(';').Select(x => x.Trim()).Where(x => x.Length > 0))
            {
                Transform t = avatar.transform.Find(p);
                if (t == null) continue;
                list.AddRange(t.GetComponentsInChildren<SkinnedMeshRenderer>(false).Where(s => s.sharedMesh != null && s.enabled));
            }
            return list.Distinct().ToList();
        }
        // Modular Avatar の Merge Armature の衣装（Merge Armature の付いた物の親が衣装の根）
        var roots = avatar.GetComponentsInChildren<MonoBehaviour>(false)
            .Where(m => m != null && m.GetType().Name == "ModularAvatarMergeArmature")
            .Select(m => m.transform.parent != null ? m.transform.parent : m.transform)
            .Distinct().ToList();
        IEnumerable<SkinnedMeshRenderer> found = roots.Count > 0
            ? roots.SelectMany(r => r.GetComponentsInChildren<SkinnedMeshRenderer>(false))
            : avatar.GetComponentsInChildren<SkinnedMeshRenderer>(false).Where(s => s != body && !NotClothing.IsMatch(s.name));
        Animator anim = avatar.GetComponent<Animator>();
        Transform head = anim != null ? anim.GetBoneTransform(HumanBodyBones.Head) : null;
        Transform neck = anim != null ? anim.GetBoneTransform(HumanBodyBones.Neck) : null;
        return found.Where(s => s != body && s.sharedMesh != null && s.enabled && !NotClothing.IsMatch(s.name) && !MostlyOnHead(s, head, neck, mergedTo))
            .Distinct().ToList();
    }

    /// <summary>
    /// 頭（と首）の骨にほとんど付いているメッシュか（髪・髪飾り・帽子）。★衣装の Merge Armature の中でも、
    /// アバター自身の Modular Avatar の髪（Bangs・Side など）が衣装に数えられた（2026-11-13、salt-avatar）
    /// </summary>
    private static bool MostlyOnHead(SkinnedMeshRenderer smr, Transform head, Transform neck, Dictionary<Transform, Transform> mergedTo)
    {
        if (head == null) return false;
        Transform[] bones = smr.bones;
        Mesh mesh = smr.sharedMesh;
        if (bones == null || bones.Length == 0 || mesh == null)
            return smr.rootBone != null && smr.rootBone.IsChildOf(head);
        var onHead = new bool[bones.Length];
        // Merge Armature の骨は、ビルドで付く先の素体の骨で見る（髪の骨は素体の頭の下へ入る）
        Transform Merged(Transform t)
        {
            for (Transform u = t; u != null; u = u.parent)
                if (mergedTo.TryGetValue(u, out Transform to)) return to;
            return t;
        }
        for (int i = 0; i < bones.Length; i++)
        {
            Transform b = bones[i] != null ? Merged(bones[i]) : null;
            onHead[i] = b != null && (b.IsChildOf(head) || b == neck);
        }
        var counts = mesh.GetBonesPerVertex();
        var weights = mesh.GetAllBoneWeights();
        int start = 0, total = 0, head_ = 0;
        for (int v = 0; v < counts.Length; v++)
        {
            int n = counts[v];
            if (n > 0 && v % 7 == 0)
            {
                BoneWeight1 top = weights[start];
                for (int i = 1; i < n; i++) if (weights[start + i].weight > top.weight) top = weights[start + i];
                total++;
                if (top.boneIndex < onHead.Length && onHead[top.boneIndex]) head_++;
            }
            start += n;
        }
        return total > 0 && head_ > total * 0.7f;
    }

    // -------------------------------------------------------------------------
    // 衣装の骨を素体の骨に付いていかせる（Merge Armature）
    // -------------------------------------------------------------------------

    private class BoneFollower
    {
        public Transform bone, target;
        public Vector3 localPos;
        public Quaternion localRot;
        public void Apply()
        {
            bone.position = target.TransformPoint(localPos);
            bone.rotation = target.rotation * localRot;
        }
    }

    private static List<BoneFollower> MergeArmatureFollowers(GameObject avatar)
    {
        var result = new List<BoneFollower>();
        foreach (var mb in avatar.GetComponentsInChildren<MonoBehaviour>(true))
        {
            if (mb == null || mb.GetType().Name != "ModularAvatarMergeArmature") continue;
            var so = new SerializedObject(mb);
            string prefix = so.FindProperty("prefix")?.stringValue ?? "";
            string suffix = so.FindProperty("suffix")?.stringValue ?? "";
            string targetPath = so.FindProperty("mergeTarget.referencePath")?.stringValue ?? "";
            Transform target = string.IsNullOrEmpty(targetPath) ? null : avatar.transform.Find(targetPath);
            if (target == null)
            {
                Animator a = avatar.GetComponent<Animator>();
                Transform hips = a != null ? a.GetBoneTransform(HumanBodyBones.Hips) : null;
                target = hips != null ? hips.parent : null;
            }
            if (target == null) continue;
            var byName = new Dictionary<string, Transform>();
            foreach (Transform t in target.GetComponentsInChildren<Transform>(true))
                if (!byName.ContainsKey(t.name)) byName[t.name] = t;
            // 親から順に（親を動かしてから子）
            foreach (Transform t in mb.transform.GetComponentsInChildren<Transform>(true))
            {
                if (t == mb.transform) continue;
                string n = t.name;
                if (prefix.Length > 0 && n.StartsWith(prefix)) n = n.Substring(prefix.Length);
                if (suffix.Length > 0 && n.EndsWith(suffix)) n = n.Substring(0, n.Length - suffix.Length);
                if (!byName.TryGetValue(n, out Transform b)) continue;
                result.Add(new BoneFollower
                {
                    bone = t,
                    target = b,
                    localPos = b.InverseTransformPoint(t.position),
                    localRot = Quaternion.Inverse(b.rotation) * t.rotation,
                });
            }
        }
        return result;
    }

    // -------------------------------------------------------------------------
    // 素体を隠す・縮めるシェイプキー
    // -------------------------------------------------------------------------

    private class HidingShape
    {
        public int index;
        public string name;
        public float applied; // 0〜1（今効いている強さ）
        /** Modular Avatar の Shape Changer の Delete（その頂点はビルドで消える） */
        public bool delete;
        public Vector3[] deltas;
        /** 素体に直接入っている値（0〜100）。0 でなければ、どの服を脱いでも残る */
        public float sceneValue;
        /** 効かせている Shape Changer の物の道筋（無ければ素体に直接） */
        public string owner;
    }

    private static readonly System.Text.RegularExpressions.Regex HidingName =
        new System.Text.RegularExpressions.Regex("off|shrink|hide|delete|cut", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static List<HidingShape> HidingShapes(GameObject avatar, SkinnedMeshRenderer body, Func<Transform, bool> removed = null)
    {
        Mesh mesh = body.sharedMesh;
        var list = new List<HidingShape>();
        // Modular Avatar の Shape Changer が素体に効かせるもの（効いている物だけ）
        var fromMa = new Dictionary<string, float>();
        var maOwner = new Dictionary<string, string>();
        var deleted = new HashSet<string>();
        string bodyPath = AnimationUtility.CalculateTransformPath(body.transform, avatar.transform);
        foreach (var mb in avatar.GetComponentsInChildren<MonoBehaviour>(false))
        {
            if (mb == null || !mb.enabled || mb.GetType().Name != "ModularAvatarShapeChanger") continue;
            // 脱いだつもりの物の Shape Changer は効いていないことにする
            if (removed != null && removed(mb.transform)) continue;
            var so = new SerializedObject(mb);
            SerializedProperty shapes = so.FindProperty("m_shapes");
            if (shapes == null || !shapes.isArray) continue;
            for (int i = 0; i < shapes.arraySize; i++)
            {
                SerializedProperty el = shapes.GetArrayElementAtIndex(i);
                if ((el.FindPropertyRelative("Object.referencePath")?.stringValue ?? "") != bodyPath) continue;
                string name = el.FindPropertyRelative("ShapeName")?.stringValue ?? "";
                int type = el.FindPropertyRelative("ChangeType")?.intValue ?? 0;
                float value = el.FindPropertyRelative("Value")?.floatValue ?? 0f;
                fromMa[name] = type == 0 ? 1f : Mathf.Clamp01(value / 100f);
                maOwner[name] = AnimationUtility.CalculateTransformPath(mb.transform, avatar.transform);
                if (type == 0) deleted.Add(name);
            }
        }
        for (int i = 0; i < mesh.blendShapeCount; i++)
        {
            string name = mesh.GetBlendShapeName(i);
            float applied = Mathf.Clamp01(body.GetBlendShapeWeight(i) / 100f);
            bool ma = fromMa.TryGetValue(name, out float maApplied);
            if (!ma && !(HidingName.IsMatch(name) && applied > 0f)) continue;
            var deltas = new Vector3[mesh.vertexCount];
            mesh.GetBlendShapeFrameVertices(i, mesh.GetBlendShapeFrameCount(i) - 1, deltas, null, null);
            list.Add(new HidingShape
            {
                index = i, name = name, applied = Mathf.Max(applied, ma ? maApplied : 0f), delete = deleted.Contains(name), deltas = deltas,
                sceneValue = applied * 100f, owner = ma ? maOwner[name] : null,
            });
        }
        return list;
    }

    // -------------------------------------------------------------------------
    // 形を世界の位置に焼く・近い衣装の頂点を探す
    // -------------------------------------------------------------------------

    /// <summary>
    /// 縮めた頂点の、縮める前の肌が外から見えていたか（縮めると見た目が変わる）。
    /// 服の面から 1cm 以内の頂点は数えない（服からはみ出す肌を引っ込めるための縮めで、縮める前は服の外に出ているのが当たり前）。
    /// 縮めて動いた量が 2mm 未満も数えない。外向きの側の方向だけを見る（体の中へ向かう線は自分の体に当たるだけ）
    /// </summary>
    private static bool SeenBeforeShrink(BakedWorld before, int v, Vector3 now, ClothIndex index, ClothColliders colliders)
    {
        if (before == null || v >= before.verts.Length || v >= before.normals.Length) return false;
        Vector3 p0 = before.verts[v], n0 = before.normals[v];
        if ((p0 - now).sqrMagnitude < 0.002f * 0.002f) return false;
        if (index.Nearest(p0, 0.01f, out _, out _)) return false;
        int clear = 0;
        foreach (Vector3 d in ViewDirections)
        {
            if (Vector3.Dot(d, n0) < 0.2f) continue;
            if (!colliders.Hit(p0 + n0 * 0.003f + d * 0.002f, d, 2f, true)) clear++;
        }
        return clear >= SeenFromDirections;
    }

    private sealed class BakedWorld : IDisposable
    {
        public Mesh mesh;
        public Vector3[] verts;
        public Vector3[] normals;

        public static BakedWorld Of(SkinnedMeshRenderer smr)
        {
            var mesh = new Mesh();
            // 縮小なしで焼き、Renderer の位置と向きだけを掛けると世界の位置になる。
            // ★useScale で焼いていたので、根を縮めたアバター（0.65 倍のおちびちゃんズ）では縮小が二重に掛かり、
            //   深さの mm と近さの判定（3cm）が 1.5 倍ずれていた（measure_fit で骨の位置と比べて分かった。2026-11-18）
            smr.BakeMesh(mesh, false);
            Matrix4x4 m = Matrix4x4.TRS(smr.transform.position, smr.transform.rotation, Vector3.one);
            Vector3[] v = mesh.vertices;
            Vector3[] n = mesh.normals;
            for (int i = 0; i < v.Length; i++) v[i] = m.MultiplyPoint3x4(v[i]);
            for (int i = 0; i < n.Length; i++) n[i] = (smr.transform.rotation * n[i]).normalized;
            return new BakedWorld { mesh = mesh, verts = v, normals = n };
        }

        public void Dispose()
        {
            if (mesh != null) UnityEngine.Object.DestroyImmediate(mesh);
        }
    }

    private sealed class ClothIndex
    {
        public float cell;
        public Dictionary<Vector3Int, List<int>> grid = new Dictionary<Vector3Int, List<int>>();
        public List<Vector3> pos = new List<Vector3>();
        public List<Vector3> nrm = new List<Vector3>();

        Vector3Int Key(Vector3 p) => new Vector3Int(Mathf.FloorToInt(p.x / cell), Mathf.FloorToInt(p.y / cell), Mathf.FloorToInt(p.z / cell));

        public void Add(Vector3 p, Vector3 n)
        {
            int i = pos.Count;
            pos.Add(p);
            nrm.Add(n);
            var k = Key(p);
            if (!grid.TryGetValue(k, out var l)) grid[k] = l = new List<int>();
            l.Add(i);
        }

        public bool Nearest(Vector3 p, float within, out Vector3 at, out Vector3 normal)
        {
            at = default;
            normal = default;
            int r = Mathf.CeilToInt(within / cell);
            Vector3Int k = Key(p);
            float best = within * within;
            int bi = -1;
            for (int x = -r; x <= r; x++)
                for (int y = -r; y <= r; y++)
                    for (int z = -r; z <= r; z++)
                    {
                        if (!grid.TryGetValue(new Vector3Int(k.x + x, k.y + y, k.z + z), out var l)) continue;
                        foreach (int i in l)
                        {
                            float d = (pos[i] - p).sqrMagnitude;
                            if (d < best) { best = d; bi = i; }
                        }
                    }
            if (bi < 0) return false;
            at = pos[bi];
            normal = nrm[bi];
            return true;
        }
    }

    /// <summary>衣装の今の形の当たり（光線を当てる）。シーンには保存しない仮の物</summary>
    private sealed class ClothColliders : IDisposable
    {
        readonly int Layer = 31;
        readonly List<GameObject> objects = new List<GameObject>();
        readonly List<Mesh> meshes = new List<Mesh>();
        public int Count => objects.Count;

        ClothColliders(int layer) { Layer = layer; }

        public static ClothColliders Of(List<SkinnedMeshRenderer> cloth, int layer = 31)
        {
            var c = new ClothColliders(layer);
            foreach (var smr in cloth)
            {
                var mesh = new Mesh();
                smr.BakeMesh(mesh, false);
                var go = new GameObject("_UnibridgeClothCollider " + smr.name) { hideFlags = HideFlags.HideAndDontSave, layer = layer };
                go.transform.SetPositionAndRotation(smr.transform.position, smr.transform.rotation);
                go.AddComponent<MeshCollider>().sharedMesh = mesh;
                c.objects.Add(go);
                c.meshes.Add(mesh);
            }
            Physics.SyncTransforms();
            return c;
        }

        /// <summary>from から dir へ distance までに衣装の面に当たるか。bothSides なら裏からでも</summary>
        public bool Hit(Vector3 from, Vector3 dir, float distance, bool bothSides = false)
        {
            if (dir.sqrMagnitude < 1e-10f) return false;
            bool was = Physics.queriesHitBackfaces;
            Physics.queriesHitBackfaces = bothSides;
            // ★当たりの情報を受け取らない形（bool だけ返す Raycast）は、裏の面に当たる設定を見ず、服の内側から撃つと
            //   素通りした（2026-11-20、靴の中のつま先から 14 方向中 10 方向が「抜ける」と出た。RaycastAll では全方向で靴に
            //   当たっていた）。当たりを受け取る形で撃つ
            try { return Physics.Raycast(from, dir.normalized, out RaycastHit _, distance, 1 << Layer, QueryTriggerInteraction.Ignore); }
            finally { Physics.queriesHitBackfaces = was; }
        }

        /// <summary>Hit と同じ。当たった物の名前と距離（当たらなければ null）。調べるときに使う</summary>
        public string HitWhat(Vector3 from, Vector3 dir, float distance)
        {
            bool was = Physics.queriesHitBackfaces;
            Physics.queriesHitBackfaces = true;
            try
            {
                if (!Physics.Raycast(from, dir.normalized, out RaycastHit h, distance, 1 << Layer, QueryTriggerInteraction.Ignore)) return null;
                return h.collider.gameObject.name.Replace("_UnibridgeClothCollider ", "") + "@" + Mathf.RoundToInt(h.distance * 1000f) + "mm";
            }
            finally { Physics.queriesHitBackfaces = was; }
        }

        public void Dispose()
        {
            foreach (var go in objects) if (go != null) UnityEngine.Object.DestroyImmediate(go);
            foreach (var m in meshes) if (m != null) UnityEngine.Object.DestroyImmediate(m);
            objects.Clear();
            meshes.Clear();
        }
    }

    private static ClothIndex BuildClothIndex(List<SkinnedMeshRenderer> cloth)
    {
        var index = new ClothIndex { cell = 0.015f };
        foreach (var c in cloth)
        {
            using (var b = BakedWorld.Of(c))
                for (int i = 0; i < b.verts.Length && i < b.normals.Length; i++) index.Add(b.verts[i], b.normals[i]);
        }
        return index;
    }

    /// <summary>頂点がいちばん強く付いている骨から、Humanoid の部位の名前を出す（無ければ骨の名前）</summary>
    private static string RegionOf(SkinnedMeshRenderer smr, Mesh baked, int vertex, Dictionary<Transform, HumanBodyBones> boneToHuman)
    {
        Mesh mesh = smr.sharedMesh;
        Transform[] bones = smr.bones;
        if (mesh == null || bones == null || bones.Length == 0) return "unknown";
        var counts = mesh.GetBonesPerVertex();
        var weights = mesh.GetAllBoneWeights();
        if (vertex >= counts.Length) return "unknown";
        int start = 0;
        // 頂点ごとの重みは並べて入っている。数えて始まりを出す（大きなメッシュでは控える）
        if (!boneWeightStart.TryGetValue(mesh, out int[] starts))
        {
            starts = new int[counts.Length];
            int s = 0;
            for (int i = 0; i < counts.Length; i++) { starts[i] = s; s += counts[i]; }
            boneWeightStart[mesh] = starts;
        }
        start = starts[vertex];
        int n = counts[vertex];
        if (n == 0) return "unknown";
        BoneWeight1 top = weights[start];
        for (int i = 1; i < n; i++) if (weights[start + i].weight > top.weight) top = weights[start + i];
        Transform t = top.boneIndex < bones.Length ? bones[top.boneIndex] : null;
        for (Transform u = t; u != null; u = u.parent)
            if (boneToHuman.TryGetValue(u, out HumanBodyBones hb)) return hb.ToString();
        return t != null ? t.name : "unknown";
    }

    private static readonly Dictionary<Mesh, int[]> boneWeightStart = new Dictionary<Mesh, int[]>();
}
