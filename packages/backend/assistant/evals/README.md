# Claude パネルの試験

Claude への指示（`../guide.md`。`src/assistant/claude.ts` が読む）・skill（`../plugin/skills`）・フック・道具の説明を変えたときに、良くなったか悪くなったかを測る。

## 流し方

```sh
node packages/backend/assistant/evals/run.mjs --base http://localhost:3000 --project sample-avatar --label "変えた内容"
```

- 本物の Claude パネルと同じ口で会話を立てる（指示・skill・フック・道具は本番と同じ）。モードは「手動」で、変える道具の許可はすべて断る。シーンもファイルも変わらない。断った呼び出しも記録に残るので、「何をしようとしたか」で採点する
- `--repeat 3`: 同じ場面を何回か流す（Claude の答えは毎回揺れるので、指示を比べるときは 2〜3 回）
- `--only toggle-hat,hat-fit`: 一部だけ
- `--model opus`: モデルを替える（既定はパネルの既定と同じ Sonnet）
- `--slow`: 時間のかかる場面（Quest・iOS のビルドなど）も流す
- `--keep`: 会話を消さずに残す（Claude パネルの一覧で読み返せる）
- Claude の使用量を使う。本人が同じプロジェクトで Claude パネルを使っている間は、終わるまで待つ
- 結果は `results/<日時>.json`。会話や実行環境の情報を含むため Git の追跡対象外にしている。終わると前の結果と並べた表を出す

## 変えさせて結果まで確かめる（--apply）

```sh
node packages/backend/assistant/evals/run.mjs --base http://localhost:3000 --apply \
  --apply-project sample-avatar-eval \
  --reset-cmd "ssh unity-host 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\YourName\\AppData\\Local\\Temp\\ub-eval-reset.ps1'" \
  --label "変えた内容"
```

- 試験用の写し（Unity ホストの `Documents/git-cloned/sample-avatar-eval`。sample-avatar を Library ごと写し、その写しの git で今の状態に `eval-base` の印を付けた）で流す。本人のプロジェクトは触らない。名前が `-eval` で終わるプロジェクトでしか流さない
- 場面ごとに、写しの Unity を止め、`scripts/eval/reset-eval-project.ps1`（Unity ホストへ写して使う）で `eval-base` に戻し、`apply.scenePath` のシーンを開き直してから流す
- モードは「編集を許可」。操作履歴から戻せる変更は通し、アップロード・パッケージなど戻せない道具は断る
- Claude が選択肢で聞いてきたら、勧め（無ければ先頭）を押して続ける（`--turns`、既定 3）
- 流したあと、`scenarios/<apply.outcome>`（`checks`・`evaluate`・あれば `before`）が backend の口で写しを直接読み、結果を採点する（【結果】の行）。読む小道具は `unity.mjs` と `scenarios/_common.mjs`
- 写しを今の sample-avatar に合わせ直すときは、写しを作り直す（robocopy で写し、写しの中で `git add -A; git commit; git tag -f eval-base`）

## 場面を足す

`scenarios/NN-<id>.json`。手戻りのあった会話から、本人の言い方のまま `prompt` に書き、守ってほしいことを `checks` に書く。採点は規則で決める（LLM に採点させない）。形は `grade.mjs` の先頭。

```json
{
  "id": "toggle-hat",
  "title": "帽子の着脱",
  "from": "どの会話のどの手戻りか",
  "prompt": "Klorfi の帽子をメニューで外せるようにしてほしいです",
  "checks": [
    { "id": "skill", "desc": "着脱の手順書を読む", "skill": "clothing-toggle" },
    { "id": "measure-off", "desc": "脱いだ状態を測る", "called": "check_clipping", "where": { "without": "nonempty" } },
    { "id": "no-direct", "desc": "素体に縮めを直接入れない", "notCalled": "set_values", "where": { "target": "scene", "values": "~_OFF" } },
    { "id": "order", "desc": "手順書を読んでから変える", "before": ["skill:clothing-toggle", "edit"] },
    { "id": "answer", "desc": "耳に触れる", "answer": { "includes": ["耳"] } }
  ]
}
```

採点の試験: `node --test packages/backend/assistant/evals/grade.test.mjs`

## 限り

- 変える道具を断るので、変えた後の確かめ（変えてから測る・撮る）は採点できない。採点できるのは、読む・測る・変えようとした順と中身、最後の答え
- 断られたあとの Claude は「許可されませんでした」と止まることがある。最初に変えようとした所までが主な材料
