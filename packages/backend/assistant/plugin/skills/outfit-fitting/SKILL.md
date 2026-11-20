---
name: outfit-fitting
description: 衣装を着せる・体を衣装に合わせる・貫通やはみ出しを直す・素体を隠す/縮める・髪や帽子や耳など頭に付ける物の位置と大きさを合わせる・衣装や髪の色を変えるときに読む。「着せて」「着せ替え」「貫通」「はみ出し」「シュリンク」「髪がずれている」「帽子」「色を変えて」「髪色」など。
---

# 衣装を着せる・合わせる

目的は、**服に隠れる所だけを縮め・隠し、見える所は縮めない**こと。合格は数で決める（check_clipping の exposedHidden が 0、poking が減った）。絵や推測だけで「合った」「細っていない」と言わない。

## 縮める・隠す

- 素体を隠す・縮めるのは、その衣装の部品に付けた Modular Avatar の Shape Changer で行う。素体の *_OFF・shrink などのシェイプキーを素体に直接入れない（服を替える・脱げるようにしたときに残り、細い脚・穴が見える）。衣装の説明が「素体の *_OFF を入れる」と書いていても、その衣装の部品の Shape Changer に入れる。素体に直接入れてよいのは、靴用の Foot_HighHeel のような形の合わせだけ。
- 今どの縮めが効いていて、どこから来ているかは check_clipping の hidingSources（scene = 素体に直接入っている値、shapeChanger = 効かせている物）で見る。
- read_values・set_values の controlledBy は、その値を Modular Avatar のコンポーネント（Shape Changer・Object Toggle）が上書きしている印。シーンの値を変えても見た目は変わらないので、そのコンポーネントを直す。

## 衣装の部品

- 帽子・飾り・袖などを消す・隠す前に、その衣装のシェイプキー（read_values の "blendShape.*"）と説明（README・商品ページ）で、出し方・隠し方の選び方（帽子を耳だけにする cap_x など）が無いか確かめる。
- 設定が片側だけ・足りないように見えても衣装の不備と決めつけない。左右で違うデザイン（片足だけのニーハイなど）や、別の部品が受け持っていることがある。booth_item の絵・README・Prefab の作りで確かめ、分からなければ直す前に聞く。

## 測る

- 着せたあと・直すたびに check_clipping で測る。姿勢ごと・部位ごとに poking（素体が服から出ている頂点の数と深さ）と exposedHidden（縮めた・隠した素体が、周りから服にも体にも遮られずに見えている頂点の数）を返す。直したら測り直して数で比べる。exposedHidden が増えたら隠しすぎ。絵が要るときは images。
- 着脱できる服は、着た状態と脱いだ状態の両方を測る（clothing-toggle の skill）。
- 見た目は Modular Avatar のプレビュー込みで scene_screenshot に写る。直す前と後を同じ向きで撮って比べ、利用者が指摘した場所（「右足の見える部分」など）に寄って確かめる。

## 頭に付ける物（髪・帽子・耳）

- 位置を合わせたら measure_fit で測る。全身や顔の絵では数 mm〜1cm のずれは見分けられない。その物が合う別のアバター（元の素体など）があれば、先にそこで測って saveAs で残し、合わせたいアバターで compareTo で比べる。off が残れば直すか、残る理由を伝える。
- 大きさを変えたら、片方の端（下端など）だけ揃えて終えず、反対の端と頭（髪）の表面との差も測る（下端を揃えたら上が髪に沈んだことがある）。
- 「まだずれている」と言われたら、前に「合った」とした根拠を疑い、measure_fit で測り直してから直す。同じ直し方・同じ確かめ方を繰り返さない。

## 色

- .mat を Bash などで書かない（Unity が読み込まない）。ほかと共有しているマテリアルは duplicate_material で複製して当て（set_property の m_Materials）、色は set_values の target material で変える（"_Color.r/.g/.b"、lilToon なら "_MainTexHSVG.x"=色相・".y"=彩度・".z"=明度・".w"=ガンマ）。
- 変えたら、そのマテリアルの値のカードを返答に貼る:
  ```unibridge-values
  {"target":"material","material":"Assets/….mat","values":[{"property":"_MainTexHSVG.x"},{"property":"_MainTexHSVG.y"},{"property":"_MainTexHSVG.z"},{"property":"_Color.r"},{"property":"_Color.g"},{"property":"_Color.b"}]}
  ```
- 色を比べる絵は同じ向き・同じ距離で撮り、scene_screenshot の lighting（光の印）がどれも同じか確かめる。
- 候補を「全部見せて」と言われたら、素材のテクスチャの絵ではなく、アバターに実際に当てて同じ構図で撮った絵を、候補の全部について出す（途中で数を絞らない。多ければ何枚かに分ける）。当てたら、その物のメッシュ・マテリアル全部に効いたか（髪の一部だけ変わっていないか）を確かめる。
- テクスチャを置き換える候補が何枚かあれば、preview_textures で並べて見せ、unibridge-choices で選んでもらう。
