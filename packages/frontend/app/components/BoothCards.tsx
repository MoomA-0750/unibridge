"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { boothImageUrl, browserNavigate, fetchBoothCards, type BoothCardItem } from "@/lib/api";
import { usePanelHost } from "../context/PanelHostContext";
import { useT } from "../context/LocaleContext";
import styles from "../ui.module.css";

// ---------------------------------------------------------------------------
// Claude の返答に埋める BOOTH の商品カード。返答の ```unibridge-booth の塊（JSON）から出す:
//   {"ids":[7213280,4061559]}
//
// Claude は品の id だけを書き、名前・値段・ショップ・絵・スキ数はここで backend から引く
// （長い URL を Claude に書かせない。絵は backend が取って控えたものを出す）。
// 押すと、その品を「ブラウザ」パネル（サーバーのブラウザ。ログインしたまま買える）で開く。
// 絵が何枚かある品は、BOOTH の一覧と同じく、絵の上の横の位置で見る絵を替える（左の端が1枚目）。
// 指では絵を横になぞると替わる（縦はページ送りのまま）。下の細い帯で何枚目かを出す。
// ---------------------------------------------------------------------------

export type BoothCardsSpec = { ids: number[] };

export function parseBoothSpec(text: string): BoothCardsSpec | null {
  try {
    const raw = JSON.parse(text) as { ids?: unknown };
    const ids = (Array.isArray(raw.ids) ? raw.ids : [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 30);
    return ids.length ? { ids } : null;
  } catch {
    return null;
  }
}

export function BoothCards({ spec }: { spec: BoothCardsSpec }) {
  const t = useT();
  const host = usePanelHost();
  const [items, setItems] = useState<BoothCardItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const key = spec.ids.join(",");

  useEffect(() => {
    let alive = true;
    fetchBoothCards(key.split(",").map(Number))
      .then((r) => alive && setItems(r.items))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [key]);

  /** 指で絵をなぞって替えたあとの指を離した押し（開かない） */
  const swiped = useRef(false);

  const open = (it: BoothCardItem) => {
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    void browserNavigate({ url: it.url }).catch(() => {});
    host?.showPanel("browser");
  };

  if (failed) return <p className={styles.muted}>{t("booth.load_failed")}</p>;
  if (!items) return <div className={styles.boothCards} aria-busy="true" />;
  return (
    <div className={styles.boothCards}>
      {items.map((it) => (
        <button key={it.id} type="button" className={styles.boothCard} onClick={() => open(it)} title={t("booth.open_in_browser")}>
          <BoothCardImages
            images={it.images?.length ? it.images : it.thumbnail ? [it.thumbnail] : []}
            onSwipe={() => {
              swiped.current = true;
            }}
          />
          <span className={styles.boothCardName}>{it.name}</span>
          <span className={styles.boothCardShop}>{it.shop}</span>
          <span className={styles.boothCardMeta}>
            <span>{it.owned ? t("booth.owned") : it.price === 0 ? t("booth.free") : `¥${it.price.toLocaleString()}`}</span>
            {it.wishes != null && <span className={styles.muted}>♥ {it.wishes.toLocaleString()}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/** 品の絵。横の位置で何枚目を見せるかを決める（離れたら1枚目に戻す）。X の投稿カードも使う */
export function BoothCardImages({
  images,
  onSwipe,
  src = boothImageUrl,
}: {
  images: string[];
  onSwipe: () => void;
  /** 絵の URL を、backend が控えたものの URL にする */
  src?: (u: string) => string;
}) {
  const [index, setIndex] = useState(0);
  const count = images.length;
  // 見る前に次の絵を読んでおく（替えたときに白く抜けない）
  const [warm, setWarm] = useState(false);
  /** 指を置いた位置（なぞったかを見る） */
  const down = useRef<{ x: number; swiped: boolean } | null>(null);
  if (count === 0) return <span className={styles.boothCardImageBox} />;
  const pick = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (count < 2) return;
    // 指は、置いてから横になぞったときだけ替える（触れただけ・縦に送るときは替えない）
    if (e.pointerType === "touch") {
      const d = down.current;
      if (!d) return;
      if (!d.swiped && Math.abs(e.clientX - d.x) < 8) return;
      if (!d.swiped) {
        d.swiped = true;
        onSwipe();
      }
    }
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.min(count - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * count)));
    setIndex(i);
    if (!warm) setWarm(true);
  };
  return (
    <span
      className={styles.boothCardImageBox}
      onPointerEnter={() => setWarm(true)}
      onPointerDown={(e) => {
        down.current = { x: e.clientX, swiped: false };
        setWarm(true);
      }}
      onPointerUp={() => {
        down.current = null;
      }}
      onPointerCancel={() => {
        down.current = null;
      }}
      onPointerMove={pick}
      // マウスが離れたら1枚目に戻す（指は見ていた絵のまま）
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") setIndex(0);
      }}
    >
      {images.map((u, i) =>
        i === index || warm ? (
          // eslint-disable-next-line @next/next/no-img-element -- backend が控えた BOOTH の絵
          <img
            key={u}
            className={styles.boothCardImage}
            src={src(u)}
            alt=""
            loading="lazy"
            draggable={false}
            style={i === index ? undefined : { visibility: "hidden" }}
          />
        ) : null,
      )}
      {count > 1 && (
        <span className={styles.boothCardDots} aria-hidden>
          {images.map((u, i) => (
            <span key={u} className={i === index ? styles.boothCardDotOn : styles.boothCardDot} />
          ))}
        </span>
      )}
    </span>
  );
}
