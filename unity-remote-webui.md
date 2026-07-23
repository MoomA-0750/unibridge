# Unity アバター編集 Web UI リモートクライアント

## 概要

自宅サーバー上に構築するWeb UIアプリケーション。
ブラウザからアクセスすることでスマホ・タブレット・PCを問わず
Unityサーバーを操作できるインターフェース。

クライアントアプリのインストール不要。Tailscale経由で自宅外からもアクセス可能。

**ホストOSはLinux・Windowsどちらでも動作することを前提とする。**

---

## アーキテクチャ

```
ブラウザ（スマホ / タブレット / ノートPC）
    ↓ Tailscale経由
Web UI（自宅サーバー上）
    ├── フロントエンド（HTML/CSS/JS）
    └── バックエンドAPI（Node.js）
            ↓
    Unityプロセス（同一マシン上）
            ↓
    Giteaサーバー（自前）
```

---

## サーバー構成

### ホスト環境

ホストOSはLinux・Windowsどちらでも動作する構成とする。
GPUはVulkan対応のものが必要（シェーダーの正常レンダリングのため）。

推奨スペック：
| 項目 | 推奨 |
|------|------|
| CPU | 4コア以上 |
| RAM | 16GB以上 |
| GPU | Vulkan対応（RTX / RX系など） |
| ストレージ | 50GB以上（SSD推奨） |

### Unityの起動

**Linux の場合**
```bash
# Xvfb（仮想ディスプレイ）+ Vulkan
xvfb-run Unity -force-vulkan \
  -projectPath /path/to/project \
  -executeMethod MyTool.CaptureAndProcess
```

**Windows の場合**
```powershell
# 仮想ディスプレイ不要、Vulkanのみ指定
Unity -force-vulkan `
  -projectPath C:\path\to\project `
  -executeMethod MyTool.CaptureAndProcess
```

共通の注意点：
- `-nographics`は使わない（レンダリングが必要なため）
- `-force-vulkan`でOpenGL由来のシェーダーエラーを回避
- Unityの起動に数十秒〜数分かかるため、ジョブは非同期キューで管理する

### セットアップ

**Linux（Arch）**
```bash
yay -S unityhub
unityhub -- --headless install --version 2022.3.xx
sudo pacman -S xorg-server-xvfb
```

**Linux（Ubuntu/Debian系）**
```bash
wget -qO - https://hub.unity3d.com/linux/keys/public | \
  gpg --dearmor > /usr/share/keyrings/Unity_Technologies_ApS.gpg
# apt install unity-hub
unityhub -- --headless install --version 2022.3.xx
sudo apt install xvfb
```

**Windows**
```powershell
# Unity Hub インストーラーを公式サイトから取得して実行
# エディタはUnity Hub GUIまたはCLIでインストール
unityhub -- --headless install --version 2022.3.xx
```

---

## Web UIの機能

### プレビュー
- Unityのレンダリング結果をスクリーンショットとして取得・表示
- 編集操作のたびにキャプチャして更新する静止画方式
- 実際のシェーダー（lilToon等）が反映された状態で確認できる

### ファイル管理
- Unityプロジェクトのファイルブラウザ
- Scene/Prefabファイルの閲覧・編集（YAMLエディタ）
- アセットの一覧表示

### ジョブ実行
- FBXインポート・メッシュ生成の指示
- Sceneのビルド・保存
- unitypackageのインポート
- ジョブの進捗確認・ログ表示

### Git連携
- Giteaとの連携（REST API経由）
- commit / push / pull の操作
- 変更差分の確認

---

## UI設計方針

- **スマホ・タブレット向けを優先**（PCは縮退対応）
- タッチ操作しやすいボタンサイズ・レイアウト
- PCブラウザでも一応使えるレスポンシブ対応

---

## 技術スタック

| 役割 | 採用 |
|------|------|
| バックエンド | Node.js（Hono） |
| フロントエンド | SvelteKit or Next.js |
| ジョブキュー | BullMQ |
| プロセス管理 | Node.js child_process（cross-platform） |
| リバースプロキシ | Nginx |
| ネットワーク | Tailscale |

### クロスプラットフォームの注意点

Unityプロセスの起動・パス区切り文字・シェルコマンドはOS差異が出る。
Node.js の `path` モジュールと `child_process` を使うことで吸収する：

```javascript
import { spawn } from "child_process";
import path from "path";
import os from "os";

const unityBin =
  os.platform() === "win32"
    ? "C:\\Program Files\\Unity\\Hub\\Editor\\2022.3.xx\\Editor\\Unity.exe"
    : "/usr/bin/unity-editor";

const args = [
  "-force-vulkan",
  "-projectPath", path.resolve("/path/to/project"),
  "-executeMethod", "MyTool.CaptureAndProcess",
];

// Linux のみ Xvfb でラップ
const proc =
  os.platform() === "linux"
    ? spawn("xvfb-run", [unityBin, ...args])
    : spawn(unityBin, args);
```

---

## Gitとの連携

```
Web UIから操作
    ↓
Gitea REST APIを叩く
    ↓
Unityプロジェクトリポジトリ（Gitea）
    ↓
サーバー側でpull → Unityで処理
    ↓
結果をcommit → Giteaへpush
```

---

## 開発優先順位

1. Unityプロセス起動・スクリーンショット取得の検証（最重要・最初に確認）
2. バックエンドAPI骨格（Hono + BullMQによるジョブキュー）
3. 基本的なファイルブラウザUI
4. Scene/PrefabのYAML閲覧・編集
5. ジョブ実行UIとログ表示
6. プレビュー表示
7. Git連携（Gitea API）
8. UIのタッチ操作最適化・仕上げ

---

## 後続プロジェクトとの関係

Web UIが満足いく状態になった後、Androidネイティブアプリを検討する。
その際、**このWeb UIのバックエンドAPIはそのまま流用できる**。
ネイティブアプリはAPIクライアントとして乗っかるだけになるため、
Web UIを先に完成させることは無駄にならない。

---

## 留意事項

- Unityライセンスは個人用途・自宅サーバーであればPersonalで問題ない範囲
- VRChat SDK等の依存パッケージはプロジェクトに事前に含めておく必要がある
- ノートPCはそのままUnityを動かせるため、このWeb UIの優先ユーザーはスマホ・タブレット
- Basic認証またはTailscale認証で外部からの不正アクセスを防ぐ
- Windowsでバックグラウンド実行時にUnityのウィンドウが一瞬表示されることがある
