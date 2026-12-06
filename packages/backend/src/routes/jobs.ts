import fs from "node:fs";
import { currentAssistantReplyId } from "../assistant/claude.js";
import path from "node:path";
import { Hono } from "hono";
import { config } from "../config.js";
import { isReadOnlyJob } from "../jobs/quiet.js";
import { jobEvents } from "../jobs/worker.js";
import { apiError, CodedError } from "../api-errors.js";
import { requireWindowsUsable } from "../unity/window-gate.js";
import { streamSSE } from "hono/streaming";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { unityQueue } from "../jobs/queue.js";
import { projectWrittenAt } from "../jobs/write-stamp.js";
import { activeProjectId } from "../projects/scope.js";
import { addUnlessRunning, listRunningJobs } from "../jobs/running.js";
import { getToolAdapter } from "../tools/adapters.js";
import { removeExtractedPackage } from "../files/zip-packages.js";

// ---------------------------------------------------------------------------
// /api/jobs
// ---------------------------------------------------------------------------

export const jobsRouter = new Hono();

/**
 * 操作履歴に出す表示名（任意）。**backendは中身を解釈せず、そのまま記録する**。
 * 選択中のGameObjectの名前を知っているのはfrontendだけなので添えてもらう。
 * 長さだけは制限する（履歴の索引に入るため）。
 */
const historyLabel = z.string().max(200).optional();

/**
 * プレビューで動かした視点。**6つ揃っていないと視点として成立しない**ので、
 * 個別に省略可能にはしない（1つ欠けたまま渡ると、Unity側が既定値で
 * 埋めてまったく別の構図を撮ってしまう）。
 */
export const previewPoseSchema = z.object({
  targetX: z.number(),
  targetY: z.number(),
  targetZ: z.number(),
  yaw: z.number(),
  pitch: z.number(),
  distance: z.number().positive(),
  ortho: z.boolean().optional(),
});

// 構造的な変更だけは name が同じまま op で分かれるので、内側でもう一段
// 判別する（z.discriminatedUnion は同じ判別値を2つ持てない）
const structuralEditSchema = z.discriminatedUnion("op", [
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("gameobject-op"),
    action: z.enum(["create-empty", "duplicate", "paste", "move", "set-active", "unpack", "unpack-completely", "make-prefab", "make-variant"]),
    active: z.boolean().optional(),
    folder: z.string().regex(/^Assets(\/[^/]+)*$/).refine((v) => !v.includes(".."), "bad folder").optional(),
    targetIds: z.array(z.string().min(1).regex(/^[^|]+$/)).max(500).optional(),
    parentId: z.string().optional(),
    parentMode: z.enum(["same", "under", "root"]).optional(),
    siblingOf: z.string().min(1).optional(),
    place: z.enum(["before", "after"]).optional(),
    newName: z.string().max(200).optional(),
    scenePath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("add-prefab"),
    // Prefabモードではルート自身を""で表すため空文字も許容する
    // （シーンモードで空の場合はハンドラ側で400にする）
    parentId: z.string(),
    addPrefabPath: z.string().min(1),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("delete-gameobject"),
    // Prefabモードのルート自身（""）は削除できないのでハンドラ側で400にする
    targetId: z.string(),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("revert-removed-component"),
    instanceId: z.string(),
    assetId: z.string().min(1),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("add-component"),
    targetId: z.string().min(1),
    // **単純名は受け付けない**（"Ns.Type, Asm" の形）。単純名が衝突している
    // Componentが3組7件あり、先勝ちで引くと別のツールの型を掴む（実測 F6）
    typeId: z.string().min(1).refine((v) => v.includes(","), {
      message: 'typeId must be "Namespace.Type, AssemblyName"',
    }),
    scriptGuid: z.string().optional(),
    scenePath: z.string().optional(),
    // 付け外しはまだシーンのみ。**受け取ってから断るのではなく型で持たない**
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("remove-component"),
    targetId: z.string().min(1),
    componentIndex: z.number().int().min(0),
    // 添字と一緒に必ず型を送る（D24）。**optionalにしない**——
    // 送り忘れた経路だけが黙って古い危ない挙動に戻る、という塞ぎ方をしないため
    expectedTypeId: z.string().min(1),
    scenePath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("structural-edit"),
    op: z.literal("revert-removed-gameobject"),
    // Prefabモードではインスタンスのルート自身を""で表すため空文字も許容する
    instanceId: z.string(),
    // 戻す対象。**空だと「どれでもいい」になってしまう**ので必須
    assetId: z.string().min(1),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    label: historyLabel,
  }),
]);

/**
 * 浮いた窓への入力。ジョブ（キュー内）と、モーダル中の直接の口
 * （`POST /api/editor-windows/:id/modal-input`）の**両方で同じ検査**を使う
 */
export const editorWindowInputSchema = z.object({
  name: z.literal("editor-window-input"),
  // **型名ではなくid**（同じ型の窓が何枚も開きうる。F22-2）
  windowId: z.number().int(),
  // 撮った時の世代ID。**省略を許さない**——省略できると
  // 「古いスクリーンショットの座標のまま押す」経路ができる（7.2.2）
  generation: z.string().min(1),
  events: z
    .array(
      z.object({
        // Unity側にも白名簿がある。こちらは**入口で断る**ため
        type: z.enum([
          "MouseDown",
          "MouseUp",
          "MouseMove",
          "MouseDrag",
          "ScrollWheel",
          "KeyDown",
          "KeyUp",
          // フォーカス中のテキスト欄を全選択（エディタのコマンド。OSに依らない）
          "SelectAll",
          // アセットを窓の点に落とす（Project からのドラッグと同じ）
          "DropAsset",
          // 色を選ぶ窓に色を入れる（Unity の色の窓は部品として拾えないので、色は画面で選ぶ）
          "SetColor",
        ]),
        // 窓ローカルの**点**（画像ピクセルではない）
        x: z.number(),
        y: z.number(),
        button: z.number().int().min(0).max(2).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        deltaX: z.number().optional(),
        deltaY: z.number().optional(),
        key: z.string().optional(),
        // 1文字だけ。IMGUIのテキスト欄が見るのはこちら
        character: z.string().length(1).optional(),
        // DropAsset で落とすアセット。プロジェクトの中のアセットだけ
        assetPath: z
          .string()
          .max(1000)
          .regex(/^(Assets|Packages)\//)
          .refine((p) => !p.split("/").includes(".."))
          .optional(),
        // DropAsset で落とすシーンの物（GlobalObjectId。Hierarchy から運んだとき）
        objectId: z.string().max(300).regex(/^GlobalObjectId_V1-/).optional(),
        // SetColor で入れる色（RRGGBB か RRGGBBAA）
        color: z.string().regex(/^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/).optional(),
        intensity: z.number().min(-10).max(10).optional(),
        shift: z.boolean().optional(),
        ctrl: z.boolean().optional(),
        alt: z.boolean().optional(),
        command: z.boolean().optional(),
      })
    )
    // 押し下げと離しを別ジョブに割らせないので複数受ける。
    // 上限はUnity側と揃える（押し続けを1往復に詰め込ませない）
    .min(1)
    .max(64),
  // 押そうとした部品。撮ったあとで配置が動いていたら、Unity 側が点をずらす
  anchor: z
    .object({
      style: z.string().max(200),
      text: z.string().max(2000),
      x: z.number(),
      y: z.number(),
      w: z.number(),
      h: z.number(),
    })
    .optional(),
  label: historyLabel,
  undoMergeKey: z.string().regex(/^[\w-]{1,64}$/).optional(),
});

const otherJobsSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("screenshot"),
    scenePath: z.string().optional(),
    // プレビューで動かした視点。省略時は今までどおり自動フレーミング（Q28）
    pose: previewPoseSchema.optional(),
    // 撮る大きさ（省略時は 1280x720。Scene パネルは枠の大きさを渡す）
    width: z.number().int().min(64).max(1920).optional(),
    height: z.number().int().min(64).max(1920).optional(),
    view: z.string().max(100).optional(),
  }),
  z.object({ name: z.literal("fbx-import"), fbxPath: z.string().min(1) }),
  z.object({ name: z.literal("scene-build"), scenePath: z.string().min(1) }),
  z.object({
    name: z.literal("scene-save"),
    scenePath: z.string().min(1),
    label: z.string().max(200).optional(),
  }),
  z.object({
    name: z.literal("package-import"),
    packagePath: z.string().min(1),
  }),
  z.object({
    name: z.literal("hierarchy-dump"),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
  }),
  z.object({
    name: z.literal("inspector-dump"),
    // Prefabモードではルート自身を""で表すため、空文字も許容する
    targetId: z.string(),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    // 上の部分（GameObject の欄と Transform）だけ。候補の一覧も作らない（速い）
    headerOnly: z.boolean().optional(),
    // 上の部分だけのときも中身を入れる型（frontend が自前で描く型。typeId を ; でつなぐ）
    ownTypes: z.string().optional(),
    // 入れ子の構造の中（その中の一覧も）まで出す（Claude の道具）
    deep: z.boolean().optional(),
  }),
  z.object({
    // 入力は無い。中身が変わるのはパッケージの追加・更新のときだけ
    name: z.literal("component-types"),
  }),
  z.object({
    name: z.literal("undo-op"),
    action: z.enum(["undo", "redo", "state"]),
    scenePath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("menu-items"),
    // 選択状態で `enabled` が変わる（D9'）。省略＝選択なしで測る
    targetId: z.string().optional(),
    scenePath: z.string().optional(),
  }),
  z.object({
    name: z.literal("menu-run"),
    menuPath: z.string().min(1),
    // 一覧を作ったときに見えていたメソッド。食い違えば `stale_view`（D24）。
    // **省略を許さない**——省略できると「とりあえず実行」の経路ができ、
    // パッケージ更新で同じ名前の別の処理を叩くことになる
    expectedMethod: z.string().min(1),
    targetId: z.string().optional(),
    scenePath: z.string().optional(),
  }),
  editorWindowInputSchema,
  z.object({
    name: z.literal("tool-adapter-run"),
    // ファイル名（拡張子なし）。**パスを受け取らない**——受け取ると
    // `../` でtool-data の外のJSONを読ませられる
    adapterId: z.string().min(1).max(200).regex(/^[A-Za-z0-9._-]+$/),
    targetId: z.string().min(1),
    scenePath: z.string().optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("apply-edit"),
    targetId: z.string(),
    scenePath: z.string().optional(),
    prefabPath: z.string().optional(),
    edits: z.array(z.object({
      // -1 は GameObject 自身（有効/無効・名前）。Unity側が書いてよい欄を絞っている
      componentIndex: z.number().int().min(-1),
      // @see PropertyEdit.expectedTypeId（D24）。必須
      expectedTypeId: z.string().min(1),
      path: z.string().min(1),
      type: z.string().min(1),
      value: z.string(),
    })).min(1),
    record: z
      .object({
        clipPath: z.string().regex(/^Assets\/.+\.anim$/).refine((p) => !p.split("/").includes("..")),
        rootId: z.string().min(1),
        time: z.number().finite().min(0),
      })
      .optional(),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("animator-edit"),
    controllerPath: z.string().regex(/^Assets\/.+\.controller$/).refine((p) => !p.split("/").includes("..")),
    ops: z
      .array(
        z.object({
          op: z.enum([
            "add-param", "remove-param", "set-param-default",
            "add-state", "delete-state", "rename-state", "set-motion", "set-speed", "set-write-defaults",
            "set-default-state", "move-state",
            "add-transition", "delete-transition", "set-transition",
            "add-layer", "remove-layer", "rename-layer", "set-layer", "move-layer",
            "add-blendtree-state", "set-blendtree", "add-blend-child", "add-blend-child-tree", "remove-blend-child", "set-blend-child",
            "add-behaviour", "remove-behaviour", "set-behaviour",
          ]),
          paramName: z.string().max(200).optional(),
          paramName2: z.string().max(200).optional(),
          // パラメーターの型・レイヤーのブレンド（Override|Additive）・ブレンドツリーの種類（BlendTreeType）
          paramType: z
            .enum([
              "Float", "Int", "Bool", "Trigger",
              "Override", "Additive",
              "Simple1D", "SimpleDirectional2D", "FreeformDirectional2D", "FreeformCartesian2D", "Direct",
            ])
            .optional(),
          toIndex: z.number().int().min(0).optional(),
          treeId: z.string().max(40).optional(),
          timeScale: z.number().finite().optional(),
          typeName: z.string().max(500).optional(),
          path: z.string().max(1000).optional(),
          propType: z.string().max(40).optional(),
          editValue: z.string().max(10000).optional(),
          value: z.number().finite().optional(),
          flag: z.boolean().optional(),
          machineId: z.string().max(40).optional(),
          stateId: z.string().max(40).optional(),
          name: z.string().max(200).optional(),
          x: z.number().finite().optional(),
          y: z.number().finite().optional(),
          motionPath: z.string().max(1000).refine((p) => p === "" || (/^Assets\//.test(p) && !p.split("/").includes(".."))).optional(),
          fromKind: z.enum(["state", "any", "entry"]).optional(),
          fromId: z.string().max(40).optional(),
          index: z.number().int().min(0).optional(),
          toKind: z.enum(["state", "exit"]).optional(),
          toId: z.string().max(40).optional(),
          hasExitTime: z.boolean().optional(),
          exitTime: z.number().finite().optional(),
          duration: z.number().finite().min(0).optional(),
          conditions: z
            .array(z.object({ parameter: z.string().max(200), mode: z.string().max(20), threshold: z.number().finite() }))
            .max(50)
            .optional(),
        }),
      )
      .min(1)
      .max(200),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("bake"),
    kind: z.enum(["lighting", "occlusion"]),
    scenePath: z.string().regex(/^Assets\/.+\.unity$/).refine((p) => !p.split("/").includes("..")),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("anim-edit"),
    clipPath: z.string().regex(/^Assets\/.+\.anim$/).refine((p) => !p.split("/").includes("..")),
    ops: z
      .array(
        z.object({
          op: z.enum(["set-key", "delete-key", "move-key", "delete-curve", "set-loop"]),
          path: z.string().max(1000).optional(),
          type: z.string().max(200).optional(),
          property: z.string().max(500).optional(),
          time: z.number().finite().min(0).optional(),
          newTime: z.number().finite().min(0).optional(),
          value: z.number().finite().optional(),
          loop: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(500),
    label: historyLabel,
  }),
  z.object({
    name: z.literal("values-edit"),
    kind: z.enum(["scene", "clip", "material"]),
    // clip は .anim、material は .mat。プロジェクトの Assets の中に限る（Unity 側でも確かめる）
    // ★.anim しか通さず、Claude の set_values target material が入口で全部断られていた（2026-11-18）
    clipPath: z.string().regex(/^Assets\/.+\.(anim|mat)$/).refine((p) => !p.split("/").includes("..")).optional(),
    avatarId: z.string().optional(),
    scenePath: z.string().optional(),
    values: z.array(z.object({
      path: z.string(),
      type: z.string().optional(),
      property: z.string().min(1),
      value: z.number().finite(),
      remove: z.boolean().optional(),
      /** material だけ: テクスチャの欄に差すアセット（Assets/...）。"" で外す。value は使わない */
      texture: z.string().max(1000).refine((p) => p === "" || (/^Assets\//.test(p) && !p.split("/").includes(".."))).optional(),
    })).min(1).max(200),
    label: historyLabel,
  }),
]);

const submitSchema = z.union([otherJobsSchema, structuralEditSchema]);

/** ジョブ投入 */
jobsRouter.post("/", zValidator("json", submitSchema), async (c) => {
  const data = c.req.valid("json");

  // Unityを起動してから失敗させると数十秒待たせることになるので入口で止める
  if (data.name === "values-edit" && data.clipPath && !data.clipPath.endsWith(data.kind === "material" ? ".mat" : ".anim")) {
    return c.json({ error: data.kind === "material" ? "clipPath must be Assets/....mat" : "clipPath must be Assets/....anim" }, 400);
  }
  if (data.name === "values-edit" && data.kind === "material" && !data.clipPath) {
    return c.json({ error: "clipPath (Assets/....mat) is required for kind material" }, 400);
  }
  if (data.name === "values-edit" && data.kind !== "material" && data.values.some((v) => v.texture !== undefined)) {
    return c.json({ error: "texture can only be set on a material" }, 400);
  }
  if (data.name === "values-edit" && data.kind === "clip" && !data.clipPath) {
    return c.json({ error: "clipPath is required for clip" }, 400);
  }
  // ★シーンの値は、操作履歴がシーンのファイルを控えるのでパスが要る。渡されていなければ
  //   今開いているシーン（最後に読んだ Hierarchy のもの）にする。無いと控えが取れず、履歴から戻せなかった
  if (data.name === "values-edit" && data.kind === "scene" && !data.scenePath) {
    try {
      const dump = JSON.parse(fs.readFileSync(path.join(config.screenshotDir, "hierarchy.json"), "utf-8")) as { scenePath?: string };
      if (dump.scenePath) data.scenePath = dump.scenePath;
    } catch {
      // Hierarchy をまだ読んでいない。控えは取れないが、Unity の Ctrl+Z では戻せる
    }
  }
  if (data.name === "structural-edit") {
    // add-prefab の parentId が空なのはルートに置く意味（シーンでもPrefabでも）。
    // 空のシーンへアバターを置く最初の1手のために、断らない
    // 削除では空のidが「Prefabのルート自身」を意味してしまう。
    // ルートを消すとPrefabが空になるので、シーン・Prefabのどちらでも断る
    if (data.op === "delete-gameobject" && !data.targetId) {
      // **文字列ではなくコードで返す。** `no_target_gameobject` は既にある
      return c.json(
        data.prefabPath
          ? apiError("prefab_root_not_deletable")
          : apiError("no_target_gameobject"),
        400,
      );
    }
    // シーンモードではインスタンスのルートを空で表せない（""はPrefabモードの
    // ルート自身の意味）。空のまま通すとUnity側でパースに失敗するだけなので入口で断る
    if (
      (data.op === "revert-removed-gameobject" ||
        data.op === "revert-removed-component") &&
      !data.prefabPath &&
      !data.instanceId
    ) {
      return c.json(
        apiError("no_target_prefab"),
        400,
      );
    }
  }

  // 窓への入力はGUIモードの常駐にしか意味が無い。**投入する前に断る**
  // （キューに積んでからworkerで落とすと、失敗がジョブの履歴にしか出ない）
  if (data.name === "editor-window-input") {
    try {
      requireWindowsUsable();
    } catch (e) {
      if (e instanceof CodedError) return c.json(e.body(), 400);
      throw e;
    }
  }

  // レシピは**ユーザーが手で置くファイル**なので、無い・読めないは普通に起きる。
  // **投入する前に断る**（Unityを起こしてから失敗させると数十秒待たせる）。
  // 実行器も直前にもう一度読んで確かめる（一覧を見てから編集されうる）ので、
  // ここは「早く正しく断る」ためのもので、唯一の関門ではない
  if (data.name === "tool-adapter-run") {
    const adapter = getToolAdapter(data.adapterId);
    if (!adapter) {
      return c.json(apiError("tool_adapter_not_found", { id: data.adapterId }), 404);
    }
    if (adapter.state !== "ok") {
      return c.json(
        apiError("tool_adapter_not_runnable", { id: data.adapterId, state: adapter.state }),
        400,
      );
    }
  }

  // ★やり直すと結果が変わるもの（メニューの実行・レシピ）は、同じものが走っていれば新しく積まずにそれを返す。
  //   ページを更新すると画面は「実行中」を忘れて押せてしまい、コンポーネントが2つ付く等になった
  if (data.name === "menu-run" || data.name === "tool-adapter-run") {
    const runKey = data.name === "menu-run" ? data.menuPath : `${data.adapterId}|${data.targetId}`;
    const job = await addUnlessRunning(data, runKey);
    return c.json({ id: job.id, name: data.name, status: job.existing ? "running" : "queued" }, 201);
  }

  // ★(c) 読むだけの仕事は、同じ中身のものが**順番を待っていれば**それに相乗りする。
  //   Unity が取り込みなどで手を離せない間、画面を開くたびに同じ読み込み・撮影が積まれ、
  //   57件が溜まって、あとで押した操作がその後ろで待たされた（2026-11-01）。
  //   走り始めたものには相乗りしない（その時点より前の状態を読んでいるかもしれない）
  if (isReadOnlyJob(data)) {
    const same = JSON.stringify(data);
    const waiting = await unityQueue.getWaiting();
    const twin = waiting.find((j) => j?.data && JSON.stringify(j.data) === same);
    if (twin) return c.json({ id: twin.id, name: data.name, status: "queued", shared: true }, 201);
  }

  // Claude パネルの道具からの仕事には、いまの返答の印を付ける（履歴に残り、返答ぶんをまとめて戻せる）
  if (c.req.header("X-Unibridge-Assistant") === "1") {
    const replyId = currentAssistantReplyId();
    if (replyId) (data as { assistantReplyId?: string }).assistantReplyId = replyId;
  }
  const job = await unityQueue.add(data.name, data);
  return c.json({ id: job.id, name: data.name, status: "queued" }, 201);
});

/**
 * 走っている（待っている）ジョブのうち、画面が追い直せるもの（`jobs/running.ts`）。
 * 画面は開いたときにこれを見て、ページを更新する前に始めた作業の続きを出す
 */
jobsRouter.get("/running", async (c) => {
  return c.json({ items: await listRunningJobs() });
});

/** 最後に Unity で書き換えた時刻（このプロジェクト）。Claude の道具が Hierarchy の控えを捨てるかを決める */
jobsRouter.get("/write-stamp", (c) => c.json({ at: projectWrittenAt(activeProjectId()) }));

/** ジョブ一覧（アクティブ + 待機中 + 最近完了した件） */
jobsRouter.get("/", async (c) => {
  const [active, waiting, completed, failed] = await Promise.all([
    unityQueue.getActive(),
    unityQueue.getWaiting(),
    unityQueue.getCompleted(0, 19),
    unityQueue.getFailed(0, 19),
  ]);

  const format = (jobs: typeof active) =>
    jobs.map((j) => ({
      id: j.id,
      name: j.data.name,
      status: j.data.name,
      progress: j.progress,
      timestamp: j.timestamp,
    }));

  return c.json({
    active: format(active),
    waiting: format(waiting),
    completed: format(completed),
    failed: format(failed),
  });
});

// ---------------------------------------------------------------------------
// SSE: ジョブログのリアルタイムストリーミング
// GET /api/jobs/:id/logs/stream
//
// イベント種別:
//   log       — 新しいログ行  { line: string, index: number }
//   state     — 状態変化      { state: string }
//   done      — 完了/失敗     { state: "completed"|"failed", reason?: string }
//   heartbeat — 生存確認（30秒ごと）
// ---------------------------------------------------------------------------
jobsRouter.get("/:id/logs/stream", async (c) => {
  const id = c.req.param("id");

  // ジョブが存在するか先に確認
  const initial = await unityQueue.getJob(id);
  if (!initial) {
    return c.json({ error: "Job not found" }, 404);
  }

  // **中継が圧縮・バッファしないよう明示する。**
  //
  // frontendは `/api/*` をNext.jsのdevサーバー経由でここへ中継しており、
  // Next.jsはブラウザの `Accept-Encoding: gzip` を見てレスポンスをgzipする。
  // SSEは「1行書いたらすぐ届く」ことが前提なのに、gzipのバッファに溜まって
  // **一定量たまるかストリームが終わるまでブラウザに1バイトも届かなくなる**。
  // 短いジョブ（数秒）は終了時のフラッシュで結果的に届いていたが、
  // アップロードのように**数分かかってログが疎に出る**ジョブでは
  // 進捗が最後まで一切表示されなかった（2026-08-02に実測。
  // curlは既定でAccept-Encodingを送らないため再現しない）。
  //
  //   - `no-transform` … 中継に「本文を変換するな」と伝える標準の指示
  //   - `Content-Encoding: identity` … 圧縮しないことを明示する
  //   - `X-Accel-Buffering: no` … nginx系のリバースプロキシ向け（将来の配置用）
  //
  // `Cache-Control` は **streamSSE を呼んだあとに上書きする**。
  // hono の streamSSE が内部で `no-cache` を無条件に代入するため、
  // 先に設定しても消える。
  c.header("Content-Encoding", "identity");
  c.header("X-Accel-Buffering", "no");

  const res = streamSSE(c, async (stream) => {
    let lastLogCount = 0;
    let lastState = "";
    let lastBeat = Date.now();
    // ★ 2026-11-15: 400ms ごとに getJob・getJobLogs・getState と Redis を 3 回読んでいた（接続 1 本ごと）。
    //   ジョブは最初に 1 回だけ取り、新しい行が無い間は間隔を 2 秒まで延ばす。終わった知らせ（jobEvents の
    //   settled）が来たらすぐ起きる。行が出ている間は 400ms のまま
    const FAST_MS = 400;
    const SLOW_MS = 2000;
    let delay = FAST_MS;
    const job = await unityQueue.getJob(id);
    if (!job) {
      await stream.writeSSE({ event: "error", data: "job disappeared" });
      return;
    }
    let settled = false;
    let wake: (() => void) | null = null;
    const onSettled = (settledId: string) => {
      if (settledId !== id) return;
      settled = true;
      wake?.();
    };
    jobEvents.on("settled", onSettled);
    stream.onAbort(() => wake?.());

    try {
      while (true) {
        // クライアントが切断したら終了
        if (stream.closed) break;

        // 新しいログ行だけ送る。読むのも新しい行だけ（400ms ごとに全行を読み直していた。
        // アップロードは数千行になり、最初から最後まで追われる）
        const { logs } = await unityQueue.getJobLogs(id, lastLogCount, -1);
        for (let i = 0; i < logs.length; i++) {
          await stream.writeSSE({
            event: "log",
            data: JSON.stringify({ line: logs[i], index: lastLogCount + i }),
          });
        }
        lastLogCount += logs.length;

        // 状態変化を通知
        const lastStateBefore = lastState;
        const state = await job.getState();
        if (state === "unknown") {
          await stream.writeSSE({ event: "error", data: "job disappeared" });
          break;
        }
        if (state !== lastState) {
          await stream.writeSSE({
            event: "state",
            data: JSON.stringify({ state }),
          });
          lastState = state;
        }

        // 完了 or 失敗でストリーム終了
        if (state === "completed" || state === "failed") {
          // failedReason・returnvalue は上の`job`を取ってから書き込まれるので取り直す。
          // 古いスナップショットのまま返すと理由が空になり、UIに「unknown」としか
          // 出せなくなる（自動再撮影で撮影失敗が目に付きやすくなったため修正）。
          // ★成功の戻り値も同じで、取り直さないと result が null になり、情報だけ更新の
          //   「更新しました」や検査し直した結果が画面に出なかった
          const fresh = await unityQueue.getJob(id);
          // 終わった知らせのあとに足された行（最後の数行）も送る
          const tail = await unityQueue.getJobLogs(id, lastLogCount, -1);
          for (let i = 0; i < tail.logs.length; i++) {
            await stream.writeSSE({ event: "log", data: JSON.stringify({ line: tail.logs[i], index: lastLogCount + i }) });
          }
          lastLogCount += tail.logs.length;
          const failed = state === "failed" ? fresh : undefined;
          await stream.writeSSE({
            event: "done",
            data: JSON.stringify({
              state,
              reason:
                state === "failed"
                  ? (failed?.failedReason || job.failedReason || "unknown")
                  : undefined,
              // 成功したジョブの戻り値。ここで渡さないと、frontendは
              // 完了を知った直後にもう一度 GET する羽目になる
              result: state === "completed" ? (fresh?.returnvalue ?? job.returnvalue) : undefined,
            }),
          });
          break;
        }

        // ハートビート（SSE 接続を維持するための空送信。約30秒ごと）
        if (Date.now() - lastBeat >= 30_000) {
          await stream.writeSSE({ event: "heartbeat", data: String(Date.now()) });
          lastBeat = Date.now();
        }

        delay = logs.length > 0 || state !== lastStateBefore ? FAST_MS : Math.min(SLOW_MS, Math.round(delay * 1.5));
        if (!settled) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(done, delay);
            function done() {
              clearTimeout(timer);
              wake = null;
              resolve();
            }
            wake = done;
          });
        }
      }
    } finally {
      jobEvents.off("settled", onSettled);
    }
  });

  res.headers.set("Cache-Control", "no-cache, no-transform");
  return res;
});

/** 個別ジョブの状態とログ（スナップショット） */
/** ?wait= で待つ長さの上限。ブラウザの同時接続（6本）を長く握らない */
const MAX_JOB_WAIT_MS = 3000;

jobsRouter.get("/:id", async (c) => {
  const id = c.req.param("id");
  let job = await unityQueue.getJob(id);
  if (!job) return c.json({ error: "Job not found" }, 404);

  let state = await job.getState();
  // ★?wait=ミリ秒: 終わるまで（最大その長さ）待ってから返す。画面は細かく聞き直さずに済み、
  //   スマホのように1往復が重い回線で、ジョブ1件あたりの往復が1回になる
  const waitMs = Math.min(Math.max(Number(c.req.query("wait") ?? 0) || 0, 0), MAX_JOB_WAIT_MS);
  if (waitMs > 0 && state !== "completed" && state !== "failed") {
    // ★終わった知らせ（worker は同じプロセス）を待つ。以前は 10ms ごとに Redis を読んでいた
    //   （待っている要求1本につき毎秒100回）。知らせを取りこぼしても、250ms ごとに確かめ直す
    const until = Date.now() + waitMs;
    while (Date.now() < until && state !== "completed" && state !== "failed") {
      await new Promise<void>((resolve) => {
        const onSettled = (settledId: string) => {
          if (settledId === id) done();
        };
        const timer = setTimeout(() => done(), Math.min(250, Math.max(0, until - Date.now())));
        function done() {
          clearTimeout(timer);
          jobEvents.off("settled", onSettled);
          resolve();
        }
        jobEvents.on("settled", onSettled);
      });
      state = await job.getState();
    }
    // 戻り値・失敗の理由は、終わったあとの記録から読む
    job = (await unityQueue.getJob(id)) ?? job;
  }
  // ?logs=0 ならログを付けない（終わりを待つだけの問い合わせで、毎回ログ全文を返していた）。
  // ?logsSince=N なら N 行目から後だけを返す（logCount は全部の行数。次はそこから頼む）
  const since = Number(c.req.query("logsSince"));
  const logs =
    c.req.query("logs") === "0"
      ? { logs: undefined, count: undefined }
      : Number.isInteger(since) && since > 0
        ? await unityQueue.getJobLogs(id, since, -1)
        : await unityQueue.getJobLogs(id);

  return c.json({
    id: job.id,
    name: job.data.name,
    state,
    progress: job.progress,
    timestamp: job.timestamp,
    processedOn: job.processedOn,
    finishedOn: job.finishedOn,
    failedReason: job.failedReason,
    logs: logs.logs,
    logCount: logs.count,
    // ジョブの戻り値。**ログに書けない構造**（押した結果どの窓が開いたか等）は
    // こちらに載る。持たないジョブでは undefined のまま落ちる
    result: job.returnvalue,
  });
});

/**
 * ジョブキャンセル（待機中のみ）。
 * ★ 2026-11-15: 走っているジョブも消そうとして 500 になり、取り込みの一時 .unitypackage が残っていた。
 *   走っているものは 409 で断り、待っていた取り込みを消したら一時ファイルも消す
 */
jobsRouter.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const job = await unityQueue.getJob(id);
  if (!job) return c.json({ error: "Job not found" }, 404);

  const state = await job.getState();
  if (state === "active") return c.json({ error: "The job is running and cannot be cancelled", code: "job_running" }, 409);
  try {
    await job.remove();
  } catch (e) {
    // 消す間に走り出した（ロックが掛かった）
    return c.json({ error: e instanceof Error ? e.message : String(e), code: "job_running" }, 409);
  }
  const data = job.data as { name?: string; packagePath?: unknown };
  if (data.name === "package-import" && typeof data.packagePath === "string") removeExtractedPackage(data.packagePath);
  return c.json({ id, removed: true });
});
