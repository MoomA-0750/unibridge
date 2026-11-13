"use client";

import { useEffect, useRef, useState } from "react";
import { fetchXCards, xImageUrl, type XCardItem } from "@/lib/api";
import { useT } from "../context/LocaleContext";
import { BoothCardImages } from "./BoothCards";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Claude の返答に埋める X の投稿カード（改変例など）。返答の ```unibridge-x の塊（JSON）から出す:
//   {"ids":["1944592992972759492"]}
//
// Claude は投稿の id だけを書き、本文・絵・いいね数はここで backend から引く（絵は backend が控えたもの）。
// 押すと、その投稿を X で開く（新しいタブ。X は利用者の端末のログインで見るほうが全部見える。
// サーバーの「ブラウザ」パネルは X にログインしていないことが多い）。
// 絵が何枚かある投稿は、BOOTH のカードと同じく絵の上の横の位置で替える
// ---------------------------------------------------------------------------

export type XCardsSpec = { ids: string[] };

export function parseXSpec(text: string): XCardsSpec | null {
  try {
    const raw = JSON.parse(text) as { ids?: unknown };
    const ids = (Array.isArray(raw.ids) ? raw.ids : [])
      .map((n) => String(n).trim())
      .filter((s) => /^\d{1,25}$/.test(s))
      .slice(0, 30);
    return ids.length ? { ids } : null;
  } catch {
    return null;
  }
}

export function XCards({ spec }: { spec: XCardsSpec }) {
  const t = useT();
  const [items, setItems] = useState<XCardItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const key = spec.ids.join(",");

  useEffect(() => {
    let alive = true;
    fetchXCards(key.split(","))
      .then((r) => alive && setItems(r.items))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [key]);

  /** 指で絵をなぞって替えたあとの指を離した押し（開かない） */
  const swiped = useRef(false);

  if (failed || (items && !items.length)) return <p className={styles.muted}>{t("x.load_failed")}</p>;
  if (!items) return <div className={styles.boothCards} aria-busy="true" />;
  return (
    <div className={styles.boothCards}>
      {items.map((it) => (
        <a
          key={it.id}
          href={it.url}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.boothCard}
          title={t("x.open")}
          onClick={(e) => {
            if (swiped.current) {
              swiped.current = false;
              e.preventDefault();
            }
          }}
        >
          <BoothCardImages
            images={it.photos.length ? it.photos : it.videoThumbs}
            src={xImageUrl}
            onSwipe={() => {
              swiped.current = true;
            }}
          />
          <span className={styles.xCardText}>{it.text.replace(/https?:\/\/\S+/g, "").trim()}</span>
          <span className={styles.boothCardMeta}>
            <span className={styles.xCardAuthor}>@{it.author}</span>
            <span className={styles.xCardLikes}>♥ {it.likes.toLocaleString()}</span>
          </span>
        </a>
      ))}
    </div>
  );
}
