import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveAgyBin } from "../assistant/agy-driver.js";
import { CodexDriver } from "../assistant/codex-driver.js";
import { Hono } from "hono";
import { config } from "../config.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { apiError } from "../api-errors.js";
import { getCurrentProject } from "../projects/manager.js";
import {
  ASSISTANT_MODES,
  ASSISTANT_MODELS,
  ASSISTANT_EFFORTS,
  assistantUsageLimits,
  askAssistant,
  createSession,
  decidePermission,
  deleteSession,
  listSessions,
  pollPermission,
  requestPermission,
  cancelAssistant,
  runningSessionId,
  sessionView,
  sessionTrace,
} from "../assistant/claude.js";

/**
 * 「Claude」パネル（中身は `assistant/claude.ts`）。会話はセッションとして複数持ち、
 * 返答は backend の中で進む。画面はセッションを読みに来る（パネルを閉じても返答は止まらない）
 */
export const assistantRouter = new Hono();

// 一覧（新しい順）。返答中のものが分かる
/**
 * 何も選んでいないときに Claude Code が使うモデルと Effort（本人の Claude Code の設定から）。入力欄の下のメニューで、
 * どれが既定かを示すのに使う（「既定のモデル」とだけ出ていて、どれか分からなかった。2026-11-19、本人の指摘）。
 * 優先: 環境変数（ANTHROPIC_MODEL・CLAUDE_CODE_EFFORT_LEVEL）→ ~/.claude/settings.json（model・effortLevel）。
 * 分からなければ null（画面はモデルを opus、Effort をモデルの既定とみなす）
 */
assistantRouter.get("/defaults", (c) => {
  let settings: { model?: unknown; effortLevel?: unknown } = {};
  try {
    const home = process.env.USERPROFILE || process.env.HOME || "";
    settings = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
  } catch {
    // 設定が無い・読めない
  }
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const effort = str(process.env.CLAUDE_CODE_EFFORT_LEVEL) ?? str(settings.effortLevel);
  return c.json({
    model: str(process.env.ANTHROPIC_MODEL) ?? str(settings.model),
    effort: effort && ["low", "medium", "high", "xhigh", "max"].includes(effort) ? effort : null,
  });
});

const modelList = z.array(z.object({ id: z.string().min(1), name: z.string().min(1) }));
type ModelList = z.infer<typeof modelList>;
type CatalogStatus = "ok" | "auth_required" | "unavailable";

// Store only model identifiers and display names, never CLI output or credentials.
async function getModelCatalog(provider: "codex" | "agy", load: () => Promise<ModelList>) {
  const file = path.join(config.configDir, "assistant", provider + "-models.json");
  let status: CatalogStatus = "unavailable";
  try {
    const models = modelList.parse(await load());
    if (models.length > 0) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file + ".tmp", JSON.stringify(models));
        fs.renameSync(file + ".tmp", file);
      } catch { /* Discovery still succeeds if the cache cannot be saved. */ }
      return { models, status: "ok" as const, cached: false };
    }
  } catch (error) {
    const e = error as Error & { stderr?: string; stdout?: string };
    if (/please sign in|authentication required|not signed in|invalid_grant/i.test([e?.message, e?.stderr, e?.stdout].join(" "))) {
      status = "auth_required";
    }
  }
  try {
    const models = modelList.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    return { models, status, cached: models.length > 0 };
  } catch {
    return { models: [], status, cached: false };
  }
}

// Refresh each CLI independently; preserve its last successful catalog on failure.
assistantRouter.get("/models", async (c) => {
  const codex = async () => {
    const driver = new CodexDriver(() => {});
    try { return await driver.listModels(); } finally { driver.close(); }
  };
  const agy = async () => {
    const { stdout } = await promisify(execFile)(resolveAgyBin(), ["models"], { timeout: 15_000, maxBuffer: 512_000 });
    const models = new Map<string, string>();
    for (const line of stdout.split(/\r?\n/)) {
      const [slug, name] = line.split("\t");
      if (!slug || !name || !/^[a-zA-Z0-9._-]+$/.test(slug)) continue;
      const id = slug.replace(/-(low|medium|high|xhigh)$/, "");
      models.set(id, name.replace(/\s*\((Low|Medium|High|XHigh)\)$/, ""));
    }
    return [...models].map(([id, name]) => ({ id, name }));
  };
  const [a, b] = await Promise.all([getModelCatalog("codex", codex), getModelCatalog("agy", agy)]);
  return c.json({
    codex: a.models, agy: b.models,
    status: { codex: a.status, agy: b.status },
    cached: { codex: a.cached, agy: b.cached },
  });
});

assistantRouter.get("/sessions", (c) => c.json({ sessions: listSessions(), running: runningSessionId() }));

// 使用量の上限（5時間・週。Claude Code が返答の中で知らせた最後のもの）。入力欄の下の輪から見る
assistantRouter.get("/usage", (c) => c.json({ limits: assistantUsageLimits() }));

// 新しく始める。いま開いているプロジェクトがあれば結び付ける
assistantRouter.post("/sessions", async (c) => {
  const project = getCurrentProject();
  const body = (await c.req.json().catch(() => ({})) ?? {}) as { agent?: unknown };
  if (body.agent !== undefined && (typeof body.agent !== "string" || !["claude", "codex", "agy"].includes(body.agent))) return c.json({ error: "Unknown agent" }, 400);
  return c.json(createSession(project?.id ?? null, body.agent as "claude" | "codex" | "agy" | undefined), 201);
});

assistantRouter.get("/sessions/:id", (c) => {
  const v = sessionView(c.req.param("id"));
  if (!v) return c.json({ error: "No such session" }, 404);
  // ★前に受け取ったものと同じなら中身を返さない（画面は数秒おきに会話の全文を取り直していた）
  if (c.req.query("etag") === v.etag) return c.json({ unchanged: true, etag: v.etag });
  return c.json(v);
});

// 会話で呼んだ道具と答え（試験 assistant/evals の採点用）
assistantRouter.get("/sessions/:id/trace", (c) => {
  const t = sessionTrace(c.req.param("id"));
  if (!t) return c.json({ error: "No transcript for this session" }, 404);
  return c.json(t);
});

assistantRouter.delete("/sessions/:id", (c) => {
  if (runningSessionId() === c.req.param("id")) return c.json(apiError("assistant_busy"), 409);
  return c.json({ ok: deleteSession(c.req.param("id")) });
});

// 発言。**返答を待たずに返る**（返答は backend の中で進む）。返答中の同じ会話には流し込む
assistantRouter.post(
  "/sessions/:id/messages",
  zValidator(
    "json",
    z.object({
      message: z.string().max(20000),
      /** 添付した画像（POST /images で控えた id）。文の末尾に印で付けて Claude に渡す */
      images: z.array(z.string().regex(/^[a-z0-9]+$/)).max(8).optional(),
      // 既定は Claude Code の Auto と同じ
      mode: z.enum(ASSISTANT_MODES).default("auto"),
      // 入力欄の下で選んだモデル・Effort（省けば Claude Code の既定）
      model: z.enum(ASSISTANT_MODELS).optional(),
      effort: z.enum(ASSISTANT_EFFORTS).optional(),
      agentModel: z.string().max(120).regex(/^[a-zA-Z0-9._-]*$/).optional(),
    }),
  ),
  (c) => {
    // ★同じ会話が返答中なら、その返答に流し込む（Claude Code のキューと同じ）。別の会話が返答中なら断る
    const busy = runningSessionId();
    if (busy && busy !== c.req.param("id")) return c.json(apiError("assistant_busy"), 409);
    const { message: text, mode, images, model, effort, agentModel } = c.req.valid("json");
    const selected = sessionView(c.req.param("id"));
    const message = [text.trim(), ...(images ?? []).map((id) => `[[unibridge-image:${id}]]`)].filter(Boolean).join("\n\n");
    if (!message) return c.json({ error: "empty message" }, 400);
    const project = getCurrentProject();
    if (selected?.agent && selected.agent !== "claude" && selected.projectId !== (project?.id ?? null)) return c.json(apiError("project_switched"), 409);
    try {
      askAssistant(c.req.param("id"), message, selected?.agent === "codex" ? "manual" : mode, project ? { id: project.id, name: project.name, path: project.path } : null, { model, effort }, agentModel);
    } catch (e) {
      if (e instanceof Error && e.message === "assistant_busy") return c.json(apiError("assistant_busy"), 409);
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    return c.json({ ok: true }, 202);
  },
);

// 止める（割り込み）。今の返答だけを止め、待っている発言があれば続けて取り込まれる。
// { sessionId } を付けると、その会話の返答を止める（ほかのプロジェクトのタブから始めた返答でも）。
// 付けなければ、このタブのプロジェクトの返答
assistantRouter.post("/cancel", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { sessionId?: unknown } | null;
  const sessionId = typeof body?.sessionId === "string" && body.sessionId ? body.sessionId : undefined;
  return c.json({ cancelled: cancelAssistant(sessionId) });
});

// --- 許可（MCP の approve が聞きに来て、画面が答える） --------------------------

// MCP から: 許可を聞きたい。画面に出して id を返す
assistantRouter.post(
  "/permission",
  // session: MCP が名乗る会話（どの返答の許可かを決める）
  zValidator("json", z.object({ tool_name: z.string(), input: z.unknown(), session: z.string().optional() })),
  (c) => {
    const { tool_name, input, session } = c.req.valid("json");
    return c.json({ id: requestPermission(tool_name, input, session) });
  },
);

// MCP から: 答えが出たか
assistantRouter.get("/permission/:id", (c) => c.json(pollPermission(c.req.param("id"))));

// 画面から: 許可 / 拒否
assistantRouter.post(
  "/permission/:id/decide",
  zValidator("json", z.object({ allow: z.boolean() })),
  (c) => c.json({ ok: decidePermission(c.req.param("id"), c.req.valid("json").allow) }),
);

// --- 返答に埋め込む画像（Claude の道具が撮った絵を控え、返答の `unibridge-image:<id>` で出す） ----

function imagesDir(): string {
  return path.join(config.configDir, "assistant", "images");
}

/** 控えておく枚数（絵だけを数える）。古いものから消す（会話を読み返すときに出ればよいので、多くは要らない） */
const MAX_IMAGES = 2000;
/** 片付けの間隔。★以前は1枚控えるたびに 2000 を超えるファイルを全部 stat していた（2026-11-15） */
const PRUNE_EVERY_SAVES = 50;
const PRUNE_EVERY_MS = 60_000;
let savesSincePrune = PRUNE_EVERY_SAVES;
let lastPruneAt = 0;

function pruneImages(): void {
  savesSincePrune++;
  if (savesSincePrune < PRUNE_EVERY_SAVES && Date.now() - lastPruneAt < PRUNE_EVERY_MS) return;
  savesSincePrune = 0;
  lastPruneAt = Date.now();
  try {
    // id は控えた時刻（36進）から始まるので、名前の順がそのまま古い順（stat しない）。
    // 撮り方の控え（<id>.json）は数えず、絵と一緒に消す
    const images = fs
      .readdirSync(imagesDir())
      .filter((n) => /\.(jpg|png)$/.test(n))
      .sort()
      .reverse();
    for (const n of images.slice(MAX_IMAGES)) {
      fs.rmSync(path.join(imagesDir(), n), { force: true });
      fs.rmSync(shotPath(n.replace(/\.(jpg|png)$/, "")), { force: true });
    }
  } catch {
    // 消せなくても困らない
  }
}

// 道具から: 絵を控える（本文は JPEG / PNG のまま）
assistantRouter.post("/images", async (c) => {
  const type = c.req.header("Content-Type") ?? "";
  const ext = type.includes("png") ? "png" : type.includes("jpeg") || type.includes("jpg") ? "jpg" : null;
  if (!ext) return c.json({ error: "image/jpeg or image/png only" }, 415);
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (!buf.length || buf.length > 10 * 1024 * 1024) return c.json({ error: "empty or too large" }, 413);
  fs.mkdirSync(imagesDir(), { recursive: true });
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(path.join(imagesDir(), `${id}.${ext}`), buf);
  // 撮り方の控え（scene_screenshot が付ける）。画面が「目元・顔・上半身・全身」で撮り直すのに使う
  const shot = parseShot(c.req.header("X-Unibridge-Shot"));
  if (shot) writeShot(id, { ...shot, projectId: c.req.header("X-Unibridge-Project") ?? undefined });
  pruneImages();
  return c.json({ id }, 201);
});

// --- 撮り直し（返答の絵の下の「目元・顔・上半身・全身」） -------------------------------------
//
// ★目元を直した写真を見せたあと、顔全体や体全体も見たいことがあった（2026-11-14）。Claude に頼み直さず、
//   絵の下のボタンで同じ物を別の構図で撮り直す。撮るのは今のシーン（そのあと変えていれば変えた後）

const FRAMINGS = ["eyes", "face", "upper", "body"] as const;
type Framing = (typeof FRAMINGS)[number];

type Shot = {
  kind: "scene";
  scenePath?: string;
  focusId?: string;
  framing?: Framing;
  width?: number;
  height?: number;
  projectId?: string;
  /** 撮り直した絵（構図ごと。同じ構図を押し直したら撮り直さずに出す） */
  variants?: Partial<Record<Framing, string>>;
};

function parseShot(raw: string | undefined): Shot | null {
  if (!raw || raw.length > 4000) return null;
  try {
    const v = JSON.parse(raw) as Partial<Shot>;
    if (v.kind !== "scene") return null;
    return {
      kind: "scene",
      scenePath: typeof v.scenePath === "string" ? v.scenePath : undefined,
      focusId: typeof v.focusId === "string" ? v.focusId : undefined,
      framing: FRAMINGS.includes(v.framing as Framing) ? v.framing : undefined,
      width: typeof v.width === "number" ? v.width : undefined,
      height: typeof v.height === "number" ? v.height : undefined,
    };
  } catch {
    return null;
  }
}

function shotPath(id: string): string {
  return path.join(imagesDir(), `${id}.json`);
}

function readShot(id: string): Shot | null {
  try {
    return JSON.parse(fs.readFileSync(shotPath(id), "utf8")) as Shot;
  } catch {
    return null;
  }
}

function writeShot(id: string, shot: Shot): void {
  try {
    fs.writeFileSync(shotPath(id), JSON.stringify(shot));
  } catch {
    // 控えられなくても絵は出る（撮り直しのボタンが出ないだけ）
  }
}

assistantRouter.get("/images/:id/shot", (c) => {
  const id = c.req.param("id");
  if (!/^[a-z0-9]+$/.test(id)) return c.json({ error: "bad id" }, 400);
  const shot = readShot(id);
  // ★撮り方は絵ごとに決まって変わらないので、ブラウザに持たせる（会話を開くたびに絵の数だけ取り直していた。2026-11-20）。
  //   撮り方の控えが無い絵（シーンを撮った絵ではない）も、あとから増えないので長めに
  c.header("Cache-Control", shot ? "private, max-age=31536000, immutable" : "private, max-age=86400");
  if (!shot) return c.json({ error: "no shot" }, 404);
  return c.json({ framing: shot.framing ?? null, framings: FRAMINGS });
});

assistantRouter.post(
  "/images/:id/reframe",
  zValidator("json", z.object({ framing: z.enum(FRAMINGS) })),
  async (c) => {
    const id = c.req.param("id");
    if (!/^[a-z0-9]+$/.test(id)) return c.json({ error: "bad id" }, 400);
    const shot = readShot(id);
    if (!shot) return c.json({ error: "This picture cannot be retaken" }, 404);
    const { framing } = c.req.valid("json");
    const known = shot.variants?.[framing];
    if (known && fs.existsSync(path.join(imagesDir(), `${known}.jpg`))) return c.json({ id: known });
    const q = new URLSearchParams({
      width: String(shot.width ?? 960),
      height: String(shot.height ?? 540),
      quality: "85",
      framing,
      ...(shot.scenePath ? { scenePath: shot.scenePath } : {}),
      ...(shot.focusId ? { focusId: shot.focusId } : {}),
    });
    const res = await fetch(`http://127.0.0.1:${config.port}/api/preview/frame?${q}`, {
      headers: shot.projectId ? { "X-Unibridge-Project": shot.projectId } : {},
    });
    if (!res.ok) return c.json({ error: (await res.text()).slice(0, 500) }, 502);
    const buf = Buffer.from(await res.arrayBuffer());
    const next = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    fs.writeFileSync(path.join(imagesDir(), `${next}.jpg`), buf);
    writeShot(next, { ...shot, framing, variants: undefined });
    writeShot(id, { ...shot, variants: { ...shot.variants, [framing]: next } });
    pruneImages();
    return c.json({ id: next });
  },
);

// 画面から: 返答に埋め込まれた絵
assistantRouter.get("/images/:id", (c) => {
  const id = c.req.param("id");
  if (!/^[a-z0-9]+$/.test(id)) return c.json({ error: "bad id" }, 400);
  for (const ext of ["jpg", "png"] as const) {
    const p = path.join(imagesDir(), `${id}.${ext}`);
    if (fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      c.header("Content-Type", ext === "png" ? "image/png" : "image/jpeg");
      // 中身は変わらない（同じ id に書き直さない）
      c.header("Cache-Control", "private, max-age=31536000, immutable");
      return c.body(buf);
    }
  }
  return c.json({ error: "No such image" }, 404);
});
