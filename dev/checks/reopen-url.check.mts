// ブラウザのパネルが backend の起動し直しのあとに自動で開き直してよい URL（packages/frontend/lib/reopen-url.ts）
//   cd packages/backend && npx tsx ../../dev/checks/reopen-url.check.mts
import assert from "node:assert/strict";
import { isReopenableUrl } from "../../packages/frontend/lib/reopen-url.ts";
for (const u of ["https://booth.pm/ja/items/5058077", "https://booth.pm/ja/search/衣装?page=2", "https://ja.wikipedia.org/wiki/VRChat", "http://127.0.0.1:3190/clock"]) assert.equal(isReopenableUrl(u), true, u);
for (const u of ["https://accounts.booth.pm/users/sign_out", "https://example.com/logout", "https://example.com/auth/callback?code=abc&state=x", "https://example.com/email/confirm/xyz", "https://example.com/dl?token=abc", "javascript:alert(1)", "about:blank", "not a url"]) assert.equal(isReopenableUrl(u), false, u);
console.log("reopen-url: ok");
