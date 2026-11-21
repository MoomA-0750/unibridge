#!/usr/bin/env node
// =============================================================================
// unibridge-mcp.mjs
//
// 画面の「Claude」パネルから起動する Claude Code に渡す MCP サーバー（stdio）。
// 開いている Unity プロジェクトを、unibridge の API 越しに読み書きする道具だけを出す。
// 手元の Claude Code などにも、UNIBRIDGE_URL を向けてそのまま登録できる（approve だけ出さない）。
//
// ★渡すのは unibridge の仕事の列を通る操作だけ。どれも操作履歴に載るので戻せる。
//   git・ファイルの書き換えは出さない（外へ出る・戻せない）。
//   アップロード（upload_avatar）は頼むだけ: unibridge の画面にいつもの確認ダイアログが出て、
//   本人が同意を押したときだけ進む（道具からは同意できない）。
//
// 依存を増やさないため、MCP（JSON-RPC 2.0、1行1メッセージ）を手で話す。
// 起動: node unibridge-mcp.mjs（UNIBRIDGE_URL で backend の場所を変えられる）
// =============================================================================

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const BASE = process.env.UNIBRIDGE_URL || "http://localhost:3001";
/** 名乗るプロジェクト（unibridge の Claude パネルが、会話を始めた画面のプロジェクトを渡す） */
const PROJECT = process.env.UNIBRIDGE_PROJECT || "";
/**
 * ★Claude パネルの、プロジェクトを開いていない会話。Unity の道具は断る（名乗らずに呼ぶと backend は
 * 最後に選ばれたプロジェクトとして受け、本人の見ていないプロジェクトを触れた。2026-11-15）
 */
const NO_PROJECT = process.env.UNIBRIDGE_NO_PROJECT === "1" && !PROJECT;
/** この MCP を起こした Claude パネルの会話（許可を聞くときに名乗る） */
const SESSION = process.env.UNIBRIDGE_SESSION || "";
const projectHeaders = {
  ...(PROJECT ? { "X-Unibridge-Project": PROJECT } : {}),
  // Claude パネルの中の道具だと名乗る（頼んだ仕事に返答の印が付き、返答ぶんをまとめて戻せる）
  ...(process.env.UNIBRIDGE_PERMISSION_UI === "1" ? { "X-Unibridge-Assistant": "1" } : {}),
};
const LABEL_PREFIX = "Claude: ";

// -----------------------------------------------------------------------------
// backend との通信
// -----------------------------------------------------------------------------

/**
 * 撮った絵を unibridge に控え、返答に埋め込むための書き方を返す（Claude パネルの中だけ。
 * 外の Claude Code では本人の画面に出せないので何もしない）
 */
async function keepImage(base64, mimeType = "image/jpeg", shot = null) {
  if (process.env.UNIBRIDGE_PERMISSION_UI !== "1") return null;
  try {
    const res = await fetch(`${BASE}/api/assistant/images`, {
      method: "POST",
      // shot: 撮り方の控え（画面が絵の下のボタンで、別の構図で撮り直すのに使う）
      headers: { ...projectHeaders, "Content-Type": mimeType, ...(shot ? { "X-Unibridge-Shot": JSON.stringify(shot) } : {}) },
      body: Buffer.from(base64, "base64"),
    });
    if (!res.ok) return null;
    const { id } = await res.json();
    return `unibridge-image:${id}`;
  } catch {
    return null;
  }
}

/**
 * Quest（Android）向けに、上げずにビルドと SDK の検査だけを写しで走らせる（VRChat には何も書かない）。
 * ★Quest・iOS に上げようとすると、毎回いちど「モバイルで使えないシェーダー」で止まっていた（2026-11-14）。
 *   本人に同意をもらう前に、同じビルドで確かめる
 */
/**
 * 上げずにビルドして、VRChat の検査と大きさの上限（10 MB・展開後 40 MB）を通るか確かめる。
 * ★Android しか作っていなかったので、iOS が上限を越えることは上げる段で初めて分かった（2026-11-19、salt-avatar で
 *   Android 8.7 MB・iOS 15.6 MB）。頼まれたプラットフォームを1つずつ作って測る。作った中身は上書きのアップロードで
 *   使い回される（同じ中身なら作り直さない）
 */
async function checkMobileBuild(scenePath, targetId, targets = ["Android", "iOS"]) {
  const { id } = await api("POST", "/api/upload/bench", { scenePath, targetId, buildTargets: targets });
  try {
    await waitJob(id, { deadlineMs: 45 * 60_000, maxWaitMs: 3000, what: "the check build" });
  } catch (e) {
    return { ok: false, error: e?.message ?? String(e), issues: [] };
  }
  const platforms = [];
  for (const t of targets) {
    const r = await api("GET", `/api/upload/result/execute?buildTarget=${t}`).catch(() => null);
    if (!r) {
      platforms.push({ buildTarget: t, ok: false, error: `Unity did not write the check result (see unity_log upload/execute-${t}.log)`, issues: [] });
      continue;
    }
    const issues = (r.validationIssues ?? []).map((i) => i.text).concat(r.logIssues ?? []).slice(0, 40);
    platforms.push({
      buildTarget: t,
      ok: r.ok === true,
      errorCode: r.errorCode || undefined,
      error: r.ok ? undefined : r.error,
      downloadMB: r.bundleBytes ? Math.round((r.bundleBytes / 1048576) * 10) / 10 : undefined,
      issues,
      buildMs: r.buildMs,
    });
  }
  const failed = platforms.filter((p) => !p.ok);
  return {
    ok: failed.length === 0,
    ...(failed.length ? { errorCode: failed[0].errorCode, error: failed.map((p) => `${p.buildTarget}: ${p.error}`).join(" / ") } : {}),
    platforms,
    issues: platforms.flatMap((p) => p.issues.map((i) => `${p.buildTarget}: ${i}`)).slice(0, 40),
  };
}

/**
 * アップロードの依頼を、終わるか「本人の確認待ち」がしばらく続くまで見守る。確認待ちなら、
 * どの画面に出ているか（shownOn）を返し、依頼は開いたままにする（押せばそのまま上がる）
 */
async function followUploadRequest(id) {
  const CONFIRM_WAIT_MS = 3 * 60_000;
  /** 確認のカードを出す画面が1つも開いていない（pending のまま誰も出していない）とみなすまで */
  const UNSHOWN_WAIT_MS = 2 * 60_000;
  /** 続けて読めなかったら諦める回数（backend を作り直すと依頼は消えている） */
  const MAX_READ_FAILURES = 5;
  const deadline = Date.now() + 45 * 60_000;
  let confirmingSince = 0;
  let unshownSince = 0;
  let readFailures = 0;
  /** 下調べ中・アップロード中なのに、アップロードの仕事が動いていない時間の始まり */
  let idleSince = 0;
  const STALL_MS = 3 * 60_000;
  let r = await api("GET", `/api/upload/requests/${encodeURIComponent(id)}`);
  for (;;) {
    if (["succeeded", "failed", "cancelled", "expired"].includes(r.status)) break;
    // pending（確認のカードを Claude パネルに出したまま）も confirming（下調べのあとの確認ダイアログ）も本人待ち
    if (r.status === "confirming" || (r.status === "pending" && r.shownAt)) {
      confirmingSince ||= Date.now();
      if (Date.now() - confirmingSince > CONFIRM_WAIT_MS) {
        return {
          status: "waiting_for_user",
          requestId: id,
          shownOn: r.claimedLabel ?? "the confirmation card in the Claude panel",
          message:
            `The upload confirmation is shown on ${r.claimedLabel ?? "the confirmation card in the Claude panel (every open page of this project)"} and the user has not agreed yet. ` +
            "Tell the user where the confirmation is shown and end your reply. If they ask you to continue, call upload_status with this requestId.",
        };
      }
    } else confirmingSince = 0;
    // ★確認のカードを出す画面（このプロジェクトの unibridge のページ）が1つも開いていないと、pending のまま
    //   shownAt が付かず、45 分黙って待っていた（2026-11-15）
    if (r.status === "pending" && !r.shownAt) {
      unshownSince ||= Date.now();
      if (Date.now() - unshownSince > UNSHOWN_WAIT_MS) {
        return {
          status: "waiting_for_user",
          requestId: id,
          shownOn: "nowhere yet (no unibridge page of this project is open)",
          message:
            "The upload confirmation is waiting because no unibridge page of this project is open yet. Nothing was uploaded. " +
            "It stays open for an hour: when the user opens this project's page in unibridge, the confirmation card appears in the Claude panel " +
            "and agreeing starts the upload right away, so they do not need to ask you again. Tell the user that, and end your reply. " +
            "If they ask you to continue, call upload_status with this requestId.",
        };
      }
    } else unshownSince = 0;
    // ★下調べ中・アップロード中なのに、アップロードの仕事が何も動いていない（積まれてもいない）なら止まっている。
    //   受け持った画面の不具合で「下調べ中」のまま 1 時間止まり、Claude は黙って待ち続けた（2026-11-14）
    if (r.status === "preparing" || r.status === "executing") {
      const tasks = await api("GET", "/api/tasks").catch(() => null);
      const busy = (tasks?.jobs ?? []).some((j) => String(j.name).startsWith("upload-") && (j.state === "active" || j.state === "waiting"));
      if (busy || !tasks) idleSince = 0;
      else idleSince ||= Date.now();
      if (idleSince && Date.now() - idleSince > STALL_MS) {
        return {
          status: "stalled",
          requestId: id,
          stage: r.status,
          shownOn: r.claimedLabel,
          message:
            `The upload says "${r.status}" but no upload job has been running for ${Math.round(STALL_MS / 60000)} minutes, so it is stuck` +
            `${r.claimedLabel ? ` on the page that took it (${r.claimedLabel})` : ""}. Nothing more was uploaded. ` +
            "Tell the user it stopped at this stage and that reloading that page usually resumes it; do not start another upload. " +
            "If they ask, call upload_status with this requestId to keep watching.",
        };
      }
    } else idleSince = 0;
    if (Date.now() > deadline) {
      return {
        status: "still_uploading",
        requestId: id,
        message: "The upload is still running. The user can follow it in the Upload panel, or call upload_status later.",
      };
    }
    await sleep(2000);
    // ★読めなかったときに前の様子のまま見守り続けていた。backend を作り直すと依頼は消え（404）、
    //   古い様子のまま 45 分待っていた（2026-11-15）
    try {
      r = await api("GET", `/api/upload/requests/${encodeURIComponent(id)}`);
      readFailures = 0;
    } catch (e) {
      if (e?.status === 404) {
        throw new Error(`the upload request ${id} no longer exists (unibridge restarted?). Check the Upload panel or list_history before starting another upload.`);
      }
      if (++readFailures >= MAX_READ_FAILURES) {
        throw new Error(`could not read the upload request ${MAX_READ_FAILURES} times in a row: ${e?.message ?? e}. Check the Upload panel before starting another upload.`);
      }
    }
  }
  const label = { Win64: "pc", Android: "quest", iOS: "ios" };
  return {
    status: r.status,
    message: r.message,
    ...(r.claimedLabel ? { shownOn: r.claimedLabel } : {}),
    results: (r.results ?? []).map((x) => ({ ...x, platform: label[x.buildTarget] ?? x.buildTarget, buildTarget: undefined })),
  };
}

/** 返答に貼る商品カードの塊（画面が名前・値段・絵を引いて並べる） */
function boothCard(ids) {
  if (!ids.length) return undefined;
  return "```unibridge-booth\n" + JSON.stringify({ ids }) + "\n```";
}

/** 返答に貼る X の投稿カードの塊（画面が本文・絵を引いて並べる） */
function xCard(ids) {
  if (!ids.length) return undefined;
  return "```unibridge-x\n" + JSON.stringify({ ids }) + "\n```";
}

/** X の絵を backend で取って（控えて）、Claude に見せる形にする */
async function xImageContent(u, size = "small") {
  try {
    const res = await fetch(`${BASE}/api/x/image?u=${encodeURIComponent(u)}&size=${size}`);
    if (!res.ok) return null;
    const mimeType = res.headers.get("content-type") || "image/jpeg";
    return { type: "image", data: Buffer.from(await res.arrayBuffer()).toString("base64"), mimeType };
  } catch {
    return null;
  }
}

/** Claude に渡す投稿の短い形 */
function xBrief(p) {
  return {
    id: p.id,
    author: p.author,
    text: p.text.length > 400 ? p.text.slice(0, 400) + "…" : p.text,
    date: p.createdAt.slice(0, 10),
    likes: p.likes,
    photos: p.photos.length,
    ...(p.videoThumbs.length ? { videos: p.videoThumbs.length } : {}),
    ...(p.boothItems.length ? { boothItems: p.boothItems } : {}),
    ...(p.replyingTo ? { replyingTo: p.replyingTo } : {}),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** backend を呼び、本文を文字のまま返す（失敗はエラーにする。エラーの status に HTTP の状態） */
async function requestText(headers, method, path, body, label = `${method} ${path}`) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 500);
    try {
      const data = text ? JSON.parse(text) : null;
      if (data && typeof data === "object") msg = data.error || data.code || msg;
    } catch {
      // 文字のまま
    }
    const err = new Error(`${label} -> ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return text;
}

/** backend を呼び、JSON を返す */
async function request(headers, method, path, body, label) {
  const text = await requestText(headers, method, path, body, label);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

async function api(method, path, body) {
  return request(projectHeaders, method, path, body);
}

/** 別のプロジェクトを名乗って読む（list_projects・browse_project・read_project_file） */
async function apiAs(project, method, path, body) {
  return request({ "X-Unibridge-Project": project }, method, path, body, `${method} ${path} (${project})`);
}

/**
 * 仕事が終わるまで待つ（失敗・時間切れはエラー）。★待ち方が4か所に別々に書かれていた（2026-11-15）。
 * Unity の仕事はたいてい 0.2 秒で終わるので、はじめは細かく見て、長い仕事ほど間を空ける
 */
async function waitJob(id, { deadlineMs = 15 * 60_000, maxWaitMs = 1000, what = "the Unity job" } = {}) {
  const deadline = Date.now() + deadlineMs;
  for (let wait = 50; ; wait = Math.min(maxWaitMs, Math.round(wait * 1.5))) {
    const job = await api("GET", `/api/jobs/${id}`);
    if (job.state === "completed") return job;
    if (job.state === "failed") {
      // ★「Unity failed to run the operation」だけ返し、なぜ断ったか（欄が無い・型が違う等）を Claude が知れなかった。
      //   Unity が書いた理由（[Unibridge…] error … と、値の結果の各行の error）を添える（2026-11-18）
      const why = [];
      for (const line of job.logs ?? []) {
        const s = String(line);
        const e = /\[Unibridge\w*\] error (.+)$/.exec(s);
        if (e) why.push(e[1].trim());
        const r = /\[UnibridgeValues\] result (\{.*\})\s*$/.exec(s);
        if (r) {
          try {
            for (const it of JSON.parse(r[1]).items ?? []) if (it.error) why.push(it.error);
          } catch {
            // 読めない行は飛ばす
          }
        }
      }
      const base = job.failedReason || `${what} failed`;
      throw new Error(why.length ? `${base}: ${[...new Set(why)].slice(0, 5).join("; ")}` : base);
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(wait);
  }
}

/** 読むだけの仕事（これ以外の仕事を積んだら、控えた Hierarchy を捨てる）。★list-scenes が抜けていて、
 *  ビルド対象の切り替えを待つ間に控えを捨て、撮るたびに 1.5 秒待っていた（2026-11-15） */
const READ_JOBS = new Set(["hierarchy-dump", "inspector-dump", "menu-items", "component-types", "list-scenes"]);

/**
 * 最後にシーンを書き換えた時刻。★書き換えのあと Unity が NDMF（Modular Avatar など）のプレビューを
 * 作り直す。作り直しの途中で撮ると、MA の効き目（素体を隠す・シェイプキー）が抜けた古い絵になり、
 * Claude がそれを見て貫通していると判断していた。撮る前に作り直しを待つ
 */
let lastSceneWriteAt = 0;
const NDMF_SETTLE_MS = 1500;

async function settleAfterWrite() {
  const wait = lastSceneWriteAt + NDMF_SETTLE_MS - Date.now();
  if (wait > 0) await sleep(wait);
}

/** values-edit の仕事のログから、Unity が書いたあとに読み直した値を取る */
function readValuesResult(job) {
  for (const line of job?.logs ?? []) {
    const m = /\[UnibridgeValues\] result (\{.*\})\s*$/.exec(String(line));
    if (m) {
      try {
        return JSON.parse(m[1]);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** 仕事を積んで、終わるまで待つ（Unity の起動を含めると数十秒かかることがある） */
async function runJob(data) {
  if (!READ_JOBS.has(data.name)) treeCache = null;
  if (!READ_JOBS.has(data.name) && data.name !== "screenshot") lastSceneWriteAt = Date.now();
  const { id } = await api("POST", "/api/jobs", data);
  return waitJob(id);
}

/**
 * 画面と同じ「操作」（パッケージなど、SSE で経過を流すもの）を最後まで読み、結果を返す。
 * ほかの操作が走っている間は backend が断る（api と同じくエラーにする）
 */
async function runOperation(method, path, body) {
  const text = await requestText(projectHeaders, method, path, body);
  const logs = [];
  let done = null;
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = "message";
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (!data.length) continue;
    if (event === "done") done = JSON.parse(data.join("\n"));
    else if (event === "log") logs.push(data.join("\n"));
  }
  if (!done) throw new Error(`${method} ${path}: ended without a result. Last log:\n${logs.slice(-10).join("\n")}`);
  const { success, error, ...rest } = done;
  if (!success) throw new Error(`${error ?? "failed"}\n${logs.slice(-15).join("\n")}`);
  return { ...rest, log: logs.slice(-15) };
}

/**
 * scenePath を省いたときのシーン（unibridge に出ているシーン）。backend は「画面に出ているシーン」を
 * 持たないので、最後に読んだ Hierarchy（画面も読みに来る）のシーンを使う。
 * ★Claude が別のシーンを scenePath で読むと Hierarchy の控えがそのシーンになり、以後 scenePath を
 *   省いた道具がそのシーンを触っていた（2026-11-15）。自分で別のシーンを読んだときは、その前の既定を使う
 */
let defaultScene = null;
/** この MCP が scenePath を名指しして読んだ、既定でないシーン（Hierarchy の控えがこれなら既定にしない） */
let foreignDumpScene = null;

async function currentScenePath(scenePath) {
  if (scenePath) return scenePath;
  const h = await api("GET", "/api/hierarchy").catch(() => null);
  if (h?.scenePath && h.scenePath !== foreignDumpScene) {
    defaultScene = h.scenePath;
    return h.scenePath;
  }
  if (defaultScene) return defaultScene;
  if (h?.scenePath) return h.scenePath;
  const scenes = await api("GET", "/api/scenes");
  const first = scenes?.scenes?.[0]?.assetPath;
  if (!first) throw new Error("no scene in this project");
  return first;
}

/** シーンと、道筋で指した GameObject（省けば id は無し） */
async function sceneTarget(scenePath, goPath) {
  const sp = await currentScenePath(scenePath);
  if (!goPath) return { sp, id: undefined };
  const r = await resolve(goPath, sp);
  return { sp: r.scenePath, id: r.node.id, ambiguous: r.ambiguous };
}

/**
 * 読んだ Hierarchy の控え。★道具を呼ぶたびに Unity に Hierarchy を読ませていた（値を1つ変えるだけで
 * Unity の仕事が3つ）。変える仕事を積むまでの短い間は、控えを使う
 */
let treeCache = null;
const TREE_CACHE_MS = 20_000;

/** シーンを読み直し、木を返す */
async function loadTree(scenePath, { fresh = false } = {}) {
  // 名指しのシーンを読む前に、既定のシーンを覚えておく（読んだあとは Hierarchy の控えが名指しのシーンになる）
  if (scenePath && !defaultScene) await currentScenePath().catch(() => null);
  const sp = await currentScenePath(scenePath);
  if (!fresh && treeCache && treeCache.scenePath === sp && Date.now() - treeCache.at < TREE_CACHE_MS) {
    // ★画面（Inspector・Hierarchy の操作・メニュー）で書き換えた分は、ここの控えを捨てる合図が無い。
    //   backend が覚えている最後の書き換えの時刻が控えより新しければ読み直す（聞けなければ読み直す）
    const stamp = await api("GET", "/api/jobs/write-stamp").catch(() => null);
    if (stamp && typeof stamp.at === "number" && stamp.at < treeCache.dumpedAt) {
      return { scenePath: sp, roots: treeCache.roots };
    }
  }
  // 読み込みを頼む前の時刻（読んでいる間に終わった書き換えは、控えに入っていないかもしれない）
  const dumpedAt = Date.now();
  await runJob({ name: "hierarchy-dump", scenePath: sp });
  if (sp === defaultScene) foreignDumpScene = null;
  else if (scenePath) foreignDumpScene = sp;
  const h = await api("GET", "/api/hierarchy");
  treeCache = { scenePath: sp, roots: h.roots ?? [], at: Date.now(), dumpedAt };
  return { scenePath: sp, roots: treeCache.roots };
}

/** 木から道筋で引く（resolve の、木を読み直さない版） */
function findInTree(tree, path) {
  const hits = [];
  walk(tree.roots, (n, p) => {
    if (p === path) hits.push(n);
  });
  return hits;
}

function walk(nodes, visit, prefix = "", depth = 0) {
  for (const n of nodes) {
    const path = prefix ? `${prefix}/${n.name}` : n.name;
    visit(n, path, depth);
    walk(n.children ?? [], visit, path, depth + 1);
  }
}

/** "Plum/Armature/Hips" のような道筋から GameObject を引く */
async function resolve(path, scenePath) {
  const tree = await loadTree(scenePath);
  const hits = findInTree(tree, path);
  if (hits.length === 0) throw new Error(`no GameObject at "${path}" in ${tree.scenePath} (use get_hierarchy with find to see the paths)`);
  return { node: hits[0], scenePath: tree.scenePath, ambiguous: hits.length > 1 };
}

async function loadInspector(node, scenePath) {
  // deep: 入れ子の構造の中（その中の一覧も）まで出す（set_property で中の一覧に行を足せるように）
  await runJob({ name: "inspector-dump", targetId: node.id, scenePath, deep: true });
  const insp = await api("GET", "/api/inspector");
  // 控えは1つのファイル。画面の Inspector が間に読みに来ると別の物になっている
  if (insp?.id && insp.id !== node.id) throw new Error("the inspector was read by someone else meanwhile; try again");
  return insp;
}

// -----------------------------------------------------------------------------
// 道具
// -----------------------------------------------------------------------------

// ★最初から説明を読ませる道具（ほかは Claude Code の ToolSearch で要るときに読む）。全部を最初から読ませていた
//   （ENABLE_TOOL_SEARCH=false）ので、会話の始めの文脈が約 69k トークンあり、呼び出しのたびに読み直していた。
//   tofu の会話の記録（2026-11-20、67 本）で多くの会話が使った物を選んだ
const ALWAYS_LOAD = new Set([
  "get_status", "list_scenes", "get_hierarchy", "get_inspector", "read_values", "scene_screenshot",
  "set_property", "set_values", "edit_gameobjects", "add_component", "delete_gameobject", "save_scene",
  "preview_clips", "get_clip_values", "check_clipping", "audit_avatar",
]);
/**
 * ★Claude パネルの中だけ（UNIBRIDGE_PERMISSION_UI=1 か UNIBRIDGE_ALWAYS_LOAD=1）。外の Claude Code に
 *   登録すると、unibridge を使わない会話でも毎回 16 本（約 7.9k トークン）を読んでいた（2026-11-21）。
 *   外では initialize の短い instructions と get_guide で使い方を読ませる
 */
const IN_PANEL = process.env.UNIBRIDGE_PERMISSION_UI === "1";
const ALWAYS_LOAD_ON = IN_PANEL || process.env.UNIBRIDGE_ALWAYS_LOAD === "1";
/** パネルの外だけに渡す、initialize の短い指示 */
const OUTSIDE_INSTRUCTIONS =
  "VRChat アバターの Unity プロジェクトを unibridge 越しに読む・変える道具です。使う前に get_guide を1回呼んで使い方を読んでください。" +
  "変えたら audit_avatar で点検し、upload_avatar は利用者が上げてよいと言ったあとだけ呼んでください。";

const ASSISTANT_DIR = path.dirname(fileURLToPath(import.meta.url));
const GUIDE_TOPICS = ["outfit-fitting", "clothing-toggle", "expressions", "upload", "shopping"];
/** guide.md のパネルの外の分（<!-- panel --> の中と、1行の <!-- … --> の注記を除く。claude.ts の panelGuide の逆） */
function outsideGuide() {
  const out = [];
  let skip = false;
  for (const line of fs.readFileSync(path.join(ASSISTANT_DIR, "guide.md"), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (line === "<!-- panel -->") skip = true;
    else if (line === "<!-- /panel -->") skip = false;
    else if (!skip && !/^<!--.*-->$/.test(line)) out.push(line);
  }
  return out.join("\n").trim();
}
/** plugin の skill の本文（先頭の --- の間の name・description は外す） */
function skillText(topic) {
  const text = fs.readFileSync(path.join(ASSISTANT_DIR, "plugin", "skills", topic, "SKILL.md"), "utf8");
  const body = text.replace(/^\uFEFF/, "").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  // skill はパネル向けに書いてある。外の画面は塊を描かないので、文で伝えさせる
  return "（パネルの外では、下の ```unibridge-values（値のカード）・```unibridge-choices（選択肢）の塊と unibridge-image の絵は描かれません。書かずに、値や選択肢は文か表で伝えてください。Skill の道具の代わりに get_guide を使います）\n\n" + body;
}

const scenePathProp = {
  scenePath: {
    type: "string",
    description: "Scene asset path (e.g. Assets/Scenes/SampleScene.unity). Omit to use the scene shown in unibridge.",
  },
};
const goPathProp = {
  path: {
    type: "string",
    description: 'GameObject path from the scene root, names joined by "/" (e.g. "Plum/Armature/Hips"), as listed by get_hierarchy.',
  },
};

const tools = [
  {
    // Claude Code の --permission-prompt-tool。**画面の Claude パネルから起動したときだけ出す**
    // （UNIBRIDGE_PERMISSION_UI=1）。外の Claude Code から使うと許可の表示が unibridge の画面に出て、
    // 手元では答えられない。外では Claude Code が自分で聞く。
    // 許可が要る場面で Claude Code が呼び、画面に「許可 / 拒否」を出し、押されるまで待つ
    chatOnly: true,
    name: "approve",
    description: "Internal: asks the unibridge user for permission. Do not call this yourself.",
    inputSchema: {
      type: "object",
      properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
      required: ["tool_name"],
    },
    run: async ({ tool_name, input }) => {
      const { id } = await api("POST", "/api/assistant/permission", { tool_name, input: input ?? {}, ...(SESSION ? { session: SESSION } : {}) });
      for (;;) {
        const r = await api("GET", `/api/assistant/permission/${encodeURIComponent(id)}`);
        if (r.decided) {
          return r.allow
            ? { behavior: "allow", updatedInput: input ?? {} }
            : { behavior: "deny", message: "The user declined this in unibridge." };
        }
        await sleep(700);
      }
    },
  },
  {
    // パネルの外だけ（パネルは指示と Skill で同じ物を読む）
    outsideOnly: true,
    name: "get_guide",
    description:
      "How to use the unibridge tools (read once before using them). No topic: the basics and the list of topics. " +
      "topic: the steps for one kind of work (outfit-fitting, clothing-toggle, expressions, upload, shopping).",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", enum: GUIDE_TOPICS } },
    },
    run: async ({ topic } = {}) => {
      const t = typeof topic === "string" ? topic.replace(/^unibridge:/, "") : "";
      if (!t) return outsideGuide();
      if (!GUIDE_TOPICS.includes(t)) throw new Error(`unknown topic ${topic}; one of ${GUIDE_TOPICS.join(", ")}`);
      return skillText(t);
    },
  },
  {
    name: "get_status",
    description: "Whether Unity is running for this project, its mode, and which scenes have unsaved changes.",
    inputSchema: { type: "object", properties: {} },
    run: async () => api("GET", "/api/unity/status"),
  },
  {
    name: "list_scenes",
    description: "Scenes in the project.",
    inputSchema: { type: "object", properties: {} },
    run: async () => (await api("GET", "/api/scenes")).scenes?.map((s) => s.assetPath),
  },
  {
    name: "list_prefabs",
    description: "Prefabs under Assets (avatars, outfits, tool prefabs). Use the asset path with add_prefab.",
    inputSchema: {
      type: "object",
      properties: { filter: { type: "string", description: "Substring to filter by (case-insensitive)." } },
    },
    run: async ({ filter }) => {
      const list = (await api("GET", "/api/prefabs")).prefabs ?? [];
      const q = (filter || "").toLowerCase();
      return list.map((p) => p.assetPath).filter((p) => !q || p.toLowerCase().includes(q));
    },
  },
  {
    name: "get_hierarchy",
    description:
      "Read the scene's GameObject tree from Unity. Returns indented lines: name, (inactive), [components]. " +
      "Bone hierarchies are deep, so the depth is limited by default; use find to search by name.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        maxDepth: { type: "number", description: "Deepest level to list (0 = roots only). Default 2." },
        under: { type: "string", description: "Only list below this GameObject path." },
        find: { type: "string", description: "List only GameObjects whose name contains this (any depth), with full paths." },
      },
    },
    run: async ({ scenePath, maxDepth = 2, under, find }) => {
      const tree = await loadTree(scenePath, { fresh: true });
      const lines = [`scene: ${tree.scenePath}`];
      const q = (find || "").toLowerCase();
      walk(tree.roots, (n, p, depth) => {
        const comps = (n.components ?? []).filter((c) => c !== "Transform");
        const desc = `${n.active === false ? " (inactive)" : ""}${comps.length ? ` [${comps.join(", ")}]` : ""}`;
        if (q) {
          if (n.name.toLowerCase().includes(q)) lines.push(`${p}${desc}`);
          return;
        }
        if (under) {
          if (!p.startsWith(under + "/") && p !== under) return;
          const rel = p === under ? 0 : p.slice(under.length + 1).split("/").length;
          if (rel > maxDepth) return;
          lines.push(`${"  ".repeat(rel)}${n.name}${desc}`);
          return;
        }
        if (depth > maxDepth) return;
        lines.push(`${"  ".repeat(depth)}${n.name}${desc}`);
      });
      return lines.join("\n");
    },
  },
  {
    name: "get_inspector",
    description:
      "Read a GameObject's components and serialized properties from Unity. Each property shows its propertyPath, " +
      "type, current value and, when editable, the value format to pass to set_property.",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        ...scenePathProp,
        component: { type: "string", description: "Only this component: its index ([n] in the output) or type name (e.g. ModularAvatarShapeChanger). Shows up to 30 nested rows per property." },
        full: { type: "boolean", description: "Show every row with no limits (large). Prefer component." },
      },
      required: ["path"],
    },
    run: async ({ path, scenePath, component, full = false }) => {
      const { node, scenePath: sp, ambiguous } = await resolve(path, scenePath);
      const insp = await loadInspector(node, sp);
      const out = [];
      if (ambiguous) out.push(`note: several GameObjects share the path "${path}"; showing the first`);
      out.push(`GameObject: ${insp.name}`);
      const comps = insp.components ?? [];
      const pick = component === undefined || component === "" ? null
        : /^\d+$/.test(String(component)) ? (i) => i === Number(component)
        : (i, c) => String(c.type).toLowerCase().includes(String(component).toLowerCase());
      if (pick && !comps.some((c, i) => pick(i, c))) {
        out.push(`no component matches "${component}". Components: ${comps.map((c, i) => `[${i}] ${c.type}`).join(", ")}`);
        return out.join("\n");
      }
      // ★既定は要点だけ（入れ子の行は 1 つの上の段につき 8 まで、全体 12000 字まで）。Modular Avatar の部品が
      //   多い物では 1 回 30k 字になり、会話の文脈に積もっていた（2026-11-20）。部品を選ぶと 30 行まで、full で全部
      const MAX_NESTED = full ? Infinity : pick ? 30 : 8;
      const MAX_CHARS = full || pick ? Infinity : 12000;
      let chars = 0;
      let cut = false;
      comps.forEach((c, i) => {
        if (pick && !pick(i, c)) return;
        if (cut) return;
        if (chars > MAX_CHARS) {
          cut = true;
          out.push(`\n… output cut at ${MAX_CHARS} characters. Remaining components: ${comps.slice(i).map((x, j) => `[${i + j}] ${x.type}`).join(", ")}. Pass component to read one.`);
          return;
        }
        const before = out.length;
        out.push(`\n[${i}] ${c.type}${c.removable ? "" : " (cannot be removed)"}`);
        // 1つの上の段のプロパティの下に出す行は MAX_NESTED まで。★超えた分を黙って落としていたので、
        //   Claude は行が無いと思い込んだ（2026-11-15）。落とした数を書く
        let nested = 0;
        let hidden = 0;
        let hiddenIndent = "    ";
        const flushHidden = () => {
          if (hidden) out.push(`${hiddenIndent}… ${hidden} more rows not shown under this property (pass component${pick ? "" : ` = ${i}`}${pick ? " with full: true" : ""} to see them; set_property still takes their propertyPath)`);
          hidden = 0;
        };
        for (const p of c.properties ?? []) {
          if ((p.depth ?? 0) > 0) {
            if (++nested > MAX_NESTED) {
              hidden++;
              hiddenIndent = "  ".repeat((p.depth ?? 0) + 1);
              continue;
            }
          } else {
            flushHidden();
            nested = 0;
          }
          const indent = "  ".repeat((p.depth ?? 0) + 1);
          const edit = p.editable ? ` | edit: ${p.editValue ?? ""}${p.options?.length ? ` options: ${p.options.join(" / ")}` : ""}` : "";
          const arr = p.isArray ? ` (array, ${p.arraySize} items${p.arraySize > 30 ? ", first 30 shown" : ""})` : "";
          out.push(`${indent}${p.name} = ${p.value}  {path: ${p.path}, type: ${p.type}}${arr}${edit}`);
        }
        flushHidden();
        for (let k = before; k < out.length; k++) chars += out[k].length + 1;
      });
      return out.join("\n");
    },
  },
  {
    name: "set_property",
    description:
      "Change serialized properties of one GameObject and save the scene, in one step (recorded in unibridge's history as one entry, so it can be undone). " +
      "Pass value in the same format get_inspector shows after \"edit:\". To change several properties of the same GameObject, pass `edits` instead of componentIndex/propertyPath/value. " +
      "Lists/arrays: an edit with op \"insert\" adds a row to the array at propertyPath (value = index, empty = at the end), op \"delete\" removes the row at index value; " +
      "later edits in the same call can then set the new element (e.g. physBonesToKeep.Array.data[3]). " +
      "References: for a property that points to something in the scene, value can be the GameObject path from get_hierarchy (the right component on it is picked); " +
      "for an asset reference, value can be the asset path (\"Assets/…/x.mat\", a sub-asset as \"Assets/…/x.fbx#Name\"); \"(None)\" clears it. " +
      "Rename a GameObject with componentIndex -1 and propertyPath m_Name. For blend shapes and on/off toggles prefer set_values (by name, any number at once).",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        ...scenePathProp,
        componentIndex: { type: "number", description: "Index in brackets from get_inspector. -1 for the GameObject itself (m_IsActive, m_Name)." },
        propertyPath: { type: "string", description: "The property's path from get_inspector (e.g. m_LocalPosition)." },
        value: { type: "string" },
        op: { type: "string", enum: ["set", "insert", "delete"], description: "set (default), or insert / delete a row of the array at propertyPath." },
        edits: {
          type: "array",
          description: "Several changes on this GameObject at once, applied in order: [{componentIndex, propertyPath, value, op?}].",
          items: {
            type: "object",
            properties: {
              componentIndex: { type: "number" },
              propertyPath: { type: "string" },
              value: { type: "string" },
              op: { type: "string", enum: ["set", "insert", "delete"] },
            },
            required: ["componentIndex", "propertyPath"],
          },
        },
      },
      required: ["path"],
    },
    run: async ({ path, scenePath, componentIndex, propertyPath, value, op, edits }) => {
      const wanted = Array.isArray(edits) && edits.length ? edits : [{ componentIndex, propertyPath, value, op }];
      for (const e of wanted) {
        const kind = e.op ?? "set";
        if (typeof e.componentIndex !== "number" || !e.propertyPath || (kind === "set" && e.value === undefined)) {
          throw new Error("each edit needs componentIndex, propertyPath and value (value may be omitted for insert)");
        }
      }
      const { node, scenePath: sp } = await resolve(path, scenePath);
      let insp = await loadInspector(node, sp);
      const gameObjectName = insp.name;
      const allNames = [];
      const touched = [];
      let batch = [];
      let batchNames = [];
      // ★行を足した一覧と、その要素の型。足した行の値は、読み直さずに同じ書き換えの中で入れる
      //   （AAO の一覧は確定のたびに空の行を取り除くので、足すのと入れるのを1回で確定しないと行が消える）
      const pendingArrays = new Map();
      const flush = async () => {
        if (!batch.length) return;
        await runJob({
          name: "apply-edit",
          targetId: node.id,
          scenePath: sp,
          edits: batch,
          label: `${LABEL_PREFIX}${gameObjectName} の ${batchNames.length > 1 ? `${batchNames[0]} ほか ${batchNames.length - 1} 件` : batchNames[0]}`,
        });
        batch = [];
        batchNames = [];
        pendingArrays.clear();
        insp = await loadInspector(node, sp);
      };
      const ELEMENT_TYPES = { int: "Integer", long: "Integer", float: "Float", double: "Float", bool: "Boolean", string: "String", Vector2: "Vector2", Vector3: "Vector3", Vector4: "Vector4", Quaternion: "Quaternion", Color: "Color" };
      const looksLikeRef = (v) => v === "(None)" || v.startsWith("GlobalObjectId_V1-") || v.startsWith("Assets/") || v.startsWith("Packages/");
      for (const e of wanted) {
        const kind = e.op ?? "set";
        const findProp = () => {
          const comp = e.componentIndex === -1 ? insp.gameObject : insp.components?.[e.componentIndex];
          if (!comp) throw new Error(`no component at index ${e.componentIndex}`);
          return { comp, prop: comp.properties?.find((p) => p.path === e.propertyPath) };
        };
        let { comp, prop } = findProp();
        const expectedTypeId = e.componentIndex === -1 ? "UnityEngine.GameObject, UnityEngine.CoreModule" : comp.typeId;
        if (kind === "insert" || kind === "delete") {
          if (!prop) {
            await flush();
            ({ comp, prop } = findProp());
          }
          if (!prop) throw new Error(`no property "${e.propertyPath}" on ${comp.type ?? "GameObject"}`);
          if (!prop.isArray) throw new Error(`"${e.propertyPath}" is not a list/array`);
          const pend = pendingArrays.get(e.propertyPath) ?? { size: prop.arraySize ?? 0, elementType: prop.arrayElementType ?? "" };
          batch.push({
            componentIndex: e.componentIndex,
            path: e.propertyPath,
            type: kind === "insert" ? "ArrayInsert" : "ArrayDelete",
            value: e.value === undefined || e.value === null ? (kind === "insert" ? "" : String(Math.max(0, pend.size - 1))) : String(e.value),
            expectedTypeId,
          });
          pend.size += kind === "insert" ? 1 : -1;
          pendingArrays.set(e.propertyPath, pend);
          batchNames.push(`${prop.name} の行を${kind === "insert" ? "足す" : "消す"}`);
          allNames.push(batchNames[batchNames.length - 1]);
          continue;
        }
        let type = prop?.type;
        let refKind = prop?.refKind;
        let name = prop?.name;
        if (!prop) {
          // 足したばかりの行（まだ読み出しに無い）なら、一覧の要素の型で書く
          const m = /^(.*)\.Array\.data\[(\d+)\]$/.exec(e.propertyPath);
          const pend = m ? pendingArrays.get(m[1]) : null;
          if (pend) {
            const et = pend.elementType;
            type = et.startsWith("PPtr<") ? "ObjectReference" : ELEMENT_TYPES[et];
            if (!type) throw new Error(`cannot set a new row of type ${et} in the same call; insert the row, then call set_property again for its fields`);
            name = `${m[1]}[${m[2]}]`;
          } else {
            await flush();
            ({ comp, prop } = findProp());
            if (!prop) throw new Error(`no property "${e.propertyPath}" on ${comp.type ?? "GameObject"} (read get_inspector again)`);
            type = prop.type;
            refKind = prop.refKind;
            name = prop.name;
          }
        }
        if (prop && !prop.editable) throw new Error(`"${e.propertyPath}" cannot be edited here`);
        let v = String(e.value);
        // シーンの物を指す参照は、GameObject の道筋でも受け取る（Unity は GlobalObjectId を受け取る）
        if (type === "ObjectReference" && !looksLikeRef(v) && (refKind === "scene" || !prop)) {
          v = (await resolve(v, sp)).node.id;
        }
        batch.push({ componentIndex: e.componentIndex, path: e.propertyPath, type, value: v, expectedTypeId });
        batchNames.push(name);
        allNames.push(name);
        touched.push({ componentIndex: e.componentIndex, path: e.propertyPath, asked: String(e.value), name });
      }
      await flush();
      // ★書いたあとに読み直して、今の値を返す（Unity が値を丸めた・受け付けなかった・参照が外れた、を気づけるように）
      const now = touched.map((t) => {
        const comp = t.componentIndex === -1 ? insp.gameObject : insp.components?.[t.componentIndex];
        const p = comp?.properties?.find((x) => x.path === t.path);
        // 参照は ID ではなく、Unity が見せる名前で返す
        return { property: t.name, path: t.path, asked: t.asked, now: p ? (p.type === "ObjectReference" ? p.value : (p.editValue || p.value || p.display)) : undefined };
      });
      const arrays = wanted
        .filter((e) => (e.op ?? "set") !== "set")
        .map((e) => {
          const comp = e.componentIndex === -1 ? insp.gameObject : insp.components?.[e.componentIndex];
          const p = comp?.properties?.find((x) => x.path === e.propertyPath);
          return { path: e.propertyPath, op: e.op, sizeNow: p?.arraySize };
        });
      return {
        saved: true,
        gameObject: gameObjectName,
        values: now,
        ...(arrays.length ? { arrays } : {}),
        note: "now is the value Unity reports after saving. If it differs from what you asked, the change did not take as intended.",
      };
    },
  },
  {
    name: "add_prefab",
    description: "Place a prefab in the scene, at the root or under a GameObject, and save (undoable from history).",
    inputSchema: {
      type: "object",
      properties: {
        prefabPath: { type: "string", description: "Asset path from list_prefabs." },
        parentPath: { type: "string", description: "GameObject path to place it under. Omit for the scene root." },
        ...scenePathProp,
      },
      required: ["prefabPath"],
    },
    run: async ({ prefabPath, parentPath, scenePath }) => {
      const { sp, id } = await sceneTarget(scenePath, parentPath);
      const parentId = id ?? "";
      const name = prefabPath.split("/").pop()?.replace(/\.prefab$/, "") ?? prefabPath;
      await runJob({
        name: "structural-edit",
        op: "add-prefab",
        parentId,
        addPrefabPath: prefabPath,
        scenePath: sp,
        label: `${LABEL_PREFIX}${name} を置く`,
      });
      return `placed ${name}${parentPath ? ` under ${parentPath}` : " at the root"} (saved)`;
    },
  },
  {
    // ★Claude はコンポーネントを付けられず、AAO の Merge PhysBone などを「Inspector での手作業」として
    //   本人に頼んでいた（2026-11-14）。画面の Add Component と同じ仕事を呼ぶ
    name: "add_component",
    description:
      "Add a component (any type the project has: Unity, VRChat SDK, Modular Avatar, AAO, VRCQuestTools, ...) to a GameObject and save (undoable from history). " +
      "type is the class name (e.g. \"MergePhysBone\", \"VRCPhysBone\", \"ModularAvatarMergeArmature\"), its full name, or the Add Component menu label (e.g. \"AAO Merge PhysBone\"). " +
      "Returns the new component's index; then set its properties with set_property (lists with op insert).",
    inputSchema: {
      type: "object",
      properties: { ...goPathProp, ...scenePathProp, type: { type: "string" } },
      required: ["path", "type"],
    },
    run: async ({ path, scenePath, type }) => {
      const { node, scenePath: sp } = await resolve(path, scenePath);
      let cat = await api("GET", "/api/component-types").catch(() => null);
      if (!cat?.types) {
        await runJob({ name: "component-types" });
        cat = await api("GET", "/api/component-types");
      }
      const q = String(type).trim().toLowerCase();
      const hits = (cat.types ?? []).filter((t) =>
        [t.id, t.fullName, t.name, t.label, t.menuPath].some((x) => typeof x === "string" && x.toLowerCase() === q),
      );
      if (hits.length === 0) {
        const near = (cat.types ?? []).filter((t) => [t.fullName, t.label].some((x) => typeof x === "string" && x.toLowerCase().includes(q))).slice(0, 15);
        throw new Error(`no component type "${type}". Similar: ${near.map((t) => `${t.fullName} (${t.label})`).join(", ") || "none"}`);
      }
      if (hits.length > 1) throw new Error(`"${type}" matches several types: ${hits.map((t) => t.id).join(" | ")}. Pass the full name.`);
      const t = hits[0];
      const before = await loadInspector(node, sp);
      await runJob({
        name: "structural-edit",
        op: "add-component",
        targetId: node.id,
        typeId: t.id,
        scriptGuid: t.scriptGuid || undefined,
        scenePath: sp,
        label: `${LABEL_PREFIX}${before.name} に ${t.label || t.name} を付ける`,
      });
      const after = await loadInspector(node, sp);
      const index = (after.components ?? []).findIndex((c, i) => c.typeId === t.id && !(before.components ?? [])[i]?.typeId?.startsWith(t.fullName));
      const idx = index >= 0 ? index : (after.components ?? []).map((c) => c.typeId).lastIndexOf(t.id);
      const comp = after.components?.[idx];
      return {
        added: t.label || t.name,
        componentIndex: idx,
        properties: (comp?.properties ?? []).filter((p) => (p.depth ?? 0) === 0).map((p) => ({ path: p.path, name: p.name, type: p.type, value: p.value, isArray: p.isArray || undefined, refKind: p.refKind || undefined })),
        saved: true,
      };
    },
  },
  {
    // 画面の Hierarchy の右クリック・ドラッグと同じ仕事（structural-edit の gameobject-op）
    name: "edit_gameobjects",
    description:
      "Structural changes in the scene, saved and undoable from history: " +
      "create_empty (a new empty GameObject under parentPath, named name), duplicate (paths), " +
      "move (paths under parentPath, or before/after siblingPath — this is also how to reorder or reparent), " +
      "unpack (unpack the prefab instance at paths[0] one level) / unpack_completely. " +
      "Rename with set_property (m_Name), delete with delete_gameobject, place a prefab with add_prefab.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create_empty", "duplicate", "move", "unpack", "unpack_completely"] },
        paths: { type: "array", items: { type: "string" }, description: "GameObjects to duplicate / move / unpack." },
        parentPath: { type: "string", description: "Parent for create_empty / move. Omit for the scene root." },
        siblingPath: { type: "string", description: "move: put the GameObjects next to this one (same parent)." },
        place: { type: "string", enum: ["before", "after"], description: "move with siblingPath: before or after it (default after)." },
        name: { type: "string", description: "create_empty: the new GameObject's name." },
        ...scenePathProp,
      },
      required: ["action"],
    },
    run: async ({ action, paths, parentPath, siblingPath, place, name, scenePath }) => {
      let sp = await currentScenePath(scenePath);
      const ids = [];
      for (const p of paths ?? []) {
        const r = await resolve(p, sp);
        ids.push(r.node.id);
        sp = r.scenePath;
      }
      const parentId = parentPath ? (await resolve(parentPath, sp)).node.id : "";
      const sibling = siblingPath ? (await resolve(siblingPath, sp)).node.id : undefined;
      if (action !== "create_empty" && ids.length === 0) throw new Error(`${action} needs paths`);
      const map = { create_empty: "create-empty", duplicate: "duplicate", move: "move", unpack: "unpack", unpack_completely: "unpack-completely" };
      const labels = {
        create_empty: `空の GameObject「${name || "GameObject"}」を作る`,
        duplicate: `${(paths ?? []).join("・")} を複製する`,
        move: `${(paths ?? []).join("・")} を動かす`,
        unpack: `${(paths ?? [])[0]} のプレハブを展開する`,
        unpack_completely: `${(paths ?? [])[0]} のプレハブを完全に展開する`,
      };
      const job = await runJob({
        name: "structural-edit",
        op: "gameobject-op",
        action: map[action],
        targetIds: ids.length ? ids : undefined,
        parentId,
        ...(action === "move" && sibling ? { siblingOf: sibling, place: place ?? "after" } : {}),
        ...(action === "create_empty" && name ? { newName: name } : {}),
        ...(action === "duplicate" ? { parentMode: "same" } : {}),
        scenePath: sp,
        label: `${LABEL_PREFIX}${labels[action]}`,
      });
      // ★結果の置き場は1つ。間に画面の構造の変更が走ると、その結果を読んでしまう（2026-11-15）。
      //   この仕事のものか確かめる（jobId が書かれていればそれで、無ければ op で）
      const res = await api("GET", "/api/structural-edit/result").catch(() => null);
      const mine = res && (res.jobId ? String(res.jobId) === String(job.id) : res.op === "gameobject-op");
      if (!mine) return { done: action, saved: true, note: "Result details unavailable. Call get_hierarchy to check the new paths." };
      if (res.ok === false) throw new Error(res.error || res.reason || `${action} failed`);
      return { done: action, saved: true, note: "Call get_hierarchy to see the new paths." };
    },
  },
  {
    // Animator パネルと同じ読み方（/api/animation/controller）。大きいので、ステートと遷移を短くまとめる
    name: "read_animator",
    description:
      "Read an Animator Controller (.controller), e.g. the avatar's FX layer: parameters, layers, and per layer the states " +
      "(id, name, motion clip, write defaults, behaviours) and transitions (to, conditions, exit time). " +
      "Use layer to read only one layer (by name or index). Ids are what edit_animator takes.",
    inputSchema: {
      type: "object",
      properties: {
        controllerPath: { type: "string", description: "Asset path of the .controller." },
        layer: { type: "string", description: "Layer name or index to read in detail. Omit to list layers only with their state names." },
      },
      required: ["controllerPath"],
    },
    run: async ({ controllerPath, layer }) => {
      const d = await api("GET", `/api/animation/controller?assetPath=${encodeURIComponent(controllerPath)}`);
      if (d.ok === false) throw new Error(d.error || "could not read the controller");
      const states = (m) =>
        (m.states ?? []).map((st) => ({
          id: st.id,
          name: st.name,
          motion: st.motionPath || st.motion || undefined,
          writeDefaults: st.writeDefaults,
          default: st.isDefault || undefined,
          behaviours: st.behaviours?.length ? st.behaviours : undefined,
          behaviourDetails: st.behaviourDetails?.length ? st.behaviourDetails : undefined,
          transitions: (st.transitions ?? []).map((tr, index) => ({
            index,
            to: tr.toKind === "exit" ? "Exit" : (tr.toName ?? tr.toId),
            toId: tr.toId,
            conditions: tr.conditions,
            hasExitTime: tr.hasExitTime,
            exitTime: tr.exitTime,
            duration: tr.duration,
          })),
        }));
      const layers = (d.layers ?? []).map((l, i) => ({ index: i, l }));
      const pick = layer === undefined ? null : layers.find((x) => String(x.index) === String(layer) || x.l.name === layer);
      if (layer !== undefined && !pick) throw new Error(`no layer "${layer}". Layers: ${layers.map((x) => `${x.index}:${x.l.name}`).join(", ")}`);
      return {
        controller: d.controllerPath,
        parameters: (d.parameters ?? []).map((p) => `${p.name}:${p.type}=${p.type === "Float" ? p.defaultFloat : p.type === "Int" ? p.defaultInt : p.defaultBool}`),
        layers: pick
          ? [{
              index: pick.index,
              name: pick.l.name,
              defaultWeight: pick.l.defaultWeight,
              blendingMode: pick.l.blendingMode,
              avatarMask: pick.l.avatarMaskPath || undefined,
              machines: (pick.l.machines ?? []).map((m) => ({
                id: m.id,
                name: m.name,
                defaultStateId: m.defaultStateId,
                anyStateTransitions: (m.anyTransitions ?? []).map((tr, index) => ({ index, to: tr.toName ?? tr.toId, toId: tr.toId, conditions: tr.conditions, hasExitTime: tr.hasExitTime, exitTime: tr.exitTime, duration: tr.duration })),
                entryTransitions: (m.entryTransitions ?? []).map((tr) => ({ to: tr.toName ?? tr.toId, conditions: tr.conditions })),
                states: states(m),
              })),
            }]
          : layers.map((x) => ({
              index: x.index,
              name: x.l.name,
              rootMachineId: x.l.rootMachineId,
              states: (x.l.machines ?? []).flatMap((m) => (m.states ?? []).map((st) => st.name)),
            })),
        behaviourTypes: d.behaviourTypes,
      };
    },
  },
  {
    // Animator パネルと同じ仕事（animator-edit。UnibridgeAnimatorEdit.cs）
    // ★Unity 側の set-transition・set-layer は全部の欄を書き換える。Claude が一部だけ送ると、送らなかった
    //   条件や Avatar Mask が消えるので、今の値を読んで埋めてから送る
    name: "edit_animator",
    description:
      "Change an Animator Controller and save it (undoable from history). ops run in order; ids come from read_animator (read it again after Unity restarts). Ops:\n" +
      "- add-param {paramName, paramType: Float|Int|Bool|Trigger} / remove-param {paramName} / set-param-default {paramName, value (number; 1/0 for Bool)}\n" +
      "- add-layer {name} / remove-layer {index} / rename-layer {index, name} / move-layer {index, toIndex} / " +
      "set-layer {index, weight?, blendingMode?: Override|Additive, avatarMask?: asset path or \"\" to clear, ikPass?} (unspecified fields keep their value)\n" +
      "- add-state {machineId, name, x, y} / delete-state {stateId} / rename-state {stateId, name} / set-motion {stateId, motionPath (\"\" clears)} / set-speed {stateId, value} / " +
      "set-write-defaults {stateId, flag} / set-default-state {machineId, stateId} / move-state {stateId, x, y}\n" +
      "- add-transition {fromKind: state|any|entry, fromId (state id, or machine id for any/entry), toKind: state|exit, toId} (made with Exit Time 0.75 and 0.25 s; then set it with set-transition, it is the last of that state's transitions) / " +
      "delete-transition {fromKind, fromId, index} / set-transition {fromKind, fromId, index, hasExitTime?, exitTime?, duration?, conditions?: [{parameter, mode: If|IfNot|Greater|Less|Equals|NotEqual, threshold}]} (unspecified fields keep their value; conditions replaces the whole list)\n" +
      "- add-behaviour {stateId, typeName} (e.g. VRCAvatarParameterDriver) / remove-behaviour {stateId, index} / set-behaviour {stateId, index, path, propType, editValue} (fields as read_animator's behaviourDetails show)\n" +
      "- blend trees: add-blendtree-state {machineId, name, x, y, paramType?: Simple1D|SimpleDirectional2D|FreeformDirectional2D|FreeformCartesian2D|Direct, paramName?} / set-blendtree {treeId, paramType?, paramName?, paramName2?} / " +
      "add-blend-child {treeId, motionPath, value (1D threshold) or x,y} / remove-blend-child {treeId, index} / set-blend-child {treeId, index, motionPath, value, x, y, timeScale, paramName} (send every field)\n" +
      "Check the result with read_animator. For VRChat menus and toggles, prefer Modular Avatar components (Object Toggle, Menu Item) when the project uses them.",
    inputSchema: {
      type: "object",
      properties: {
        controllerPath: { type: "string" },
        ops: { type: "array", items: { type: "object" } },
      },
      required: ["controllerPath", "ops"],
    },
    run: async ({ controllerPath, ops }) => {
      if (!Array.isArray(ops) || !ops.length) throw new Error("ops is empty");
      for (const o of ops) if (!o || typeof o.op !== "string") throw new Error("each op needs an op name");
      let current = null;
      const read = async () => {
        current ??= await api("GET", `/api/animation/controller?assetPath=${encodeURIComponent(controllerPath)}`);
        return current;
      };
      const findMachine = (d, id) => (d.layers ?? []).flatMap((l) => l.machines ?? []).find((m) => m.id === String(id));
      const findState = (d, id) => (d.layers ?? []).flatMap((l) => l.machines ?? []).flatMap((m) => m.states ?? []).find((st) => st.id === String(id));
      const out = [];
      for (const raw of ops) {
        const o = { ...raw };
        if (o.op === "set-layer") {
          const d = await read();
          const l = d.layers?.[o.index];
          if (!l) throw new Error(`no layer at index ${o.index}`);
          out.push({
            op: "set-layer",
            index: o.index,
            value: o.weight ?? o.value ?? l.defaultWeight,
            paramType: o.blendingMode ?? o.paramType ?? l.blendingMode,
            motionPath: o.avatarMask ?? o.motionPath ?? l.avatarMaskPath ?? "",
            flag: o.ikPass ?? o.flag ?? l.ikPass ?? false,
          });
          continue;
        }
        if (o.op === "set-transition") {
          const d = await read();
          const list = o.fromKind === "any" ? findMachine(d, o.fromId)?.anyTransitions : findState(d, o.fromId)?.transitions;
          const t = list?.[o.index];
          if (!t) throw new Error(`no transition ${o.index} from ${o.fromKind} ${o.fromId} (read_animator again)`);
          out.push({
            op: "set-transition",
            fromKind: o.fromKind,
            fromId: String(o.fromId),
            index: o.index,
            hasExitTime: o.hasExitTime ?? t.hasExitTime,
            exitTime: o.exitTime ?? t.exitTime,
            duration: o.duration ?? t.duration,
            conditions: o.conditions ?? t.conditions ?? [],
          });
          continue;
        }
        if (o.op === "set-param-default" && typeof o.flag === "boolean" && o.value === undefined) o.value = o.flag ? 1 : 0;
        for (const k of ["machineId", "stateId", "fromId", "toId", "treeId"]) if (o[k] !== undefined) o[k] = String(o[k]);
        out.push(o);
        // 書き換えたら、次に埋めるときは読み直す（id は変わらないが、遷移の数などが変わる）
        current = null;
      }
      const name = controllerPath.split("/").pop();
      await runJob({
        name: "animator-edit",
        controllerPath,
        ops: out,
        label: `${LABEL_PREFIX}${name} の ${out.length > 1 ? `${out[0].op} ほか ${out.length - 1} 件` : out[0].op}`,
      });
      return { saved: true, ops: out.length, note: "Read it again with read_animator to check." };
    },
  },
  {
    // 画面のメニューバーのビルド対象のチップと同じ（POST /api/unity/build-target）
    name: "switch_build_target",
    description:
      "Switch the open project's build target (PC / Quest(Android) / iOS), like the build-target chip in the menu bar. " +
      "Unity restarts with that target (switching can re-import assets: a few minutes the first time). " +
      "Use it when checks depend on the target (VRChat SDK checks, VRCQuestTools warnings). Uploading does not need it (upload_avatar builds each platform separately). " +
      "Save the scene first if it has unsaved changes.",
    inputSchema: {
      type: "object",
      properties: { platform: { type: "string", enum: ["pc", "quest", "ios"] } },
      required: ["platform"],
    },
    run: async ({ platform }) => {
      const target = { pc: "Win64", quest: "Android", ios: "iOS" }[platform];
      if (!target) throw new Error('platform must be "pc", "quest" or "ios"');
      const want = { Win64: ["StandaloneWindows64", "Win64", "StandaloneWindows"], Android: ["Android"], iOS: ["iOS"] }[target];
      const before = await api("GET", "/api/unity/status").catch(() => null);
      if (before?.activeBuildTarget && want.includes(before.activeBuildTarget)) return { platform, already: true };
      const r = await api("POST", "/api/unity/build-target", { target });
      // 新しい対象で常駐を起こし、切り替わったのを確かめる（取り込み直しで数分かかることがある）
      const deadline = Date.now() + 20 * 60_000;
      let now = null;
      while (Date.now() < deadline) {
        // ★/api/jobs は list-scenes を受け付けず、常駐を起こせないまま状態を見ていた（2026-11-18）
        await api("POST", "/api/scenes/refresh").then(({ id }) => waitJob(id)).catch(() => null);
        now = (await api("GET", "/api/unity/status").catch(() => null))?.activeBuildTarget ?? null;
        if (now && want.includes(now)) break;
        await sleep(5000);
      }
      return {
        platform,
        activeBuildTarget: now,
        switched: !!now && want.includes(now),
        ...(r?.sdkDefinesAdded?.length ? { sdkDefinesAdded: r.sdkDefinesAdded } : {}),
      };
    },
  },
  {
    name: "delete_gameobject",
    description:
      "Delete GameObjects (and their children) and save. Undoable from unibridge's history. " +
      "Pass `paths` to delete several in one call (all are checked first; nothing is deleted if one is missing).",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        paths: { type: "array", items: { type: "string" }, description: "Several GameObject paths to delete." },
        ...scenePathProp,
      },
    },
    run: async ({ path, paths, scenePath }) => {
      const wanted = [...new Set([...(Array.isArray(paths) ? paths : []), ...(path ? [path] : [])])];
      if (!wanted.length) throw new Error("pass path or paths");
      const tree = await loadTree(scenePath);
      const missing = wanted.filter((p) => findInTree(tree, p).length === 0);
      if (missing.length) throw new Error(`no GameObject at: ${missing.join(", ")} (nothing was deleted)`);
      // 親を消すと子も消えるので、消す物の子は飛ばす
      const roots = wanted.filter((p) => !wanted.some((q) => q !== p && p.startsWith(q + "/")));
      const done = [];
      for (const p of roots) {
        const node = findInTree(tree, p)[0];
        try {
          await runJob({
            name: "structural-edit",
            op: "delete-gameobject",
            targetId: node.id,
            scenePath: tree.scenePath,
            label: `${LABEL_PREFIX}${node.name} を消す`,
          });
        } catch (e) {
          throw new Error(`deleted ${done.length} (${done.join(", ") || "none"}), then failed at ${p}: ${e?.message ?? e}`);
        }
        done.push(p);
      }
      return `deleted ${done.length}: ${done.join(", ")} (saved)`;
    },
  },
  {
    name: "remove_component",
    description: "Remove a component (by its index from get_inspector) and save. Undoable from history.",
    inputSchema: {
      type: "object",
      properties: { ...goPathProp, ...scenePathProp, componentIndex: { type: "number" } },
      required: ["path", "componentIndex"],
    },
    run: async ({ path, scenePath, componentIndex }) => {
      const { node, scenePath: sp } = await resolve(path, scenePath);
      const insp = await loadInspector(node, sp);
      const comp = insp.components?.[componentIndex];
      if (!comp) throw new Error(`no component at index ${componentIndex}`);
      await runJob({
        name: "structural-edit",
        op: "remove-component",
        targetId: node.id,
        componentIndex,
        expectedTypeId: comp.typeId,
        scenePath: sp,
        label: `${LABEL_PREFIX}${insp.name} から ${comp.type} を外す`,
      });
      return `removed ${comp.type} from ${path} (saved)`;
    },
  },
  {
    name: "list_menu_items",
    description:
      "Unity menu items that tools add (e.g. setup commands), and whether each can run for the given GameObject.",
    inputSchema: {
      type: "object",
      properties: {
        ...goPathProp,
        ...scenePathProp,
        filter: { type: "string", description: "Substring of the menu path to filter by." },
      },
    },
    run: async ({ path, scenePath, filter }) => {
      const { sp, id: targetId } = await sceneTarget(scenePath, path);
      await runJob({ name: "menu-items", targetId, scenePath: sp });
      const cat = await api("GET", "/api/menus/items");
      const q = (filter || "").toLowerCase();
      return (cat.items ?? [])
        .filter((e) => !q || e.path.toLowerCase().includes(q))
        .map((e) => `${e.path}${e.enabled ? "" : "  (not available for this target)"}`)
        .join("\n");
    },
  },
  {
    name: "run_menu_item",
    description:
      "Run a Unity menu item (from list_menu_items) with a GameObject selected. The result is NOT saved; " +
      "call save_scene afterwards to keep it.",
    inputSchema: {
      type: "object",
      properties: { menuPath: { type: "string" }, ...goPathProp, ...scenePathProp },
      required: ["menuPath"],
    },
    run: async ({ menuPath, path, scenePath }) => {
      const { sp, id: targetId } = await sceneTarget(scenePath, path);
      await runJob({ name: "menu-items", targetId, scenePath: sp });
      const cat = await api("GET", "/api/menus/items");
      const entry = (cat.items ?? []).find((e) => e.path === menuPath);
      if (!entry) throw new Error(`no menu item "${menuPath}"`);
      if (!entry.enabled) throw new Error(`"${menuPath}" is not available for this target`);
      const job = await runJob({ name: "menu-run", menuPath, expectedMethod: entry.method, targetId, scenePath: sp });
      const result = await api("GET", "/api/menus/run-result");
      if (result.jobId && String(result.jobId) !== String(job.id)) return "ran it (result details unavailable)";
      return {
        ran: true,
        sceneChanged: result.sceneDirty,
        addedToScene: result.addedSceneRoots?.map((r) => r.name),
        createdAssets: result.createdAssets,
        errors: result.errors?.map((e) => e.message),
        note: "Not saved yet. Call save_scene to keep it.",
      };
    },
  },
  {
    name: "save_scene",
    description: "Save the scene's unsaved changes (recorded in unibridge's history).",
    inputSchema: { type: "object", properties: { ...scenePathProp } },
    run: async ({ scenePath }) => {
      const sp = await currentScenePath(scenePath);
      await runJob({ name: "scene-save", scenePath: sp, label: `${LABEL_PREFIX}保存` });
      return `saved ${sp}`;
    },
  },
  {
    name: "set_blueprint_id",
    description:
      "Set the avatar's VRChat Blueprint ID (PipelineManager.blueprintId, a hidden field that set_property cannot write) and save the scene. " +
      "Use it when the scene lost the ID of an avatar that is already on VRChat (upload_avatar then says a new avatar needs a name), " +
      "with the ID the user confirmed (avtr_...). Recorded in unibridge History (undoable). Pass \"\" to clear it (the next upload creates a new avatar).",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        avatar: { type: "string", description: "Avatar root GameObject path (as listed by get_hierarchy)." },
        blueprintId: { type: "string", description: "avtr_... or \"\" to clear." },
      },
      required: ["avatar", "blueprintId"],
    },
    run: async ({ scenePath: wantedScene, avatar, blueprintId }) => {
      if (blueprintId !== "" && !/^avtr_[0-9a-f-]{36}$/.test(blueprintId)) throw new Error("blueprintId must look like avtr_xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx (or \"\" to clear)");
      const { sp, id } = await sceneTarget(wantedScene, avatar);
      const found = await api("POST", "/api/upload/blueprint", { targetId: id, scenePath: sp });
      if (!found.found) throw new Error(`no Pipeline Manager on ${avatar}`);
      if (found.blueprintId === blueprintId) return { unchanged: true, blueprintId };
      await runJob({
        name: "apply-edit",
        targetId: id,
        scenePath: sp,
        edits: [{ componentIndex: found.componentIndex, expectedTypeId: found.typeId, path: "blueprintId", type: "String", value: blueprintId }],
        label: `${LABEL_PREFIX}Blueprint ID を ${blueprintId || "（空）"} に`,
      });
      const after = await api("POST", "/api/upload/blueprint", { targetId: id, scenePath: sp });
      if (after.blueprintId !== blueprintId) throw new Error(`the scene still has ${after.blueprintId || "(empty)"} after writing`);
      return { ok: true, before: found.blueprintId || "", blueprintId, scenePath: sp };
    },
  },
  {
    name: "upload_avatar",
    description:
      "Upload (publish) an avatar to VRChat. This does not upload by itself: it shows a confirmation card in the Claude panel " +
      "(VRChat's copyright agreement, and the target avatar when overwriting), and the upload runs only after the user agrees there. " +
      "After that it checks the avatar and uploads without asking again, unless the check finds something different from what the user agreed to. " +
      "Waits until it finishes and returns the result per platform. " +
      "Overwriting an avatar that is public on VRChat is refused (the user uploads it from the Upload panel). " +
      "The avatar's Blueprint ID decides new vs overwrite. Each platform is built in its own Unity run, so the project's " +
      "current build target does not need to be switched first. Save the scene before calling. A new avatar needs a name. " +
      "Takes a few minutes per platform. If the user has not pressed Upload after a few minutes, returns waiting_for_user " +
      "with where the confirmation is shown (the request stays open; continue with upload_status).",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        path: {
          type: "string",
          description: 'Path of the avatar root (the GameObject with the VRC Avatar Descriptor), e.g. "Salt". Omit if the scene has only one avatar.',
        },
        platforms: {
          type: "array",
          items: { type: "string", enum: ["pc", "quest", "ios"] },
          description: 'Where to upload. Default ["pc"]. Quest and iOS need mobile-compatible materials (VRChat/Mobile shaders).',
        },
        name: { type: "string", description: "Avatar name on VRChat. Required for a new avatar; omit to keep the current one when overwriting." },
        description: { type: "string", description: "Avatar description. Omit to keep the current one." },
        tags: { type: "array", items: { type: "string" }, description: "Content tags. Omit to keep the current ones." },
        releaseStatus: {
          type: "string",
          enum: ["private"],
          description: "Omit to keep the current one (new avatars are private). Making an avatar public is left to the user.",
        },
        keepThumbnail: {
          type: "boolean",
          description: "Overwrite only: keep the current thumbnail. Otherwise the thumbnail is taken from the Scene view right before uploading.",
        },
        skipMobileCheck: {
          type: "boolean",
          description: "Quest/iOS only: skip the build check (only when check_mobile passed after your last change).",
        },
      },
    },
    run: async ({ scenePath, path, platforms, name, description, tags, releaseStatus, keepThumbnail, skipMobileCheck }) => {
      const map = { pc: "Win64", quest: "Android", ios: "iOS" };
      const buildTargets = [...new Set((platforms?.length ? platforms : ["pc"]).map((p) => map[p]).filter(Boolean))];
      if (buildTargets.length === 0) throw new Error('platforms must be some of "pc", "quest", "ios"');
      const { sp, id: targetId } = await sceneTarget(scenePath, path);
      const info = {};
      if (name) info.name = name;
      if (description) info.description = description;
      if (tags?.length) info.tags = tags;
      // 公開にするのは本人（Upload パネル）。公開中のアバターの上書きも、画面が依頼を断る
      if (releaseStatus === "public") throw new Error("Making an avatar public is left to the user. Upload it as private, or ask the user to do it from the Upload panel.");
      if (releaseStatus) info.releaseStatus = releaseStatus;
      if (keepThumbnail) info.keepThumbnail = true;
      // Quest・iOS は、本人に同意をもらう前に、上げずにビルドして SDK の検査を通るか確かめる
      if (!skipMobileCheck && (buildTargets.includes("Android") || buildTargets.includes("iOS"))) {
        const check = await checkMobileBuild(sp, targetId, buildTargets.filter((t) => t === "Android" || t === "iOS"));
        if (!check.ok) {
          return {
            status: "mobile_check_failed",
            ...check,
            message:
              "Nothing was uploaded and the user was not asked yet. The Quest/iOS build does not pass VRChat's checks. " +
              "Fix these first (usually: shaders that are not VRChat/Mobile — convert them with VRCQuestTools' Avatar Converter Settings, " +
              "and remove effects that cannot be converted only on mobile with VRCQuestTools' Platform GameObject Remover), " +
              "run check_mobile until it passes, then call upload_avatar again with skipMobileCheck. Tell the user what you changed for mobile.",
          };
        }
      }
      const req = await api("POST", "/api/upload/requests", { scenePath: sp, targetId, ...(path ? { targetName: path } : {}), buildTargets, info });

      return await followUploadRequest(req.id);
    },
  },
  {
    // ★確認を押すまで道具が待ち続けると、その間 Claude は何も言えず、利用者には返答が来ないように見えた
    //   （2026-11-14。確認は本人の見ていない画面に出ていて、30分無言のまま打ち切り）。確認が出たら
    //   しばらくで一度返し、どの画面に出ているかを伝えさせる。続きはこの道具で待つ
    name: "upload_status",
    description:
      "Check (and wait for) an upload started by upload_avatar that returned waiting_for_user. " +
      "Waits up to a few minutes for the user to press Upload and for the upload to finish, then returns the same result as upload_avatar.",
    inputSchema: {
      type: "object",
      properties: { requestId: { type: "string", description: "requestId returned by upload_avatar." } },
      required: ["requestId"],
    },
    run: async ({ requestId }) => followUploadRequest(requestId),
  },
  {
    name: "check_mobile",
    description:
      "Check whether the avatar can be uploaded to Quest/iOS, without uploading: builds it for each platform (Quest = Android, iOS) in the upload copy " +
      "of the project (the same build as the real upload, including VRCQuestTools / NDMF conversion) and returns, per platform, VRChat SDK's errors " +
      "(for example shaders that are not VRChat/Mobile) and whether it fits VRChat's size limits (download 10 MB, uncompressed 40 MB; downloadMB). " +
      "Android and iOS builds differ in size, so check the platforms you will upload. Nothing is written to VRChat and the scene is not changed. " +
      "Takes a few minutes per platform. upload_avatar runs this automatically for quest/ios.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        path: { type: "string", description: "Path of the avatar root. Omit if the scene has only one avatar." },
        platforms: {
          type: "array",
          items: { type: "string", enum: ["quest", "ios"] },
          description: 'Which platforms to build. Default ["quest", "ios"].',
        },
      },
    },
    run: async ({ scenePath, path, platforms }) => {
      const { sp, id: targetId } = await sceneTarget(scenePath, path);
      const targets = [...new Set((platforms?.length ? platforms : ["quest", "ios"]).map((p) => (p === "ios" ? "iOS" : "Android")))];
      return checkMobileBuild(sp, targetId, targets);
    },
  },
  {
    name: "list_history",
    description: "Recent operations recorded by unibridge (newest first). Each can be undone by the user from the History panel.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "How many entries (default 10)." },
        details: { type: "boolean", description: "Include the recorded edits of each entry (large)." },
      },
    },
    // ★1 件ごとに控えのファイル・hash・戻せるかの情報まで返していて、10 件で 23k 字あった（2026-11-20）。
    //   既定は何をしたかの要点だけ
    run: async ({ limit = 10, details = false }) => {
      const h = await api("GET", `/api/history?limit=${limit}`);
      const entries = (h.entries ?? h.items ?? h).slice?.(0, limit);
      if (!entries) return h;
      return entries.map((e) => ({
        id: e.id,
        at: e.at,
        what: e.label ?? e.job,
        asset: e.assetPath,
        ...(e.state && e.state !== "completed" ? { state: e.state } : {}),
        ...(e.error ? { error: e.error } : {}),
        ...(e.detail?.editCount ? { edits: e.detail.editCount } : {}),
        ...(details && e.detail ? { detail: e.detail } : {}),
        ...(h.revert?.[e.id] && !h.revert[e.id].canRevert ? { canRevert: false } : {}),
      }));
    },
  },
  {
    // 画面の Scene と同じ描き方で1枚描く（/api/preview/frame）。変えた結果を目で確かめるため。
    // 角度だけ頼まれたら、先に自動で合わせた視点を取り、角度を差し替えて描き直す
    name: "scene_screenshot",
    description:
      "Take a picture of the scene (same renderer as the unibridge Scene view) to check the result of a change. " +
      "Frames the whole scene, or the GameObject at `focus`. `framing` shoots the avatar from the front as eyes / face / " +
      "upper (body) / body (whole avatar); use it for faces and outfits. yaw/pitch (degrees) turn the camera around it; " +
      "zoom > 1 moves closer. Returns the image and the camera pose used (pass `pose` back to reuse it exactly). " +
      "The picture shown to the user gets buttons to retake it as eyes / face / upper / body.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        focus: { ...goPathProp.path, description: "GameObject path to frame (as listed by get_hierarchy). Omit for the whole scene." },
        framing: {
          type: "string",
          enum: ["eyes", "face", "upper", "body"],
          description: "Shoot the avatar (the one containing `focus`, or the only one in the scene) from the front: eyes, face, upper body, or the whole body.",
        },
        yaw: { type: "number", description: "Horizontal angle in degrees around the target (same as dragging the Scene view sideways)." },
        pitch: { type: "number", description: "Vertical angle in degrees (positive = looking down)." },
        zoom: { type: "number", description: "Distance multiplier: 2 = twice as close, 0.5 = twice as far." },
        pose: {
          type: "object",
          description: "Exact camera pose returned by a previous call (targetX, targetY, targetZ, yaw, pitch, distance). Overrides focus/yaw/pitch/zoom.",
        },
        width: { type: "number", description: "Image width in pixels (default 768, max 1920). Raise it only when you need fine detail; framing/zoom usually shows more for fewer tokens." },
        height: { type: "number", description: "Image height in pixels (default 432, max 1080)." },
      },
    },
    // ★既定は 768×432（約 440 トークン）。960×540（約 690 トークン）で、1 日続けた会話は絵 245 枚が文脈に積もっていた
    //   （2026-11-20、tofu の salt-avatar）。細かく見たいときは寄せる（framing・zoom）か大きさを上げる
    run: async ({ scenePath, focus, framing, yaw, pitch, zoom, pose, width = 768, height = 432 }) => {
      const sp = await currentScenePath(scenePath);
      const size = {
        width: String(Math.round(Math.min(1920, Math.max(64, width)))),
        height: String(Math.round(Math.min(1080, Math.max(64, height)))),
      };
      let focused = null;
      if (focus && !pose) {
        const { node, ambiguous } = await resolve(focus, sp);
        focused = { id: node.id, ambiguous };
      }
      const frame = async (params, sz = size) => {
        await settleAfterWrite();
        const q = new URLSearchParams({ ...sz, quality: "85", scenePath: sp, ...params });
        const res = await fetch(`${BASE}/api/preview/frame?${q}`, { headers: projectHeaders });
        if (!res.ok) throw new Error(`scene_screenshot -> ${res.status}: ${(await res.text()).slice(0, 500)}`);
        return {
          data: Buffer.from(await res.arrayBuffer()).toString("base64"),
          pose: res.headers.get("X-Preview-Pose"),
          lighting: res.headers.get("X-Preview-Lighting"),
          focus: res.headers.get("X-Preview-Focus"),
        };
      };
      const poseParams = (p) => Object.fromEntries(
        ["targetX", "targetY", "targetZ", "yaw", "pitch", "distance"].map((k) => [k, String(p[k])])
      );

      let shot;
      let used;
      let focusResult = null;
      if (pose) {
        used = pose;
        shot = await frame(poseParams(pose));
      } else {
        // ★角度・寄りを頼まれたときは、自動で合わせた視点を知るためだけに1枚目を描く（backend は視点からの
        //   相対の角度を受け取らない）。1枚目は同じ縦横比の小さい絵で済ませる（2026-11-15）
        const turned = yaw !== undefined || pitch !== undefined || zoom !== undefined;
        const w = Number(size.width);
        const h = Number(size.height);
        const k = Math.min(1, Math.max(160 / w, 64 / h));
        const probe = turned ? { width: String(Math.round(w * k)), height: String(Math.round(h * k)) } : size;
        shot = await frame({ ...(focused ? { focusId: focused.id } : {}), ...(framing ? { framing } : {}) }, probe);
        focusResult = shot.focus;
        used = shot.pose ? JSON.parse(shot.pose) : null;
        if (turned && !used) shot = await frame({ ...(focused ? { focusId: focused.id } : {}), ...(framing ? { framing } : {}) });
        if (used && turned) {
          used = {
            ...used,
            yaw: yaw ?? used.yaw,
            pitch: pitch ?? used.pitch,
            distance: zoom ? used.distance / zoom : used.distance,
          };
          shot = await frame(poseParams(used));
        }
      }
      const notes = { scenePath: sp, pose: used, ...(shot.lighting ? { lighting: shot.lighting } : {}) };
      // 撮り方を控える（視点をそのまま渡した・角度を変えた絵も、構図のボタンでは正面から撮り直す）
      const embed = await keepImage(shot.data, "image/jpeg", {
        kind: "scene",
        scenePath: sp,
        ...(focused ? { focusId: focused.id } : {}),
        ...(framing ? { framing } : {}),
        width: Number(size.width),
        height: Number(size.height),
      });
      if (embed) notes.showToUser = `![short caption](${embed})`;
      if (focused?.ambiguous) notes.warning = `several GameObjects at "${focus}"; framed the first one`;
      // 寄せられなかった（描く物が無い骨など）ときは Unity がシーン全体に落とすので、そのことを伝える
      if (focusResult) {
        const f = JSON.parse(focusResult);
        if (f.state !== "ok") notes.warning = `could not frame "${focus}" (${f.state}); showing the whole scene. Pick a GameObject that has a renderer, e.g. its parent mesh.`;
      }
      return {
        __content: [
          { type: "image", data: shot.data, mimeType: "image/jpeg" },
          { type: "text", text: JSON.stringify(notes) },
        ],
      };
    },
  },

  {
    name: "audit_avatar",
    description:
      "Check the avatar as it will be built: bakes a hidden copy with NDMF/Modular Avatar (up to the Transforming phase, skipping slow optimizers) " +
      "and reports problems that only show after the build: menu items whose parameter does not exist or that no animator reads (they do nothing), " +
      "synced parameter bits over 256, menus with more than 8 items, animations that move objects which do not exist, PhysBones fighting over one bone. " +
      "Does not change the scene. Reuses the previous result when nothing changed since (cached: true); fresh forces a new bake. " +
      "Run it after adding or changing outfits, toggles or menus, and before uploading.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        avatar: { type: "string", description: "Avatar GameObject path. Omit when the scene has one avatar." },
        fresh: { type: "boolean" },
      },
    },
    run: async ({ scenePath, avatar, fresh = false }) => {
      const { sp, id: avatarId } = await sceneTarget(scenePath, avatar);
      return api("POST", "/api/preview/audit", { scenePath: sp, avatarId, fresh });
    },
  },

  {
    name: "check_clipping",
    description:
      "Measure, without changing the scene, where the body pokes through the clothing and where hidden body parts show, " +
      "by putting the avatar in several poses (humanoid muscles). Uses the Modular Avatar preview shape when it is on " +
      "(Shape Changer deletions included) and makes Merge Armature outfits follow the body. Per pose and body region (humanoid bone): " +
      "poking = body vertices outside the clothing surface near it (count and deepest mm); " +
      "exposedHidden = body vertices hidden or shrunk (Shape Changer, *OFF*/shrink/hide shape keys) with no clothing over them " +
      "(a thinned or missing part you can see). Use it after dressing an avatar and after each fix, and compare the numbers. " +
      "poses: rest, arms_down, arms_up, walk, crouch, sit, legs_open (default rest, arms_down, walk, crouch). " +
      "images: also return a picture per pose, framed on the worst region. bodyPath / clothPaths override the automatic choice. " +
      "without: measure as if these objects (paths under the avatar, e.g. an outfit part you made toggleable) were taken off: " +
      "they are not counted as clothing and their Shape Changers are not applied, while shrink/hide values set directly on the body stay. " +
      "After making clothing toggleable, measure once normally and once with without = the toggled objects: exposedHidden in the 'off' run " +
      "means the body stays thinned/hidden where nothing covers it any more. with: the opposite, turn on objects that are off in the scene just while measuring (clothing toggled off by default), so both states can be measured without editing the scene. " +
      "hidingSources lists each hiding/shrink shape in effect with its value set directly on the body (scene) and the Shape Changer object that applies it (shapeChanger).",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        avatar: { type: "string", description: "Avatar GameObject path. Omit when the scene has one humanoid avatar." },
        poses: { type: "array", items: { type: "string", enum: ["rest", "arms_down", "arms_up", "walk", "crouch", "sit", "legs_open"] } },
        images: { type: "boolean" },
        bodyPath: { type: "string", description: "Body mesh path under the avatar (e.g. Body_base)." },
        clothPaths: { type: "array", items: { type: "string" }, description: "Outfit paths under the avatar (default: Merge Armature outfits)." },
        without: { type: "array", items: { type: "string" }, description: "Paths under the avatar to treat as taken off (toggled-off clothing)." },
        with: { type: "array", items: { type: "string" }, description: "Paths under the avatar that are currently off in the scene to turn on just while measuring (toggleable clothing whose default is off)." },
      },
    },
    run: async ({ scenePath, avatar, poses, images = false, bodyPath, clothPaths, without, with: withPaths }) => {
      const { sp, id: avatarId } = await sceneTarget(scenePath, avatar);
      await settleAfterWrite();
      const r = await api("POST", "/api/preview/clipping", { scenePath: sp, avatarId, poses, images, bodyPath, clothPaths, without, with: withPaths, width: 448, height: 448 });
      const summary = {
        avatar: r.avatar,
        body: r.body,
        clothing: r.clothing,
        hidingShapes: r.hidingShapes,
        hidingSources: r.hidingSources,
        ...(r.without?.length ? { without: r.without } : {}),
        modularAvatarPreview: r.modularAvatarPreview,
        poses: r.poses.map(({ image, hiddenChecked, coveredNear, coveredRay, colliders, seenFrom, occluders, probe, ...p }) => p),
        ...(r.modularAvatarPreview ? {} : { note: "The Modular Avatar preview is off, so Shape Changer deletions were not applied to the body shape." }),
      };
      if (!images) return summary;
      const content = [];
      if (r.sheet) {
        content.push({ type: "text", text: `one picture per pose, left to right: ${r.poses.map((p) => p.pose).join(" | ")} (each framed on its worst region)` });
        content.push({ type: "image", data: r.sheet, mimeType: "image/jpeg" });
        const embed = await keepImage(r.sheet);
        if (embed) summary.showToUser = `![clipping](${embed})`;
      }
      content.push({ type: "text", text: JSON.stringify(summary) });
      return { __content: content };
    },
  },

  {
    name: "measure_fit",
    description:
      "Measure, without changing the scene, where something worn on the head (hair, hat, ears, accessories) sits on the head, in millimetres. " +
      "Origin is the midpoint between the eyes, axes follow the avatar (x right, y up, z forward). Returns the head size (heightMm = eyes to crown) and, for the target: " +
      "minMm/maxMm/centerMm (its extent and centre from the eyes), " +
      "topGap (above the highest point of the head mesh — low when the scalp belongs to a hair mesh that is turned off), frontGap (in front of the forehead), backGap, leftGap, rightGap, " +
      "bangsBottom (lowest point of the fringe in front of the face, relative to eye height; negative is below the eyes), " +
      "insideCount/insideRatio/insideDeepestMm (target vertices more than 2 mm inside the head surface), " +
      "and headBoneOffsetMm/headBoneAngleDeg (the target's own Head bone against the avatar's Head bone). " +
      "Do not judge a fit from screenshots alone: measure it. When the same item fits another avatar (e.g. the base body it was made for), " +
      "measure it there with saveAs to keep a reference, then measure on this avatar with compareTo — positions from the eyes (top, fringe bottom, front, back, left, right, centre, " +
      "the item's own Head bone) are compared after scaling the reference by the head-width ratio, and each is marked off when it differs by more than max(2 mm, 3% of the head width). " +
      "Fix until offCount is 0 or explain each remaining difference. " +
      "references are kept per project; omit target and pass list: true to list them.",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        target: { type: "string", description: "Path of the worn item (e.g. Chibi_SaltN_Kisekae/Armature/Hips/Spine/Chest/Neck/Head/Chocolat_Milk Tea Twintails)." },
        avatar: { type: "string", description: "Avatar path. Omit when the target is under the avatar." },
        headPaths: { type: "array", items: { type: "string" }, description: "Head/face mesh paths under the avatar (default: meshes named body/face/head)." },
        saveAs: { type: "string", description: "Keep this measurement as a reference under this name (e.g. salt-milktea)." },
        compareTo: { type: "string", description: "Compare with a reference saved earlier." },
        list: { type: "boolean", description: "List the saved references instead of measuring." },
      },
    },
    run: async ({ scenePath, target, avatar, headPaths, saveAs, compareTo, list = false }) => {
      if (list || !target) return api("GET", "/api/preview/fit-references");
      const { sp, id: targetId } = await sceneTarget(scenePath, target);
      const avatarId = avatar ? (await sceneTarget(sp, avatar)).id : undefined;
      await settleAfterWrite();
      return api("POST", "/api/preview/fit", { scenePath: sp, targetId, avatarId, headPaths, saveAs, compareTo });
    },
  },

  {
    name: "preview_clips",
    description:
      "Apply animation clips (facial expressions, gestures, toggles) to the avatar one at a time and take a picture of each — " +
      "in one call, without changing the scene (each clip's values are applied and reverted after the picture). " +
      "Applies blend shapes, GameObject on/off, component enabled and local position/scale; humanoid muscle curves (hand poses) and material swaps are not applied (counted in skippedCurves). " +
      "Use this instead of writing editor scripts or menu items to preview expressions. " +
      "`clips` are .anim asset paths (Assets/...) or clip names; \"(none)\" takes the avatar as it is, for comparison. " +
      "Frames the face (humanoid Head) from the front by default; framing \"body\" for the whole avatar. " +
      "Returns one image per clip. " +
      "overrides: values applied on top of each clip just for the picture ([{path, property, type?, value}], same addressing as set_values) — " +
      "use it to try values before writing them (never write tentative values to the scene to look at them).",
    inputSchema: {
      type: "object",
      properties: {
        ...scenePathProp,
        clips: { type: "array", items: { type: "string" }, description: "Clip asset paths or names (1 to 32)." },
        overrides: { type: "array", items: { type: "object" }, description: "Values to apply on top of each clip for the picture only: [{path, property, type?, value}]." },
        avatar: { type: "string", description: "Avatar GameObject path (as listed by get_hierarchy). Omit when the scene has one humanoid avatar." },
        framing: { type: "string", enum: ["face", "body"], description: "face (default) or body." },
        yaw: { type: "number", description: "Degrees to turn from the front (e.g. 30 for a three-quarter view)." },
        pitch: { type: "number", description: "Degrees looking down (negative looks up)." },
        zoom: { type: "number", description: "2 = twice as close, 0.5 = twice as far." },
        time: { type: "number", description: "Seconds into each clip to sample (default 0)." },
        times: {
          type: "array",
          items: { type: "number" },
          description: "Sample each clip at several moments (seconds, up to 12), e.g. [0, 0.25, 0.5] for an animation.",
        },
        sheet: {
          type: "boolean",
          description: "Return all pictures as one contact sheet (left to right, up to 4 per row) instead of one image each. Cheaper; default true when there are 3 or more pictures.",
        },
        size: { type: "number", description: "Image size in pixels, square (default 384, max 1024)." },
      },
      required: ["clips"],
    },
    run: async ({ scenePath, clips, avatar, framing, yaw, pitch, zoom, time, times, sheet, size = 384, overrides }) => {
      const { sp, id: avatarId } = await sceneTarget(scenePath, avatar);
      const px = Math.round(Math.min(1024, Math.max(128, size)));
      const pictures = clips.length * Math.max(1, times?.length ?? 1);
      const asSheet = sheet ?? pictures >= 3;
      const res = await api("POST", "/api/preview/clips", {
        scenePath: sp, clips, avatarId, framing, yaw, pitch, zoom, time, times, sheet: asSheet, width: px, height: px,
        ...(Array.isArray(overrides) && overrides.length ? { overrides } : {}),
      });
      const content = [];
      const summary = [];
      for (const it of res.items) {
        if (!it.ok) {
          summary.push({ clip: it.clip, ok: false, error: it.error });
          continue;
        }
        if (!it.image) {
          summary.push({ clip: it.clip, asset: it.asset, ok: true, skippedCurves: it.skippedCurves });
          continue;
        }
        const embed = await keepImage(it.image);
        content.push({ type: "text", text: `${it.clip}${it.asset ? ` (${it.asset})` : ""}` });
        content.push({ type: "image", data: it.image, mimeType: "image/jpeg" });
        summary.push({ clip: it.clip, asset: it.asset, ok: true, skippedCurves: it.skippedCurves, ...(embed ? { showToUser: `![${it.clip}](${embed})` } : {}) });
      }
      // コマ撮り: 全部を1枚に並べた絵（左上から右へ、1行に4つまで）
      if (res.sheet) {
        const embed = await keepImage(res.sheet);
        content.push({ type: "text", text: `contact sheet, left to right, top to bottom: ${(res.cells ?? []).join(" | ")}` });
        content.push({ type: "image", data: res.sheet, mimeType: "image/jpeg" });
        if (embed) summary.push({ sheet: true, showToUser: `![contact sheet](${embed})` });
      }
      content.push({ type: "text", text: JSON.stringify({ avatar: res.avatar, pose: res.pose, items: summary }) });
      return { __content: content };
    },
  },

  {
    // ★テクスチャを置き換えるとき、候補を利用者が見て選べなかった（2026-11-14）。Unity に読ませて絵にする
    //   （.psd・.tga・圧縮済みでも、Unity が使っている見た目のまま）
    name: "preview_textures",
    description:
      "Render textures (or a material's main texture) as small pictures, for you and the user to look at. " +
      "Use it when choosing a texture to swap in (show the candidates side by side and let the user pick) or to check a texture. " +
      "Accepts any format Unity imports (.png, .psd, .tga, ...). Transparent parts are drawn over a checkerboard. " +
      "Each item has showToUser to paste into the reply.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Asset paths of textures or materials (Assets/...), up to 24.",
        },
        size: { type: "number", description: "Longest side in pixels (default 384, max 1024)." },
      },
      required: ["paths"],
    },
    run: async ({ paths, size = 384 }) => {
      const res = await api("POST", "/api/preview/textures", { paths, size: Math.round(Math.min(1024, Math.max(64, size))) });
      const content = [];
      const summary = [];
      for (const it of res.items) {
        if (!it.ok) {
          summary.push({ asset: it.asset, ok: false, error: it.error });
          continue;
        }
        const embed = await keepImage(it.image);
        const name = (it.texture ?? it.asset).split("/").pop();
        content.push({ type: "text", text: `${it.asset}${it.texture && it.texture !== it.asset ? ` -> ${it.texture}` : ""} (${it.width}x${it.height})` });
        content.push({ type: "image", data: it.image, mimeType: "image/jpeg" });
        summary.push({
          asset: it.asset, texture: it.texture, width: it.width, height: it.height, ok: true,
          ...(embed ? { showToUser: `![${name}](${embed})` } : {}),
        });
      }
      content.push({ type: "text", text: JSON.stringify({ items: summary }) });
      return { __content: content };
    },
  },
  {
    // ★Unity の起動の失敗・アップロードの失敗を調べるのに、Bash でログの置き場を探し回っていた（2026-11-14）
    name: "unity_log",
    description:
      "Read the Unity logs of the open project (the resident Unity, imports, and each upload step) without knowing where they are. " +
      "Without name, lists the logs (newest first). With name, returns the last lines; grep (a regular expression, case-insensitive) keeps only matching lines. " +
      "Use it when Unity fails to start, a job fails, or an upload fails.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'Log name from the list, e.g. "unity-daemon.log" or "upload/execute-Android.log".' },
        tail: { type: "number", description: "How many lines from the end (default 120, max 1000)." },
        grep: { type: "string", description: "Only lines matching this regular expression." },
      },
    },
    run: async ({ name, tail = 120, grep }) => {
      if (!name) return api("GET", "/api/unity/logs");
      const q = new URLSearchParams({ name, tail: String(tail), ...(grep ? { grep } : {}) });
      return api("GET", `/api/unity/log?${q}`);
    },
  },

  // ---------------------------------------------------------------------------
  // 値（ふだんの顔 = シーンの値、表情 = .anim の値）。指し方はアニメーションの曲線と同じ
  // （アバターからの道筋・型・プロパティ。例: Body / blendShape.eye_smile_1）
  // ---------------------------------------------------------------------------
  {
    name: "get_clip_values",
    description:
      "List the values an animation clip (.anim) sets — e.g. the blend shapes of a facial expression. " +
      "Each item is {path, type, property, value} (value = the first key; expression clips hold one value). " +
      "Use it before editing an expression with set_values.",
    inputSchema: {
      type: "object",
      properties: { clip: { type: "string", description: "Clip asset path (Assets/....anim)." } },
      required: ["clip"],
    },
    run: async ({ clip }) => {
      const d = await api("GET", `/api/animation/clip?assetPath=${encodeURIComponent(clip)}`);
      if (d && d.ok === false) throw new Error(d.error ?? "could not read the clip");
      const curves = (d.curves ?? []).map((c) =>
        c.isObject
          ? { path: c.path, type: c.type, property: c.property, objectReference: true, keys: (c.times ?? []).length }
          : { path: c.path, type: c.type, property: c.property, value: (c.values ?? [])[0], ...((c.values ?? []).some((v) => v !== c.values[0]) ? { animated: true, keys: c.values.length } : {}) },
      );
      return { clip: d.assetPath ?? clip, length: d.length, truncated: d.truncated, curves };
    },
  },
  {
    name: "read_values",
    description:
      "Read the values Unity actually uses (including prefab defaults; do not parse .unity/.prefab YAML for this — it misses values that come from the prefab or FBX): " +
      "target \"scene\" = the avatar's values in a scene (its base face), " +
      "target \"clip\" = the values in an animation clip (an expression; exists=false when the clip does not set it). " +
      "target \"material\" (material = Assets/....mat) = a material's numbers and colors, and texture slots such as \"_MainTex\" (returns the texture asset path) — use it instead of reading .mat files. " +
      "values: [{path, property, type?}] relative to the avatar root, the same addressing as animation curves (e.g. {path:\"Body\", property:\"blendShape.eye_smile_1\"}). " +
      "property \"blendShape.*\" reads every blend shape of that mesh (target scene). " +
      "scenePath reads a scene that is not open; avatar picks one avatar when the scene has several. " +
      "To compare two scenes, read both with blendShape.* and compare (nonZeroOnly keeps the answer short).",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["scene", "clip", "material"] },
        clip: { type: "string", description: "Clip asset path, for target clip." },
        material: { type: "string", description: "Material asset path (Assets/....mat), for target material." },
        values: { type: "array", items: { type: "object" } },
        ...scenePathProp,
        avatar: { type: "string", description: "Avatar GameObject path (as listed by get_hierarchy) when the scene has several avatars." },
        nonZeroOnly: { type: "boolean", description: "Leave out values that are 0 (useful with blendShape.*)." },
      },
      required: ["target", "values"],
    },
    run: async ({ target, clip, material, values, scenePath, avatar, nonZeroOnly }) => {
      if (target === "material") clip = material;
      const bindings = values.map((v) => ({ path: v.path ?? "", type: v.type, property: v.property }));
      const { sp, id: avatarId } = target === "scene" ? await sceneTarget(scenePath, avatar) : {};
      const r = await api("POST", "/api/preview/values", { kind: target, clipPath: clip, bindings, scenePath: sp, avatarId });
      // Unity は道筋と名前も返す（blendShape.* は広がって数が変わる）。古い Unity 側なら並びで合わせる
      let items = r.items.map((it, i) => (it.property ? it : { ...bindings[i], ...it }));
      if (nonZeroOnly) items = items.filter((it) => !it.exists || it.value !== 0);
      // controlledBy: Modular Avatar がこの値を上書きしている（シーンの値を変えても見た目に出ない）
      const compact = items.map(({ path, property, value, exists, error, controlledBy }) =>
        error ? { path, property, error } : exists === false ? { path, property, exists } : { path, property, value, ...(controlledBy ? { controlledBy } : {}) });
      return { scenePath: sp, avatar: r.avatar, count: compact.length, items: compact };
    },
  },
  {
    name: "duplicate_material",
    description:
      "Duplicate a material asset in Unity (same folder, a unique name like \"Hair 1.mat\"), to change one object's color without changing others " +
      "that share the material. Returns the new path; then assign it with set_property (m_Materials.Array.data[i]) and change its values with " +
      "set_values target material. Never create or edit .mat files by hand (Unity will not load them until it restarts).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Material asset path (Assets/....mat)." },
        name: { type: "string", description: "Optional new file name (without .mat)." },
      },
      required: ["path"],
    },
    run: async ({ path, name }) => {
      if (!/^Assets\/.+\.mat$/.test(path)) throw new Error("path must be Assets/....mat");
      const folder = path.slice(0, path.lastIndexOf("/"));
      // ★/api/jobs は asset-op を受け付けない（Project パネルと同じ /api/files/asset-op が入口）。
      //   入口で断られて、一度も複製できていなかった（2026-11-18。Claude は「# の入ったフォルダのせい」と読み違えた）
      treeCache = null;
      lastSceneWriteAt = Date.now();
      const { id } = await api("POST", "/api/files/asset-op", { op: "copy", path, dest: folder });
      const job = await waitJob(id);
      let made = job?.result?.path ?? null;
      // ★作れなかったのに { created: null } を成功として返していた（2026-11-15）
      if (!made) throw new Error(`Unity did not report the duplicated material for ${path}; check the Project folder before trying again`);
      if (name) {
        const { id: rid } = await api("POST", "/api/files/asset-op", { op: "rename", path: made, newName: name.endsWith(".mat") ? name : `${name}.mat` });
        const r = await waitJob(rid);
        made = r?.result?.path ?? made;
      }
      return { created: made, note: "Assign it with set_property (m_Materials.Array.data[i] = its GUID from get_inspector, or the path), then adjust with set_values target material." };
    },
  },

  {
    name: "set_values",
    description:
      "Change values, recorded in unibridge History (undoable). " +
      "target \"scene\": the avatar's values in the scene (its base face, always visible) — saves the scene. " +
      "target \"material\": a material's values (pass material = its asset path; path is not used): colors as \"_Color.r\" / \".g\" / \".b\" / \".a\" (0-1), " +
      "lilToon color adjustment \"_MainTexHSVG.x\" hue shift (-0.5..0.5), \".y\" saturation (0-2, 1 = unchanged), \".z\" value (0-2), \".w\" gamma; " +
      "other numbers by name (e.g. \"_Cutoff\", lilToon toggles like \"_UseMain2ndTex\" = 1); " +
      "texture slots with {property, texture: \"Assets/....png\"} (\"\" clears it; e.g. lilToon \"_Main2ndTex\", \"_Main2ndBlendMask\"), no value needed. " +
      "Saved to the material and undoable from history. To change one object's color without affecting others, " +
      "duplicate the material first with duplicate_material. Never write .mat files by hand. " +
      "target \"clip\": the values inside an animation clip (an expression): changes existing curves, adds missing ones, " +
      "`remove: true` deletes a curve; a clip path that does not exist is created (its folder must exist). " +
      "values: [{path, property, value, type?, remove?}] (blend shapes are 0-100; m_IsActive / m_Enabled are 0 or 1). " +
      "Returns a `card` you can paste into your reply so the user can fine-tune the same values with sliders.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["scene", "clip", "material"] },
        clip: { type: "string", description: "Clip asset path (Assets/....anim), for target clip." },
        material: { type: "string", description: "Material asset path (Assets/....mat), for target material." },
        values: { type: "array", items: { type: "object" } },
        label: { type: "string", description: "Short description for History (e.g. \"smile: wider mouth\")." },
        ...scenePathProp,
        avatar: { type: "string", description: "Avatar GameObject path when the scene has several avatars (target scene)." },
      },
      required: ["target", "values"],
    },
    run: async ({ target, clip, material, values, label, scenePath: wantedScene, avatar }) => {
      if (target === "clip" && !clip) throw new Error("clip is required for target clip");
      if (target === "material") {
        if (!material || !/^Assets\/.+\.mat$/.test(material)) throw new Error("material (Assets/....mat) is required for target material");
        clip = material;
      }
      // ★value を書き忘れた行を 0 として書いていた（2026-11-15）。消す行のほかは数を必ず受け取る
      const vals = values.map((v, i) => {
        if (typeof v.texture === "string") {
          if (target !== "material") throw new Error(`values[${i}]: texture can only be set with target material; nothing was changed`);
          if (v.texture !== "" && !/^Assets\//.test(v.texture)) throw new Error(`values[${i}]: texture must be an asset path (Assets/...) or ""; nothing was changed`);
          return { path: "", property: v.property, value: 0, texture: v.texture };
        }
        const n = typeof v.value === "string" && v.value.trim() === "" ? NaN : Number(v.value);
        if (!v.remove && (v.value === undefined || v.value === null || !Number.isFinite(n))) {
          throw new Error(`values[${i}] (${v.path ?? ""} ${v.property}) needs a number value (or remove: true); nothing was changed`);
        }
        return {
          path: v.path ?? "", ...(v.type ? { type: v.type } : {}), property: v.property,
          value: v.remove ? 0 : n, ...(v.remove ? { remove: true } : {}),
        };
      });
      // シーンの値は操作履歴がシーンを控えるので、シーンを渡す
      const scenePath = target === "scene" ? await currentScenePath(wantedScene).catch(() => undefined) : undefined;
      const avatarId = avatar && target === "scene" ? (await sceneTarget(scenePath, avatar)).id : undefined;
      const job = await runJob({
        name: "values-edit", kind: target, clipPath: clip, scenePath, avatarId, values: vals,
        label: LABEL_PREFIX + (label ?? (target === "scene" ? "シーンの値" : `${clip.split("/").pop()} の値`)),
      });
      // テクスチャはスライダーにできないので、カードには数の値だけ載せる
      const numeric = vals.filter((v) => v.texture === undefined);
      const card = { target, ...(target === "material" ? { material: clip } : clip ? { clip } : {}), values: numeric.map(({ path, type, property, value, remove }) => ({ path, ...(type ? { type } : {}), property, ...(remove ? {} : { value }) })) };
      // ★書いたあとに Unity が読み直した値を返す。「完了と言ったのに変わっていない」を Claude が自分で気づけるように。
      //   Modular Avatar が上書きしている値は controlledBy で知らせる（シーンの値を変えても見た目に出ない）
      const after = readValuesResult(job);
      const items = after?.items?.map((it, i) => {
        const v = vals[i];
        if (v.texture !== undefined) {
          const t = { property: v.property, texture: it.texture ?? "" };
          if (it.error) t.error = it.error;
          else if ((it.texture ?? "") !== v.texture) t.warning = `asked ${v.texture || "(none)"} but the slot has ${it.texture || "(none)"}`;
          return t;
        }
        const o = { path: v.path, property: v.property, now: it.value };
        if (it.error) o.error = it.error;
        else if (!v.remove && Math.abs((it.value ?? 0) - v.value) > 1e-3) o.warning = `asked ${v.value} but it is ${it.value} after writing`;
        if (it.controlledBy) o.controlledBy = it.controlledBy;
        return o;
      });
      const controlled = items?.filter((x) => x.controlledBy).length ?? 0;
      // ★素体の隠し・縮め（*_OFF・shrink）をシーンに直接入れると、服を替える・脱げるようにしたときに残り、細い腕・穴が
      //   見えた（2026-11-20、おちびソルトのパーカー）。書きはするが、その場で言う（指示より道具の答えの方が効く）
      const directShrink = target === "scene"
        ? numeric.filter((v) => !v.remove && v.value > 0 && /^blendShape\..*(_OFF\b|OFF_|shrink|hide)/i.test(v.property) && !/HighHeel/i.test(v.property))
        : [];
      return {
        ok: true,
        changed: vals.length,
        ...(items ? { values: items } : {}),
        ...(directShrink.length
          ? {
              shrinkWarning:
                `${directShrink.map((v) => v.property.replace(/^blendShape\./, "")).join(", ")} was set directly on the body in the scene. ` +
                "Hiding/shrinking keys belong in a Modular Avatar Shape Changer on the clothing part that covers that area, so they switch with the clothing " +
                "(set directly, they stay when the clothing is changed or toggled off and a thinned/missing part shows). " +
                "Move them unless the user asked for this; check with check_clipping (hidingSources, and exposedHidden with/without the clothing).",
            }
          : {}),
        ...(controlled
          ? { note: "Some values are overridden by Modular Avatar (controlledBy); changing them in the scene does not change how the avatar looks. Change the Modular Avatar component instead, or ask the user." }
          : {}),
        ...(numeric.length ? { card: "```unibridge-values\n" + JSON.stringify(card) + "\n```" } : {}),
      };
    },
  },

  // ---------------------------------------------------------------------------
  // パッケージ（VPM。画面の「パッケージ」と同じく vrc-get を通す。リポジトリは VCC・ALCOM と共有）
  // ★入れる・外す・更新は操作履歴に載らず戻せない。Unity も起動し直す。
//   入れるのは新しいプロジェクトでまず要る作業なので、作業に要れば Claude の判断で入れてよい。外す・更新は頼まれたときだけ
  // ---------------------------------------------------------------------------
  {
    name: "list_packages",
    description: "VPM packages installed in the open project, with the latest version and whether an update is available (same as VCC's Manage Project).",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const s = await api("GET", "/api/vpm/status");
      if (s.vrcgetMissing) throw new Error(`vrc-get is not installed on the unibridge server: ${s.hint ?? ""}`);
      return {
        installed: s.installed,
        updatable: s.updatable,
        unresolved: s.unresolved,
        packages: s.packages.map((p) => ({
          id: p.id,
          name: p.displayName,
          installed: p.installedVersion,
          latest: p.latestVersion,
          ...(p.updateAvailable ? { updateAvailable: true } : {}),
          ...(p.health && p.health !== "ok" ? { problem: p.health } : {}),
        })),
      };
    },
  },
  {
    name: "search_packages",
    description: "Search packages in the registered VPM repositories (the ones added in VCC/ALCOM/unibridge). Matches id, name and description.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Words to look for. Omit to list everything (long)." } },
    },
    run: async ({ query }) => {
      const cat = await api("GET", "/api/vpm/catalog");
      if (cat.vrcgetMissing) throw new Error(`vrc-get is not installed on the unibridge server: ${cat.hint ?? ""}`);
      const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const hits = cat.packages.filter((p) => {
        const text = `${p.id} ${p.displayName} ${p.description ?? ""}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      return {
        count: hits.length,
        packages: hits.slice(0, 50).map((p) => ({
          id: p.id,
          name: p.displayName,
          description: p.description,
          version: p.version,
          repository: p.registryName,
          ...(p.installed ? { installedVersion: p.installedVersion } : {}),
          ...(p.installable === false ? { installable: false } : {}),
        })),
        ...(hits.length > 50 ? { truncated: "narrow the query to see the rest" } : {}),
      };
    },
  },
  {
    name: "install_packages",
    description:
      "Install VPM packages (with their dependencies) into the open project via vrc-get. Unity restarts, and it is not undoable from History. " +
      "Use it when the task needs a package that is not installed (e.g. setting up a new project), and tell the user what was installed. " +
      "Give `version` only when installing a single package at a specific version.",
    inputSchema: {
      type: "object",
      properties: {
        packageIds: { type: "array", items: { type: "string" }, description: "Package ids, e.g. com.anatawa12.avatar-optimizer" },
        version: { type: "string" },
      },
      required: ["packageIds"],
    },
    run: async ({ packageIds, version }) => {
      if (version && packageIds.length !== 1) throw new Error("version can be given only with a single package");
      return version
        ? runOperation("POST", "/api/vpm/install", { packageId: packageIds[0], version })
        : runOperation("POST", "/api/vpm/install-many", { packageIds });
    },
  },
  {
    name: "remove_package",
    description: "Remove a VPM package from the open project via vrc-get. NOT undoable from History, and Unity restarts. Only when the user asked for it.",
    inputSchema: { type: "object", properties: { packageId: { type: "string" } }, required: ["packageId"] },
    run: async ({ packageId }) => runOperation("DELETE", `/api/vpm/packages/${encodeURIComponent(packageId)}`),
  },
  {
    name: "update_all_packages",
    description: "Update every package that has an update (VCC's 'Update All'). NOT undoable from History, and Unity restarts. Only when the user asked for it.",
    inputSchema: { type: "object", properties: {} },
    run: async () => runOperation("POST", "/api/vpm/update-all"),
  },

  // ---------------------------------------------------------------------------
  // ブラウザ（画面の「ブラウザ」パネルと同じもの。利用者がログインしたサイトをそのまま使える）
  // ページは本文と番号付きの部品で読み、番号で押す・打つ。番号はページが変わると振り直す
  // ---------------------------------------------------------------------------
  {
    name: "browser_open",
    description: "Open a URL (or search words) in the unibridge browser and wait for it to load. The user sees the same browser and may already be logged in to sites such as BOOTH.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    run: async ({ url }) => {
      await api("POST", "/api/browser/navigate", { url, wait: true });
      return readPageSummary();
    },
  },
  {
    name: "browser_read",
    description: "Read the current page: its text and a numbered list of links, buttons and inputs. Use the numbers with browser_click / browser_type.",
    inputSchema: { type: "object", properties: {} },
    run: async () => readPageSummary(),
  },
  {
    name: "browser_click",
    description: "Click the numbered element from the last browser_read (links, buttons, download buttons).",
    inputSchema: { type: "object", properties: { ref: { type: "number" } }, required: ["ref"] },
    run: async ({ ref }) => {
      const r = await api("POST", "/api/browser/act", { action: "click", ref });
      return { clicked: ref, url: r.url, title: r.title, note: "Read the page again to see the result (numbers change)." };
    },
  },
  {
    name: "browser_type",
    description: "Type text into the numbered input (replaces its content). submit: press Enter afterwards. Never type passwords; ask the user to log in themselves in the Browser panel.",
    inputSchema: {
      type: "object",
      properties: { ref: { type: "number" }, text: { type: "string" }, submit: { type: "boolean" } },
      required: ["ref", "text"],
    },
    run: async ({ ref, text, submit = false }) => {
      const r = await api("POST", "/api/browser/act", { action: "type", ref, text, submit });
      return { typed: ref, url: r.url, title: r.title };
    },
  },
  {
    name: "browser_key",
    description: "Press a key in the browser (Enter, Escape, Tab, ArrowDown, PageDown, ...).",
    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    run: async ({ key }) => api("POST", "/api/browser/act", { action: "key", key }),
  },
  {
    name: "browser_scroll",
    description: "Scroll the page (positive = down). Pages like BOOTH's library load more items as you scroll.",
    inputSchema: { type: "object", properties: { deltaY: { type: "number" } } },
    run: async ({ deltaY = 800 }) => api("POST", "/api/browser/act", { action: "scroll", deltaY }),
  },
  {
    name: "browser_back",
    description: "Go back to the previous page.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      await api("POST", "/api/browser/navigate", { action: "back" });
      return readPageSummary();
    },
  },
  {
    name: "browser_screenshot",
    description: "Take a picture of the current browser screen (use when the text is not enough, e.g. image-based buttons).",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const res = await fetch(BASE + "/api/browser/screenshot");
      if (!res.ok) throw new Error(`screenshot -> ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer()).toString("base64");
      return { __content: [{ type: "image", data, mimeType: "image/jpeg" }] };
    },
  },

  // ---------------------------------------------------------------------------
  // BOOTH（ページを丸ごと読ませずに、品ごとに要るところだけを一覧で返す。読むだけ）
  // ---------------------------------------------------------------------------
  {
    name: "booth_search",
    description:
      "Search BOOTH (booth.pm) and get a compact list of items (id, name, price in yen, shop, category, wishes = number of likes). " +
      "Much cheaper than reading search pages in the browser. query: search words (Japanese works best, e.g. 'ホットパンツ'). " +
      "tags: BOOTH tags that must all match; avatar names are tags (e.g. ['シフォン'] for items made for Chiffon). " +
      "category: one of 3Dキャラクター, 3D衣装, 3D装飾品, 3D小道具, 3Dテクスチャ, 3Dツール・システム, 3Dモーション・アニメーション, 3D環境・ワールド, 3Dモデル（その他）. " +
      "sort: popular (default, relevance) | new | wish_lists (most liked) | price_asc | price_desc. 60 items per page. " +
      "Show items to the user by pasting the returned card block in your reply.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        category: { type: "string" },
        minPrice: { type: "number" },
        maxPrice: { type: "number" },
        sort: { type: "string", enum: ["popular", "new", "wish_lists", "price_asc", "price_desc"] },
        page: { type: "number" },
        limit: { type: "number", description: "How many items to return (default 20, max 60)." },
      },
    },
    run: async ({ query, tags, category, minPrice, maxPrice, sort, page, limit = 20 }) => {
      const qs = new URLSearchParams();
      if (query) qs.set("q", query);
      if (tags?.length) qs.set("tags", tags.join(","));
      if (category) qs.set("category", category);
      if (minPrice != null) qs.set("minPrice", String(Math.round(minPrice)));
      if (maxPrice != null) qs.set("maxPrice", String(Math.round(maxPrice)));
      if (sort) qs.set("sort", sort);
      if (page) qs.set("page", String(page));
      const r = await api("GET", `/api/booth/search?${qs}`);
      const items = r.items.slice(0, Math.min(60, Math.max(1, limit)));
      return {
        total: r.total,
        page: r.page,
        searchUrl: r.url,
        items: items.map((i) => ({ id: i.id, name: i.name, price: i.price, shop: i.shop, category: i.category, wishes: i.wishes })),
        card: boothCard(items.slice(0, 12).map((i) => i.id)),
      };
    },
  },
  {
    name: "booth_item",
    description:
      "Details of one BOOTH item: description (supported avatars, contents, terms are usually written here), tags, variations and prices, likes. " +
      "Use it to check compatibility before recommending an item.",
    inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
    run: async ({ id }) => {
      const it = await api("GET", `/api/booth/items/${id}`);
      const { images, ...rest } = it;
      return { ...rest, card: boothCard([id]) };
    },
  },
  {
    name: "booth_library",
    description:
      "Items the user has bought on BOOTH (all pages at once, uses the login of the unibridge browser; cached for 10 minutes). " +
      "query: words to find in the item, shop or file names. Space = all words must match; '|' = any of them " +
      "(e.g. 'パンツ|ショート|shorts|denim'). Matching items come with their download files. " +
      "Without query you get only the names of all items. gifts: received gifts instead. refresh: read BOOTH again. " +
      "If the user is not logged in, ask them to log in to BOOTH in the Browser panel.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, gifts: { type: "boolean" }, refresh: { type: "boolean" } },
    },
    run: async ({ query, gifts = false, refresh = false }) => {
      const r = await api("GET", `/api/booth/library?all=1${gifts ? "&gifts=1" : ""}${refresh ? "&refresh=1" : ""}`);
      const all = r.items;
      const q = (query ?? "").trim().toLowerCase();
      if (!q) {
        return { total: all.length, items: all.map((i) => ({ id: i.id, name: i.name, shop: i.shop, files: i.files.length })) };
      }
      // 「|」で区切ったどれか、の中を空白で区切った全部
      const groups = q.split("|").map((g) => g.split(/\s+/).filter(Boolean)).filter((g) => g.length);
      const found = all.filter((it) => {
        const hay = [it.name, it.shop, ...it.files.map((f) => f.name)].join(" ").toLowerCase();
        return groups.some((g) => g.every((w) => hay.includes(w)));
      });
      return {
        total: all.length,
        matched: found.length,
        items: found.slice(0, 30).map(({ thumbnail, url, ...rest }) => rest),
        card: boothCard(found.filter((i) => i.id).slice(0, 12).map((i) => i.id)),
        note: "Download a file with booth_download (its url), then import it with import_download.",
      };
    },
  },
  {
    name: "booth_download",
    description:
      "Download a file of an item the user bought (a https://booth.pm/downloadables/… url from booth_library) into downloads, and wait until it finishes. " +
      "Then use import_download to import it into the project.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    run: async ({ url }) => {
      if (!/^https:\/\/booth\.pm\/downloadables\/\d+/.test(url)) throw new Error("Give a https://booth.pm/downloadables/… url from booth_library.");
      // 落とし終えたものは id を持たないので、名前と始めた時刻で見分ける
      const key = (d) => `${d.name}|${d.startedAt ?? ""}`;
      const before = new Set(((await api("GET", "/api/browser/state")).downloads ?? []).map(key));
      await api("POST", "/api/browser/navigate", { url });
      const startedBy = Date.now() + 60_000;
      const deadline = Date.now() + 30 * 60_000;
      for (;;) {
        await sleep(2000);
        const st = await api("GET", "/api/browser/state");
        const mine = (st.downloads ?? []).filter((d) => !before.has(key(d)));
        if (mine.length && mine.every((d) => d.state !== "inProgress")) {
          return { downloads: mine.map((d) => ({ name: d.name, state: d.state })), note: "Find it with list_downloads and import it with import_download." };
        }
        if (!mine.length && Date.now() > startedBy) {
          return {
            started: false,
            pageUrl: st.url,
            note: "No download started. The user may need to log in to BOOTH in the Browser panel, or the link expired; get a fresh one with booth_library.",
          };
        }
        if (Date.now() > deadline) throw new Error("download timed out");
      }
    },
  },

  // ---------------------------------------------------------------------------
  // X（FxTwitter 越しに、ログイン無しで読む。改変例・使われている品を探す。読むだけ）
  // ---------------------------------------------------------------------------
  {
    name: "x_search",
    description:
      "Search posts on X (Twitter) without logging in, e.g. to find avatar edit examples (改変例) and the items people use. " +
      "query: X search syntax works (e.g. 'シフォン 改変 min_faves:100', '#シフォン改変', 'from:<user>', '-filter:replies', 'since:2026-01-01'). " +
      "Japanese words work best for VRChat avatars (e.g. '<avatar name> 改変', '<avatar name> 衣装'). " +
      "feed: top (default, popular and relevant) | latest | media (only posts with pictures/videos; best for edit examples). " +
      "Returns a compact list (id, author, text, date, likes, number of photos, BOOTH item ids written in the text). " +
      "preview: also return the first picture of the first N posts (0-8) so you can see them. " +
      "cursor: pass the returned cursor to get the next page. " +
      "Show posts to the user by pasting the returned card block in your reply. Open one with x_post to read the author's own replies (often the list of used items).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        feed: { type: "string", enum: ["top", "latest", "media"] },
        count: { type: "number", description: "How many posts (default 20, max 40)." },
        preview: { type: "number", description: "Attach the first picture of the first N posts (default 0, max 8)." },
        cursor: { type: "string" },
      },
      required: ["query"],
    },
    run: async ({ query, feed = "top", count = 20, preview = 0, cursor }) => {
      const qs = new URLSearchParams({ q: query, feed, count: String(Math.min(40, Math.max(1, Math.round(count)))) });
      if (cursor) qs.set("cursor", cursor);
      const r = await api("GET", `/api/x/search?${qs}`);
      const out = {
        query: r.query,
        feed: r.feed,
        posts: r.posts.map(xBrief),
        nextCursor: r.cursor,
        card: xCard(r.posts.filter((p) => p.photos.length || p.videoThumbs.length).slice(0, 12).map((p) => p.id)),
        ...(r.posts.length ? {} : { note: "No posts. Try fewer or different words, or feed: latest." }),
      };
      const n = Math.min(8, Math.max(0, Math.round(preview)));
      if (!n) return out;
      const content = [];
      for (const p of r.posts.filter((p) => p.photos.length || p.videoThumbs.length).slice(0, n)) {
        const img = await xImageContent(p.photos[0] ?? p.videoThumbs[0]);
        if (!img) continue;
        content.push({ type: "text", text: `post ${p.id} by @${p.author}` });
        content.push(img);
      }
      content.push({ type: "text", text: JSON.stringify(out) });
      return { __content: content };
    },
  },
  {
    name: "x_post",
    description:
      "Read one X post by id (from x_search) or URL: its text, the author's own follow-up posts and replies " +
      "(edit examples often list the used items there), other people's replies, and the BOOTH item ids found in them " +
      "(look them up with booth_item). images: also return its pictures (up to 4) so you can see the edit.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Post id, or a x.com / twitter.com / fxtwitter.com status URL." },
        images: { type: "boolean" },
      },
      required: ["id"],
    },
    run: async ({ id, images = false }) => {
      const m = /status(?:es)?\/(\d{5,25})/.exec(String(id)) ?? /^\s*(\d{5,25})\s*$/.exec(String(id));
      if (!m) throw new Error("Give a post id or a status URL.");
      const r = await api("GET", `/api/x/posts/${m[1]}`);
      const out = {
        post: { ...xBrief(r.post), text: r.post.text, url: r.post.url, reposts: r.post.reposts, replies: r.post.replies },
        thread: r.thread.length > 1 ? r.thread.slice(1).map(xBrief) : undefined,
        authorReplies: r.authorReplies.map(xBrief),
        replies: r.replies.slice(0, 10).map(xBrief),
        boothItems: r.boothItems,
        card: xCard([r.post.id]),
      };
      if (!images) return out;
      const content = [];
      for (const u of [...r.post.photos, ...r.post.videoThumbs].slice(0, 4)) {
        const img = await xImageContent(u, "medium");
        if (img) content.push(img);
      }
      content.push({ type: "text", text: JSON.stringify(out) });
      return { __content: content };
    },
  },

  // ---------------------------------------------------------------------------
  // 落としたもの（ブラウザで落としたファイル。サーバーの downloads に置かれる）
  // ---------------------------------------------------------------------------
  {
    name: "list_downloads",
    description: "List downloaded files (and downloads still in progress). path: a folder inside downloads, or 'name.zip!/' to look inside a zip without extracting.",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
    run: async ({ path = "" }) => {
      const [files, state] = await Promise.all([
        api("GET", `/api/browser/files?path=${encodeURIComponent(path)}`),
        path ? null : api("GET", "/api/browser/state"),
      ]);
      const inProgress = (state?.downloads ?? []).filter((d) => d.state !== "completed");
      return { path, inProgress, entries: files.entries.map((e) => ({ name: e.name, type: e.type, path: e.path, size: e.size })) };
    },
  },
  {
    name: "extract_download",
    description: "Extract a downloaded zip into a folder next to it (to pick individual files such as textures).",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: async ({ path }) => api("POST", "/api/browser/files/extract", { path }),
  },
  {
    name: "place_download",
    description: "Copy a downloaded file or folder into the root of the open Unity project (does not import it).",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: async ({ path }) => api("POST", "/api/browser/files/place", { path }),
  },
  {
    name: "import_download",
    description: "Import a downloaded .unitypackage, or every .unitypackage inside a downloaded zip, into the open Unity project. Waits until Unity finishes (can take minutes for avatars).",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    run: async ({ path }) => {
      const res = await api("POST", "/api/browser/files/import", { path });
      const jobs = res.jobs ?? [{ id: res.id, name: path }];
      const done = [];
      for (const j of jobs) {
        try {
          await waitJob(j.id, { deadlineMs: 30 * 60_000, maxWaitMs: 2000, what: "the import" });
        } catch (e) {
          throw new Error(`${j.name}: ${e?.message ?? e}`);
        }
        done.push(j.name);
      }
      return { imported: done };
    },
  },
  // ---------------------------------------------------------------------------
  // 別のプロジェクト（読む・持ってくる）。★Claude から別のプロジェクトを参照して何かを持ってくることが
  // できなかった（2026-11-15）。読むのはファイルだけで、そのプロジェクトの Unity は起こさない
  // ---------------------------------------------------------------------------
  {
    name: "list_projects",
    description: "List the other Unity projects on this machine (ids for browse_project / read_project_file / copy_from_project). The current project is marked.",
    inputSchema: { type: "object", properties: {} },
    run: async () => {
      const res = await api("GET", "/api/projects");
      return { current: PROJECT || res.currentId || null, projects: (res.projects ?? []).map((p) => ({ id: p.id, lastModified: p.lastModified, hasGit: p.hasGit })) };
    },
  },
  {
    name: "browse_project",
    description:
      "List a folder of another project (path like 'Assets/Foo'; default Assets), or search it by file name with q. Reads files only; does not start that project's Unity.",
    inputSchema: { type: "object", properties: { project: { type: "string" }, path: { type: "string" }, q: { type: "string" } }, required: ["project"] },
    run: async ({ project, path = "Assets", q }) => {
      if (q) return apiAs(project, "GET", `/api/files/search?path=${encodeURIComponent(path)}&q=${encodeURIComponent(q)}`);
      const res = await apiAs(project, "GET", `/api/files?path=${encodeURIComponent(path)}`);
      return { path: res.path, entries: res.entries.filter((e) => e.ext !== ".meta").map((e) => ({ name: e.name, type: e.type, path: e.path, size: e.size })) };
    },
  },
  {
    name: "read_project_file",
    description: "Read a text file (prefab/material/anim YAML, .cs, json, Packages/vpm-manifest.json) of another project, or the current one if project is omitted. Long files are cut at maxChars (default 20000).",
    inputSchema: { type: "object", properties: { project: { type: "string" }, path: { type: "string" }, maxChars: { type: "number" } }, required: ["path"] },
    run: async ({ project, path, maxChars = 20000 }) => {
      if (!project && NO_PROJECT) throw new Error("No project is open in unibridge; pass project (from list_projects).");
      const res = project ? await apiAs(project, "GET", `/api/files/content?path=${encodeURIComponent(path)}`) : await api("GET", `/api/files/content?path=${encodeURIComponent(path)}`);
      const content = String(res.content ?? "");
      return { path: res.path, length: content.length, truncated: content.length > maxChars, content: content.slice(0, maxChars) };
    },
  },
  {
    name: "copy_from_project",
    description:
      "Bring assets (files or folders under Assets) from another project into the current one, keeping their GUIDs so references stay intact (like Export/Import Package). " +
      "withDependencies (default true) also brings assets they reference inside that project's Assets. Assets whose GUID already exists here, and paths already taken here, are skipped and listed. " +
      "Run with dryRun: true first and tell the user what will be added (count, size, skipped). Then run without dryRun; it waits for Unity to import (Unity restarts).",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "source project id (list_projects)" },
        paths: { type: "array", items: { type: "string" } },
        withDependencies: { type: "boolean" },
        dryRun: { type: "boolean" },
      },
      required: ["project", "paths"],
    },
    run: async ({ project, paths, withDependencies = true, dryRun = false }) => {
      const res = await api("POST", "/api/files/copy-from-project", { from: project, paths, withDependencies, dryRun });
      const shown = {
        add: res.items.filter((i) => !i.folder).length,
        addFolders: res.items.filter((i) => i.folder).length,
        totalMB: Math.round((res.totalBytes / 1048576) * 10) / 10,
        files: res.items.filter((i) => !i.folder).slice(0, 60).map((i) => i.path),
        alreadyPresent: res.alreadyPresent.slice(0, 30),
        conflicts: res.conflicts.slice(0, 30),
        outsideRefs: res.outsideRefs,
        missing: res.missing,
        note: res.outsideRefs
          ? "outsideRefs: referenced assets outside that project's Assets (packages etc.). The current project needs the same packages for them to resolve."
          : undefined,
      };
      if (!res.queued) return { ...shown, imported: false };
      await waitJob(res.jobId, { deadlineMs: 30 * 60_000, maxWaitMs: 2000, what: "the import" });
      return { ...shown, imported: true };
    },
  },
];

/** ページを読んで、長すぎない形で返す */
async function readPageSummary() {
  const p = await api("GET", "/api/browser/page");
  return {
    url: p.url,
    title: p.title,
    text: p.text.length > 12000 ? p.text.slice(0, 12000) + "\n…(truncated; scroll and read again for more)" : p.text,
    elements: p.elements.map((e) => `${e.ref}: ${e.tag}${e.type ? `[${e.type}]` : ""} ${e.text}${e.href ? ` -> ${e.href}` : ""}`),
  };
}

// -----------------------------------------------------------------------------
// MCP（JSON-RPC 2.0 over stdio、1行1メッセージ）
// -----------------------------------------------------------------------------

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const listed = tools.filter((t) => (IN_PANEL ? !t.outsideOnly : !t.chatOnly));

/** プロジェクトを開いていなくても使える道具（ブラウザ・BOOTH・X・落としたもの・別のプロジェクトを読む） */
const PROJECTLESS_TOOLS = new Set([
  "approve", "get_guide",
  "browser_open", "browser_read", "browser_click", "browser_type", "browser_key", "browser_scroll", "browser_back", "browser_screenshot",
  "booth_search", "booth_item", "booth_library", "booth_download",
  "x_search", "x_post",
  "list_downloads", "extract_download",
  "list_projects", "browse_project", "read_project_file",
]);

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "unibridge", version: "1.0.0" },
        ...(IN_PANEL ? {} : { instructions: OUTSIDE_INSTRUCTIONS }),
      },
    });
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: listed.map(({ name, description, inputSchema }) => ({
          name, description, inputSchema,
          ...(ALWAYS_LOAD_ON && ALWAYS_LOAD.has(name) ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
        })),
      },
    });
  }
  if (method === "tools/call") {
    const tool = listed.find((t) => t.name === params?.name);
    if (!tool) {
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${params?.name}` } });
    }
    if (NO_PROJECT && !PROJECTLESS_TOOLS.has(tool.name)) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: "No Unity project is open in unibridge for this conversation, so this tool is unavailable. Ask the user to open a project in unibridge first." }],
          isError: true,
        },
      });
    }
    try {
      const out = await tool.run(params?.arguments ?? {});
      // 絵などを返す道具は、中身をそのまま渡す
      if (out && typeof out === "object" && Array.isArray(out.__content)) {
        return send({ jsonrpc: "2.0", id, result: { content: out.__content } });
      }
      const text = typeof out === "string" ? out : JSON.stringify(out, null, 2);
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
    } catch (e) {
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true },
      });
    }
  }
  // 通知（id なし）には返さない。知らない要求には「無い」と返す
  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } });
}

// ★道具は1つずつ動かす。Claude は何件も同時に呼んでくるが、Hierarchy・Inspector の控えは
//   1つのファイルなので、並べると別の物の中身を取り違える（実際に1件失敗した）
let chain = Promise.resolve();

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  // 許可を待つ approve は列に入れない（待っている間、ほかの道具を止めない）
  if (msg.method === "tools/call" && msg.params?.name !== "approve") {
    chain = chain.then(() => handle(msg)).catch(() => {});
  } else {
    void handle(msg);
  }
});
