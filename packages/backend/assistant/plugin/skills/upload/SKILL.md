---
name: upload
description: VRChat へアバターを上げる（アップロード・公開・上書き）・Quest/iOS/Android 向けに作る・重さや Security Checks Failed・Blueprint ID の問題を調べるときに読む。「アップロード」「上げて」「全プラットフォーム」「Quest」「iOS」「重い」「Blueprint ID」など。
---

# アップロード

- upload_avatar を使う。Claude パネルに確認のカード（著作権の同意と、上書きなら相手のアバター）が出て、利用者が同意したときだけ進む。同意のあとは下調べからアップロードまで止まらずに進む。送り先（PC・Quest・iOS）ごとに切り替えてビルドするので、ビルド対象を先に切り替えなくてよい。
- 呼ぶ前にシーンを保存し、衣装・トグル・メニューを変えていたら audit_avatar で点検して error を直す（点検せずに呼ぶとフックが止める）。新しいアバターなら名前を決める（分からなければ聞く）。頼まれていないのに上げない。
- waiting_for_user が返ったら、確認がどこに出ているか（shownOn）を伝えて返答を終える。続けてと言われたら upload_status で待つ。stalled が返ったら、どの段階で止まったか（stage）を伝える。頼み直さない（上がりかけているかもしれない）。
- 新しく作ったアバターの Blueprint ID は unibridge が元のシーンに書き戻す。それでも ID が無いと言われたら、利用者に確かめた ID を set_blueprint_id で入れる。

## Quest・iOS（モバイル）

- upload_avatar は上げる前にビルドして確かめる（check_mobile と同じ。数分）。mobile_check_failed が返ったら、確認を出す前に直す。使えないシェーダーは VRCQuestTools の Avatar Converter Settings で変換し、変換できない演出（ステンシル・パーティクルの独自シェーダーなど）は Platform GameObject Remover でモバイルのときだけ外す。通ったら skipMobileCheck を付けて呼び直し、モバイル向けに変えたことを伝える。
- 大きさの上限: Android・iOS はダウンロード 10 MB・展開後 40 MB（PC は 200 MB・500 MB）。越えると VRChat が「Security Checks Failed」で読み込まない。upload_avatar は送る前に測り、越えていれば too_large で止める。check_mobile で先に重さを見る。Android と iOS は大きさが違うので、上げる先の両方を platforms で測り、それぞれの downloadMB を伝える。越えそうなら、メッシュの統合・使っていないシェイプキーの焼き込み（AAO Trace And Optimize など）・モバイルだけテクスチャを小さくする設定で収めてから上げる。
- PhysBone を勝手に外さない。VRCQuestTools の既定（Remove Avatar Dynamics）はモバイルで PhysBone をすべて外す。外す・減らすときは上げる前に聞く（Quest は 32 個を越えると Very Poor。上げられるが相手側では既定で隠れる）。「全部外れます」と知らせるだけで上げない。
- 失敗したら unity_log で Unity のログを読む。
