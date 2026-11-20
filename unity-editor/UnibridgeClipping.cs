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
//     衣装の頂点が近く（3cm 以内）にある素体の頂点だけを見る（素肌の部分は貫通ではない）
//   - exposedHidden: 素体を隠す・縮めるもの（Modular Avatar の Shape Changer、素体の *OFF*・shrink・hide の
//     シェイプキー）で動いた素体の頂点のうち、元の位置の近くに衣装が無いもの。隠したところが見えている
//     （細った脚・穴が見える）
//
// 形は NDMF のプレビューの仮の Renderer があればそれで測る（Modular Avatar の削除・シェイプキーが入った形）。
// 衣装の骨は、Modular Avatar の Merge Armature の衣装なら、名前で対応する素体の骨に付いていく
// （シーンでは衣装の骨は別の木で、素体に姿勢を当てても衣装は動かない）。
//
// 呼び出し: -executeMethod UnibridgeTools.MeasureClipping -out <接頭辞> [-avatarId ..] [-poses rest,arms_down,..]
//           [-bodyPath ..] [-clothPaths a;b] [-without a;b] [-images 1] [-width 512 -height 512]
// -without: その物（と子）を脱いだつもりで測る。衣装に数えず、その下の Shape Changer も効いていないことにする。
//   素体に直接入った *OFF*・shrink の値は残るので、服の切り替えを作ったときに「脱いだら細い腕が見える」が
//   exposedHidden に出る（2026-11-20、パーカーを脱いでも腕が細いままだった）
// 結果は1行で: [UnibridgeClipping] result {...}
// =============================================================================
public static partial class UnibridgeTools
{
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
            var hidingShapes = HidingShapes(avatar, body, Removed);

            var handler = new HumanPoseHandler(anim.avatar, avatar.transform);
            var rest = new HumanPose();
            handler.GetHumanPose(ref rest);

            var poseJson = new List<string>();
            var sheetCells = new List<Color32[]>();
            var ci = CultureInfo.InvariantCulture;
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
                // プレビューの形が無いときは、Shape Changer が消す頂点を外す（ビルドでは消える）
                bool[] deletedMask = null;
                if (bodyProxy == null)
                {
                    deletedMask = new bool[body.sharedMesh.vertexCount];
                    foreach (var h in hidingShapes.Where(h => h.delete))
                        for (int v = 0; v < h.deltas.Length; v++)
                            if (h.deltas[v].sqrMagnitude > 1e-8f) deletedMask[v] = true;
                }
                var dbg = new List<string>();
                var poking = new Dictionary<string, (int count, float max, Bounds bounds)>();
                int checkedHidden = 0, coveredNear = 0, coveredRay = 0;
                var exposed = new Dictionary<string, (int count, Bounds bounds)>();

                using (var bodyBake = BakedWorld.Of(bodyShape))
                {
                    for (int v = 0; v < bodyBake.verts.Length; v++)
                    {
                        if (deletedMask != null && v < deletedMask.Length && deletedMask[v]) continue;
                        Vector3 p = bodyBake.verts[v];
                        if (!index.Nearest(p, 0.03f, out Vector3 cp, out Vector3 cn)) continue;
                        float d = Vector3.Dot(p - cp, cn);
                        if (d <= 0.0008f) continue;
                        // 体の方を向いた面（袖口・襟の裏地）は外側の面ではない
                        if (v < bodyBake.normals.Length && Vector3.Dot(cn, bodyBake.normals[v]) < 0.2f) continue;
                        // 内へ向かって衣装の面を表から通るか（通れば、素体は面の外に出ている）
                        if (!colliders.Hit(p, -cn, d + 0.006f)) continue;
                        string region = RegionOf(bodyShape, bodyBake.mesh, v, boneToHuman);
                        poking.TryGetValue(region, out var cur);
                        var b = cur.count == 0 ? new Bounds(p, Vector3.zero) : cur.bounds;
                        b.Encapsulate(p);
                        poking[region] = (cur.count + 1, Mathf.Max(cur.max, d), b);
                    }
                }

                // 隠したところが見えていないか:
                //   - 縮めた（*OFF*・shrink のシェイプキーで動いた）頂点は、縮んだ今の位置で衣装に覆われているか
                //     （覆われていなければ、細った脚などが見えている）
                //   - Shape Changer の Delete で消える頂点は、消えたあとに残る切り口（消える頂点と面を共にする頂点）が
                //     覆われているか。★消える物そのもの（靴からはみ出すつま先）は見えないので数えない
                if (hidingShapes.Count > 0)
                {
                    // ★縮めた後の位置の面の向きで外を見ていて、胸ごと内へ潰す Chest_OFF では潰れた面の向きがばらばらになり、
                    //   トップスの下に隠れている胸が 1337 頂点「見えている」と出た（2026-11-20、おちびソルト。絵では覆われていた）。
                    //   縮めなかった位置で見るのも誤り（縮めるのは、そのままだと服から出るから）。縮めた今の位置から、
                    //   縮めなかったときの肌の向き（外向き）へ服があるかで見る
                    var zeroed = new List<(int index, float weight)>();
                    foreach (var h in hidingShapes)
                    {
                        if (h.delete || h.index >= body.sharedMesh.blendShapeCount) continue;
                        float w = body.GetBlendShapeWeight(h.index);
                        if (w == 0f) continue;
                        zeroed.Add((h.index, w));
                        body.SetBlendShapeWeight(h.index, 0f);
                    }
                    BakedWorld unshrunk;
                    try { unshrunk = BakedWorld.Of(body); }
                    finally { foreach (var (i, w) in zeroed) body.SetBlendShapeWeight(i, w); }
                    using (unshrunk)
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
                        foreach (int v in check)
                        {
                            if (v >= now.verts.Length || v >= unshrunk.normals.Length) continue;
                            Vector3 p = now.verts[v];
                            Vector3 outward = unshrunk.normals[v];
                            checkedHidden++;
                            if (index.Nearest(p, 0.01f, out _, out _)) { coveredNear++; continue; }
                            // 外へ向けて 15cm 以内に衣装があれば覆われている（ゆったりした服も）
                            if (colliders.Hit(p + outward * 0.001f, outward, 0.15f, true)) { coveredRay++; continue; }
                            string region = RegionOf(body, now.mesh, v, boneToHuman);
                            if (dbg.Count == 0)
                                dbg.Add($"{{\"atCheck\":{(colliders.Hit(new Vector3(-0.001f, 0.559f, -0.005f), new Vector3(0.43f, -0.10f, 0.90f), 1f, true) ? "true" : "false")},\"chestFwd\":{(colliders.Hit(anim.GetBoneTransform(HumanBodyBones.Chest).position, avatar.transform.forward, 1f, true) ? "true" : "false")}}}");
                            if (dbg.Count < 6 && region == "Chest" && v % 97 == 0)
                            {
                                index.Nearest(p, 1f, out Vector3 nc, out _);
                                bool far = colliders.Hit(p + outward * 0.001f, outward, 1f, true);
                                bool back = colliders.Hit(p - outward * 0.001f, -outward, 1f, true);
                                dbg.Add($"{{\"p\":\"{p.ToString("F3")}\",\"u\":\"{unshrunk.verts[v].ToString("F3")}\",\"n\":\"{outward.ToString("F2")}\",\"nearMm\":{((nc - p).magnitude * 1000f).ToString("0", ci)},\"hit1m\":{(far ? "true" : "false")},\"back1m\":{(back ? "true" : "false")}}}");
                            }
                            exposed.TryGetValue(region, out var cur);
                            var bb = cur.count == 0 ? new Bounds(p, Vector3.zero) : cur.bounds;
                            bb.Encapsulate(p);
                            exposed[region] = (cur.count + 1, bb);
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
                sb.Append($"],\"hiddenChecked\":{checkedHidden},\"coveredNear\":{coveredNear},\"coveredRay\":{coveredRay},\"colliders\":{colliders.Count}");
                {
                    // 前から胸へ向けて撃つ（当たりが効いているか）
                    Vector3 chestPos = anim.GetBoneTransform(HumanBodyBones.Chest)?.position ?? avatar.transform.position;
                    Vector3 fwd = avatar.transform.forward;
                    bool hitFront = Physics.Raycast(chestPos + fwd * 0.5f, -fwd, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    bool hitAny = Physics.Raycast(chestPos + fwd * 0.5f, -fwd, 1f, ~0, QueryTriggerInteraction.Ignore);
                    bool inNo = Physics.Raycast(chestPos, fwd, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    bool wasB = Physics.queriesHitBackfaces; Physics.queriesHitBackfaces = true;
                    bool inYes = Physics.Raycast(chestPos, fwd, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    bool inYesHit = Physics.Raycast(chestPos, fwd, out RaycastHit rh, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    var all = Physics.RaycastAll(chestPos + fwd * 0.5f, -fwd, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    bool same = Physics.Raycast(new Vector3(-0.001f, 0.559f, -0.005f), new Vector3(0.43f, -0.10f, 0.90f).normalized, 1f, 1 << 31, QueryTriggerInteraction.Ignore);
                    bool sameC = colliders.Hit(new Vector3(-0.001f, 0.559f, -0.005f), new Vector3(0.43f, -0.10f, 0.90f), 1f, true);
                    dbg.Add($"{{\"same\":{(same ? "true" : "false")},\"sameC\":{(sameC ? "true" : "false")}}}");
                    Physics.queriesHitBackfaces = wasB;
                    dbg.Add($"{{\"inNo\":{(inNo ? "true" : "false")},\"inYes\":{(inYes ? "true" : "false")},\"d\":{(inYesHit ? rh.distance : -1f).ToString("0.000", ci)},\"allFromFront\":\"{string.Join(";", all.Select(a => a.distance.ToString("0.000", ci) + ":" + (a.collider is MeshCollider mc ? mc.sharedMesh.vertexCount.ToString() : "")))}\"}}");
                    var cols = UnityEngine.Object.FindObjectsOfType<MeshCollider>(true).Where(m => m.gameObject.name == "_UnibridgeClothCollider")
                        .Select(m => $"{m.sharedMesh?.vertexCount}@{m.transform.position.ToString("F2")}:{m.bounds.size.ToString("F2")}:{m.enabled}:{m.gameObject.activeInHierarchy}:{m.gameObject.scene.name}");
                    dbg.Add($"{{\"chest\":\"{chestPos.ToString("F3")}\",\"fwd\":\"{fwd.ToString("F2")}\",\"hitFront\":{(hitFront ? "true" : "false")},\"hitAny\":{(hitAny ? "true" : "false")},\"cols\":\"{EscapeJson(string.Join(" | ", cols))}\",\"sim\":\"{Physics.simulationMode}\",\"scenes\":{UnityEngine.SceneManagement.SceneManager.sceneCount}}}");
                }
                sb.Append($",\"dbg\":[{string.Join(",", dbg)}]");
                sb.Append($",\"image\":\"{EscapeJson(imagePath)}\"}}");
                poseJson.Add(sb.ToString());
                // 次の姿勢では今の当たりを使わない（同じ層に古い形が残ると、光線が古い服に当たる）
                colliders.Dispose();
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
    private sealed class ClothColliders
    {
        const int Layer = 31;
        readonly List<GameObject> objects = new List<GameObject>();
        readonly List<Mesh> meshes = new List<Mesh>();
        public int Count => objects.Count;

        public static ClothColliders Of(List<SkinnedMeshRenderer> cloth)
        {
            var c = new ClothColliders();
            foreach (var smr in cloth)
            {
                var mesh = new Mesh();
                smr.BakeMesh(mesh, false);
                var go = new GameObject("_UnibridgeClothCollider") { hideFlags = HideFlags.HideAndDontSave, layer = Layer };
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
            try { return Physics.Raycast(from, dir.normalized, distance, 1 << Layer, QueryTriggerInteraction.Ignore); }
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
