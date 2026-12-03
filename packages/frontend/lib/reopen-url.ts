/**
 * backend の起動し直しのあとに、ブラウザのパネルが自動で開き直してよい URL か。開き直すと同じ GET がもう一度飛ぶので、
 * 副作用のありそうな URL（ログアウト・メールの確認・OAuth の戻り先・一度きりのリンク）と、URL に鍵を含むものは除く。
 * 除いた URL は覚えもしない（鍵を localStorage に残さない）
 */
export function isReopenableUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (/log_?out|sign_?out|sign-out|log-out|logoff|confirm|verif|activat|unsubscribe|oauth|callback|magic|reset/i.test(u.pathname)) return false;
  for (const k of u.searchParams.keys()) if (/^(code|token|access_token|id_token|state|ticket|otp|nonce|key|sig|signature|auth|session)$/i.test(k)) return false;
  return true;
}
