import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { codexEvents, type AgentEvent } from "./agent-events.js";

type Frame = Record<string, unknown>;
const object = (v: unknown): Frame => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Frame : {};

/** One app-server process and its thread. Unknown server requests are refused. */
export class CodexDriver {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, { resolve: (value: Frame) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private sequence = 0;
  private thread = "";
  private turn = "";
  private closed = false;
  private interruptRequested = false;
  get process(): ChildProcessWithoutNullStreams { return this.child; }

  constructor(private readonly onEvent: (event: AgentEvent) => void, private readonly options: { bin?: string; env?: NodeJS.ProcessEnv; guardedMcp?: boolean; onServerRequest?: (method: string, params: Frame) => void } = {}) {
    this.child = spawn(options.bin ?? process.env.CODEX_BIN ?? "codex", ["app-server"], {
      env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"],
    });
    // Drain stderr, but do not surface it to the UI: it can contain private paths or credentials.
    this.child.stderr.resume();
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      try { const frame = object(JSON.parse(line)); if (frame.id !== undefined && typeof frame.method === "string") options.onServerRequest?.(frame.method, object(frame.params)); this.receive(frame); } catch { this.fail(new Error("Invalid Codex response")); }
    });
    this.child.on("error", (error) => this.fail(error));
    this.child.on("close", () => this.fail(new Error("Codex process exited")));
  }

  private send(frame: Frame): void {
    if (this.closed || !this.child.stdin.writable) throw new Error("Codex process is closed");
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  private request(method: string, params: Frame): Promise<Frame> {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out`));
      }, 30_000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private receive(frame: Frame): void {
    if (typeof frame.id === "number" && !frame.method) {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(frame.id);
      if (frame.error) pending.reject(new Error(String(object(frame.error).message ?? "Codex request failed")));
      else pending.resolve(object(frame.result));
      return;
    }
    if (frame.id !== undefined && typeof frame.method === "string") {
      const p = object(frame.params);
      const schema = object(p.requestedSchema);
      if (this.options.guardedMcp && frame.method === "mcpServer/elicitation/request" && p.serverName === "unibridge" && p.mode === "form" && typeof p.message === "string" && /^Allow the unibridge MCP server to run tool "[a-zA-Z0-9_]+"\?$/.test(p.message) && schema.type === "object" && Object.keys(object(schema.properties)).length === 0 && !schema.required) {
        // The MCP process itself asks the user before it performs any operation.
        this.send({ id: frame.id, result: { action: "accept", content: {} } });
        return;
      }
      // Until the UI can display and answer Codex's own requests, never approve implicitly.
      this.send({ id: frame.id, error: { code: -32601, message: "This request is not supported" } });
      return;
    }
    const params = object(frame.params);
    if (frame.method === "turn/started") {
      const id = object(params.turn).id;
      if (typeof id === "string") this.turn = id;
      if (this.interruptRequested && this.turn) void this.interrupt().catch(() => {});
    }
    if (frame.method === "turn/completed") this.turn = "";
    for (const event of codexEvents(frame)) this.onEvent(event);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async start(cwd: string, resumeId?: string, config?: Frame): Promise<string> {
    await this.request("initialize", { clientInfo: { name: "unibridge", title: "unibridge", version: "1" } });
    this.send({ method: "initialized" });
    const params = { cwd, approvalPolicy: "untrusted", sandbox: "read-only", ...(config ? { config } : {}), ...(resumeId ? { threadId: resumeId } : {}) };
    const result = await this.request(resumeId ? "thread/resume" : "thread/start", params);
    if (result.approvalPolicy !== "untrusted" || object(result.sandbox).type !== "readOnly") throw new Error("Codex did not apply the requested permissions");
    const thread = object(result.thread);
    if (typeof thread.id !== "string" || !thread.id || (resumeId && thread.id !== resumeId)) throw new Error("Codex returned the wrong thread");
    if (typeof thread.cwd !== "string" || path.resolve(thread.cwd) !== path.resolve(cwd)) throw new Error("Codex returned the wrong working directory");
    this.thread = thread.id;
    return this.thread;
  }

  async listModels(): Promise<{ id: string; name: string }[]> {
    await this.request("initialize", { clientInfo: { name: "unibridge", title: "unibridge", version: "1" } });
    this.send({ method: "initialized" });
    const result = await this.request("model/list", { limit: 100 });
    return (Array.isArray(result.data) ? result.data : []).map(object).filter((v) => typeof v.model === "string" && typeof v.displayName === "string" && v.hidden !== true).map((v) => ({ id: v.model as string, name: v.displayName as string }));
  }

  async sendMessage(text: string, images: { mime: string; data: string }[] = [], model?: string): Promise<void> {
    if (!this.thread) throw new Error("Codex thread is not started");
    await this.request("turn/start", { threadId: this.thread, input: [{ type: "text", text }, ...images.map((image) => ({ type: "image", url: `data:${image.mime};base64,${image.data}` }))], ...(model ? { model } : {}) });
  }

  async interrupt(): Promise<void> {
    if (!this.thread || !this.turn) { this.interruptRequested = true; return; }
    this.interruptRequested = false;
    await this.request("turn/interrupt", { threadId: this.thread, turnId: this.turn });
  }

  close(): void {
    this.fail(new Error("Codex process closed"));
    this.child.kill();
  }
}
