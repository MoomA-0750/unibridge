/** Provider-neutral events for the non-Claude assistant drivers. */
export type AgentEvent =
  | { type: "session"; id: string }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; id: string; ok: boolean }
  | { type: "done"; error?: string };

type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
}

/** agy emits both streaming deltas and a full result; only use the latter when no deltas arrived. */
export class AgyEvents {
  private emittedText = false;

  read(value: unknown): AgentEvent[] {
    const frame = object(value);
    if (frame.event === "init" && typeof frame.conversation_id === "string") {
      return [{ type: "session", id: frame.conversation_id }];
    }
    if (frame.event === "step_update") {
      const step = object(frame.step_update);
      if (step.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta) {
        this.emittedText = true;
        return [{ type: "text", text: step.text_delta }];
      }
    }
    if (frame.event === "result") {
      const result = object(frame.result);
      if (result.status !== "SUCCESS") {
        return [{ type: "done", error: typeof result.error === "string" ? result.error : "agy failed" }];
      }
      const events: AgentEvent[] = [];
      if (!this.emittedText && typeof result.response === "string" && result.response) {
        events.push({ type: "text", text: result.response });
      }
      events.push({ type: "done" });
      return events;
    }
    return [];
  }
}

/** Codex app-server notifications (request/response and approval handling live in the driver). */
export function codexEvents(value: unknown): AgentEvent[] {
  const frame = object(value);
  const params = object(frame.params);
  if (frame.method === "item/agentMessage/delta" && typeof params.delta === "string") {
    return [{ type: "text", text: params.delta }];
  }
  if (frame.method === "item/started" || frame.method === "item/completed") {
    const item = object(params.item);
    if (item.type === "mcpToolCall" && typeof item.id === "string" && typeof item.tool === "string") {
      if (frame.method === "item/started") return [{ type: "tool", id: item.id, name: item.server === "unibridge" ? `mcp__unibridge__${item.tool}` : item.tool, input: object(item.arguments) }];
      return [{ type: "tool_result", id: item.id, ok: item.status === "completed" && !item.error }];
    }
  }
  if (frame.method === "turn/completed") {
    const turn = object(params.turn);
    if (turn.status === "completed") return [{ type: "done" }];
    const error = object(turn.error);
    return [{ type: "done", error: typeof error.message === "string" ? error.message : String(turn.status ?? "Codex failed") }];
  }
  return [];
}
