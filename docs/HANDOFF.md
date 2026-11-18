# 引き継ぎ（今の状態）

- 目的: unibridge（Unity エディターを Web から操作する）の試作。仕様の正本は SPEC.md、経緯は docs/decisions.md。
- ブランチ: feat/editor-tool-integration。push はしていない（本人の判断）。tofu の試験環境（to-fu:3000）は eb12fea を反映済み。
- 直近にできたこと（2026-11-18）:
  - Preview の入口を1つのタブにまとめた（本家の PreviewWindow。シーンの物・FBX/Prefab と「大きい絵」は自前の絵）。SPEC の未決事項5は確定にした。
  - 書いて保存する依頼の後、Undo の区切りで Unity が付け直す未保存の印を、中身が保存した時と同じなら外す（ub-world-test で確かめた）。
  - Constraint が動かした骨を未保存の書き換えに数えない（chiffon のスカート）。
  - Claude のマテリアルの道具（set_values target material・duplicate_material）が backend の入口で断られていたのを直し、テクスチャの欄を差せるようにした。Unity が断った理由が道具の誤りに出る。
  - Claude パネルの会話を自動で整理する（返答の合間に 15 万トークンで /compact、途中は 30 万で Claude Code が自分で）。見出しに会話の大きさと「整理中…」。値のカードの写真を回せる。
  - Claude パネル: 写真を押すと同じ画面で大きく出る（押した場所から広がり、閉じると戻る）。絵を引いてきて放すと添付。設定は広いと2列。プレビューの自前の絵は 2048 まで、Scene・Game・値のカードは画素密度 3 まで。
  - git のパネルがどのプロジェクトでも「Gitリポジトリではない」と出ていた（perf/trace.ts が promisify の印を落としていた。11-15 から外の命令の結果が全部読めていなかった）を直した。
  - Claude パネルの入力欄を claude.ai と同じ並びに（＋・入力欄・送るを1つの箱、下にモデル・モード・会話の大きさの輪）。
  - 11-19 夜: Claude パネルを開いたとき勝手に流れるのを直した（29a1a63）・輪を押すと割合と数（f97e193）・Scene の1枚ずつを 4K まで（c827bad）。**tofu には未反映**（夜間は反映しない。朝の確認一覧）。
- 残り: （Unity の窓の絵を倍で撮るのは試してやめた。docs/decisions.md 2026-11-18） SPEC 末尾の「未決事項」1〜4。
- 次のセッションが最初にやること: このファイルと SPEC.md の未決事項を読む。tofu へ反映する前は /api/tasks と /api/assistant/sessions を別の呼び出しで確かめる。
- 本人の判断待ち: phase-board の確認一覧（unibridge の分）。
- 注意: 調べる間に本人のシーンを保存しない。データを消すのは本人に直接確かめてから。
