using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;

// ---------------------------------------------------------------------------
// Scene の絵にコンポーネントのギズモを線で描く（Unity の Scene ビューのギズモの代わり）。
//
// 画面なしの Unity では SceneView が無く、OnDrawGizmos・Handles は呼ばれない。そこで、よく使う
// コンポーネントの形を自前で線にして重ねる。VRChat SDK の型は名前で引き（SDK が無いプロジェクトでも
// 読める）、値はリフレクションで読む。
//
//   -sceneView に gizmos があれば、選んでいる物（とその PhysBone の当たり判定）のギズモを描く。
//   gizmosAll なら、シーンのすべての物のギズモを描く（物が多いときは先頭から GIZMO_LIMIT 件まで）。
//
// 描く物: Box／Sphere／Capsule／Mesh Collider・Character Controller・Light（範囲・円錐・向き）・
// Camera（視野）・Reflection Probe（箱）・Audio Source（最小・最大の距離）・VRC PhysBone（骨の
// つながりと半径）・VRC PhysBone Collider・VRC Contact Sender／Receiver・Avatar Descriptor の
// Viewpoint。物の後ろに隠れる線は薄く描く（Unity と同じ）。
// ---------------------------------------------------------------------------
public static partial class UnibridgeTools
{
    private const int GIZMO_LIMIT = 3000;

    private static readonly Color GizmoCollider = new Color(0.57f, 0.96f, 0.55f, 0.9f);
    private static readonly Color GizmoLight = new Color(1f, 0.95f, 0.55f, 0.9f);
    private static readonly Color GizmoCamera = new Color(0.85f, 0.85f, 0.85f, 0.9f);
    private static readonly Color GizmoProbe = new Color(1f, 0.8f, 0.4f, 0.9f);
    private static readonly Color GizmoAudio = new Color(0.5f, 0.7f, 1f, 0.9f);
    private static readonly Color GizmoPhysBone = new Color(1f, 0.85f, 0.3f, 0.95f);
    private static readonly Color GizmoPhysBoneCollider = new Color(0.3f, 0.85f, 1f, 0.95f);
    private static readonly Color GizmoSender = new Color(1f, 0.5f, 0.2f, 0.95f);
    private static readonly Color GizmoReceiver = new Color(0.4f, 1f, 0.6f, 0.95f);
    private static readonly Color GizmoViewpoint = new Color(0.35f, 0.6f, 1f, 1f);

    private sealed class GizmoLines
    {
        public readonly List<Vector3> verts = new List<Vector3>();
        public readonly List<Color> colors = new List<Color>();
        public Vector3 camRight = Vector3.right;
        public Vector3 camUp = Vector3.up;

        public void Line(Vector3 a, Vector3 b, Color c)
        {
            verts.Add(a); colors.Add(c);
            verts.Add(b); colors.Add(c);
        }

        public void Circle(Vector3 center, Vector3 u, Vector3 v, float r, Color c, int seg = 32)
        {
            if (!(r > 0f) || float.IsInfinity(r)) return;
            Vector3 prev = center + u * r;
            for (int i = 1; i <= seg; i++)
            {
                float a = i * Mathf.PI * 2f / seg;
                Vector3 p = center + (u * Mathf.Cos(a) + v * Mathf.Sin(a)) * r;
                Line(prev, p, c);
                prev = p;
            }
        }

        /// <summary>半円（u の向きから v を通って -u まで）</summary>
        public void Arc(Vector3 center, Vector3 u, Vector3 v, float r, Color c, int seg = 16)
        {
            Vector3 prev = center + u * r;
            for (int i = 1; i <= seg; i++)
            {
                float a = i * Mathf.PI / seg;
                Vector3 p = center + (u * Mathf.Cos(a) + v * Mathf.Sin(a)) * r;
                Line(prev, p, c);
                prev = p;
            }
        }

        /// <summary>球（3 本の大円と、カメラに向いた輪郭）</summary>
        public void Sphere(Vector3 center, Quaternion rot, float r, Color c)
        {
            Circle(center, rot * Vector3.right, rot * Vector3.up, r, c);
            Circle(center, rot * Vector3.up, rot * Vector3.forward, r, c);
            Circle(center, rot * Vector3.forward, rot * Vector3.right, r, c);
            Circle(center, camRight, camUp, r, c);
        }

        /// <summary>カプセル（rot の Y が軸。height は端から端まで）</summary>
        public void Capsule(Vector3 center, Quaternion rot, float r, float height, Color c)
        {
            float half = Mathf.Max(0f, height * 0.5f - r);
            Vector3 up = rot * Vector3.up, right = rot * Vector3.right, fwd = rot * Vector3.forward;
            Vector3 top = center + up * half, bottom = center - up * half;
            Circle(top, right, fwd, r, c);
            Circle(bottom, right, fwd, r, c);
            foreach (Vector3 side in new[] { right, fwd })
            {
                Line(top + side * r, bottom + side * r, c);
                Line(top - side * r, bottom - side * r, c);
                Arc(top, side, up, r, c);
                Arc(bottom, side, -up, r, c);
            }
        }

        public void Box(Matrix4x4 m, Vector3 center, Vector3 size, Color c)
        {
            Vector3 h = size * 0.5f;
            var p = new Vector3[8];
            for (int i = 0; i < 8; i++)
                p[i] = m.MultiplyPoint3x4(center + new Vector3((i & 1) != 0 ? h.x : -h.x, (i & 2) != 0 ? h.y : -h.y, (i & 4) != 0 ? h.z : -h.z));
            int[,] e = { { 0, 1 }, { 2, 3 }, { 4, 5 }, { 6, 7 }, { 0, 2 }, { 1, 3 }, { 4, 6 }, { 5, 7 }, { 0, 4 }, { 1, 5 }, { 2, 6 }, { 3, 7 } };
            for (int i = 0; i < 12; i++) Line(p[e[i, 0]], p[e[i, 1]], c);
        }

        /// <summary>小さな印（3 本の線と球。Viewpoint など）</summary>
        public void Marker(Vector3 p, float size, Color c)
        {
            Line(p - Vector3.right * size, p + Vector3.right * size, c);
            Line(p - Vector3.up * size, p + Vector3.up * size, c);
            Line(p - Vector3.forward * size, p + Vector3.forward * size, c);
            Circle(p, camRight, camUp, size * 0.6f, c, 20);
        }
    }

    private static float MaxAbs(Vector3 v) => Mathf.Max(Mathf.Abs(v.x), Mathf.Max(Mathf.Abs(v.y), Mathf.Abs(v.z)));

    private static object GizmoField(object o, string name)
    {
        if (o == null) return null;
        for (Type t = o.GetType(); t != null && t != typeof(object); t = t.BaseType)
        {
            FieldInfo f = t.GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
            if (f != null) return f.GetValue(o);
        }
        return null;
    }

    private static float GizmoFloat(object o, string name, float d = 0f) => GizmoField(o, name) is float f ? f : d;
    private static Vector3 GizmoVec(object o, string name) => GizmoField(o, name) is Vector3 v ? v : Vector3.zero;
    private static Quaternion GizmoQuat(object o, string name) => GizmoField(o, name) is Quaternion q && (q.x != 0 || q.y != 0 || q.z != 0 || q.w != 0) ? q : Quaternion.identity;
    private static int GizmoEnum(object o, string name) { object v = GizmoField(o, name); return v is Enum ? Convert.ToInt32(v) : (v is int i ? i : 0); }

    /// <summary>型の名前（基底を含む）に name があるか。SDK の型を名前で見分ける</summary>
    private static bool IsTypeNamed(Type t, string name)
    {
        for (; t != null && t != typeof(MonoBehaviour); t = t.BaseType)
            if (t.Name == name) return true;
        return false;
    }

    /// <summary>描き先にギズモを重ねる。selected は選んでいる物、all ならシーンのすべて</summary>
    private static void DrawSceneGizmos(Camera cam, RenderTexture target, List<GameObject> selected, bool all)
    {
        var lines = new GizmoLines { camRight = cam.transform.right, camUp = cam.transform.up };
        var components = new List<Component>();
        var seen = new HashSet<Component>();
        void Add(Component c) { if (c != null && seen.Add(c) && components.Count < GIZMO_LIMIT) components.Add(c); }
        if (all)
        {
            for (int s = 0; s < UnityEngine.SceneManagement.SceneManager.sceneCount; s++)
            {
                var scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(s);
                if (!scene.isLoaded) continue;
                foreach (GameObject root in scene.GetRootGameObjects())
                    foreach (Component c in root.GetComponentsInChildren<Component>(false)) Add(c);
            }
        }
        else if (selected != null)
        {
            foreach (GameObject go in selected)
                if (go != null)
                    foreach (Component c in go.GetComponents<Component>()) Add(c);
        }
        // 選んだ PhysBone の当たり判定も描く（Unity の PhysBone の Inspector と同じ）
        foreach (Component c in components.ToArray())
            if (c != null && IsTypeNamed(c.GetType(), "VRCPhysBoneBase") && GizmoField(c, "colliders") is IList cols)
                foreach (object col in cols) Add(col as Component);

        SceneVisibilityManager svm = SceneVisibilityManager.instance;
        foreach (Component c in components)
        {
            if (c == null || !c.gameObject.activeInHierarchy || svm.IsHidden(c.gameObject, false)) continue;
            try { GizmoOf(c, lines, cam); }
            catch (Exception e) { Debug.LogWarning($"[UnibridgeTools] gizmo {c.GetType().Name}: {e.Message}"); }
        }
        if (lines.verts.Count == 0) return;

        var mesh = new Mesh { hideFlags = HideFlags.HideAndDontSave, indexFormat = UnityEngine.Rendering.IndexFormat.UInt32 };
        var idx = new int[lines.verts.Count];
        for (int i = 0; i < idx.Length; i++) idx[i] = i;
        mesh.SetVertices(lines.verts);
        mesh.SetColors(lines.colors);
        mesh.SetIndices(idx, MeshTopology.Lines, 0);
        Material mat = LineMaterial();
        var cb = new UnityEngine.Rendering.CommandBuffer { name = "UnibridgeGizmos" };
        try
        {
            cb.SetRenderTarget(target);
            cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
            // 隠れる所は薄く、見える所は濃く（Unity のギズモと同じ）。材質の値は描く命令を積むときに
            // 写されないので、2 回に分けて流す
            mat.SetColor("_Color", new Color(1f, 1f, 1f, 0.3f));
            mat.SetInt("_ZTest", (int)UnityEngine.Rendering.CompareFunction.Greater);
            mat.SetFloat("_ZBias", 0f);
            cb.DrawMesh(mesh, Matrix4x4.identity, mat, 0, 0);
            Graphics.ExecuteCommandBuffer(cb);
            cb.Clear();
            cb.SetRenderTarget(target);
            cb.SetViewProjectionMatrices(cam.worldToCameraMatrix, cam.projectionMatrix);
            mat.SetColor("_Color", Color.white);
            mat.SetInt("_ZTest", (int)UnityEngine.Rendering.CompareFunction.LessEqual);
            cb.DrawMesh(mesh, Matrix4x4.identity, mat, 0, 0);
            Graphics.ExecuteCommandBuffer(cb);
        }
        finally
        {
            cb.Release();
            UnityEngine.Object.DestroyImmediate(mesh);
        }
    }

    private static void GizmoOf(Component c, GizmoLines g, Camera view)
    {
        Transform t = c.transform;
        switch (c)
        {
            case BoxCollider b:
                if (!b.enabled) return;
                g.Box(t.localToWorldMatrix, b.center, b.size, GizmoCollider);
                return;
            case SphereCollider s:
                if (!s.enabled) return;
                g.Sphere(t.TransformPoint(s.center), t.rotation, s.radius * MaxAbs(t.lossyScale), GizmoCollider);
                return;
            case CapsuleCollider cap:
            {
                if (!cap.enabled) return;
                Vector3 ls = t.lossyScale;
                Quaternion axis = cap.direction == 0 ? Quaternion.Euler(0, 0, 90) : cap.direction == 2 ? Quaternion.Euler(90, 0, 0) : Quaternion.identity;
                float along = cap.direction == 0 ? Mathf.Abs(ls.x) : cap.direction == 2 ? Mathf.Abs(ls.z) : Mathf.Abs(ls.y);
                float across = cap.direction == 0 ? Mathf.Max(Mathf.Abs(ls.y), Mathf.Abs(ls.z)) : cap.direction == 2 ? Mathf.Max(Mathf.Abs(ls.x), Mathf.Abs(ls.y)) : Mathf.Max(Mathf.Abs(ls.x), Mathf.Abs(ls.z));
                g.Capsule(t.TransformPoint(cap.center), t.rotation * axis, cap.radius * across, cap.height * along, GizmoCollider);
                return;
            }
            case CharacterController cc:
                g.Capsule(t.TransformPoint(cc.center), t.rotation, cc.radius * MaxAbs(t.lossyScale), cc.height * Mathf.Abs(t.lossyScale.y), GizmoCollider);
                return;
            case MeshCollider mc:
            {
                if (!mc.enabled || mc.sharedMesh == null) return;
                Mesh m = mc.sharedMesh;
                if (!m.isReadable) { Bounds bb = m.bounds; g.Box(t.localToWorldMatrix, bb.center, bb.size, GizmoCollider); return; }
                Vector3[] v = m.vertices;
                int[] tri = m.triangles;
                Matrix4x4 w = t.localToWorldMatrix;
                int max = Math.Min(tri.Length, 30000 * 3);
                for (int i = 0; i + 2 < max; i += 3)
                {
                    Vector3 a = w.MultiplyPoint3x4(v[tri[i]]), b2 = w.MultiplyPoint3x4(v[tri[i + 1]]), c2 = w.MultiplyPoint3x4(v[tri[i + 2]]);
                    g.Line(a, b2, GizmoCollider); g.Line(b2, c2, GizmoCollider); g.Line(c2, a, GizmoCollider);
                }
                return;
            }
            case Light l:
                if (!l.enabled) return;
                if (l.type == LightType.Point) g.Sphere(t.position, t.rotation, l.range, GizmoLight);
                else if (l.type == LightType.Spot)
                {
                    float r = Mathf.Tan(l.spotAngle * 0.5f * Mathf.Deg2Rad) * l.range;
                    Vector3 end = t.position + t.forward * l.range;
                    g.Circle(end, t.right, t.up, r, GizmoLight);
                    foreach (Vector3 d in new[] { t.right, -t.right, t.up, -t.up }) g.Line(t.position, end + d * r, GizmoLight);
                }
                else if (l.type == LightType.Directional)
                {
                    float r = 0.25f * Mathf.Max(0.1f, HandleSizeAt(view, t.position));
                    g.Circle(t.position, t.right, t.up, r, GizmoLight);
                    for (int i = 0; i < 8; i++)
                    {
                        float a = i * Mathf.PI / 4f;
                        Vector3 o = t.position + (t.right * Mathf.Cos(a) + t.up * Mathf.Sin(a)) * r;
                        g.Line(o, o + t.forward * r * 4f, GizmoLight);
                    }
                }
                else
                {
                    Vector2 size = l.areaSize;
                    g.Box(t.localToWorldMatrix, Vector3.zero, new Vector3(size.x, size.y, 0f), GizmoLight);
                }
                return;
            case Camera cam:
            {
                if (!cam.enabled || cam.hideFlags != HideFlags.None) return;
                float aspect = cam.targetTexture != null ? (float)cam.targetTexture.width / cam.targetTexture.height : 16f / 9f;
                var corners = new Vector3[8];
                for (int k = 0; k < 2; k++)
                {
                    float d = k == 0 ? cam.nearClipPlane : Mathf.Min(cam.farClipPlane, 1000f);
                    float h = cam.orthographic ? cam.orthographicSize : Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad) * d;
                    float w = h * aspect;
                    for (int i = 0; i < 4; i++)
                        corners[k * 4 + i] = t.TransformPoint(new Vector3(i == 0 || i == 3 ? -w : w, i < 2 ? -h : h, d));
                }
                for (int i = 0; i < 4; i++)
                {
                    g.Line(corners[i], corners[(i + 1) % 4], GizmoCamera);
                    g.Line(corners[4 + i], corners[4 + (i + 1) % 4], GizmoCamera);
                    g.Line(corners[i], corners[4 + i], GizmoCamera);
                }
                return;
            }
            case ReflectionProbe p:
                if (!p.enabled) return;
                g.Box(Matrix4x4.Translate(t.position), p.center, p.size, GizmoProbe);
                return;
            case AudioSource a:
                if (!a.enabled || a.spatialBlend <= 0f) return;
                g.Sphere(t.position, Quaternion.identity, a.minDistance, GizmoAudio);
                g.Sphere(t.position, Quaternion.identity, a.maxDistance, GizmoAudio);
                return;
        }
        Type type = c.GetType();
        if (c is Behaviour bh && !bh.enabled) return;
        if (IsTypeNamed(type, "VRCPhysBoneBase")) { PhysBoneGizmo(c, g); return; }
        if (IsTypeNamed(type, "VRCPhysBoneColliderBase")) { ShapeGizmo(c, g, GizmoPhysBoneCollider, true); return; }
        if (IsTypeNamed(type, "ContactSender")) { ShapeGizmo(c, g, GizmoSender, false); return; }
        if (IsTypeNamed(type, "ContactReceiver")) { ShapeGizmo(c, g, GizmoReceiver, false); return; }
        if (IsTypeNamed(type, "VRC_AvatarDescriptor"))
        {
            Vector3 p = ViewpointWorld(c);
            g.Marker(p, 0.03f, GizmoViewpoint);
        }
    }

    /// <summary>その位置で、画面の高さの 1/10 くらいになる長さ（Unity の HandleUtility.GetHandleSize の代わり）</summary>
    private static float HandleSizeAt(Camera cam, Vector3 p)
    {
        if (cam.orthographic) return cam.orthographicSize * 0.2f;
        float d = Vector3.Dot(p - cam.transform.position, cam.transform.forward);
        return Mathf.Max(0.01f, d) * Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad) * 0.2f;
    }

    /// <summary>Avatar Descriptor の Viewpoint の場所（SDK の Inspector と同じく、アバターの根から見た位置）</summary>
    internal static Vector3 ViewpointWorld(Component descriptor)
    {
        return descriptor.transform.TransformPoint(GizmoVec(descriptor, "ViewPosition"));
    }

    /// <summary>VRC の当たり判定・Contact の形（Sphere・Capsule・Plane）</summary>
    private static void ShapeGizmo(Component c, GizmoLines g, Color color, bool collider)
    {
        Transform root = GizmoField(c, "rootTransform") as Transform;
        Transform t = root != null ? root : c.transform;
        int shape = GizmoEnum(c, "shapeType");
        Vector3 pos = t.TransformPoint(GizmoVec(c, "position"));
        Quaternion rot = t.rotation * GizmoQuat(c, "rotation");
        float scale = MaxAbs(t.lossyScale);
        float r = GizmoFloat(c, "radius") * scale;
        float h = GizmoFloat(c, "height") * scale;
        if (shape == 0) g.Sphere(pos, rot, r, color);
        else if (shape == 1) g.Capsule(pos, rot, r, Mathf.Max(h, r * 2f), color);
        else if (collider)
        {
            // 面（法線は Y）。広さは無いので、見える大きさの四角と法線を描く
            float s = Mathf.Max(0.05f, scale * 0.15f);
            g.Box(Matrix4x4.TRS(pos, rot, Vector3.one), Vector3.zero, new Vector3(s * 2f, 0f, s * 2f), color);
            g.Line(pos, pos + rot * Vector3.up * s, color);
        }
    }

    /// <summary>PhysBone の骨のつながりと、骨ごとの半径（カメラに向いた輪）</summary>
    private static void PhysBoneGizmo(Component c, GizmoLines g)
    {
        Transform root = GizmoField(c, "rootTransform") as Transform;
        if (root == null) root = c.transform;
        var ignore = new HashSet<Transform>();
        if (GizmoField(c, "ignoreTransforms") is IList ig) foreach (object o in ig) if (o is Transform it) ignore.Add(it);
        float radius = GizmoFloat(c, "radius");
        AnimationCurve curve = GizmoField(c, "radiusCurve") as AnimationCurve;
        Vector3 endpoint = GizmoVec(c, "endpointPosition");
        float scale = MaxAbs(root.lossyScale);
        // 深さの最大（半径の曲線は根 0 → 先端 1）
        int maxDepth = 0;
        void Depth(Transform x, int d) { if (ignore.Contains(x)) return; maxDepth = Math.Max(maxDepth, d); foreach (Transform ch in x) Depth(ch, d + 1); }
        Depth(root, 0);
        if (endpoint != Vector3.zero) maxDepth++;
        int count = 0;
        void Walk(Transform x, int d)
        {
            if (ignore.Contains(x) || ++count > 2000) return;
            float tNorm = maxDepth > 0 ? (float)d / maxDepth : 0f;
            float r = radius * (curve != null && curve.length > 0 ? curve.Evaluate(tNorm) : 1f) * scale;
            g.Circle(x.position, g.camRight, g.camUp, r, GizmoPhysBone, 20);
            int kids = 0;
            foreach (Transform ch in x)
            {
                if (ignore.Contains(ch)) continue;
                kids++;
                g.Line(x.position, ch.position, GizmoPhysBone);
                Walk(ch, d + 1);
            }
            if (kids == 0 && endpoint != Vector3.zero)
            {
                Vector3 e = x.TransformPoint(endpoint);
                g.Line(x.position, e, GizmoPhysBone);
                float re = radius * (curve != null && curve.length > 0 ? curve.Evaluate(1f) : 1f) * scale;
                g.Circle(e, g.camRight, g.camUp, re, GizmoPhysBone, 20);
            }
        }
        Walk(root, 0);
    }

    // ------------------------------------------------------------------
    // Scene の取っ手（画面で引いて動かす点）と、選んでいる物の中心。
    //   GetSceneHandles -ids a,b
    //     → [UnibridgeHandles] {"hasCenter":true,"center":[x,y,z],"handles":[...]}
    //   center は選んでいる物（子を含む）の Renderer の範囲の中心（Unity の Pivot/Center の Center）。
    //   handles は値が位置になっているもの（今は Avatar Descriptor の Viewpoint）。画面は world を
    //   動かし、origin で親から見た値に直して、ふつうの値の書き込み（apply-edit）で書く
    // ------------------------------------------------------------------
    [Serializable]
    private class SceneHandle
    {
        public string id;
        public int componentIndex;
        public string typeId;
        public string property;
        public string label;
        public float[] world;
        public float[] originPosition;
        public float[] originRotation;
        public float[] originScale;
    }

    [Serializable]
    private class SceneHandlesResult
    {
        public bool hasCenter;
        public float[] center;
        public float[] extents = new float[3];
        public SceneHandle[] handles;
    }

    private static float[] F3(Vector3 v) => new[] { v.x, v.y, v.z };

    public static void GetSceneHandles()
    {
        try
        {
            TryLoadScene(out string _);
            var result = new SceneHandlesResult { center = new float[3], handles = new SceneHandle[0] };
            var handles = new List<SceneHandle>();
            Bounds? bounds = null;
            foreach (var (id, go) in GameObjectsOfIdsWithIds(GetArg("-ids")))
            {
                foreach (Renderer r in go.GetComponentsInChildren<Renderer>(false))
                {
                    if (!r.enabled || IsPreviewProxy(r)) continue;
                    // 作者が広げた描画範囲（SkinnedMeshRenderer の Bounds）ではなく、メッシュそのものの範囲
                    Bounds b = ContentBounds(r);
                    if (bounds == null) bounds = b;
                    else { Bounds bb = bounds.Value; bb.Encapsulate(b); bounds = bb; }
                }
                Component[] components = go.GetComponents<Component>().Where(c => c != null).ToArray();
                for (int i = 0; i < components.Length; i++)
                {
                    Component c = components[i];
                    if (!IsTypeNamed(c.GetType(), "VRC_AvatarDescriptor")) continue;
                    Transform t = c.transform;
                    handles.Add(new SceneHandle
                    {
                        id = id,
                        componentIndex = i,
                        typeId = MakeTypeId(c.GetType()),
                        property = "ViewPosition",
                        label = "Viewpoint",
                        world = F3(ViewpointWorld(c)),
                        originPosition = F3(t.position),
                        originRotation = new[] { t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w },
                        originScale = F3(t.lossyScale),
                    });
                }
            }
            if (bounds != null)
            {
                result.hasCenter = true;
                result.center = F3(bounds.Value.center);
                result.extents = F3(bounds.Value.extents);
            }
            result.handles = handles.ToArray();
            Debug.Log("[UnibridgeHandles] " + JsonUtility.ToJson(result));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] GetSceneHandles failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // ------------------------------------------------------------------
    // 頂点に吸着（Unity の V キー）。画面の点にいちばん近い頂点の世界の位置を返す。
    //   NearestVertex -x -y -width -height <視点> [-onlyId id] [-excludeId id] [-radius 40]
    //     → [UnibridgeVertex] {"found":true,"world":[x,y,z],"distance":px}
    //   onlyId はその物（子を含む）の頂点だけ（つかむ側）、excludeId はその物を除く（吸い付く先）。
    //   隠した物・押せなくした物は見ない。スキンのメッシュは今の姿で見る
    // ------------------------------------------------------------------
    [Serializable]
    private class VertexResult
    {
        public bool found;
        public float[] world = new float[3];
        public float distance;
    }

    private static GameObject ObjectOfId(string id)
    {
        if (string.IsNullOrEmpty(id) || !GlobalObjectId.TryParse(id, out GlobalObjectId gid)) return null;
        return GlobalObjectId.GlobalObjectIdentifierToObjectSlow(gid) as GameObject;
    }

    public static void NearestVertex()
    {
        try
        {
            int width = Mathf.Clamp(ParseIntArg("-width", 960), 16, 4096);
            int height = Mathf.Clamp(ParseIntArg("-height", 540), 16, 4096);
            float x = ParseIntArg("-x", 0);
            float y = ParseIntArg("-y", 0);
            float radius = Mathf.Clamp(ParseIntArg("-radius", 40), 4, 200);
            TryLoadScene(out string _);
            if (!TryReadPose(out PreviewPose pose)) throw new UnibridgeError("gizmos.no_pose", "No camera pose was given");
            Camera cam = EnsurePreviewCamera();
            cam.aspect = (float)width / height;
            ApplyPose(cam, pose);
            GameObject only = ObjectOfId(GetArg("-onlyId"));
            GameObject exclude = ObjectOfId(GetArg("-excludeId"));
            var result = new VertexResult();
            float best = radius;
            float bestDepth = float.MaxValue;
            // 画面の点はカメラの描き先の大きさで見る（上が 0）
            Vector2 target = new Vector2(x, y);
            Vector2 ToScreen(Vector3 w)
            {
                Vector3 vp = cam.WorldToViewportPoint(w);
                return new Vector2(vp.x * width, (1f - vp.y) * height);
            }
            foreach (Renderer r in CollectSceneRenderers())
            {
                if (r == null || !r.enabled || !r.gameObject.activeInHierarchy || IsPreviewProxy(r)) continue;
                if (only != null && !r.transform.IsChildOf(only.transform)) continue;
                if (exclude != null && r.transform.IsChildOf(exclude.transform)) continue;
                if (!IsScenePickable(r.gameObject) || SceneVisibilityManager.instance.IsHidden(r.gameObject, false)) continue;
                // 画面での範囲に点が入らない物は見ない
                Bounds b = r.bounds;
                Vector2 min = new Vector2(float.MaxValue, float.MaxValue), max = new Vector2(float.MinValue, float.MinValue);
                bool front = false;
                for (int i = 0; i < 8; i++)
                {
                    Vector3 corner = b.center + Vector3.Scale(b.extents, new Vector3((i & 1) != 0 ? 1 : -1, (i & 2) != 0 ? 1 : -1, (i & 4) != 0 ? 1 : -1));
                    if (cam.WorldToViewportPoint(corner).z > 0) front = true;
                    Vector2 sp = ToScreen(corner);
                    min = Vector2.Min(min, sp);
                    max = Vector2.Max(max, sp);
                }
                if (!front || target.x < min.x - radius || target.x > max.x + radius || target.y < min.y - radius || target.y > max.y + radius) continue;
                Mesh mesh = null;
                bool temp = false;
                Matrix4x4 m = r.transform.localToWorldMatrix;
                if (r is SkinnedMeshRenderer smr && smr.sharedMesh != null)
                {
                    mesh = new Mesh();
                    temp = true;
                    smr.BakeMesh(mesh, false);
                    m = Matrix4x4.TRS(r.transform.position, r.transform.rotation, Vector3.one);
                }
                else if (r.TryGetComponent(out MeshFilter mf)) mesh = mf.sharedMesh;
                if (mesh == null) continue;
                try
                {
                    if (!temp && !mesh.isReadable) continue;
                    Vector3[] verts = mesh.vertices;
                    for (int i = 0; i < verts.Length; i++)
                    {
                        Vector3 w = m.MultiplyPoint3x4(verts[i]);
                        Vector3 vp = cam.WorldToViewportPoint(w);
                        if (vp.z <= 0) continue;
                        float d = Vector2.Distance(new Vector2(vp.x * width, (1f - vp.y) * height), target);
                        // ほぼ同じ近さなら手前の頂点（裏側の頂点に吸い付かない）
                        if (d < best - 2f || (d < best + 2f && vp.z < bestDepth))
                        {
                            best = Mathf.Min(best, d);
                            bestDepth = vp.z;
                            result.found = true;
                            result.world = F3(w);
                            result.distance = d;
                        }
                    }
                }
                finally
                {
                    if (temp) UnityEngine.Object.DestroyImmediate(mesh);
                }
            }
            Debug.Log("[UnibridgeVertex] " + JsonUtility.ToJson(result));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] NearestVertex failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // ------------------------------------------------------------------
    // Project の「新規作成」に足す、拡張が登録した作れるもの（Unity の Assets/Create の CreateAssetMenu）。
    //   ListCreatableAssets → [UnibridgeCreatable] {"items":[{"menu":"VRChat/Avatars/Expressions Menu","fileName":"..","type":"..","order":0}]}
    // ------------------------------------------------------------------
    [Serializable]
    private class CreatableItem
    {
        public string menu;
        public string fileName;
        public string type;
        public int order;
    }

    [Serializable]
    private class CreatableList
    {
        public CreatableItem[] items;
    }

    public static void ListCreatableAssets()
    {
        try
        {
            var items = new List<CreatableItem>();
            foreach (Type t in TypeCache.GetTypesWithAttribute<CreateAssetMenuAttribute>())
            {
                if (t.IsAbstract || t.IsGenericType || !typeof(ScriptableObject).IsAssignableFrom(t)) continue;
                var a = (CreateAssetMenuAttribute)Attribute.GetCustomAttribute(t, typeof(CreateAssetMenuAttribute));
                if (a == null) continue;
                string menu = string.IsNullOrEmpty(a.menuName) ? ObjectNames.NicifyVariableName(t.Name) : a.menuName;
                items.Add(new CreatableItem { menu = menu, fileName = a.fileName ?? "", type = t.AssemblyQualifiedName, order = a.order });
            }
            items.Sort((x, y) => string.Compare(x.menu, y.menu, StringComparison.OrdinalIgnoreCase));
            Debug.Log("[UnibridgeCreatable] " + JsonUtility.ToJson(new CreatableList { items = items.ToArray() }));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ListCreatableAssets failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // ------------------------------------------------------------------
    // 参照をたどる（Unity の Project の右クリックの Find References In Scene・Select Dependencies）。
    //   FindSceneReferences -assetPath <Assets/..> | -targetId <GameObject>
    //     → [UnibridgeRefs] {"ids":[..]}  そのアセット（中のサブアセットを含む）か、その物・そのコンポーネントを
    //       参照しているシーンの物。参照している物は除く自分自身
    //   ListDependencies -assetPath <Assets/..> | -targetId <GameObject>
    //     → [UnibridgeDeps] {"paths":[..]}  そのアセットが使っているアセット（入れ子も。自分とスクリプトは除く）
    // ------------------------------------------------------------------
    [Serializable] private class RefsResult { public string[] ids; }
    [Serializable] private class DepsResult { public string[] paths; }

    public static void FindSceneReferences()
    {
        try
        {
            TryLoadScene(out string _);
            var targets = new HashSet<UnityEngine.Object>();
            GameObject self = null;
            string assetPath = GetArg("-assetPath");
            if (!string.IsNullOrEmpty(assetPath))
            {
                foreach (UnityEngine.Object o in AssetDatabase.LoadAllAssetsAtPath(assetPath)) if (o != null) targets.Add(o);
                if (targets.Count == 0) throw new UnibridgeError("gizmos.asset_not_found", $"Asset not found: {assetPath}", "path", assetPath);
            }
            else
            {
                self = ObjectOfId(GetArg("-targetId"));
                if (self == null) throw new UnibridgeError("gizmos.object_not_found", "Target object not found");
                targets.Add(self);
                foreach (Component c in self.GetComponents<Component>()) if (c != null) targets.Add(c);
            }
            var ids = new List<string>();
            for (int s = 0; s < UnityEngine.SceneManagement.SceneManager.sceneCount; s++)
            {
                var scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(s);
                if (!scene.isLoaded) continue;
                foreach (GameObject root in scene.GetRootGameObjects())
                    foreach (Transform t in root.GetComponentsInChildren<Transform>(true))
                    {
                        GameObject go = t.gameObject;
                        if (go == self || (go.hideFlags & HideFlags.HideInHierarchy) != 0) continue;
                        bool hit = false;
                        foreach (Component c in go.GetComponents<Component>())
                        {
                            if (c == null || hit) continue;
                            var so = new SerializedObject(c);
                            SerializedProperty it = so.GetIterator();
                            while (it.Next(true))
                            {
                                if (it.propertyType != SerializedPropertyType.ObjectReference) continue;
                                UnityEngine.Object v = it.objectReferenceValue;
                                if (v != null && targets.Contains(v)) { hit = true; break; }
                            }
                        }
                        if (hit) ids.Add(GlobalObjectId.GetGlobalObjectIdSlow(go).ToString());
                    }
            }
            Debug.Log("[UnibridgeRefs] " + JsonUtility.ToJson(new RefsResult { ids = ids.ToArray() }));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] FindSceneReferences failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    public static void ListDependencies()
    {
        try
        {
            var paths = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
            string assetPath = GetArg("-assetPath");
            if (!string.IsNullOrEmpty(assetPath))
            {
                foreach (string p in AssetDatabase.GetDependencies(assetPath, true))
                    if (p != assetPath && !p.EndsWith(".cs") && !p.EndsWith(".dll")) paths.Add(p);
            }
            else
            {
                TryLoadScene(out string _);
                GameObject go = ObjectOfId(GetArg("-targetId"));
                if (go == null) throw new UnibridgeError("gizmos.object_not_found", "Target object not found");
                // ★EditorUtility.CollectDependencies は骨（Transform）をたどってアバター全体まで拾う（靴で 168 件）。
                //   その物のコンポーネントが直接指すアセットと、そのアセットが使っているものだけにする
                var direct = new HashSet<string>();
                foreach (Component c in go.GetComponents<Component>())
                {
                    if (c == null) continue;
                    var so = new SerializedObject(c);
                    SerializedProperty it = so.GetIterator();
                    while (it.Next(true))
                    {
                        // 型のスクリプトと、Prefab のつながり（元の Prefab を指すので、アバター全体まで広がる）は見ない
                        if (it.propertyType != SerializedPropertyType.ObjectReference || it.name == "m_Script"
                            || it.name == "m_CorrespondingSourceObject" || it.name == "m_PrefabInstance" || it.name == "m_PrefabAsset") continue;
                        UnityEngine.Object v = it.objectReferenceValue;
                        if (v == null) continue;
                        string p = AssetDatabase.GetAssetPath(v);
                        if (!string.IsNullOrEmpty(p) && (p.StartsWith("Assets/") || p.StartsWith("Packages/"))) direct.Add(p);
                    }
                }
                foreach (string d in direct)
                    foreach (string p in AssetDatabase.GetDependencies(d, true))
                        if (!p.EndsWith(".cs") && !p.EndsWith(".dll") && !p.EndsWith(".unity")) paths.Add(p);
            }
            Debug.Log("[UnibridgeDeps] " + JsonUtility.ToJson(new DepsResult { paths = paths.ToArray() }));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] ListDependencies failed: {e}");
            Done(1);
            return;
        }
        Done(0);
    }

    // ------------------------------------------------------------------
    // シーンを重ねて開く（Unity の Hierarchy の Open Scene Additive・Remove Scene・Set Active Scene）。
    //   SceneOp -op add|close|activate -targetScene <Assets/...unity> [-scenePath <アクティブにしておくシーン>]
    //   （-scenePath はシーンを開く共通の引数なので、重ねるシーンは -targetScene で渡す）
    //   close は、変わっていれば保存してから閉じる（黙って捨てない）。アクティブなシーンは閉じない
    // ------------------------------------------------------------------
    public static void SceneOp()
    {
        try
        {
            if (EditorApplication.isPlaying) throw new UnibridgeError("gizmos.scene_in_play_mode", "Can't open or close scenes in Play mode");
            string op = GetArg("-op") ?? "";
            // 起き直した直後はシーンが開いていない。先にアクティブなシーンを開いておく
            TryLoadScene(out string _);
            string path = NormalizeAssetPath(GetArg("-targetScene") ?? "");
            if (!path.StartsWith("Assets/") || !path.EndsWith(".unity")) throw new UnibridgeError("gizmos.not_scene_path", $"Not a scene path: {path}", "path", path);
            UnityEngine.SceneManagement.Scene found = default;
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var sc = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (string.Equals(NormalizeAssetPath(sc.path), path, StringComparison.OrdinalIgnoreCase)) found = sc;
            }
            switch (op)
            {
                case "add":
                    if (found.IsValid() && found.isLoaded) break;
                    if (AssetDatabase.LoadAssetAtPath<SceneAsset>(path) == null) throw new UnibridgeError("gizmos.scene_not_found", $"Scene not found: {path}", "path", path);
                    EditorSceneManager.OpenScene(path, OpenSceneMode.Additive);
                    break;
                case "close":
                {
                    if (!found.IsValid()) break;
                    if (found == EditorSceneManager.GetActiveScene()) throw new UnibridgeError("gizmos.close_active_scene", "Can't close the active scene. Make another scene active first.");
                    if (found.isDirty) EditorSceneManager.SaveScene(found);
                    EditorSceneManager.CloseScene(found, true);
                    break;
                }
                case "activate":
                    if (!found.IsValid() || !found.isLoaded) throw new UnibridgeError("gizmos.scene_not_open", $"Scene is not open: {path}", "path", path);
                    UnityEngine.SceneManagement.SceneManager.SetActiveScene(found);
                    break;
                default:
                    throw new UnibridgeError("gizmos.unknown_op", $"Unknown operation: {op}", "op", op);
            }
            Debug.Log($"[UnibridgeTools] scene-op {op} {path}");
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] SceneOp failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }

    // ------------------------------------------------------------------
    // ベイク（ライト・オクルージョン）。長くかかるので、始めて・様子を聞いて・やめる、に分ける。
    //   BakeOp -op start|status|cancel|clear -kind lighting|occlusion [-scenePath ..]
    //     → [UnibridgeBake] {"running":true,"progress":0.42,"kind":"lighting"}
    //   start は Unity の非同期のベイク（Lightmapping.BakeAsync・StaticOcclusionCulling.GenerateInBackground）を
    //   始めてすぐ返る。終わったかは status で聞く。clear はベイクした結果を消す
    // ------------------------------------------------------------------
    [Serializable] private class BakeStatus { public bool running; public float progress; public string kind; }

    public static void BakeOp()
    {
        try
        {
            if (EditorApplication.isPlaying) throw new UnibridgeError("gizmos.bake_in_play_mode", "Can't bake in Play mode");
            string op = GetArg("-op") ?? "status";
            string kind = GetArg("-kind") ?? "lighting";
            if (op == "start" || op == "clear") TryLoadScene(out string _);
            switch (op)
            {
                case "start":
                    if (Lightmapping.isRunning || StaticOcclusionCulling.isRunning) throw new UnibridgeError("gizmos.bake_running", "Another bake is already running");
                    if (kind == "occlusion")
                    {
                        if (!StaticOcclusionCulling.GenerateInBackground()) throw new UnibridgeError("gizmos.occlusion_bake_start_failed", "Couldn't start the occlusion bake. Check that some objects are marked Occluder Static.");
                    }
                    else if (!Lightmapping.BakeAsync()) throw new UnibridgeError("gizmos.light_bake_start_failed", "Couldn't start the light bake");
                    break;
                case "cancel":
                    if (kind == "occlusion") StaticOcclusionCulling.Cancel();
                    else Lightmapping.Cancel();
                    break;
                case "clear":
                    if (kind == "occlusion") StaticOcclusionCulling.Clear();
                    else
                    {
                        // Unity の Clear Baked Data と同じ（ライトマップと、シーンが指す LightingData の両方）
                        Lightmapping.Clear();
                        Lightmapping.ClearLightingDataAsset();
                    }
                    SaveEditedScene(EditorSceneManager.GetActiveScene());
                    break;
                case "status":
                    break;
                default:
                    throw new UnibridgeError("gizmos.unknown_op", $"Unknown operation: {op}", "op", op);
            }
            bool running = kind == "occlusion" ? StaticOcclusionCulling.isRunning : Lightmapping.isRunning;
            float progress = kind == "occlusion" ? (running ? 0f : 1f) : (running ? Lightmapping.buildProgress : 1f);
            Debug.Log("[UnibridgeBake] " + JsonUtility.ToJson(new BakeStatus { running = running, progress = progress, kind = kind }));
        }
        catch (Exception e)
        {
            Debug.LogError($"[UnibridgeTools] BakeOp failed: {e.Message}");
            Done(1);
            return;
        }
        Done(0);
    }
}
