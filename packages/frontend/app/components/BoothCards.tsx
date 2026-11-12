"use client";

import { useEffect, useState } from "react";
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

  const open = (it: BoothCardItem) => {
    void browserNavigate({ url: it.url }).catch(() => {});
    host?.showPanel("browser");
  };

  if (failed) return <p className={styles.muted}>{t("booth.load_failed")}</p>;
  if (!items) return <div className={styles.boothCards} aria-busy="true" />;
  return (
    <div className={styles.boothCards}>
      {items.map((it) => (
        <button key={it.id} type="button" className={styles.boothCard} onClick={() => open(it)} title={t("booth.open_in_browser")}>
          {it.thumbnail ? (
            // eslint-disable-next-line @next/next/no-img-element -- backend が控えた BOOTH の絵
            <img className={styles.boothCardImage} src={boothImageUrl(it.thumbnail)} alt="" loading="lazy" />
          ) : (
            <span className={styles.boothCardImage} />
          )}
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
