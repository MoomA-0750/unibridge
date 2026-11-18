import { Hono } from "hono";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import {
  escapeDaemonModal,
  getDaemonDirtyScenesDetail,
  getDaemonPlayState,
  getDaemonActiveBuildTarget,
  getDaemonStatus,
  getWantedMode,
  isDaemonInModal,
  getDaemonDialog,
  answerDaemonDialog,
  setModeOverride,
} from "../unity/daemon.js";
import { guiWriteReport } from "../unity/gui-writes.js";
import { getCurrentProject } from "../projects/manager.js";
import { countBackground } from "./tasks.js";
import { setBuildTargetOverride, stopUnityDaemonSaving } from "../unity/daemon.js";
import { addSdkDefines } from "../unity/upload.js";
import { isUnityRunning, runUnityJob, spawnedUnityActivity, stopUnityDaemon } from "../unity/process.js";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { unityQueue } from "../jobs/queue.js";
import { apiError } from "../api-errors.js";
import { dismissClosedNotice, keepOpen, limitNotice } from "../unity/daemon-limit.js";
import { activeProjectId } from "../projects/scope.js";

export const unityRouter = new Hono();

// ---------------------------------------------------------------------------
// GET /api/unity/status
// 常駐Unityの状態。画面上部のバーに出して「今なぜ遅いのか」を分かるようにする
// ---------------------------------------------------------------------------
unityRouter.get("/status", async (c) => {
  const status = getDaemonStatus();
  const dirty = status.state === "running" ? await getDaemonDirtyScenesDetail() : null;
  const play = status.state === "running" ? await getDaemonPlayState() : { playState: "edit", paused: false };

  // 常駐を使わない使い捨ての起動（FBX・unitypackageのインポート）も
  // ユーザーから見れば「Unityが動いている」なので拾う
  const state =
    status.state === "stopped" && isUnityRunning() ? "running" : status.state;

  return c.json({
    state,
    projectName: status.projectPath ? path.basename(status.projectPath) : undefined,
    // どちらのモードで常駐しているか（L3）。
    // batch でも窓は扱える（Unity 側の仮の窓）。GUI はツールが勝手に動く・プレビューが遅い等の違いがある
    mode: status.mode,
    // 常駐が入れ替わったか（窓の一覧など、常駐の中にしか無いものを画面が捨てるため）
    daemonPid: status.pid,
    // 次に起動するときのモード。画面から一時的に切り替えるとここが変わる
    wantedMode: getWantedMode(),
    configuredMode: config.unityDaemon.mode,
    // ツールの確認ダイアログが開いていて、Unityがその中で止まっているか。
    // 開いていれば窓の一覧・撮影・押すことだけはできる（それ以外は待たされる）。
    // batch でも起きる（仮の窓のモーダル・横取りした DisplayDialog）
    inModal: status.state === "running" ? await isDaemonInModal() : false,
    // 横取りした DisplayDialog が開いていれば、その題・文・ボタン。画面のダイアログでそのまま出して答える
    dialog: status.state === "running" ? await getDaemonDialog() : null,
    // 未保存の変更を抱えているシーン（カンマ区切りの名前）。常駐が終わると捨てられる
    dirtyScenes: dirty?.names ?? null,
    // 同じくパス（モードを切り替える前に画面から保存するため）。保存したことの無いシーンは入らない
    dirtyScenePaths: dirty?.paths ?? [],
    // Play の状態。応答が無い（Play に入る読み込み直しの最中など）ときは "unknown"（画面は前の表示のまま）
    playState: play?.playState ?? "unknown",
    paused: play?.paused ?? false,
    // プロジェクトの今のビルド対象（StandaloneWindows64・Android・iOS など。分からなければ null）。
    // アップロードは送り先ごとに切り替えてビルドするので、これは「次に開いたとき・今の Unity」の対象
    activeBuildTarget: status.state === "running" ? await getDaemonActiveBuildTarget() : null,
    // 常駐とは別に起動した Unity が何をしているか（アップロード・取り込みなど）。動いていなければ null。
    // 画面はこれで「Unity: アップロード中」と出し、窓が使えないことをエラーではなく状態として見せる
    activity: spawnedUnityActivity(),
    // 人が頼んだ裏の仕事（取り込み・ダウンロード・展開など）の数。右上のボタンに添える
    background: await countBackground().catch(() => 0),
    // 立てておける Unity の数を超えたので、この Unity を閉じる予定（closing）・閉じた（closed）。無ければ null
    limitNotice: limitNotice(activeProjectId() ?? ""),
  });
});

// ---------------------------------------------------------------------------
// POST /api/unity/keep-open — 上限で閉じると知らされた Unity を閉じずに残す（ほかの Unity を閉じる）
// POST /api/unity/dismiss-limit-notice — 上限で閉じた知らせを消す
// ---------------------------------------------------------------------------
unityRouter.post("/keep-open", (c) => {
  const id = activeProjectId();
  if (!id) return c.json(apiError("project_not_selected"), 409);
  keepOpen(id);
  return c.json({ ok: true });
});
unityRouter.post("/dismiss-limit-notice", (c) => {
  const id = activeProjectId();
  if (id) dismissClosedNotice(id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /api/unity/play  { action: "play" | "stop" | "pause" | "resume" | "step" }
//
// Unity の上部の Play・Pause・Step と同じ。キューは通さない（押した瞬間に効いてほしい。Unity の
// ボタンも他の処理を待たない）が、常駐への呼び出しは runUnityJob を通す（起動し直す処理と
// すれ違わないため）。Play 中の変更は抜けると消えるが、止めない（画面に注意を出す）
// ---------------------------------------------------------------------------
unityRouter.post(
  "/play",
  zValidator("json", z.object({ action: z.enum(["play", "stop", "pause", "resume", "step"]) })),
  async (c) => {
    const { action } = c.req.valid("json");
    try {
      await runUnityJob({ executeMethod: "UnibridgeTools.PlayControl", extraArgs: ["-playAction", action] });
      return c.json({ ok: true, action });
    } catch (e) {
      return c.json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 500);
    }
  },
);

// ---------------------------------------------------------------------------
// POST /api/unity/escape-modal
//
// ツールの確認ダイアログを**閉じる**（＝キャンセル）。撮れないダイアログに当たった
// ときの画面からの出口。これが無いと、凍結監視が働くまで（実行中は12分）
// ほかの操作が全部待たされる
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// POST /api/unity/answer-dialog { index }
// 画面のダイアログで押されたボタン（Unity の DisplayDialog の答え）。キューは通さない
// （ダイアログを出した処理がキューの先頭で待っている）
// ---------------------------------------------------------------------------
unityRouter.post(
  "/answer-dialog",
  zValidator("json", z.object({ index: z.number().int().min(0).max(2) })),
  async (c) => {
    const ok = await answerDaemonDialog(c.req.valid("json").index);
    return c.json({ ok }, ok ? 200 : 409);
  },
);

unityRouter.post("/escape-modal", async (c) => {
  const r = await escapeDaemonModal();
  return c.json(r ?? { closed: 0, windows: [] });
});

// ---------------------------------------------------------------------------
// POST /api/unity/mode   { mode: "gui" | "batch" }
//
// 常駐のモードを**一時的に**切り替える。FaceEmo のように窓を操作して使うツールは
// GUI常駐でしか扱えないが、これまで `.env` の `UNITY_DAEMON_MODE` でしか選べず、
// 画面しか触れない人には切り替える手段が無かった。
//
// **保存しない。** backend が起動し直せば `.env` の値に戻る。設定の出どころを
// `.env` 1つに保つため（設定パネルを読み取り専用にした 2026-08-12 Q5-a と同じ理由）。
// 切り替えたら常駐を止める。次の操作がそのモードで起動する（温起動で20秒ほど）。
// ジョブの実行中は止めると壊すので、止めずに次の要求での入れ替わりに任せる
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// POST /api/unity/stop — 常駐の Unity を終了させる（右上の Unity の状態から）
//
// 未保存のシーンは保存してから終える（操作履歴に控えを取る。黙って捨てない）。
// 仕事が走っている間は断る（途中で止めると壊す）。次の操作でまた起動する
// ---------------------------------------------------------------------------
unityRouter.post("/stop", async (c) => {
  const counts = await unityQueue.getJobCounts("active");
  if ((counts.active ?? 0) > 0) return c.json(apiError("unity_busy"), 409);
  await stopUnityDaemonSaving("画面から終了を頼まれたため");
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// POST /api/unity/build-target   { target: "Win64" | "Android" | "iOS" }
//
// プロジェクトのビルドの送り先を切り替える（メニューバーから）。★Claude がアップロードで送り先を変えたまま
// のことがあり、どこで確かめ・戻すのかが分からなかった（2026-11-13、本人の頼み）。
// 動いている Unity の中で切り替えると取り込み直しとスクリプトの作り直しで常駐の待ち受けが切れるので、
// 保存して止め、次に起こすときに -buildTarget を付ける。切り替える前に、その送り先のスクリプトの定義に
// VRChat SDK の定義を足す（無いと Android では SDK が読み込まれない）。未保存のシーンがあれば断る
// ---------------------------------------------------------------------------
unityRouter.post("/build-target", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { target?: unknown };
  const target = body.target;
  if (target !== "Win64" && target !== "Android" && target !== "iOS") return c.json({ error: "target must be Win64, Android or iOS" }, 400);
  const counts = await unityQueue.getJobCounts("active");
  if ((counts.active ?? 0) > 0) return c.json(apiError("unity_busy"), 409);
  const dirty = await getDaemonDirtyScenesDetail();
  if (dirty?.names) return c.json(apiError("unity_mode_unsaved_scenes", { scenes: dirty.names }), 409);
  setBuildTargetOverride(target);
  await stopUnityDaemon(`ビルドの送り先を ${target} に切り替えるため`);
  const project = getCurrentProject();
  const added = project ? addSdkDefines(project.path, target) : [];
  return c.json({ target, sdkDefinesAdded: added });
});

unityRouter.post("/mode", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { mode?: unknown };
  if (body.mode !== "gui" && body.mode !== "batch") {
    return c.json(apiError("bad_unity_mode"), 400);
  }
  // ★**ジョブの実行中でも断らない。** 画面を開いただけで自動の撮影が常駐を
  //   起こしていることがあり、断ると「何も走らせていないのに押せない」になる
  //   （実際になった）。上書きは先に入れ、走っているものは止めない——
  //   次の要求で `ensureDaemon` がモードの食い違いを見て起動し直す
  if (getWantedMode() !== body.mode) {
    // ★切り替えると常駐を止めるので、未保存のシーンがあれば**断る**（変更が黙って消えていた）。
    //   画面は保存してから（履歴に控えを取って）呼び直す（lib/unity-mode.ts）
    const dirty = await getDaemonDirtyScenesDetail();
    if (dirty?.names) {
      return c.json(apiError("unity_mode_unsaved_scenes", { scenes: dirty.names }), 409);
    }
    setModeOverride(body.mode);
    const counts = await unityQueue.getJobCounts("active");
    if ((counts.active ?? 0) === 0) {
      await stopUnityDaemon(`常駐のモードを ${body.mode} に切り替えるため`);
    }
  }
  return c.json({ wantedMode: getWantedMode(), configuredMode: config.unityDaemon.mode });
});

// ---------------------------------------------------------------------------
// GET /api/unity/gui-writes
//
// GUI常駐にしてから**プロジェクトに増えた差分**（F28-8）。
//
// batchでは、Unityはこちらが頼んだことしかしない。GUIでは、インストール
// されているエディタ拡張が自分で動いてファイルを書き換える。実測では、
// unibridgeが1バイトも書いていないのに `ProjectSettings.asset` が
// 書き換わっていた。人のアバターのリポジトリでは「身に覚えのない差分」になる。
//
// ★**犯人を指す仕組みではない。** ここに出るのは「GUIで起こす直前の
//   `git status` との差」だけで、ユーザー自身がunibridgeから行った編集も混ざる。
//   画面側でも「ツールが書いた」とは言わない
//
// ★`/status` に混ぜない。あちらは5秒ごとに叩かれるが、こちらは `git status` を
//   毎回回すので、見たい時にだけ取りに来る形にする
// ---------------------------------------------------------------------------
unityRouter.get("/gui-writes", async (c) => {
  // ★`getDaemonStatus().mode` は**動いている時しか入らない**。落ちた後こそ
  //   「何が書き換わったのか」を見たいので、設定側のモードで判定する。
  //   書き換えはディスクに残っていて、常駐が終わっても消えない
  const gui = getWantedMode() === "gui";
  const project = getCurrentProject();
  return c.json(await guiWriteReport(gui, project?.path ?? null));
});

// ---------------------------------------------------------------------------
// GET /api/unity/logs                         … 読める Unity のログの一覧（新しい順）
// GET /api/unity/log?name=..&tail=200&grep=.. … 1つのログの末尾（grep は正規表現、大小を区別しない）
//
// ★Claude が Unity の起動の失敗・アップロードの失敗を調べるのに、Bash で
//   %LOCALAPPDATA%\Temp\unibridge\… の置き場を探し回っていた（2026-11-14、tofu）。置き場を知らなくても
//   読めるようにする。読めるのは今のプロジェクトの Unity の結果の置き場と、その upload の中の .log だけ
// ---------------------------------------------------------------------------

function unityLogFiles(): { name: string; file: string; size: number; modifiedAt: string }[] {
  const out: { name: string; file: string; size: number; modifiedAt: string }[] = [];
  for (const [prefix, dir] of [["", config.screenshotDir], ["upload/", path.join(config.screenshotDir, "upload")]] as const) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".log")) continue;
      try {
        const st = fs.statSync(path.join(dir, n));
        if (st.isFile()) out.push({ name: prefix + n, file: path.join(dir, n), size: st.size, modifiedAt: st.mtime.toISOString() });
      } catch {
        // 消えた
      }
    }
  }
  return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

unityRouter.get("/logs", (c) => c.json({ logs: unityLogFiles().map(({ file: _f, ...x }) => x) }));

unityRouter.get("/log", (c) => {
  const name = c.req.query("name") ?? "unity-daemon.log";
  const hit = unityLogFiles().find((x) => x.name === name);
  if (!hit) return c.json({ error: `no such log: ${name}`, logs: unityLogFiles().map((x) => x.name) }, 404);
  const tail = Math.min(1000, Math.max(1, Number(c.req.query("tail")) || 200));
  // 大きなログ（数 GB になることがある）は最後の 16MB だけを読む
  const READ = 16 * 1024 * 1024;
  const fd = fs.openSync(hit.file, "r");
  let text: string;
  try {
    const len = Math.min(hit.size, READ);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, hit.size - len);
    text = buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
  let lines = text.split(/\r?\n/);
  const grep = c.req.query("grep");
  if (grep) {
    let re: RegExp;
    try {
      re = new RegExp(grep, "i");
    } catch {
      return c.json({ error: "grep is not a valid regular expression" }, 400);
    }
    lines = lines.filter((l) => re.test(l));
  }
  return c.json({ name, size: hit.size, modifiedAt: hit.modifiedAt, lines: lines.slice(-tail).map((l) => l.slice(0, 1000)) });
});
