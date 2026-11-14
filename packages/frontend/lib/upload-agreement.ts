import type { UploadInfo, UploadResult } from "./types";

// ---------------------------------------------------------------------------
// 先に同意する（下調べの前に確認を出す）ための決まり
//
// ★アップロードを頼んでから下調べ（数十秒〜数分）を待ち、そのあと確認ダイアログを押すまで進まなかった。
//   Claude に頼んだときは確認が本人の見ていない画面に出て、30 分止まった（2026-11-14）。そこで、頼んだ
//   その場（Upload パネルで押した瞬間・Claude のチャットのカード）で同意をもらい、下調べの結果が同意した
//   内容と同じならそのまま上げる。違えば（上書き先の Blueprint ID・同意文・持ち主が違う、新規か上書きかが
//   食い違う、Claude の依頼で公開中）、今までの確認ダイアログでもう一度聞く。上書き先の名前・版は、確認を
//   開いたときに常駐の Unity から VRChat に問い合わせて出す（版の違いでは聞き直さない）
// ---------------------------------------------------------------------------

/**
 * VRChat SDK 3.10.4 の同意文。下調べの前は SDK から原文を受け取れないので、これを出して同意をもらう。
 * 下調べで SDK が返した原文がこれと違えば、先の同意は使わずに聞き直す
 */
export const KNOWN_AGREEMENT_TEXT =
  "By clicking OK, I certify that I have the necessary rights to upload this content " +
  "and that it will not infringe on any third-party legal or intellectual property rights.";

/** 下調べの前に本人が同意した内容 */
export type PreAgreement = {
  agreementText: string;
  /** 下調べの前に分かった新規・上書き（分からなければ null） */
  mode: "create" | "overwrite" | null;
  blueprintId: string | null;
  /** 上書き先として見せたもの（自分のアバターの一覧から。見せていなければ null） */
  remote: { name: string; version: number } | null;
  /** Claude からの依頼（公開中のアバターは上げない） */
  claude: boolean;
};

/** 下調べの結果が、先に同意した内容のとおりか（そのまま上げてよいか） */
export function preAgreementHolds(result: UploadResult, pre: PreAgreement, info: UploadInfo | null): boolean {
  if (!result.ok) return false;
  if (result.agreementText !== pre.agreementText) return false;
  // ワールドは下調べの前に見分けていない
  if (result.contentKind === "world") return false;
  if (result.mode === "overwrite") {
    // 同意したのは「この Blueprint ID のアバターを上書きする」こと。名前・版は確認に出す材料で、
    // 版が控えより進んでいても（別の端末で上げた・控えが古い）聞き直さない（2026-11-14、本人の要望）
    if (pre.mode !== "overwrite") return false;
    if (result.blueprintId !== pre.blueprintId) return false;
    if (!result.remote.ownedByCurrentUser) return false;
    if (pre.claude && result.remote.releaseStatus === "public") return false;
    return true;
  }
  if (result.mode === "create") {
    if (pre.mode === "overwrite") return false;
    // 新規は名前が要り、サムネイルを「変えない」にはできない（確認ダイアログで止める）
    if (!info?.name?.trim() || info.keepThumbnail) return false;
    return true;
  }
  return false;
}
