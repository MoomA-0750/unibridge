import { isGitRepo, localStatus, type ChangedFile } from "../git/local.js";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// GUI常駐にしている間に**こちらが頼んでいない書き換え**が起きていないか見る（F28-8）
//
// batchでは、Unityはこちらが頼んだことしかしない。GUIでは違う。インストール
// されているエディタ拡張が自分で立ち上がって動く。検証用プロジェクトでは
// 実際に、SDKのコントロールパネルが勝手に検証を走らせて
// `ProjectSettings.asset` を書き換えていた（`legacyClampBlendShapeWeights: 0 → 1`）。
// unibridgeは1バイトも書いていない。
//
// **人のアバターのリポジトリでこれが起きると「身に覚えのない差分」になる。**
// 文章で警告するだけでは弱い（読まないし、読んでも何が起きたか分からない）ので、
// **GUIで起動する直前の `git status` を控えておいて、後から差を出せるようにする。**
//
// ★控えるのは**Unityを起こす前**でなければ意味がない。ツールが書くのは
//   エディタの起動時（プロジェクトを開いた直後の検証）が最も多いので、
//   常駐が「起動しました」と言ってから撮ると、その書き換えは既に控えの側に
//   入ってしまって永久に見えなくなる。
//
// ★これは**犯人を指す仕組みではない**。「GUIにしてから増えた差分」しか分からず、
//   その中にはユーザー自身がunibridgeから行った編集も混ざる。だから画面側でも
//   「ツールが書いた」とは言わず「増えた」としか言わない。
// ---------------------------------------------------------------------------

/** 見張れない理由。**見張っているふりをしない**ので、そのまま画面に出す */
export type GuiWriteWatchState =
  | "watching"
  | "not_gui"
  /** git管理外・控えが取れなかった・そもそもGUIで起動していない */
  | "not_git"
  /** 控えを取った時とは別のプロジェクトを開いている */
  | "other_project"
  | "error";

export type GuiWriteReport = {
  state: GuiWriteWatchState;
  /** 控えを取った時刻（ISO）。`watching` のときだけ入る */
  since?: string;
  /** 控えの時点から**新たに増えた/状態が変わった**もの */
  added: ChangedFile[];
  /** 控えを取った時点で既に差分だった件数（この分は増えても分からない） */
  preexisting: number;
};

/** `path -> 状態の指紋`。同じファイルが別の状態に変わったのも拾えるようにする */
type Baseline = {
  at: string;
  projectPath: string;
  entries: Map<string, string>;
};

let baseline: Baseline | null = null;

/** 状態の指紋。パスだけだと「元から未追跡だったものが編集された」を落とす */
function fingerprint(f: ChangedFile): string {
  return `${f.status}/${f.staged ? 1 : 0}/${f.unstaged ? 1 : 0}`;
}

/**
 * GUI常駐を起こす**直前**に呼ぶ。失敗しても常駐の起動は止めない
 * （git管理外のプロジェクトは普通にありうるし、それは異常ではない）。
 */
export async function snapshotBeforeGuiLaunch(projectPath: string): Promise<void> {
  baseline = null;
  try {
    if (!(await isGitRepo())) {
      reportLog(
        "unity",
        "[UnityDaemon] このプロジェクトはgit管理外なので、" +
          "GUI中にツールが書き換えても比較する手段がありません",
        "warn"
      );
      return;
    }
    const files = await localStatus();
    baseline = {
      at: new Date().toISOString(),
      projectPath,
      entries: new Map(files.map((f) => [f.path, fingerprint(f)])),
    };
  } catch (e) {
    // 控えが取れなかったこと自体は致命的ではない。黙って進めないためだけに出す
    reportLog("unity", `[UnityDaemon] git status の控えを取れませんでした: ${e}`, "warn");
  }
}

/**
 * 控えとの差を返す。**モードの判定は呼び出し側**（ここはgitのことだけ見る）。
 *
 * ★常駐が落ちても控えは捨てない。アイドルで落ちた後に
 *   「何が書き換わったのか」を見たくなるのが普通なので、
 *   落とした瞬間に証拠を消すのはいちばん困る捨て方になる。
 *   次にGUIで起こした時に取り直される
 */
export async function guiWriteReport(
  gui: boolean,
  projectPath: string | null
): Promise<GuiWriteReport> {
  if (!gui) return { state: "not_gui", added: [], preexisting: 0 };
  if (!baseline) return { state: "not_git", added: [], preexisting: 0 };
  if (projectPath !== null && projectPath !== baseline.projectPath) {
    return { state: "other_project", added: [], preexisting: 0 };
  }

  try {
    const now = await localStatus();
    const added = now.filter((f) => baseline!.entries.get(f.path) !== fingerprint(f));
    return {
      state: "watching",
      since: baseline.at,
      added,
      preexisting: baseline.entries.size,
    };
  } catch {
    return { state: "error", added: [], preexisting: baseline.entries.size };
  }
}
