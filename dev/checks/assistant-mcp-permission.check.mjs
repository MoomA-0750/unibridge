import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";

let allow = false;
let permissions = [];
let statusCalls = 0;
const server = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/api/assistant/permission" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    permissions.push(JSON.parse(body));
    return res.end(JSON.stringify({ id: "p1" }));
  }
  if (req.url === "/api/assistant/permission/p1") return res.end(JSON.stringify({ decided: true, allow }));
  if (req.url === "/api/unity/status") {
    statusCalls++;
    return res.end(JSON.stringify({ running: false }));
  }
  res.statusCode = 404;
  res.end("{}");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const script = path.resolve("packages/backend/assistant/unibridge-mcp.mjs");
async function call(env, name = "get_status") {
  const child = spawn(process.execPath, [script], { env: { ...process.env, UNIBRIDGE_URL: `http://127.0.0.1:${port}`, ...env } });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (data) => { stdout += data; });
  child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) + "\n");
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0);
  return JSON.parse(stdout);
}
try {
  const env = { UNIBRIDGE_GUARD_TOOLS: "1", UNIBRIDGE_PERMISSION_UI: "1", UNIBRIDGE_SESSION: "session1" };
  assert.equal((await call(env)).result.isError, true);
  assert.equal(statusCalls, 0);
  assert.deepEqual(permissions[0], { tool_name: "mcp__unibridge__get_status", input: {}, session: "session1" });
  allow = true;
  assert.equal((await call(env)).result.isError, undefined);
  assert.equal(statusCalls, 1);
  assert.equal((await call({ ...env, UNIBRIDGE_SESSION: "" })).result.isError, true);
  assert.equal(statusCalls, 1);
  assert.ok((await call(env, "approve")).error);
  assert.equal(statusCalls, 1);
  console.log("assistant MCP permission: OK");
} finally {
  server.close();
}
