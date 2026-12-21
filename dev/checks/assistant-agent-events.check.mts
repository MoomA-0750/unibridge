import assert from "node:assert/strict";
import { AgyEvents, codexEvents } from "../../packages/backend/src/assistant/agent-events.js";

const agy = new AgyEvents();
assert.deepEqual(agy.read({ event: "init", conversation_id: "abc" }), [{ type: "session", id: "abc" }]);
assert.deepEqual(agy.read({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "Hello" } }), [{ type: "text", text: "Hello" }]);
assert.deepEqual(agy.read({ event: "result", result: { status: "SUCCESS", response: "Hello" } }), [{ type: "done" }]);
assert.deepEqual(new AgyEvents().read({ event: "result", result: { status: "SUCCESS", response: "Hello" } }), [{ type: "text", text: "Hello" }, { type: "done" }]);
assert.deepEqual(new AgyEvents().read({ event: "result", result: { status: "ERROR", error: "failed" } }), [{ type: "done", error: "failed" }]);
assert.deepEqual(codexEvents({ method: "item/agentMessage/delta", params: { delta: "Hello" } }), [{ type: "text", text: "Hello" }]);
assert.deepEqual(codexEvents({ method: "item/started", params: { item: { type: "mcpToolCall", id: "t1", server: "unibridge", tool: "get_status", arguments: {} } } }), [{ type: "tool", id: "t1", name: "mcp__unibridge__get_status", input: {} }]);
assert.deepEqual(codexEvents({ method: "item/completed", params: { item: { type: "mcpToolCall", id: "t1", server: "unibridge", tool: "get_status", status: "failed" } } }), [{ type: "tool_result", id: "t1", ok: false }]);
assert.deepEqual(codexEvents({ method: "turn/completed", params: { turn: { status: "failed", error: { message: "failed" } } } }), [{ type: "done", error: "failed" }]);
assert.deepEqual(codexEvents({ method: "turn/completed", params: { turn: { status: "completed" } } }), [{ type: "done" }]);
console.log("assistant agent events: OK");
