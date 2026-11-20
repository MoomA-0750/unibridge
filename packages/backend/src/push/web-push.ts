// ---------------------------------------------------------------------------
// ブラウザへのプッシュ通知（Web Push）
//
// 本人の確認が要るとき（Claude の許可待ち・アップロードの確認）や、Claude の返答が終わった・止まったとき、
// アップロードが終わったときに、登録した端末のブラウザへ知らせる。どの出来事で知らせるかは端末ごとに選ぶ。
//
// ★Web Push は安全な接続（https）のページでしか登録できない。tofu の画面は tailscale serve の
//   https://<名前>.<tailnet>.ts.net（tailnet の中だけに出す、証明書は Tailscale が取る）で開いたときに使える。
//   Tailscale の IP に http でつないだ画面では登録できない（画面がそう出す）。
//
// ★依存を足さずに Node の crypto だけで書く（VAPID の署名 RFC 8292 と、中身の暗号 RFC 8291 の aes128gcm）。
//   tofu への反映は git pull だけなので、npm の依存を足すと反映の手順が増える。
//
// 鍵（VAPID）と登録（端末ごとの送り先・選んだ出来事）は `~/.unibridge/web-push.json` に置く。
// 送り先（プッシュのサービス: Google・Mozilla・Apple）には、暗号にした中身と、どの端末かの印しか渡らない。
// VAPID の連絡先（sub）は本人のメールではなく、決まった仮のものにする
// ---------------------------------------------------------------------------

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { reportLog } from "../logs/bus.js";

/** 知らせる出来事 */
export const PUSH_EVENTS = [
  /** Claude が道具を使う許可を待っている */
  "permission",
  /** Claude から頼まれたアップロードの確認（同意）を待っている */
  "upload_confirm",
  /** アップロードが終わった・失敗した */
  "upload_result",
  /** Claude の返答が終わった */
  "assistant_done",
  /** Claude の返答が止まった（エラー・異常終了） */
  "assistant_error",
] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number];

/** 既定で知らせる出来事（本人の判断・操作が要るものと、止まったとき） */
export const DEFAULT_PUSH_EVENTS: PushEvent[] = ["permission", "upload_confirm", "upload_result", "assistant_error"];

export type PushSubscriptionRecord = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  events: PushEvent[];
  /** どの端末か（「iPhone の Safari」など。設定の一覧に出す） */
  label?: string;
  /** 通知の言葉（登録した画面の言語） */
  lang?: "ja" | "en";
  createdAt: number;
  /** 最後に送れた時刻 */
  lastSentAt?: number;
  /** どこかの端末で画面を見ているあいだは送らない（無ければ送らない＝true） */
  skipWhenViewing?: boolean;
};

// ---------------------------------------------------------------------------
// 見ている端末（画面が前に出ていて、直近に操作があった）。画面が数十秒おきに知らせる（POST /api/push/presence）
// ---------------------------------------------------------------------------

/** この間に知らせが無ければ、もう見ていない */
const VIEWING_WINDOW_MS = 45_000;
let lastViewingAt = 0;

export function noteViewing(): void {
  lastViewingAt = Date.now();
}

export function someoneViewing(now = Date.now()): boolean {
  return now - lastViewingAt < VIEWING_WINDOW_MS;
}

type Store = {
  vapid: { publicKey: string; privateKeyPem: string };
  subscriptions: PushSubscriptionRecord[];
};

/** VAPID の連絡先。プッシュのサービスに渡るので、本人のメールにはしない */
const VAPID_SUBJECT = "mailto:noreply@example.com";

const storeFile = () => path.join(config.configDir, "web-push.json");
let cache: Store | null = null;

const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

function load(): Store {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(), "utf-8")) as Store;
    if (raw?.vapid?.publicKey && raw?.vapid?.privateKeyPem && Array.isArray(raw.subscriptions)) {
      cache = raw;
      return raw;
    }
  } catch {
    // 初めて（下で鍵を作る）
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  // 公開鍵は圧縮しない形（0x04 || X || Y、65 バイト）。ブラウザの applicationServerKey に渡す
  const raw = Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)]);
  cache = {
    vapid: { publicKey: b64u(raw), privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString() },
    subscriptions: [],
  };
  save();
  return cache;
}

function save() {
  if (!cache) return;
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  const tmp = `${storeFile()}.tmp`;
  // 秘密鍵を含むので、持ち主だけが読めるようにする（Windows では効かないが害は無い）
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, storeFile());
}

export function vapidPublicKey(): string {
  return load().vapid.publicKey;
}

export function listSubscriptions(): Omit<PushSubscriptionRecord, "keys">[] {
  return load().subscriptions.map(({ keys: _keys, ...rest }) => rest);
}

export function findSubscription(endpoint: string): PushSubscriptionRecord | null {
  return load().subscriptions.find((s) => s.endpoint === endpoint) ?? null;
}

function validEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

/** 登録する（同じ送り先なら選んだ出来事・名前を書き換える） */
export function upsertSubscription(
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  events: PushEvent[],
  label?: string,
  lang?: string,
  skipWhenViewing?: boolean,
): PushSubscriptionRecord {
  if (!validEndpoint(sub.endpoint)) throw new Error("endpoint must be an https URL");
  if (fromB64u(sub.keys.p256dh).length !== 65 || fromB64u(sub.keys.auth).length < 16) throw new Error("bad subscription keys");
  const s = load();
  const clean = events.filter((e): e is PushEvent => (PUSH_EVENTS as readonly string[]).includes(e));
  let rec = s.subscriptions.find((x) => x.endpoint === sub.endpoint);
  const l = lang === "en" ? "en" : "ja";
  if (rec) {
    rec.keys = sub.keys;
    rec.events = clean;
    rec.lang = l;
    if (label) rec.label = label.slice(0, 80);
    if (skipWhenViewing !== undefined) rec.skipWhenViewing = skipWhenViewing;
  } else {
    rec = { endpoint: sub.endpoint, keys: sub.keys, events: clean, label: label?.slice(0, 80), lang: l, createdAt: Date.now(), ...(skipWhenViewing === false ? { skipWhenViewing: false } : {}) };
    s.subscriptions.push(rec);
  }
  save();
  return rec;
}

export function removeSubscription(endpoint: string): boolean {
  const s = load();
  const before = s.subscriptions.length;
  s.subscriptions = s.subscriptions.filter((x) => x.endpoint !== endpoint);
  if (s.subscriptions.length !== before) save();
  return s.subscriptions.length !== before;
}

// --- 暗号（RFC 8291 aes128gcm）と署名（RFC 8292 VAPID） ------------------------

function hmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

/** 中身を受け手の鍵で暗号にする（aes128gcm、レコード1つ） */
export function encryptPayload(
  payload: Buffer,
  p256dh: string,
  auth: string,
  /** 確かめるときだけ（RFC 8291 の付録 A の値）。ふだんは毎回作る */
  fixed?: { asPrivate: string; salt: string },
): Buffer {
  const uaPublic = fromB64u(p256dh);
  const authSecret = fromB64u(auth);
  const ecdh = crypto.createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fromB64u(fixed.asPrivate));
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const salt = fixed ? fromB64u(fixed.salt) : crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "binary")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "binary")).subarray(0, 12);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  // 最後のレコードの区切りは 0x02
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export function vapidHeader(endpoint: string): string {
  const s = load();
  const aud = new URL(endpoint).origin;
  const header = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT })));
  const input = `${header}.${claims}`;
  const sig = crypto.sign("sha256", Buffer.from(input), { key: s.vapid.privateKeyPem, dsaEncoding: "ieee-p1363" });
  return `vapid t=${input}.${b64u(sig)}, k=${s.vapid.publicKey}`;
}

export type PushMessage = {
  title: string;
  body: string;
  /** 押したときに開く画面（このサイトの中の道筋） */
  url?: string;
  /** 同じ印の通知は置き換わる（許可待ちを何件も積まない） */
  tag?: string;
};

/** 1つの送り先へ送る。送り先が無くなっていた（404・410）ら登録を消す */
export async function sendTo(rec: PushSubscriptionRecord, msg: PushMessage): Promise<{ ok: boolean; status: number }> {
  const body = encryptPayload(Buffer.from(JSON.stringify(msg)), rec.keys.p256dh, rec.keys.auth);
  const res = await fetch(rec.endpoint, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "3600",
      Urgency: "high",
      ...(msg.tag ? { Topic: crypto.createHash("sha256").update(msg.tag).digest("base64url").slice(0, 32) } : {}),
      Authorization: vapidHeader(rec.endpoint),
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404 || res.status === 410) {
    removeSubscription(rec.endpoint);
    reportLog("system", `[Push] 送り先が無くなっていたので登録を消しました（${rec.label ?? "端末"}）`, "info");
  } else if (!res.ok) {
    reportLog("system", `[Push] 送れませんでした（${res.status}、${rec.label ?? "端末"}）: ${(await res.text().catch(() => "")).slice(0, 200)}`, "warn");
  } else {
    rec.lastSentAt = Date.now();
    save();
  }
  return { ok: res.ok, status: res.status };
}

/**
 * 出来事を、それを選んだ端末すべてへ知らせる（待たない。失敗はログに残す）。
 * msg は端末の言葉ごとに作る（登録した画面の言語）
 */
export function notify(event: PushEvent, msg: PushMessage | ((lang: "ja" | "en") => PushMessage)): void {
  let subs: PushSubscriptionRecord[];
  try {
    // ★どこかの端末で画面を見ているあいだは、選んだ端末へは送らない（本人の頼み、2026-11-20。PC で見ているのに
    //   iPhone に届いた）
    const viewing = someoneViewing();
    subs = load().subscriptions.filter((s) => s.events.includes(event) && !(viewing && s.skipWhenViewing !== false));
  } catch {
    return;
  }
  for (const rec of subs) {
    const m = typeof msg === "function" ? msg(rec.lang ?? "ja") : msg;
    void sendTo(rec, m).catch((e) => reportLog("system", `[Push] 送れませんでした: ${e instanceof Error ? e.message : String(e)}`, "warn"));
  }
}

/** 通知に出す短い文（改行を詰めて n 文字まで） */
export function clip(text: string, n = 120): string {
  // ★通知は Markdown を描かないので、記号がそのまま出ていた（`mouth_o` など。2026-11-20、本人の iPhone）。
  //   コードの塊（選択肢・カードの塊）を落とし、強調・コード・見出し・リンクの記号を外す
  const t = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
