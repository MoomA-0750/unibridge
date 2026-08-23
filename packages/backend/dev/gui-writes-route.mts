/** ルートの配線だけ見る使い捨て。サーバも Redis も Unity も要らない */
import { Hono } from "hono";
import { unityRouter } from "../src/routes/unity.js";

const app = new Hono();
app.route("/api/unity", unityRouter);

const res = await app.request("/api/unity/gui-writes");
console.log("status:", res.status);
console.log("body  :", await res.text());
console.log("mode  :", process.env.UNITY_DAEMON_MODE ?? "(未設定＝batch)");
