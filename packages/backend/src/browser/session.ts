// =============================================================================
// 画面の中のブラウザ（サーバーで Chromium を動かし、絵を送って操作を受け取る）
//
// アセットは BOOTH などから落とすことが多い。手元の端末で落としてからサーバーへ
// 上げ直すのは手間なので、サーバー側のブラウザでログインして、落としたものが
// 最初からサーバーにある形にする。
//
// - Chromium は DevTools の口（CDP）で動かす。Node 22 の WebSocket をそのまま使う
// - 絵は Page.startScreencast の JPEG。最新の1枚だけ持ち、画面は1枚ずつ取りに来る
//   （EventSource で流すとブラウザの同時接続6本を食う。jobs.ts の watchJob と同じ理由）
// - ログインしたままの状態はプロファイル（config.browserDir/profile）に残る。
//   **パスワードはこちらで持たない**（入力は画面から Chromium に渡すだけ）
// - アドレス欄から開けるのは http / https だけ（file: でサーバーのファイルを覗かせない）
// =============================================================================

import type { FormState } from "./readable.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn, type ChildProcess } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";
import { readBrowserSettings } from "./settings.js";
// 循環するが、使うのは落とし終えた後（読み込み時には触らない）
import { extractZip } from "./downloads-fs.js";

type Listener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

/** DevTools の口。1本の WebSocket に、ブラウザ全体と各ページの命令を相乗りさせる */
class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners: Listener[] = [];

  constructor(private ws: WebSocket) {
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
        method?: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) for (const l of this.listeners) l(msg.method, msg.params ?? {}, msg.sessionId);
    });
    ws.addEventListener("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("browser connection closed"));
      this.pending.clear();
    });
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      // レンダラーが止まる（JS のダイアログが答えを待つ等）と命令は返らない。待ち続けず失敗にして原因が見えるようにする
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 45_000);
      this.pending.set(id, {
        resolve: ((v: unknown) => {
          clearTimeout(timer);
          (resolve as (v: unknown) => void)(v);
        }) as (v: unknown) => void,
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(l: Listener) {
    this.listeners.push(l);
  }

  close() {
    this.ws.close();
  }
}

export type BrowserDownload = {
  name: string;
  /** 落としている途中か、落とし終えたか */
  state: "inProgress" | "completed" | "canceled";
  receivedBytes: number;
  totalBytes: number;
  url?: string;
  /** 落としている途中・失敗したものだけ持つ（取り消しに使う） */
  id?: string;
  /** 落とし始めた時刻（ms） */
  startedAt?: number;
  /** 外のアプリ（BLM）が落とすもの。downloads には入らない（取り込み・置くの操作は出さない） */
  external?: boolean;
};

export type BrowserFrame = { seq: number; jpeg: Buffer; width: number; height: number };

export type BrowserInputEvent =
  | { type: "mouseDown" | "mouseUp" | "mouseMove"; x: number; y: number; button?: "left" | "right" | "middle"; clickCount?: number }
  | { type: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string; ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean };

/** 文字にならないキー（文字は "text" で入れる。日本語の変換結果もそれで入る） */
const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: "Enter", vk: 13, text: "\r" },
  Backspace: { code: "Backspace", vk: 8 },
  Tab: { code: "Tab", vk: 9 },
  Escape: { code: "Escape", vk: 27 },
  Delete: { code: "Delete", vk: 46 },
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  Home: { code: "Home", vk: 36 },
  End: { code: "End", vk: 35 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
};

/** Ctrl / ⌘ と組み合わせたときに効かせる編集の命令（headless ではキーだけでは動かない） */
const EDIT_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", z: "undo", y: "redo" };

export function profileDir() {
  return path.join(config.browserDir, "profile");
}

export function downloadsDir() {
  return path.join(config.browserDir, "downloads");
}

const execFileAsync = promisify(execFile);

/**
 * 前の backend が残した、同じプロファイルの Chromium を止める。止めたものがあれば true。
 * ★前は execFileSync で、Windows の PowerShell（約 2.7 秒）の間 backend 全体が止まり、同じ時に来た
 *   ほかの要求（ホームの一覧など）も待たされていた（2026-11-15 の計測）。待たずに走らせる
 */
async function stopLeftoverBrowsers(profile: string): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      // 探す文字は環境変数で渡す（パスの引用符・空白を PowerShell の式に埋め込まない）
      const script =
        "$ProgressPreference='SilentlyContinue'; $p=$env:UB_PROFILE; $n=0; Get-CimInstance Win32_Process | " +
        "Where-Object { $_.CommandLine -and $_.CommandLine.Contains($p) -and $_.CommandLine -notmatch '--type=' } | " +
        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $n++ }; $n";
      const { stdout: out } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, UB_PROFILE: profile },
        encoding: "utf8",
        timeout: 15000,
      });
      const n = Number(out.match(/(\d+)\s*$/)?.[1] ?? 0);
      if (n > 0) reportLog("system", `[Browser] stopped ${n} leftover Chromium`);
      return n > 0;
    }
    await execFileAsync("pkill", ["-f", `--user-data-dir=${profile}`]);
    return true;
  } catch {
    // 残っていない（pkill は何も止めなかったとき失敗を返す）・PowerShell が使えない
    return false;
  }
}

// ---------------------------------------------------------------------------
// タブ。★ブラウザのパネルを何枚出しても、backend のページは1つで同じ絵を映していた。今はパネルごとに
// タブ（Chromium のページ）を持つ。要求がどのタブのものかは AsyncLocalStorage で持ち回り
// （routes/browser.ts が `?tab=` を読む）、名乗らない要求（Claude の道具など）は "main"。
// 下の BrowserSession の targetId・frame などは、今のタブのものを返す
// ---------------------------------------------------------------------------

type TabState = {
  /** 今操作しているページ（新しいタブ・ポップアップが開いたらそちらへ移る） */
  targetId: string | null;
  sessionId: string | null;
  frame: BrowserFrame | null;
  frameWaiters: (() => void)[];
  viewport: { width: number; height: number };
  /** 読むモードの端末に合わせてスクロールバーを隠しているか */
  scrollbarsHidden?: boolean;
  url: string;
  title: string;
  loadWaiters: (() => void)[];
  /** 最後に使った時刻（タブが多すぎるとき、使われていない順に閉じる） */
  usedAt: number;
  /**
   * ページの読み込みが進んだ回数（読むモードが、取り直す時を知るのに使う）。DOMContentLoaded・load・
   * ページ内の移動（pushState）で進む
   */
  loadSeq: number;
  /** 新しい文書になった回数（DOMContentLoaded）。同じ文書の間は、画面は差分で直す */
  docSeq: number;
  /** 状態（loadSeq・domSeq・URL・題）が変わるのを待っている長いポーリング */
  changeWaiters: (() => void)[];
  /** ページの DOM が変わった回数（読むモードが見ているときだけ数える。MutationObserver の知らせ） */
  domSeq: number;
  /** DOM の変化の見張りをこのページに入れたか（読むモードが取りに来たときに入れる） */
  watching: boolean;
  /** ネットワークの見張り（外部アプリへの deeplink を捕まえる）を入れたか */
  netWatching: boolean;
  /** サーバーのブラウザが開けなかった BLM の deeplink（`booth-library-manager://…`）。画面の端末が開く */
  openLink: { seq: number; url: string } | null;
  /**
   * 読むモード: 画面の外の canvas・video を `captureBeyondViewport` で撮った絵（文書ごと・印 → 絵）。
   * その撮り方はページに resize を起こし、resize で描き直すページでは変化 → 取り直し → 撮る… が続くので、文書ごとに一度だけ撮る
   */
  offShots: { doc: number; m: Map<string, { type: string; body: Buffer }> };
};

/** 連携で BLM に任せるときの口（routes/booth.ts が入れる。循環を避けるため） */
export let blmDelegate: { active(): boolean; launch(url: string, size: Promise<number | null> | null): void } | null = null;
export function setBlmDelegate(d: typeof blmDelegate) {
  blmDelegate = d;
}

export const MAIN_TAB = "main";
const tabScope = new AsyncLocalStorage<string>();

/** fn をそのタブの要求として動かす */
export function runInBrowserTab<T>(tab: string, fn: () => T): T {
  return tabScope.run(tab, fn);
}

export function currentBrowserTab(): string {
  return tabScope.getStore() ?? MAIN_TAB;
}

/** 開いておくタブの数の上限（main を含む）。超えたら使われていない順に閉じる */
const MAX_TABS = 6;

/** 読むモードで画面から送られる操作（browser/readable の画面側 BrowserReadView が作る） */
export type ReadEvent =
  | { t: "hover"; id: number | null }
  | { t: "input"; id: number; value: string }
  | { t: "change"; id: number; value?: string; checked?: boolean }
  | { t: "key"; id: number; type: "keydown" | "keyup"; key: string; code: string; shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean }
  | { t: "focus"; id: number }
  | { t: "scroll"; x: number; y: number }
  | { t: "submit"; formId: number; submitterId?: number; fields: { id: number; value?: string; checked?: boolean }[] };

/** サーバーのページの中で動かす、操作 1 つぶんの処理（印 data-ubn で要素を探す。Shadow DOM の中も） */
const READ_EVENT_SCRIPT = `(ev) => {
  const find = (root, id) => {
    const el = root.querySelector('[data-ubn="' + id + '"]');
    if (el) return el;
    for (const h of root.querySelectorAll("*")) { if (h.shadowRoot) { const r = find(h.shadowRoot, id); if (r) return r; } }
    return null;
  };
  const setValue = (el, value) => {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const proto = tag === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    } else if (tag === "SELECT") el.value = value;
    else if (el.isContentEditable) el.textContent = value;
    else return false;
    return true;
  };
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  if (ev.t === "scroll") { window.scrollTo(ev.x, ev.y); return true; }
  if (ev.t === "submit") {
    const form = find(document, ev.formId);
    if (!form) return false;
    for (const f of ev.fields) {
      const el = find(document, f.id);
      if (!el) continue;
      if (f.checked !== undefined && (el.type === "checkbox" || el.type === "radio")) { if (el.checked !== f.checked) el.click(); }
      else if (f.value !== undefined && setValue(el, f.value)) { fire(el, "input"); fire(el, "change"); }
    }
    const sub = ev.submitterId != null ? find(document, ev.submitterId) : null;
    if (form.requestSubmit) { sub ? form.requestSubmit(sub) : form.requestSubmit(); } else form.submit();
    return true;
  }
  const el = find(document, ev.id);
  if (!el) return false;
  if (ev.t === "input") { if (!setValue(el, ev.value)) return false; el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText" })); return true; }
  if (ev.t === "change") {
    if (ev.checked !== undefined && (el.type === "checkbox" || el.type === "radio")) { if (el.checked !== ev.checked) el.click(); return true; }
    if (ev.value !== undefined) setValue(el, ev.value);
    fire(el, "change");
    return true;
  }
  if (ev.t === "focus") { try { el.focus({ preventScroll: true }); } catch (e) {} return true; }
  if (ev.t === "key") {
    const init = { key: ev.key, code: ev.code, bubbles: true, cancelable: true, composed: true, shiftKey: !!ev.shift, ctrlKey: !!ev.ctrl, altKey: !!ev.alt, metaKey: !!ev.meta };
    el.dispatchEvent(new KeyboardEvent(ev.type, init));
    if (ev.type === "keydown" && ev.key === "Enter") el.dispatchEvent(new KeyboardEvent("keypress", init));
    return true;
  }
  return false;
}`;

class BrowserSession {
  private proc: ChildProcess | null = null;
  private cdp: Cdp | null = null;
  private starting: Promise<void> | null = null;
  private tabs = new Map<string, TabState>();
  private creating = new Map<string, Promise<void>>();

  private t(): TabState {
    const key = currentBrowserTab();
    let tab = this.tabs.get(key);
    if (!tab) {
      tab = { targetId: null, sessionId: null, frame: null, frameWaiters: [], viewport: { width: 1280, height: 800 }, url: "", title: "", loadWaiters: [], usedAt: Date.now(), loadSeq: 0, docSeq: 0, changeWaiters: [], domSeq: 0, watching: false, netWatching: false, openLink: null, offShots: { doc: -1, m: new Map() } };
      this.tabs.set(key, tab);
    }
    tab.usedAt = Date.now();
    return tab;
  }
  private get targetId() { return this.t().targetId; }
  private set targetId(v: string | null) { this.t().targetId = v; }
  private get sessionId() { return this.t().sessionId; }
  private set sessionId(v: string | null) { this.t().sessionId = v; }
  private get frame() { return this.t().frame; }
  private set frame(v: BrowserFrame | null) { this.t().frame = v; }
  private get frameWaiters() { return this.t().frameWaiters; }
  private set frameWaiters(v: (() => void)[]) { this.t().frameWaiters = v; }
  private get viewport() { return this.t().viewport; }
  private set viewport(v: { width: number; height: number }) { this.t().viewport = v; }
  get url() { return this.t().url; }
  set url(v: string) {
    const tab = this.t();
    if (tab.url === v) return;
    tab.url = v;
    this.changed(tab);
  }
  get title() { return this.t().title; }
  set title(v: string) {
    const tab = this.t();
    if (tab.title === v) return;
    tab.title = v;
    this.changed(tab);
  }
  get loadSeq() { return this.t().loadSeq; }
  get docSeq() { return this.t().docSeq; }
  /** 状態が変わったことを、待っている長いポーリングへ知らせる */
  private changed(tab: TabState) {
    const w = tab.changeWaiters;
    tab.changeWaiters = [];
    for (const f of w) f();
  }
  /**
   * 読むモードの長いポーリング: loadSeq・domSeq が渡した値と同じ間、変わるか timeoutMs 経つまで待つ。
   * URL・題が変わっても返す
   */
  async waitChange(load: number, dom: number, timeoutMs: number): Promise<void> {
    const tab = this.t();
    if (tab.loadSeq !== load || tab.domSeq !== dom) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        tab.changeWaiters = tab.changeWaiters.filter((f) => f !== done);
        resolve();
      }, timeoutMs);
      tab.changeWaiters.push(done);
    });
  }
  get domSeq() { return this.t().domSeq; }
  get openLink() { return this.t().openLink; }
  private get loadWaiters() { return this.t().loadWaiters; }
  private set loadWaiters(v: (() => void)[]) { this.t().loadWaiters = v; }

  /** そのページ（CDP の sessionId か targetId）を持つタブ */
  private tabOf(by: { sessionId?: string; targetId?: string }): string | null {
    for (const [k, v] of this.tabs) {
      if ((by.sessionId && v.sessionId === by.sessionId) || (by.targetId && v.targetId === by.targetId)) return k;
    }
    return null;
  }

  /**
   * 今のタブにページが付いていなければ作って付ける（main は起動時に付く）。
   * タブが多すぎれば、使われていない順に閉じる
   */
  async ensureTab(): Promise<void> {
    await this.startBrowser();
    const key = currentBrowserTab();
    if (this.t().targetId) return;
    let p = this.creating.get(key);
    if (!p) {
      p = (async () => {
        const others = [...this.tabs.entries()].filter(([k, v]) => k !== key && k !== MAIN_TAB && v.targetId);
        if (others.length + 2 > MAX_TABS) {
          const [oldKey, old] = others.sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
          this.tabs.delete(oldKey);
          if (old.targetId) await this.cdp?.send("Target.closeTarget", { targetId: old.targetId }).catch(() => {});
        }
        // ★別の窓として作る。同じ窓のタブにすると、付けたタブが前面になって main が裏に回り、
        //   main の絵が描かれなくなった（真っ黒の 1KB の絵しか来なかった）。窓ごとなら、どのタブも前面
        const { targetId } = await this.cdp!.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
        if (!this.pages.includes(targetId)) this.pages.push(targetId);
        await this.attach(targetId);
      })().finally(() => this.creating.delete(key));
      this.creating.set(key, p);
    }
    await p;
  }

  private downloads = new Map<string, BrowserDownload>();
  /** 落としている途中のものを止める口（id → AbortController） */
  private downloadAborts = new Map<string, AbortController>();
  private pages: string[] = [];

  get running() {
    return this.cdp !== null;
  }

  /** 今のタブにページが付いているか */
  get attached() {
    return this.cdp !== null && this.t().sessionId !== null;
  }

  /**
   * Chromium を起こし、今のタブにページを付ける（main 以外のタブは初めて使うときに作る）。
   * ★main も、付いていたページが閉じられて（ポップアップの後始末・ページが落ちた）どのページも残って
   *   いなければ作り直す。作り直さずにいたので、絵は最後の1枚のまま、押すたびに「The browser is not
   *   running」（409）になっていた（2026-11-19）
   */
  async start(): Promise<void> {
    await this.startBrowser();
    if (!this.t().sessionId) await this.ensureTab();
  }

  private startBrowser(): Promise<void> {
    if (this.cdp) return Promise.resolve();
    if (!this.starting) {
      this.starting = this.launch().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  private async launch() {
    fs.mkdirSync(profileDir(), { recursive: true });
    fs.mkdirSync(downloadsDir(), { recursive: true });
    // ★backend が読み直される（開発中のファイル保存・落ちた）と、前の Chromium が取り残されて
    //   同じプロファイルを2つで掴む。前のものを止めてから起動する
    //   Windows には pkill が無く、子のプロセスは親（backend）が終わっても残るので、PowerShell で
    //   コマンドラインにこのプロファイルを含むものを探して止める（2026-11-03、残った Chromium が
    //   プロファイルを掴み、新しい Chromium はそちらへ引き継いで黙って終わり、起動できなくなった）
    if (await stopLeftoverBrowsers(profileDir())) await new Promise((r) => setTimeout(r, 500));
    // 前回落ちたときのロックが残っていると起動を断られる
    for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
      fs.rmSync(path.join(profileDir(), f), { force: true });
    }
    const proc = spawn(
      config.browserExecutable,
      [
        "--headless=new",
        // ★新しいプロファイルは Cookie を暗号化する鍵を OS のキーリングに取りに行き、鍵が開くまで
        //   通信を止める（画面の無いサーバーでは開かないので、どのページも読み込み終わらなかった）。
        //   キーリングを使わず、プロファイルの中に保存する
        "--password-store=basic",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir()}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate",
        "--lang=ja-JP",
        `--window-size=${this.viewport.width},${this.viewport.height}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    this.proc = proc;
    proc.on("exit", (code) => {
      reportLog("system", `[Browser] Chromium exited (${code})`);
      if (this.proc === proc) this.reset();
    });
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("Chromium did not start (no DevTools address)")), 20000);
      // 起動してすぐ終わったとき（プロファイルを別の Chromium が掴んでいるなど）は 20 秒待たない
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited before it started (code ${code}). ${buf.trim().split("\n").slice(-2).join(" ")}`.trim()));
      });
      proc.stderr!.on("data", (d: Buffer) => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("could not connect to Chromium")), { once: true });
    });
    const cdp = new Cdp(ws);
    cdp.on((method, params, sessionId) => this.onEvent(method, params, sessionId));
    this.cdp = cdp;

    // ★Chromium には落とさせない。画面の無い Chromium は、大きいファイルを落とす途中で
    //   ダウンロードの吹き出しの更新（DownloadBubbleUpdateService）で落ちる（SIGSEGV。375MB の
    //   zip で2回。機能を切る指定も効かなかった）。断らせて、どの URL かだけ受け取り、
    //   こちら（Node）がブラウザの Cookie を付けて落とす（fetchDownload）
    await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
    this.pages = targetInfos.filter((t) => t.type === "page").map((t) => t.targetId);
    const first = this.pages[0] ?? (await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
    await runInBrowserTab(MAIN_TAB, () => this.attach(first));
    reportLog("system", "[Browser] started");
  }

  private reset() {
    this.cdp = null;
    this.proc = null;
    this.tabs.clear();
    this.pages = [];
  }

  async stop() {
    const proc = this.proc;
    this.cdp?.close();
    this.reset();
    proc?.kill("SIGTERM");
  }

  /** そのページを操作の対象にし、絵を送らせる */
  private async attach(targetId: string) {
    const cdp = this.cdp!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    this.targetId = targetId;
    this.sessionId = sessionId;
    // 新しくつないだページはスクロールバーが出ている。次の読むモードの取得で合わせ直す
    this.t().scrollbarsHidden = false;
    await cdp.send("Page.enable", {}, sessionId);
    // 「BLM で DL」の https → 302 → booth-library-manager:// は、そのまま遷移させるとサーバーのブラウザが外部アプリの
    // 起動確認で止まり、以後ページへの命令がすべて固まる（実機で再現）。302 の段階で止めて、行き先だけ読み、遷移は起こさない（204）
    await cdp
      .send("Fetch.enable", { patterns: [{ urlPattern: "https://booth.pm/downloadables/*/deeplink*", requestStage: "Response" }] }, sessionId)
      .catch(() => {});
    await this.applyViewport();
    await cdp.send(
      "Page.startScreencast",
      { format: "jpeg", quality: 70, maxWidth: this.viewport.width, maxHeight: this.viewport.height, everyNthFrame: 1 },
      sessionId,
    );
    await cdp.send("Target.activateTarget", { targetId }).catch(() => {});
    const info = await cdp.send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId });
    this.url = info.targetInfo.url;
    this.title = info.targetInfo.title;
  }

  private async applyViewport() {
    if (!this.cdp || !this.sessionId) return;
    await this.cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: this.viewport.width, height: this.viewport.height, deviceScaleFactor: 1, mobile: false },
      this.sessionId,
    );
  }

  private onEvent(method: string, params: Record<string, unknown>, sessionId?: string) {
    // 知らせは、そのページを持つタブとして処理する
    let tab: string | null = null;
    if (sessionId) {
      tab = this.tabOf({ sessionId });
    } else if (method === "Target.targetCreated") {
      const opener = (params.targetInfo as { openerId?: string }).openerId;
      // 開いた元の分からない新しいページ（こちらがタブを作ったときのもの）は、どのタブも移らない
      if (!opener) return this.notePage(params);
      tab = this.tabOf({ targetId: opener });
    } else if (method === "Target.targetDestroyed") {
      tab = this.tabOf({ targetId: String(params.targetId) });
      if (!tab) {
        this.pages = this.pages.filter((p) => p !== String(params.targetId));
        return;
      }
    } else if (method === "Target.targetInfoChanged") {
      tab = this.tabOf({ targetId: (params.targetInfo as { targetId: string }).targetId });
      if (!tab) return;
    }
    return runInBrowserTab(tab ?? MAIN_TAB, () => this.onTabEvent(method, params, sessionId));
  }

  private notePage(params: Record<string, unknown>) {
    const info = params.targetInfo as { targetId: string; type: string };
    if (info.type === "page" && !this.pages.includes(info.targetId)) this.pages.push(info.targetId);
  }

  private onTabEvent(method: string, params: Record<string, unknown>, sessionId?: string) {
    switch (method) {
      case "Page.screencastFrame": {
        if (sessionId !== this.sessionId) return;
        const meta = params.metadata as { deviceWidth: number; deviceHeight: number };
        this.frame = {
          seq: (this.frame?.seq ?? 0) + 1,
          jpeg: Buffer.from(String(params.data), "base64"),
          width: Math.round(meta.deviceWidth),
          height: Math.round(meta.deviceHeight),
        };
        void this.cdp?.send("Page.screencastFrameAck", { sessionId: params.sessionId }, sessionId).catch(() => {});
        const w = this.frameWaiters;
        this.frameWaiters = [];
        for (const f of w) f();
        return;
      }
      case "Target.targetCreated": {
        const info = params.targetInfo as { targetId: string; type: string };
        if (info.type !== "page" || this.pages.includes(info.targetId)) return;
        this.pages.push(info.targetId);
        // 新しいタブ・ポップアップ（ログインの窓など）は、ふつうのブラウザと同じくそちらへ移る
        if (this.cdp && this.targetId) void this.attach(info.targetId).catch(() => {});
        return;
      }
      case "Target.targetDestroyed": {
        const id = String(params.targetId);
        this.pages = this.pages.filter((p) => p !== id);
        if (id === this.targetId) {
          this.targetId = null;
          this.sessionId = null;
          // ほかのタブが映しているページには移らない
          const back = [...this.pages].reverse().find((p) => !this.tabOf({ targetId: p }));
          if (back && this.cdp) void this.attach(back).catch(() => {});
        }
        return;
      }
      case "Page.domContentEventFired": {
        // ★読むモードは load を待たずにここで取り直す（重いページは load が数秒遅い。画像は後から URL の印で配る）
        if (sessionId !== this.sessionId || !this.cdp || !this.targetId) return;
        const tab = this.t();
        tab.docSeq++;
        tab.loadSeq++;
        this.changed(tab);
        const targetId = this.targetId;
        void this.cdp
          .send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId })
          .then((r) => {
            if (this.targetId !== targetId) return;
            this.url = r.targetInfo.url;
            this.title = r.targetInfo.title;
          })
          .catch(() => {});
        return;
      }
      case "Page.frameNavigated": {
        // 「戻る・進む」で前の文書がそのまま戻る（bfcache）と、DOMContentLoaded も load も来ない。ここで新しい文書として数える
        const fr = params.frame as { id?: string; parentId?: string } | undefined;
        if (sessionId !== this.sessionId || !fr || fr.parentId || fr.id !== this.targetId || params.type !== "BackForwardCacheRestore") return;
        const tab = this.t();
        tab.docSeq++;
        tab.loadSeq++;
        this.changed(tab);
        return;
      }
      case "Page.navigatedWithinDocument": {
        // ページの中の移動（pushState・#）。文書は同じなので、画面は差分で直す
        if (sessionId !== this.sessionId || String(params.frameId) !== this.targetId) return;
        this.t().loadSeq++;
        this.url = String(params.url ?? this.url);
        this.changed(this.t());
        return;
      }
      case "Page.loadEventFired": {
        // 題は読み込み終わってから決まる（targetInfoChanged が来ないことがある）
        if (sessionId !== this.sessionId || !this.cdp || !this.targetId) return;
        this.t().loadSeq++;
        this.changed(this.t());
        const waiters = this.loadWaiters;
        this.loadWaiters = [];
        for (const w of waiters) w();
        const targetId = this.targetId;
        void this.cdp
          .send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId })
          .then((r) => {
            if (this.targetId !== targetId) return;
            this.url = r.targetInfo.url;
            this.title = r.targetInfo.title;
          })
          .catch(() => {});
        return;
      }
      case "Target.targetInfoChanged": {
        const info = params.targetInfo as { targetId: string; url: string; title: string };
        if (info.targetId !== this.targetId) return;
        this.url = info.url;
        this.title = info.title;
        return;
      }
      case "Page.javascriptDialogOpening": {
        // サーバーのブラウザには、ダイアログを見せる画面も答える人もいない。放っておくとレンダラーが止まり、ページへの命令が全部返らなくなる
        // （BOOTH の「BLM で DL」は、起動の合図が来ないと 1.5 秒後に confirm を出す）。confirm・prompt は取り消し、alert・beforeunload は閉じる
        const type = String(params.type ?? "");
        reportLog("system", `[Browser] ${type} ダイアログを自動で閉じた: ${String(params.message ?? "").slice(0, 80)}`);
        void this.cdp?.send("Page.handleJavaScriptDialog", { accept: type === "alert" || type === "beforeunload" }, sessionId).catch(() => {});
        return;
      }
      case "Fetch.requestPaused": {
        const requestId = String(params.requestId);
        const req = params.request as { url?: string } | undefined;
        const headers = (params.responseHeaders as { name: string; value: string }[] | undefined) ?? [];
        const status = Number(params.responseStatusCode ?? 0);
        const loc = headers.find((h) => h.name.toLowerCase() === "location")?.value;
        const cdp = this.cdp;
        if (!cdp) return;
        if (status >= 300 && status < 400 && loc && /^booth-library-manager:\/\//i.test(loc)) {
          this.noteOpenLink(req?.url);
          this.noteOpenLink(loc);
          void cdp.send("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: [] }, sessionId).catch(() => {});
        } else {
          void cdp.send("Fetch.continueResponse", { requestId }, sessionId).catch(() => cdp.send("Fetch.continueRequest", { requestId }, sessionId).catch(() => {}));
        }
        return;
      }
      case "Network.requestWillBeSent": {
        // 外部アプリ（BLM）への deeplink: https の 302 の行き先がアプリの URL のとき、サーバーのブラウザは開けない
        if (sessionId !== this.sessionId) return;
        const req = params.request as { url?: string } | undefined;
        const redir = params.redirectResponse as { headers?: Record<string, string> } | undefined;
        this.noteOpenLink(req?.url);
        if (redir?.headers) this.noteOpenLink(redir.headers.location ?? redir.headers.Location);
        return;
      }
      case "Page.frameRequestedNavigation": {
        if (sessionId === this.sessionId) this.noteOpenLink(String(params.url ?? ""));
        return;
      }
      case "Runtime.bindingCalled": {
        // 読むモードの見張り（watchDom）の知らせ。ページの DOM が変わった
        if (sessionId === this.sessionId && String(params.name) === "__ubDom") {
          this.t().domSeq++;
          this.changed(this.t());
        }
        return;
      }
      case "Browser.downloadWillBegin": {
        const guid = String(params.guid);
        if (this.downloads.has(guid)) return;
        if (this.probing) {
          // 大きさを調べるためのダウンロード。落とさず、URL だけ渡す
          const f = this.probing;
          this.probing = null;
          f(String(params.url));
          return;
        }
        void this.fetchDownload(guid, String(params.url), String(params.suggestedFilename));
        return;
      }
    }
  }

  /** 次の絵を待つ（after より新しい絵が来るか、timeoutMs 経つまで） */
  async nextFrame(after: number, timeoutMs: number): Promise<BrowserFrame | null> {
    if (this.frame && this.frame.seq > after) return this.frame;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.frameWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    return this.frame;
  }

  /** 読み込み終わる（load）まで待つ。来なければ timeoutMs で諦める（待つだけで失敗にはしない） */
  waitForLoad(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, timeoutMs);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.loadWaiters.push(done);
    });
  }

  /**
   * 開く。wait なら読み込み終わるまで待つ（Claude の道具は、開いてすぐ読むので待つ）。
   * ダウンロードになる URL は読み込みが来ないので待たない
   */
  async navigate(raw: string, wait = false) {
    const url = toUrl(raw);
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new BrowserUrlError(u.protocol);
    }
    const loaded = wait ? this.waitForLoad(15000) : null;
    const r = await this.page<{ isDownload?: boolean; errorText?: string }>("Page.navigate", { url: u.toString() });
    if (loaded && !r.isDownload && !r.errorText) await loaded;
  }

  /**
   * いまのページを MHTML（DOM と、使っている CSS・画像をまとめたもの）で取る。MHTML にはフォントが
   * 入らず、CDP の Page.getResourceContent でも取れなかったので、ページが読み込んだフォントの URL
   * （Page.getResourceTree）だけを返し、中身は読むモード（browser/readable.ts）が公開の URL から取る
   */
  async snapshotMhtml(prep = true, lap: (name: string) => void = () => {}): Promise<{ mhtml: string; fonts: { url: string; mime: string }[]; shots: Map<string, { type: string; body: Buffer }>; shadowCss: Record<string, string>; form: FormState }> {
    if (prep) await this.loadLazyContent().catch(() => undefined);
    lap("prep");
    let { sc: shadowCss, form } = (await this.annotateElements().catch(() => null)) ?? { sc: {}, form: {} };
    lap("annotate");
    const shots = await this.captureMediaShots().catch(() => new Map<string, { type: string; body: Buffer }>());
    lap("media");
    // ページの移動の途中に撮ると Blink が断る（"Failed to generate MHTML"）。読むモードで新しいページを開くたびに赤い知らせが
    // 一瞬出ていた（12-03）。少し待って撮り直す（印は移動先の文書に付け直す）
    let r: { data: string } | undefined;
    for (let i = 0; ; i++) {
      try {
        r = await this.page<{ data: string }>("Page.captureSnapshot", { format: "mhtml" });
        break;
      } catch (e) {
        if (i >= 4 || !/Failed to generate MHTML/i.test(e instanceof Error ? e.message : String(e))) throw e;
        await new Promise((res) => setTimeout(res, 300 + i * 300));
        ({ sc: shadowCss, form } = (await this.annotateElements().catch(() => null)) ?? { sc: {}, form: {} });
      }
    }
    lap("capture");
    const fonts: { url: string; mime: string }[] = [];
    try {
      type Res = { url: string; type: string; mimeType: string; contentSize?: number };
      type FT = { resources?: Res[]; childFrames?: FT[] };
      const tree = await this.page<{ frameTree: FT }>("Page.getResourceTree");
      const walk = (t: FT) => {
        for (const res of t.resources ?? []) if (res.type === "Font" && /^https?:/i.test(res.url) && fonts.length < 40) fonts.push({ url: res.url, mime: res.mimeType });
        for (const c of t.childFrames ?? []) walk(c);
      };
      walk(tree.frameTree);
    } catch {
      /* フォントの一覧が取れなくても静的なコピーは作れる */
    }
    return { mhtml: r!.data, fonts, shots, shadowCss, form };
  }

  /**
   * 読むモード用: 見えている canvas・video（48px 以上・6 つまで）の今の絵を撮る（静的なコピーでは描かれないので、絵で出す）。
   * まずページの中で toDataURL（速い）。外の生まれの絵で汚れている・WebGL で空のときは、その場所だけ画面を撮る。印（data-ubn）→ 絵
   */
  private async captureMediaShots(): Promise<Map<string, { type: string; body: Buffer }>> {
    const out = new Map<string, { type: string; body: Buffer }>();
    const tab = this.t();
    const list = await this.evaluate<{ id: string; data: string | null; x: number; y: number; vx: number; vy: number; iw: number; ih: number; w: number; h: number }[]>(`(() => {
      const res = [];
      for (const el of document.querySelectorAll("canvas[data-ubn], video[data-ubn]")) {
        if (res.length >= 6) break;
        const r = el.getBoundingClientRect();
        if (r.width < 48 || r.height < 48) continue;
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
        let data = null;
        try {
          let c = el;
          if (el.tagName === "VIDEO") {
            if (!el.videoWidth) { data = null; }
            else { c = document.createElement("canvas"); c.width = Math.min(el.videoWidth, 1600); c.height = Math.round(c.width * el.videoHeight / el.videoWidth); c.getContext("2d").drawImage(el, 0, 0, c.width, c.height); }
          }
          if (c.tagName === "CANVAS" && c.width > 0 && (el.tagName !== "VIDEO" || el.videoWidth)) {
            const u = c.toDataURL("image/webp", 0.85);
            // 真っ白・透明だけ（WebGL の描き終えた後など）は撮り直しに回す
            if (u.length > 2000) data = u;
          }
        } catch (e) { data = null; }
        res.push({ id: el.getAttribute("data-ubn"), data, x: r.left + scrollX, y: r.top + scrollY, vx: r.left, vy: r.top, iw: innerWidth, ih: innerHeight, w: r.width, h: r.height });
      }
      return res;
    })()`);
    for (const m of list ?? []) {
      try {
        if (m.data) {
          const mm = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(m.data);
          if (mm) {
            out.set(m.id, { type: mm[1], body: Buffer.from(mm[2], "base64") });
            continue;
          }
        }
        // 全部が画面の中なら、画面をそのまま撮る（resize を起こさない）。外にかかるなら、文書ごとに一度だけ広げて撮る
        const inView = m.vx >= 0 && m.vy >= 0 && m.vx + m.w <= m.iw && m.vy + m.h <= m.ih;
        const off = tab.offShots;
        if (off.doc !== tab.docSeq) { off.doc = tab.docSeq; off.m.clear(); }
        if (!inView && off.m.has(m.id)) { out.set(m.id, off.m.get(m.id)!); continue; }
        const r = await this.page<{ data: string }>("Page.captureScreenshot", {
          format: "jpeg",
          quality: 80,
          captureBeyondViewport: !inView,
          clip: { x: m.x, y: m.y, width: Math.min(m.w, 2000), height: Math.min(m.h, 2000), scale: 1 },
        });
        const shot = { type: "image/jpeg", body: Buffer.from(r.data, "base64") };
        out.set(m.id, shot);
        if (!inView) off.m.set(m.id, shot);
      } catch {
        /* 撮れなければ、今までどおり空のまま */
      }
    }
    return out;
  }

  /**
   * 読むモード用: 画像 1 つを、サーバーのブラウザ（このタブのページ）の中で取る（`Network.loadNetworkResource`。
   * ページと同じ Cookie・キャッシュ。中身は IO.read で読む。Cookie は外へ出ない）。maxBytes を超えたら止めて null
   */
  async loadResource(url: string, maxBytes: number): Promise<{ type: string; body: Buffer } | null> {
    const frameId = this.targetId;
    if (!frameId || !/^https?:/i.test(url)) return null;
    const r = await this.page<{ resource: { success: boolean; httpStatusCode?: number; stream?: string; headers?: Record<string, string> } }>("Network.loadNetworkResource", {
      frameId,
      url,
      options: { disableCache: false, includeCredentials: true },
    });
    const res = r.resource;
    if (!res.success || !res.stream || (res.httpStatusCode && res.httpStatusCode >= 400)) {
      if (res.stream) await this.page("IO.close", { handle: res.stream }).catch(() => {});
      return null;
    }
    const type = (Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "").split(";")[0].trim().toLowerCase();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const c = await this.page<{ data: string; eof: boolean; base64Encoded?: boolean }>("IO.read", { handle: res.stream, size: 512 * 1024 });
        const b = Buffer.from(c.data, c.base64Encoded ? "base64" : "utf8");
        size += b.length;
        if (size > maxBytes) return null;
        chunks.push(b);
        if (c.eof) break;
      }
    } finally {
      await this.page("IO.close", { handle: res.stream }).catch(() => {});
    }
    return { type, body: Buffer.concat(chunks) };
  }

  /**
   * ネットワークで見た URL から、BOOTH の「BLM で DL」の要求を拾い、サーバーで落とす（noteBlmRequest）。
   */
  private noteOpenLink(url: string | undefined): void {
    if (blmDelegate?.active()) {
      // BLM に任せる設定: 「BLM で DL」の要求を見たら、ファイルの大きさだけ先に調べておき（probeBoothFile）、
      // 302 の行き先（`booth-library-manager://…`）を、このサーバーの OS で開く（BLM が受ける）
      const dm = url ? /^https:\/\/booth\.pm\/downloadables\/(\d+)\/deeplink/i.exec(url) : null;
      if (dm && Date.now() - this.blmProbeAt > 10_000) {
        this.blmProbeAt = Date.now();
        this.blmProbe = this.probeBoothFile(dm[1]).catch(() => null);
      }
      if (url && url.length <= 8000 && /^booth-library-manager:\/\//i.test(url) && Date.now() - this.blmLaunchedAt > 5_000) {
        this.blmLaunchedAt = Date.now();
        const probe = this.blmProbe;
        this.blmProbe = null;
        blmDelegate.launch(url, probe);
      }
      return;
    }
    this.noteBlmRequest(url);
    // 端末の BLM へは渡さない（BLM なしで落とすため。二重に落とさない）。openLink は常に null
  }
  private blmLaunchedAt = 0;
  private blmProbeAt = 0;
  private blmProbe: Promise<number | null> | null = null;
  /** 大きさを調べている最中（このあいだに始まったダウンロードは、調べるためのもの） */
  private probing: ((url: string) => void) | null = null;

  /** BLM の deeplink の要求を見た品（downloadable id）。同じ要求が 302 で重ねて来ても 1 回だけ落とす */
  private blmSeen = new Map<string, number>();

  /**
   * 「BLM で DL」を押すと、ブラウザは `booth.pm/downloadables/<id>/deeplink`（→ 302 で BLM のスキーム）を
   * 要求する。BLM が無くても落とせるように、同じファイルを普通のダウンロードとして別の窓で落とす
   * （サーバーのブラウザのログインのまま。押した 1 件だけ・Cookie は取り出さない・自動の巡回なし）
   */
  private noteBlmRequest(url: string | undefined): void {
    const m = url ? /^https:\/\/booth\.pm\/downloadables\/(\d+)\/deeplink/i.exec(url) : null;
    if (!m) return;
    const now = Date.now();
    if (now - (this.blmSeen.get(m[1]) ?? 0) < 10_000) return;
    this.blmSeen.set(m[1], now);
    void this.downloadBoothFile(m[1]).catch((e) =>
      reportLog("system", `[Browser] BOOTH download failed: ${e instanceof Error ? e.message : String(e)}`, "error"),
    );
  }

  /** `booth.pm/downloadables/<id>` を別の窓で開いて落とさせ（ダウンロードは onEvent が受ける）、窓を閉じる */
  async downloadBoothFile(downloadableId: string): Promise<void> {
    const cdp = this.cdp;
    if (!cdp || !/^\d+$/.test(downloadableId)) throw new BrowserNotRunningError();
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
      url: `https://booth.pm/downloadables/${downloadableId}`,
      newWindow: true,
    });
    await new Promise((r) => setTimeout(r, 15_000));
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
  }

  /**
   * ファイルの大きさだけ先に調べる: `booth.pm/downloadables/<id>` を別の窓で開き、ブラウザが始めたダウンロードの URL を
   * ブラウザの Cookie 付きで 1 回だけ GET して、ヘッダー（content-length）を読んだら本体は読まずに閉じる。
   * 取れなければ null（総量なしの動くバーにする）
   */
  async probeBoothFile(downloadableId: string): Promise<number | null> {
    const cdp = this.cdp;
    if (!cdp || !/^\d+$/.test(downloadableId)) return null;
    let targetId: string | null = null;
    try {
      const got = new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 20_000);
        this.probing = (u) => {
          clearTimeout(timer);
          resolve(u);
        };
      });
      ({ targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: `https://booth.pm/downloadables/${downloadableId}`, newWindow: true }));
      const dlUrl = await got;
      if (!dlUrl) return null;
      const abort = new AbortController();
      const res = await fetch(dlUrl, { headers: await this.requestHeaders(dlUrl), redirect: "follow", signal: abort.signal });
      const len = Number(res.headers.get("content-length") ?? 0);
      abort.abort();
      return res.ok && len > 0 ? len : null;
    } finally {
      this.probing = null;
      if (targetId) await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  }

  /** ブラウザの Cookie・UA を付けたヘッダー（ダウンロードを落とすときと同じ） */
  private async requestHeaders(url: string): Promise<Record<string, string>> {
    const cdp = this.cdp;
    if (!cdp) throw new BrowserNotRunningError();
    const { cookies } = await cdp.send<{ cookies: { name: string; value: string; domain: string; path: string }[] }>("Storage.getCookies");
    const u = new URL(url);
    const cookie = cookies
      .filter((c) => {
        const d = c.domain.replace(/^\./, "");
        return (u.hostname === d || u.hostname.endsWith("." + d)) && u.pathname.startsWith(c.path || "/");
      })
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const { userAgent } = await cdp.send<{ userAgent: string }>("Browser.getVersion");
    return { ...(cookie ? { cookie } : {}), "user-agent": userAgent };
  }

  /** 読むモード用: ネットワークの見張り（外部アプリの deeplink を捕まえる）を入れる。一度だけ */
  async watchExternalLinks(): Promise<void> {
    const tab = this.t();
    if (tab.netWatching) return;
    tab.netWatching = true;
    try {
      await this.page("Network.enable");
    } catch (e) {
      tab.netWatching = false;
      throw e;
    }
  }

  /**
   * 読むモード用: 遅延読み込みの画像（スクロールして近づくまで読み込まれない）を読み込ませるため、
   * ページを下までなぞってから元の位置へ戻す（`loading="lazy"` は eager にする）。上限は約 6 秒・画像は最大 2.5 秒待つ。
   * 変化の知らせでの取り直しでは行わない（なぞりで起きる変化がまた取り直しを呼ぶのを避ける）
   */
  private async loadLazyContent(): Promise<void> {
    await this.evaluate(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const x0 = window.scrollX, y0 = window.scrollY;
      document.querySelectorAll('img[loading="lazy"], iframe[loading="lazy"]').forEach((e) => { try { e.loading = "eager"; } catch (_) {} });
      const height = () => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
      const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
      const t0 = Date.now();
      for (let y = 0, n = 0; y < height() && n < 60 && Date.now() - t0 < 6000; y += step, n++) { window.scrollTo(0, y); await sleep(110); }
      window.scrollTo(0, height());
      const t1 = Date.now();
      while (Date.now() - t1 < 2500) { if ([...document.images].every((i) => i.complete)) break; await sleep(100); }
      window.scrollTo(x0, y0);
      return true;
    })()`);
  }

  /**
   * 読むモード用: 要素に印（`data-ubn`。開いた Shadow DOM の中も）を付けてから撮る。
   * 画面の静的なコピーの要素と、ここ（サーバーのページ）の要素を結ぶため。画面で押された要素の印を
   * clickAnnotated などに渡すと、同じ要素を操作できる。**印は安定**（一度付けた要素は、取り直しても同じ印。
   * 画面はこれを手がかりにコピーを差分で直す）。印を付ける変化は変化の通知（domSeq）に数えない
   */
  private async annotateElements(): Promise<{ sc: Record<string, string>; form: FormState }> {
    return this.evaluate<{ sc: Record<string, string>; form: FormState }>(`(() => {
      window.__ubC = window.__ubC || 0;
      const seen = new Set();
      const walk = (root) => {
        for (const el of root.querySelectorAll("*")) {
          let v = el.getAttribute("data-ubn");
          // 付いている印は残す（取り直しても同じ要素は同じ印）。無い要素・複製で重なった印だけ新しい番号
          if (v === null || seen.has(v)) { v = String(++window.__ubC); el.setAttribute("data-ubn", v); }
          seen.add(v);
          // ページの中のスクロール欄（MDN の左の目次など）の位置。静的なコピーでは先頭に戻るので、印で渡す。
          // Shadow DOM の持ち主にも印（data-ub-sr）を付け、読むモードが中へ降りる手がかりにする
          if (el.scrollTop || el.scrollLeft) {
            const p = Math.round(el.scrollLeft) + "," + Math.round(el.scrollTop);
            if (el !== document.scrollingElement && el !== document.body && el.getAttribute("data-ub-scroll") !== p) el.setAttribute("data-ub-scroll", p);
          } else if (el.hasAttribute("data-ub-scroll")) el.removeAttribute("data-ub-scroll");
          // 入力欄・選択欄・チェックの今の値（ページの JS が入れた値は属性に無く、MHTML に入らない。BOOTH の一覧の「カテゴリ」が
          // 「指定なし」に見えた。12-03）。属性と違うときだけ、印（data-ubn）ごとに戻り値で返す。サーバーのページの DOM には
          // 書かない（属性にすると、ページの記録用スクリプト＝セッションリプレイなどから入力した値が見えるため）。
          // パスワード・ファイル・カード・ワンタイムコードの欄と、文字を伏せて見せる欄は写さない
          const tag = el.localName;
          if (tag === "input" || tag === "textarea" || tag === "select") {
            const f = {};
            if (tag === "select") { if (!el.multiple) { const d = [...el.options].findIndex((o) => o.defaultSelected); if (el.selectedIndex !== (d < 0 ? (el.size > 1 ? -1 : 0) : d)) f.s = el.selectedIndex; } }
            else if (el.type === "checkbox" || el.type === "radio") { if (el.checked !== el.defaultChecked) f.c = el.checked; }
            else if (el.value !== el.defaultValue && el.type !== "password" && el.type !== "file" && !/(^|\s)(cc-|one-time-code|current-password|new-password)/.test(el.autocomplete || "") && !/^(disc|circle|square)$/.test(getComputedStyle(el).webkitTextSecurity || "")) f.v = el.value.slice(0, 20000);
            if (Object.keys(f).length) form[v] = f;
          }
          if (!!el.shadowRoot !== el.hasAttribute("data-ub-sr")) el.shadowRoot ? el.setAttribute("data-ub-sr", "") : el.removeAttribute("data-ub-sr");
          // 独自の部品（名前に - を含む）が定義済みかどうか。静的なコピーではスクリプトが無く、全部「未定義」になって
          // :not(:defined) の仮の見た目が当たるので、元で未定義だったものだけ印を付け、読むモードの CSS で :defined をこれに置き換える
          if (el.localName.includes("-")) {
            const undef = !customElements.get(el.localName);
            if (undef !== el.hasAttribute("data-ub-undef")) undef ? el.setAttribute("data-ub-undef", "") : el.removeAttribute("data-ub-undef");
          }
          if (el.shadowRoot) {
            // Shadow DOM の中の <style>・adoptedStyleSheets は MHTML に入らない（Blink が落とす）。中身を集めて返し、
            // 持ち主に印（data-ub-sc）を付ける。読むモードが宣言的 Shadow DOM の先頭へ <style> として戻す
            const sr = el.shadowRoot;
            let css = "";
            for (const st of sr.querySelectorAll("style")) css += st.textContent + "\\n";
            try { for (const sh of sr.adoptedStyleSheets) for (const r of sh.cssRules) css += r.cssText + "\\n"; } catch (_) {}
            if (css.trim() && total < 4000000) {
              let h = 5381;
              for (let i = 0; i < css.length; i++) h = ((h * 33) ^ css.charCodeAt(i)) >>> 0;
              const key = h.toString(36) + css.length.toString(36);
              if (!(key in sc)) { sc[key] = css; total += css.length; }
              if (el.getAttribute("data-ub-sc") !== key) el.setAttribute("data-ub-sc", key);
            } else if (el.hasAttribute("data-ub-sc")) el.removeAttribute("data-ub-sc");
            walk(sr);
          }
        }
      };
      const sc = {};
      const form = {};
      let total = 0;
      walk(document);
      // CSS の順番: MHTML は <style> を全部 <head> の先頭へ（cid: の link として）移し、<link> はその場に残すので、
      // 後勝ちの順が入れ替わる。<link> ごとに「前にある <style> の数」を印にして、読むモードで元の順に並べ直す
      let inl = 0;
      for (const s of document.styleSheets) {
        const n = s.ownerNode;
        if (!n) continue;
        if (n.tagName === "LINK") { if (n.getAttribute("data-ub-sheet") !== String(inl)) n.setAttribute("data-ub-sheet", String(inl)); }
        else inl++;
      }
      if (document.documentElement.getAttribute("data-ub-sheets") !== String(inl)) document.documentElement.setAttribute("data-ub-sheets", String(inl));
      if (window.__ubMo) window.__ubMo.takeRecords();
      return { sc, form };
    })()`);
  }

  /** 読むモード用: 画面で押された要素（印 `data-ubn`）を、サーバーのページで押す（マウスの一連の動きと click） */
  async clickAnnotated(id: number): Promise<boolean> {
    if (!Number.isInteger(id) || id < 0 || id > 5_000_000) return false;
    return this.evaluate<boolean>(`((id) => {
      const find = (root) => {
        const el = root.querySelector('[data-ubn="' + id + '"]');
        if (el) return el;
        for (const h of root.querySelectorAll("*")) { if (h.shadowRoot) { const r = find(h.shadowRoot); if (r) return r; } }
        return null;
      };
      const el = find(document);
      if (!el) return false;
      try { el.scrollIntoView({ block: "nearest" }); } catch (_) {}
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
      const fire = (type, C) => { try { el.dispatchEvent(new C(type, o)); } catch (_) {} };
      fire("pointerover", PointerEvent); fire("mouseover", MouseEvent); fire("pointerdown", PointerEvent); fire("mousedown", MouseEvent);
      try { el.focus && el.focus({ preventScroll: true }); } catch (_) {}
      fire("pointerup", PointerEvent); fire("mouseup", MouseEvent);
      if (typeof el.click === "function") el.click(); else fire("click", MouseEvent);
      return true;
    })(${id})`);
  }

  /**
   * 読むモード用: 画面（静的なコピー）で起きた操作を、サーバーのページの同じ要素へ送る（印 `data-ubn` で結ぶ）。
   * hover は CDP の本物のマウス移動（JS の mouseenter・CSS の :hover が本物と同じに動く）、入力は値を入れて
   * input／change を発火（React などにも届く）、キーは keydown／keyup、フォーカス、スクロール、チェック。
   * フォームの送信は、値を入れてサーバーのページで本物の送信をする（POST・ログイン・CSRF・リダイレクトもサーバー側）。
   * 値は backend では持たず（記録せず）、そのままページへ渡す
   */
  async readEvents(events: ReadEvent[]): Promise<void> {
    for (const ev of events) {
      try {
        if (ev.t === "hover") await this.hoverElement(ev.id);
        else await this.evaluate(`(${READ_EVENT_SCRIPT})(${JSON.stringify(ev)})`);
      } catch {
        /* 要素が無くなった・ページが変わった。次の操作へ */
      }
    }
  }

  private async hoverElement(id: number | null): Promise<void> {
    if (id === null) {
      await this.page("Input.dispatchMouseEvent", { type: "mouseMoved", x: -5, y: -5, button: "none" });
      return;
    }
    if (!Number.isInteger(id) || id < 0) return;
    const at = await this.evaluate<{ x: number; y: number } | null>(`((id) => {
      const find = (root) => { const el = root.querySelector('[data-ubn="' + id + '"]'); if (el) return el; for (const h of root.querySelectorAll("*")) { if (h.shadowRoot) { const r = find(h.shadowRoot); if (r) return r; } } return null; };
      const el = find(document);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
      const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
      return { x, y };
    })(${id})`);
    if (at) await this.page("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none" });
  }

  /**
   * 読むモード用: サーバーのページの表示幅を、画面の読むモードの幅に合わせる（幅で切り替わる JS・CSS
   * ＝ハンバーガーメニューの出し分けなどが、画面の幅のとおりになる）。映像を受けていないあいだだけ使い、
   * 映像に戻すときは画面が大きさを合わせ直す。変えたら描き直しを少し待つ
   */
  async setReadViewport(width: number, height: number, scrollbars = true): Promise<void> {
    const w = Math.max(240, Math.min(3000, Math.round(width)));
    const h = Math.max(240, Math.min(3000, Math.round(height)));
    // 画面の端末のスクロールバーが幅を取らない（スマホ・Mac）なら、サーバーのページもスクロールバーを隠す。
    // 隠さないと、サーバーの中身はスクロールバーの分（15px）狭く描かれ、読む側と位置がずれる（12-03）
    const changed = await this.setScrollbarsHidden(!scrollbars).catch(() => false);
    const cur = this.viewport;
    if (cur.width === w && cur.height === h) {
      if (changed) await new Promise((r) => setTimeout(r, 400));
      return;
    }
    this.viewport = { width: w, height: h };
    await this.applyViewport();
    await new Promise((r) => setTimeout(r, 400));
  }

  /**
   * 読むモード用: このページの DOM が変わったら知らせる見張りを入れる（MutationObserver を 0.8 秒ずつまとめて
   * `__ubDom` に知らせ、domSeq が進む）。読むモードが取りに来たときだけ入れ、このあとの移動先にも入る。
   * 映像だけで使っているページには入れない
   */
  async watchDom(): Promise<void> {
    const tab = this.t();
    if (tab.watching) return;
    tab.watching = true;
    const source = `(() => { if (window.__ubObs) return; let t = 0; const n = () => { if (t) return; t = setTimeout(() => { t = 0; try { window.__ubDom && window.__ubDom("1"); } catch (e) {} }, 800); }; const start = () => { try { window.__ubMo = new MutationObserver(n); window.__ubMo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true }); window.__ubObs = 1; } catch (e) {} }; if (document.documentElement) start(); else document.addEventListener("DOMContentLoaded", start); })();`;
    try {
      await this.page("Runtime.enable");
      await this.page("Runtime.addBinding", { name: "__ubDom" });
      await this.page("Page.addScriptToEvaluateOnNewDocument", { source });
      await this.page("Runtime.evaluate", { expression: source });
    } catch (e) {
      tab.watching = false;
      throw e;
    }
  }

  /** いまのページで式を評価して値を返す（Claude の道具が読む・押す場所を探すのに使う） */
  async evaluate<T>(expression: string): Promise<T> {
    const r = await this.page<{ result: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
    );
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "evaluate failed");
    }
    return r.result.value as T;
  }

  /** いまの画面の絵（JPEG） */
  async screenshot(): Promise<Buffer> {
    const r = await this.page<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 70 });
    return Buffer.from(r.data, "base64");
  }

  async history(delta: -1 | 1) {
    const h = await this.page<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory");
    const entry = h.entries[h.currentIndex + delta];
    if (entry) await this.page("Page.navigateToHistoryEntry", { entryId: entry.id });
  }

  async reload() {
    await this.page("Page.reload");
  }

  /** スクロールバーを隠す・戻す。変えたら true */
  private async setScrollbarsHidden(hidden: boolean): Promise<boolean> {
    const tab = this.t();
    if (!this.sessionId || (tab.scrollbarsHidden ?? false) === hidden) return false;
    // 先に書く（隠す・出すの依頼が重なったとき、後の依頼が「もうそうなっている」と見誤らないように）。失敗したら戻す
    tab.scrollbarsHidden = hidden;
    try {
      await this.page("Emulation.setScrollbarsHidden", { hidden });
    } catch (e) {
      if (tab.scrollbarsHidden === hidden) tab.scrollbarsHidden = !hidden;
      throw e;
    }
    return true;
  }

  async resize(width: number, height: number) {
    // 映像はサーバーの絵そのものなので、スクロールバーを見せる
    await this.setScrollbarsHidden(false).catch(() => false);
    const w = Math.max(320, Math.min(2560, Math.round(width)));
    const h = Math.max(240, Math.min(1600, Math.round(height)));
    if (w === this.viewport.width && h === this.viewport.height) return;
    this.viewport = { width: w, height: h };
    await this.applyViewport();
    // 絵の大きさの上限も合わせ直す（そのままだと古い大きさで縮められる）
    if (this.sessionId) {
      await this.page("Page.stopScreencast");
      await this.page("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: w, maxHeight: h, everyNthFrame: 1 });
    }
  }

  async input(events: BrowserInputEvent[]) {
    for (const e of events) {
      switch (e.type) {
        case "mouseDown":
        case "mouseUp":
        case "mouseMove": {
          const button = e.type === "mouseMove" ? "none" : (e.button ?? "left");
          await this.page("Input.dispatchMouseEvent", {
            type: e.type === "mouseDown" ? "mousePressed" : e.type === "mouseUp" ? "mouseReleased" : "mouseMoved",
            x: e.x,
            y: e.y,
            button,
            buttons: e.type === "mouseDown" ? 1 : 0,
            clickCount: e.type === "mouseMove" ? 0 : (e.clickCount ?? 1),
          });
          break;
        }
        case "wheel":
          await this.page("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x: e.x,
            y: e.y,
            deltaX: e.deltaX,
            deltaY: e.deltaY,
          });
          break;
        case "text":
          if (e.text) await this.page("Input.insertText", { text: e.text });
          break;
        case "key": {
          const modifiers = (e.alt ? 1 : 0) | (e.ctrl ? 2 : 0) | (e.meta ? 4 : 0) | (e.shift ? 8 : 0);
          const special = KEYS[e.key];
          const lower = e.key.length === 1 ? e.key.toLowerCase() : "";
          const command = (e.ctrl || e.meta) && lower ? EDIT_COMMANDS[lower] : undefined;
          const base = special
            ? { key: e.key, code: special.code, windowsVirtualKeyCode: special.vk }
            : { key: e.key, code: lower ? `Key${lower.toUpperCase()}` : e.key, windowsVirtualKeyCode: lower ? lower.toUpperCase().charCodeAt(0) : 0 };
          await this.page("Input.dispatchKeyEvent", {
            type: special?.text ? "keyDown" : "rawKeyDown",
            modifiers,
            ...base,
            ...(special?.text ? { text: special.text, unmodifiedText: special.text } : {}),
            ...(command ? { commands: [command] } : {}),
          });
          await this.page("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...base });
          break;
        }
      }
    }
  }

  /**
   * ブラウザが落とそうとしたものを、ブラウザの Cookie を付けてこちらで落とす。
   * 途中は `<名前>.part` に書き、終わってから名前を付ける（途中のものを取り込ませない）
   */
  private async fetchDownload(guid: string, url: string, suggested: string): Promise<BrowserDownload> {
    const name0 = path.basename(suggested) || "download";
    const ext = path.extname(name0);
    const stem = path.basename(name0, ext);
    let name = name0;
    for (let i = 1; fs.existsSync(path.join(downloadsDir(), name)) || [...this.downloads.values()].some((d) => d.name === name && d.state === "inProgress"); i++) {
      name = `${stem} (${i})${ext}`;
    }
    const entry: BrowserDownload = { name, state: "inProgress", receivedBytes: 0, totalBytes: 0, url, id: guid, startedAt: Date.now() };
    this.downloads.set(guid, entry);
    const abort = new AbortController();
    this.downloadAborts.set(guid, abort);
    reportLog("system", `[Browser] download started: ${name}`);
    const part = path.join(downloadsDir(), `${name}.part`);
    try {
      const cdp = this.cdp;
      if (!cdp) throw new BrowserNotRunningError();
      if (/^data:/i.test(url)) {
        // サイトが JS で作るファイル（data: の URL）。ここで戻して書く（blob: は、サーバーのブラウザが
        // ダウンロードの知らせを出さなかったので扱えていない）
        const buf = decodeDataUrl(url);
        fs.mkdirSync(downloadsDir(), { recursive: true });
        await fs.promises.writeFile(part, buf);
        entry.totalBytes = buf.length;
        entry.receivedBytes = buf.length;
      } else {
        const { cookies } = await cdp.send<{ cookies: { name: string; value: string; domain: string; path: string }[] }>("Storage.getCookies");
        const u = new URL(url);
        const cookie = cookies
          .filter((c) => {
            const d = c.domain.replace(/^\./, "");
            return (u.hostname === d || u.hostname.endsWith("." + d)) && u.pathname.startsWith(c.path || "/");
          })
          .map((c) => `${c.name}=${c.value}`)
          .join("; ");
        const { userAgent } = await cdp.send<{ userAgent: string }>("Browser.getVersion");
        const res = await fetch(url, {
          headers: { ...(cookie ? { cookie } : {}), "user-agent": userAgent, ...(this.url.startsWith("http") ? { referer: this.url } : {}) },
          redirect: "follow",
          signal: abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        entry.totalBytes = Number(res.headers.get("content-length") ?? 0);
        fs.mkdirSync(downloadsDir(), { recursive: true });
        const out = fs.createWriteStream(part);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          entry.receivedBytes += value.length;
          if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
        }
        await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
      }
      await fs.promises.rename(part, path.join(downloadsDir(), name));
      entry.state = "completed";
      reportLog("system", `[Browser] download completed: ${name} (${entry.receivedBytes} bytes)`);
      // 設定で選んでいれば、zip はそのまま展開する（zip は残す。消すと取り込み直しができない）。
      // 進み具合は「裏の仕事」に出る。失敗しても落としたことは成功のまま
      if (/\.zip$/i.test(name) && readBrowserSettings().autoExtractZip) {
        void extractZip(name)
          .then((dir) => reportLog("system", `[Browser] extracted: ${name} -> ${dir}`))
          .catch((e) => reportLog("system", `[Browser] extract failed: ${name}: ${e instanceof Error ? e.message : String(e)}`, "error"));
      }
    } catch (e) {
      entry.state = "canceled";
      fs.rmSync(part, { force: true });
      reportLog("system", `[Browser] download failed: ${name}: ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      this.downloadAborts.delete(guid);
      // 終わったものはフォルダの中身から並べる（listDownloads）。失敗は少しの間だけ残す
      setTimeout(() => this.downloads.delete(guid), entry.state === "completed" ? 0 : 60000);
    }
    return entry;
  }

  /**
   * 外のアプリ（BLM）が落とす物を、ダウンロード一覧へ出す（unibridge の画面だけで進み具合が分かるように）。
   * 終わったものは 5 分、失敗したものは 5 分残す
   */
  /** name が空のうちは、画面が「BLM でダウンロード中」と出す（名前が分かったら update で入れる） */
  trackExternal(name: string): { update(received: number, total?: number, name?: string): void; done(): void; fail(): void } {
    const id = `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const entry: BrowserDownload = { name, state: "inProgress", receivedBytes: 0, totalBytes: 0, id, startedAt: Date.now(), external: true };
    this.downloads.set(id, entry);
    const finish = (state: "completed" | "canceled") => {
      entry.state = state;
      setTimeout(() => this.downloads.delete(id), 300_000);
    };
    return {
      update: (received, total, name) => {
        if (name) entry.name = name;
        entry.receivedBytes = received;
        if (total != null) entry.totalBytes = total;
      },
      done: () => finish("completed"),
      fail: () => finish("canceled"),
    };
  }

  /** 落としている途中のものと、失敗したもの（少しの間だけ）。フォルダは読まない（裏の仕事の一覧用） */
  activeDownloads(): BrowserDownload[] {
    return [...this.downloads.values()].filter((d) => d.state !== "completed");
  }

  /** 落としている途中のものを止める。無ければ false */
  cancelDownload(id: string): boolean {
    const abort = this.downloadAborts.get(id);
    if (!abort) return false;
    abort.abort();
    return true;
  }

  /** 落としたもの（途中のものを含む）。落とし終えたものはフォルダの中身から作る */
  listDownloads(): BrowserDownload[] {
    // 落としている途中のものと、失敗したもの（少しの間だけ残る）
    const inProgress = [...this.downloads.values()].filter((d) => d.state !== "completed" || d.external);
    let files: BrowserDownload[] = [];
    try {
      files = fs
        .readdirSync(downloadsDir(), { withFileTypes: true })
        .filter((e) => e.isFile() && !e.name.endsWith(".crdownload") && !e.name.endsWith(".part"))
        .map((e) => {
          const st = fs.statSync(path.join(downloadsDir(), e.name));
          return { name: e.name, state: "completed" as const, receivedBytes: st.size, totalBytes: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .map(({ mtime: _mtime, ...d }) => d);
    } catch {
      // まだ一度も落としていない
    }
    return [...inProgress, ...files.filter((f) => !inProgress.some((d) => d.name === f.name))];
  }

  /**
   * 今のタブのページへ送る。ページが付いていなければ（起こし直し・ページの入れ替えの合間）先に付ける。
   * Chromium が動いていないときだけ BrowserNotRunningError（起こすのは start を呼ぶ側）
   */
  private async page<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.cdp) throw new BrowserNotRunningError();
    if (!this.sessionId) await this.ensureTab();
    if (!this.cdp || !this.sessionId) throw new BrowserNotRunningError();
    return this.cdp.send<T>(method, params, this.sessionId);
  }
}

/** `data:[<mime>][;base64],<data>` の中身 */
export function decodeDataUrl(url: string): Buffer {
  const i = url.indexOf(",");
  if (i < 0) throw new Error("bad data url");
  const meta = url.slice(5, i);
  const body = url.slice(i + 1);
  return /;base64$/i.test(meta) ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body), "utf8");
}

/**
 * アドレス欄の文字を URL にする（アドレス欄の慣習どおり）。
 * - `://` を含む・`about:` などの印があるものはそのまま（http / https 以外は後で断る）
 * - ホスト名の形（点を含む・localhost・IP、`:ポート` 付きも）は頭に付ける。手元は http、ほかは https
 * - それ以外は検索
 * ★`localhost:8765` を「localhost: という種類」と読んで断っていた
 */
export function toUrl(raw: string): string {
  const text = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  if (/^(about|data|file|javascript|chrome|view-source|blob):/i.test(text)) return text;
  const host = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\]|[^\s/:?#]+\.[^\s/:?#]+)(:\d+)?([/?#]\S*)?$/i.exec(text);
  if (host) {
    const local = /^(localhost|127\.|10\.|192\.168\.|\[)/i.test(text);
    return `${local ? "http" : "https"}://${text}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

export class BrowserNotRunningError extends Error {
  constructor() {
    super("The browser is not running");
  }
}

export class BrowserUrlError extends Error {
  constructor(public protocol: string) {
    super(`Only http and https can be opened (${protocol})`);
  }
}

export const browserSession = new BrowserSession();

// backend が止まるときは Chromium も止める（SIGTERM・SIGINT では "exit" だけでは呼ばれない）
process.on("exit", () => {
  void browserSession.stop();
});
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => {
    void browserSession.stop();
    process.kill(process.pid, sig);
  });
}
