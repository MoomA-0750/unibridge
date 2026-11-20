// Web Push の暗号と署名を確かめる。
//   cd packages/backend && npx tsx ../../dev/checks/web-push.check.mts
// 1. 中身の暗号（RFC 8291 aes128gcm）が RFC 8291 付録 A の値と一致する
// 2. VAPID の署名（RFC 8292）が配る公開鍵で確かめられ、宛先（aud）が送り先の origin
// 3. 見ている合図から 45 秒は通知を止める判定になる
// 4. 通知の本文から Markdown の記号を外す
// 鍵は一時フォルダに作る（本物の設定の置き場に書かない）
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ub-push-"));
process.env.UNIBRIDGE_CONFIG_DIR = dir;
try {
  const m = await import("../../packages/backend/src/push/web-push.ts");

  const out = m.encryptPayload(
    Buffer.from("When I grow up, I want to be a watermelon"),
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    "BTBZMqHH6r4Tts7J_aSIgg",
    { asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", salt: "DGv6ra1nlYgDCS1FRnbzlw" },
  );
  assert.equal(
    out.toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
  console.log("aes128gcm: ok");

  const h = m.vapidHeader("https://fcm.googleapis.com/fcm/send/abc");
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
  assert.equal(k, m.vapidPublicKey());
  const [hd, cl, sig] = jwt.split(".");
  const pub = Buffer.from(k, "base64url");
  const key = crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") },
    format: "jwk",
  });
  assert.ok(crypto.verify("sha256", Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")));
  const claims = JSON.parse(Buffer.from(cl, "base64url").toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.ok(claims.exp > Date.now() / 1000);
  assert.ok(fs.existsSync(path.join(dir, "web-push.json")), "鍵は一時フォルダに書く");

  // 3. 見ているあいだは送らない: 見ている合図から 45 秒は「見ている」、それを過ぎたら見ていない
  assert.equal(m.someoneViewing(), false);
  m.noteViewing();
  assert.equal(m.someoneViewing(), true);
  assert.equal(m.someoneViewing(Date.now() + 44_000), true);
  assert.equal(m.someoneViewing(Date.now() + 46_000), false);
  console.log("viewing window: ok");

  // 4. 通知の本文は Markdown の記号と選択肢の塊を外す
  assert.equal(m.clip("耳は `a.anim`（**Chibi** 用）\n```unibridge-choices\n{}\n```\n[見る](http://x)"), "耳は a.anim（Chibi 用） 見る");
  console.log("clip: ok");
  console.log("vapid: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
