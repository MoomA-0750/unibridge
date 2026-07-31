# Plan

## EARS（受け入れ条件）

- WHEN ユーザーが `/` でプロジェクトを選択したとき、THE システム SHALL Unityを起動しない
- WHEN ユーザーが「Unityで開く」を押したとき、THE システム SHALL `/project/[id]` に遷移し、
  常駐Unityの起動と初回プレビューの撮影を開始する
- WHEN ユーザーがブラウザの戻るボタンを押したとき、THE システム SHALL `/` に戻る
- WHEN `/project/[id]` に直接アクセス（またはリロード）したとき、
  THE システム SHALL そのプロジェクトを開いた状態として復元する
- THE システム SHALL 画面上部のバーに常駐Unityの状態（停止中／起動中／常駐中）を表示する
- WHEN 常駐Unityの状態が変わったとき、THE システム SHALL 数秒以内に表示へ反映する
- WHEN ブラウザのタブが非表示のとき、THE システム SHALL 状態の問い合わせを止める
  （モバイルの通信量とバッテリーのため）
- THE システム SHALL 管理画面とUnity画面で**同じタイリングレイアウトの仕組み**を使う

## 画面の割り当て

| 画面 | ルート | パネル |
|---|---|---|
| 管理 | `/` | プロジェクト / ファイル / パッケージ (VPM) / Git |
| Unity | `/project/[id]` | Hierarchy / プレビュー |

**Gitは管理画面だけに置く**（ユーザーの提案どおりの分け方）。
commit/pushは常駐を落とさないので、Unity画面に置いても実害は無いが、
「管理操作は管理画面で」という線を素直に引く。編集後にコミットしたくなったら
戻るボタン1回で済む。煩わしければ `PANELS` の配列に1行足すだけで両方に置ける
（`findings.md` に残すこと）。

## 実装方針

### A. backend（部品はほぼ揃っている）

1. `routes/projects.ts` の `PUT /current` から、**直前のタスクで入れた無条件の
   自動キャプチャを外す**。プロジェクト選択でUnityが起きてはいけなくなったため。
   サムネイル用の条件付きキャプチャも復活させない（「開く」で撮れるので不要。
   なお一覧にサムネイルを出すUIは現状存在しない）
2. `POST /api/projects/current/open` を足す。中身は screenshot ジョブを積むだけ
   （worker が `ensureDaemon` で常駐を起こし、ついでに初回プレビューが撮れる）。
   **レスポンスはキューに積んだ時点で返す**（ブロックしない）
3. `POST /api/projects/current/close` を足す。`killUnity()` を呼ぶだけ
4. `GET /api/unity/status` を足す。`unity/daemon.ts` に `getDaemonStatus()` を作り、
   `stopped` / `starting` / `running` の3状態と対象プロジェクト名を返す。
   `starting` はモジュール内の `starting` プロミスの有無で判定できる
   （**workerは `index.ts` から同一プロセスで起動しているので、
   APIルートからdaemonモジュールの状態がそのまま見える**。確認済み）

### B. frontend — ルーティング

```
app/
  layout.tsx                    （変更なし）
  page.tsx                      管理画面（client）
  project/[id]/
    page.tsx                    server component。`await params` して id を渡すだけ
    ProjectWorkspace.tsx        client。ProjectContext + AutoPreviewProvider + DockviewShell
  components/
    AppHeader.tsx               2画面共通のヘッダ（新規）
    UnityStatus.tsx             常駐の状態表示（新規）
    DockviewShell.tsx           `panels` を受け取る形に変更
```

- **Next.js 16のserver componentの `params` は Promise**。`await params` すること
- `/project/[id]` はマウント時に `PUT /current {id}` でbackendの選択状態を合わせる
  （リロード・直リンク・別タブからの復元がこれで効く）。
  そのうえで、常駐が動いていなければ `POST /current/open` を投げる
  （動いているのに毎回撮り直すとリロードのたびに無駄な撮影が走るため、
  `GET /api/unity/status` を見てから決める）
- 「Unityで開く」は `ProjectPanel` の選択中プロジェクトの行に置く。
  押したら `POST /current/open` を投げてから `router.push("/project/[id]")`
- 戻る導線は `<Link href="/">` を Unity画面のヘッダに置く。
  ブラウザの戻るボタンでも同じ場所に戻る（pushで遷移しているため自然に効く）

### C. frontend — `DockviewShell` の共通化

`PANELS` 定数を2つに分け、`DockviewShell` が `panels` を props で受け取る形にする。
`buildLayout` は既に配列ループなので**構造は変えない**。

タブレット/PC幅のときに左へ固定するパネル（現状は `project`）も画面ごとに違うので、
`primaryId`（省略可）として渡す。Unity画面では固定せず全部を1グループのタブにする。

### D. 常駐ステータスの表示

`AppHeader` に置く。5秒ポーリング。`document.visibilityState` が `hidden` の間は止め、
表示に戻った時点で即座に1回取りに行く。

| state | 表示 |
|---|---|
| `stopped` | 「Unity: 停止中」（灰） |
| `starting` | 「Unity: 起動中…」（黄） |
| `running` | 「Unity: 常駐中」（緑） |

`running` のときは対象プロジェクト名も出す（別プロジェクトの常駐が生きている場合に
気づけるようにする）。

## 検証

1. `/` でプロジェクトを選んでも**Unityが起動しない**こと（プロセスとジョブの両方で確認）
2. 「Unityで開く」で `/project/[id]` に遷移し、常駐が起きてプレビューが出ること
3. ブラウザの戻るボタンで `/` に戻れること
4. `/project/[id]` を直接リロードしても復元されること。
   **常駐が生きている場合に無駄な撮影が走らないこと**
5. ヘッダのステータスが 停止中 → 起動中 → 常駐中 と変わること。
   git pull等で落ちたときに 停止中 に戻ること
6. タブを非表示にしている間はポーリングが止まること（ネットワークログで確認）
7. 自動再撮影（直前のタスク）が引き続き動くこと。トグルの永続化も含む
8. スマホ幅で両画面のタイリングが破綻しないこと

## 記録しておく検討事項（今回はやらない）

- **複数タブで別プロジェクトを同時に開く**。backendのcurrent廃止と
  プロジェクトごとの常駐管理が要る。今回のルーティングはその前提条件
- Unity画面にGitパネルを置くか（編集後のコミット導線）
- dockviewレイアウトの永続化
