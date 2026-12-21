import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import fs from "node:fs";
import path from "node:path";
import type { AgentEvent } from "./agent-events.js";

type Frame = Record<string, unknown>;
const object = (v: unknown): Frame => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Frame : {};
export type AcpMcpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
export type AcpPermission = { toolCall: Frame; options: { optionId: string; name: string; kind: string }[] };

/** Use the same executable for discovery and conversations. */
export function resolveAgyBin(): string {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || (process.env.USERPROFILE && path.join(process.env.USERPROFILE, "AppData", "Local"));
    if (local) {
      const installed = path.join(local, "agy", "bin", "agy.exe");
      if (fs.existsSync(installed)) return installed;
    }
  }
  return "agy";
}

/** ACP driver. Server requests are denied until a caller supplies an explicit approval handler. */
export class AgyDriver {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, { resolve: (v: Frame) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;
  private session = "";
  private loading = false;
  private closed = false;
  get process(): ChildProcessWithoutNullStreams { return this.child; }
  constructor(private readonly onEvent: (event: AgentEvent) => void, private readonly options: { bin?: string; env?: NodeJS.ProcessEnv; onPermission?: (request: AcpPermission) => Promise<string | null> } = {}) {
    this.child = spawn(options.bin ?? resolveAgyBin(), ["acp"], { env: options.env ?? process.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.resume();
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      try { this.receive(object(JSON.parse(line))); } catch { this.fail(new Error("Invalid agy response")); }
    });
    this.child.on("error", (e) => this.fail(e));
    this.child.on("close", () => this.fail(new Error("agy process exited")));
  }
  private send(frame: Frame): void {
    if (this.closed || !this.child.stdin.writable) throw new Error("agy process is closed");
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
  }
  private request(method: string, params: Frame, timeoutMs = 30_000): Promise<Frame> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`agy ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  private receive(frame: Frame): void {
    if (typeof frame.id === "number" && !frame.method) {
      const p = this.pending.get(frame.id);
      if (!p) return;
      clearTimeout(p.timer); this.pending.delete(frame.id);
      if (frame.error) p.reject(new Error(String(object(frame.error).message ?? "agy request failed")));
      else p.resolve(object(frame.result));
      return;
    }
    if (frame.id !== undefined && typeof frame.method === "string") {
      if (frame.method === "session/request_permission") {
        const params = object(frame.params);
        const options = Array.isArray(params.options) ? params.options.map(object).filter((v) => typeof v.optionId === "string" && typeof v.name === "string" && typeof v.kind === "string") as AcpPermission["options"] : [];
        const request = { toolCall: object(params.toolCall), options };
        void (async () => {
          let selected: string | null = null;
          if (params.sessionId === this.session && this.options.onPermission) {
            try { selected = await this.options.onPermission(request); } catch { /* fail closed */ }
          }
          if (this.closed) return;
          const outcome = selected && options.some((option) => option.optionId === selected)
            ? { outcome: "selected", optionId: selected } : { outcome: "cancelled" };
          this.send({ id: frame.id, result: { outcome } });
        })();
      } else this.send({ id: frame.id, error: { code: -32601, message: "This request is not supported" } });
      return;
    }
    if (frame.method !== "session/update" || this.loading) return;
    const params = object(frame.params);
    if (params.sessionId !== this.session) return;
    const update = object(params.update);
    const content = object(update.content);
    if ((update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") && typeof update.toolCallId === "string") {
      if (update.sessionUpdate === "tool_call") this.onEvent({ type: "tool", id: update.toolCallId, name: typeof update.title === "string" ? update.title : "tool", input: object(update.rawInput) });
      if (update.status === "completed" || update.status === "failed") this.onEvent({ type: "tool_result", id: update.toolCallId, ok: update.status === "completed" });
    }
    if (update.sessionUpdate === "agent_message_chunk" && content.type === "text" && typeof content.text === "string") {
      this.onEvent({ type: "text", text: content.text });
    }
  }
  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
  }
  async start(cwd: string, servers: AcpMcpServer[], resumeId?: string, model?: string, mode = "default"): Promise<string> {
    const init = await this.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "unibridge", version: "1" } });
    if (init.protocolVersion !== 1) throw new Error("Unsupported agy ACP version");
    if (resumeId && object(init.agentCapabilities).loadSession !== true) throw new Error("agy cannot resume this session");
    this.loading = true;
    try {
      const result = await this.request(resumeId ? "session/load" : "session/new", { cwd, mcpServers: servers, ...(resumeId ? { sessionId: resumeId } : {}) });
      const id = resumeId ?? result.sessionId;
      if (typeof id !== "string" || !id) throw new Error("agy returned no session ID");
      this.session = id;
      await this.request("session/set_mode", { sessionId: id, modeId: mode });
      if (model) await this.request("session/set_config_option", { sessionId: id, configId: "model", value: model });
      return id;
    } finally { this.loading = false; }
  }
  async sendMessage(text: string, images: { mime: string; data: string }[] = []): Promise<void> {
    if (!this.session) throw new Error("agy session is not started");
    const result = await this.request("session/prompt", { sessionId: this.session, prompt: [{ type: "text", text }, ...images.map((image) => ({ type: "image", mimeType: image.mime, data: image.data }))] }, 60 * 60_000);
    const reason = result.stopReason;
    this.onEvent(reason === "end_turn" ? { type: "done" } : { type: "done", error: String(reason ?? "agy failed") });
  }
  cancel(): void {
    if (this.session) this.send({ method: "session/cancel", params: { sessionId: this.session } });
  }
  close(): void { this.fail(new Error("agy process closed")); this.child.kill(); }
}
