# 画面分割（管理画面 / Unityで開いた画面）とルーティング

## 目的

**「プロジェクトを選んだら即Unity起動」をやめ、ユーザーが明示的に「Unityで開く」**
形にする。画面を2つに分け、それぞれ同じタイリングレイアウトの仕組みを使い回す。

- `/` — 管理画面。プロジェクト選択・ファイル・VPM・Git。**Unityは起動しない**
- `/project/[id]` — Unityで開いた画面。Hierarchy・プレビュー

## 経緯

2026-07-31、自動プレビューの実装直後にユーザーから提案があった:

> プロジェクト選択やvpm, gitなどの操作ができる画面と、その上でプロジェクトをUnityで
> 開いたときの画面は、独立して2つ作ることにして、両方同じようなタイリングレイアウトで
> 流用できるようにしておく、というのであれば、VPMのパッケージ操作やgit pullなどしたあとで
> プロジェクトを開くという流れになりファイルなどの断片化も起きにくく、明示的にUnityを
> ユーザーが開かせる操作が自然に発生して良さそうに思いました。

**これはUXの好みではなく、実際の無駄を潰す。** `stopUnityDaemon` の呼び出し元を見ると、
管理系の操作はすべて常駐Unityを落とす:

| 操作 | 常駐Unity | 場所 |
|---|---|---|
| git checkout | 落とす | `routes/git.ts:111` |
| git pull | 落とす | `routes/git.ts:183` |
| ファイル書き換え・アップロード | 落とす | `routes/files.ts:141,270` |
| VPMのパッケージ操作 | 落とす | `routes/vpm.ts:46` |

つまり直前のタスクで入れた「プロジェクト選択と同時に先読み起動」だと、
**選択 → 25秒かけて起動 → VPMでパッケージ更新 → Unityが落ちる → プレビューを開く → また25秒**
になり、先読みが丸ごと無駄になる。「VPM・git pullを済ませてから開く」順序は
この落とし直しを構造的に避ける。

## ユーザーが決めたこと

- **ルーティングは今回入れる**（`/project/[id]`）。理由は2つ:
  - ゆくゆく**Web UIを複数タブで開いて同時に別プロジェクトを開きたい**
  - **戻るボタンでプロジェクト選択画面に戻れる**方が体験が良い
- **「開いている」の定義と動作は現状のままでよい**
  （UI上の状態として持ち、常駐のアイドル終了と起動し直しは裏で透過的に行う）
- **画面上部のバーに常駐Unityのステータス表示を出す**
  > 使っている側としても状況判断がしやすく、プレビュー表示などのレスポンスが
  > 遅いときも納得がいきます

## 複数タブ同時オープンについて（今回はやらない、前提条件だけ整える）

**frontendのルーティングだけでは届かない。** backendが
「現在のプロジェクト」を状態ファイルで**1つだけ**持っており（`projects/manager`の
`setCurrentProject`）、常駐Unityもそれに紐づく（プロジェクトが切り替わると
`ensureDaemon` が落として起動し直す、`unity/daemon.ts:387`）。

`/project/A` と `/project/B` を2タブで開くと、後から開いた方に
backendのcurrentが奪われ、常駐も奪われる。今回はURLがプロジェクトを持つ形に
するところまでで、**実際に複数同時を可能にするのは別タスク**（backendの
current廃止＋プロジェクトごとの常駐管理が必要）。

## 現状の構造（ここに手を入れる）

- `app/page.tsx` — `"use client"`。`ProjectContext.Provider` + `AutoPreviewProvider`
  + ヘッダ + `DockviewShell`。ルーターは未使用（1画面のみ）
- `app/components/DockviewShell.tsx` — `PANELS` 定数（6件）を `buildLayout` が
  ループで配置する。**配列を差し替えるだけで別の画面構成にできる形になっている**
- 各パネル（`FileBrowser`/`VpmPanel`/`GitPanel`/`HierarchyPanel`/`PreviewPanel`）は
  `ProjectContext` しか見ていない。**画面の分割に対して無改修**
- `AutoPreviewContext` はprovider階層にあるので、そのまま `/project/[id]` 側に移すだけ

backend側は必要な部品がほぼ揃っている:
- `killUnity()`（`unity/process.ts:196`）— **HTTPエンドポイントが無いだけ**
- `isUnityRunning()` — `/api/preview/meta` が既に `unityRunning` を返している
  （frontendの型定義にもあるが未使用）
- `POST /api/projects/:id/thumbnail/capture` — 「開く」でやりたいことと実質同じ

## Next.js 16 で気をつけること

`packages/frontend/AGENTS.md` の指示どおり `node_modules/next/dist/docs/` を確認済み。

- **server componentの `params` は Promise**。`params: Promise<{ id: string }>` を
  `await` して使う（`01-getting-started/03-layouts-and-pages.md`）
- `<Link>` / `useRouter` は `next/navigation`。`<Link>` はビューポート内に入ると自動prefetch

## このタスクでやらないこと

- **複数タブで別プロジェクトを同時に開く**（上記のとおりbackendの作り直しが要る）
- dockviewレイアウトの永続化（`toJSON`/`fromJSON`。Phase 2から未実装のまま）
- VRChatアバターアップロード連携（この次）
