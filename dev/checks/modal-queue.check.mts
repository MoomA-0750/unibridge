// 常駐の順番待ち（unity/modal-queue.ts）: 待っている間にダイアログが開いたら列を抜ける。
//   pnpm --filter backend exec tsx ../../dev/checks/modal-queue.check.mts
import assert from "node:assert/strict";
import { enqueueWithModal } from "../../packages/backend/src/unity/modal-queue.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let open = false;
const ran: string[] = [];
let answer!: () => void;
// 先頭: ダイアログを開く仕事。答えるまで終わらない
let q = enqueueWithModal(Promise.resolve(), async () => {
  open = true;
  await new Promise<void>((r) => (answer = r));
  open = false;
  ran.push("head");
});
const head = q.done;
const inModal = async () => open;
// 通せる処理は、順番を抜けて実行する（後で順番が来ても2回はしない）
const pass = enqueueWithModal(q.chain, async () => void ran.push("pass-in-turn"), {
  inModal,
  onModal: async () => void ran.push("pass-in-modal"),
  intervalMs: 5,
});
// 画面の読み取りは断る
const read = enqueueWithModal(pass.chain, async () => void ran.push("read-in-turn"), {
  inModal,
  onModal: () => Promise.reject(new Error("unity_in_modal")),
  intervalMs: 5,
});
// 裏の仕事は待ち続ける
const job = enqueueWithModal(read.chain, async () => void ran.push("job"));

await pass.done;
await assert.rejects(read.done, /unity_in_modal/);
await sleep(20);
assert.deepEqual(ran, ["pass-in-modal"]);
answer();
await Promise.all([head, job.done]);
assert.deepEqual(ran, ["pass-in-modal", "head", "job"]);

// ダイアログが無ければ順番どおり。失敗しても後ろは動く
q = enqueueWithModal(job.chain, () => Promise.reject(new Error("boom")), { inModal, onModal: async () => {}, intervalMs: 5 });
const after = enqueueWithModal(q.chain, async () => "ok", { inModal, onModal: async () => "modal", intervalMs: 5 });
await assert.rejects(q.done, /boom/);
assert.equal(await after.done, "ok");
console.log("ok modal-queue");
