import assert from "node:assert/strict";
import path from "node:path";
import { AgyDriver } from "../../packages/backend/src/assistant/agy-driver.js";
import type { AgentEvent } from "../../packages/backend/src/assistant/agent-events.js";
const bin = path.resolve("../../dev/checks/fixtures/fake-agy-acp.mjs");
const events: AgentEvent[] = [];
const driver = new AgyDriver((event) => events.push(event), { bin });
try {
  assert.equal(await driver.start(process.cwd(), []), "agy1");
  await driver.sendMessage("hello");
  assert.deepEqual(events, [{ type: "text", text: "hello" }, { type: "done" }]);
} finally { driver.close(); }
const resumedEvents: AgentEvent[] = [];
const resumed = new AgyDriver((event) => resumedEvents.push(event), { bin });
try {
  assert.equal(await resumed.start(process.cwd(), [], "old-session"), "old-session");
  assert.deepEqual(resumedEvents, []);
} finally { resumed.close(); }
for (const otherSession of [false, true]) {
  const output: AgentEvent[] = [];
  let asked = 0;
  const permission = new AgyDriver((event) => output.push(event), {
    bin, env: { ...process.env, FAKE_PERMISSION: "1", ...(otherSession ? { FAKE_OTHER_SESSION: "1" } : {}) },
    onPermission: async () => { asked++; return "yes"; },
  });
  try {
    await permission.start(process.cwd(), []);
    await permission.sendMessage("edit");
    assert.equal(asked, otherSession ? 0 : 1);
    assert.deepEqual(output[0], { type: "text", text: JSON.stringify(otherSession ? { outcome: "cancelled" } : { outcome: "selected", optionId: "yes" }) });
  } finally { permission.close(); }
}
console.log("assistant agy ACP driver: OK");
