import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "child_process";
import fs from "fs";
import path from "path";
import { reportLog } from "../logs/bus.js";

// ---------------------------------------------------------------------------
// Scene・Game の配信を動画（H.264）にする
//
// JPEG を1枚ずつ送ると、960×540 で動かし続けて約3.8Mbps 要る。H.264 は前の絵との
// 差分だけを送れるので、tofu の実測では 0.6Mbps で JPEG より高い画質になった
// （docs/decisions.md 2026-10-31）。Moonlight（Sunshine）と同じく、GPU の
// エンコーダを低遅延の設定（B フレーム無し・先読み無し）で使う。
//
// **ffmpeg を配信1本ごとに常駐させる。** Unity から受け取った画素（RGB24）を
// 標準入力へ1枚書き、標準出力から1枚分の符号化結果を受け取る。出力は FLV にする。
//   - 1枚ごとに即座に書き出される（fMP4 は次の1枚が来るまで前の1枚を出さない）
//   - 長さ付きで区切りやすい
//   - 中身が avcC（デコーダの設定）と AVCC（長さ付きの NAL）で、ブラウザの
//     WebCodecs にも MSE（fMP4 に包み直す）にもそのまま使える
// ---------------------------------------------------------------------------

/** 試す順。上ほど速く CPU を食わない。どれも無ければ CPU の libx264 */
const ENCODERS = ["h264_nvenc", "h264_qsv", "h264_amf", "h264_videotoolbox", "libx264"] as const;
type EncoderName = (typeof ENCODERS)[number];

/** 低遅延の設定。共通して B フレーム無し（並べ替えで1枚以上遅れるため） */
function encoderArgs(name: EncoderName): string[] {
  switch (name) {
    case "h264_nvenc":
      return ["-preset", "p1", "-tune", "ull", "-rc", "cbr", "-zerolatency", "1", "-delay", "0"];
    case "h264_qsv":
      return ["-preset", "veryfast", "-look_ahead", "0", "-async_depth", "1"];
    case "h264_amf":
      return ["-usage", "ultralowlatency", "-quality", "speed"];
    case "h264_videotoolbox":
      return ["-realtime", "1", "-prio_speed", "1"];
    case "libx264":
      return ["-preset", "ultrafast", "-tune", "zerolatency"];
  }
}

/**
 * 実行ファイルの実体。
 *
 * **リンクは自分で読んで、行き先を使う。** WinGet が置く `Links\ffmpeg.exe` は
 * シンボリックリンクで、Windows はこれをたどること自体を断る（「信頼されない
 * マウントポイント」。`stat` も起動も失敗する。tofu で確認）。リンクの中身は読めるので、
 * 行き先の実体を直接使う
 */
function resolveExecutable(p: string): string | null {
  try {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) {
      const target = path.resolve(path.dirname(p), fs.readlinkSync(p));
      return fs.statSync(target).isFile() ? target : null;
    }
    return st.isFile() ? p : null;
  } catch {
    return null;
  }
}

/** ffmpeg の置き場（`FFMPEG_PATH` → PATH → よくある置き場の順） */
function findFfmpeg(): string | null {
  const fromEnv = process.env.FFMPEG_PATH;
  if (fromEnv) return fs.existsSync(fromEnv) ? fromEnv : null;
  const names = process.platform === "win32" ? ["ffmpeg.exe"] : ["ffmpeg"];
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  // **backend の PATH は起動した時点のもの。** WinGet で入れた ffmpeg の置き場は、
  // 入れる前から動いている（タスクから起動した）backend の PATH には入っていなかった（tofu）
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  }
  if (process.platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const found = resolveExecutable(path.join(dir, name));
      if (found) return found;
    }
  }
  return null;
}

export type VideoEncoderInfo = { ffmpeg: string; encoder: EncoderName };

let probed: Promise<VideoEncoderInfo | null> | null = null;
/** 使えなかった結果を覚えておく時間。入れた後に backend を起動し直さなくても拾えるように */
const RETRY_AFTER_MS = 60_000;

/**
 * 使えるエンコーダを1回だけ調べる（数百ms〜数秒）。
 * 名前が一覧にあっても GPU が無いと失敗するので、実際に数枚符号化して確かめる
 */
export function probeVideoEncoder(): Promise<VideoEncoderInfo | null> {
  probed ??= (async () => {
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) {
      reportLog("unity", "[Preview] ffmpeg が見つからないので、Scene は JPEG で流します");
      return null;
    }
    for (const encoder of ENCODERS) {
      const r = spawnSync(
        ffmpeg,
        [
          "-hide_banner", "-loglevel", "error",
          "-f", "lavfi", "-i", "color=c=black:s=256x256:r=30",
          "-frames:v", "3", "-pix_fmt", "yuv420p", "-c:v", encoder, ...encoderArgs(encoder),
          "-f", "null", "-",
        ],
        { timeout: 15_000, windowsHide: true }
      );
      if (r.status === 0) {
        reportLog("unity", `[Preview] Scene を H.264 で流します（${encoder}）`);
        return { ffmpeg, encoder };
      }
    }
    reportLog("unity", "[Preview] ffmpeg で H.264 にできないので、Scene は JPEG で流します", "warn");
    return null;
  })();
  const current = probed;
  void current.then((info) => {
    if (!info) setTimeout(() => {
      if (probed === current) probed = null;
    }, RETRY_AFTER_MS);
  });
  return probed;
}

/** 1枚分の符号化結果 */
export type EncodedFrame = {
  /** AVCC（4バイト長の NAL の並び） */
  data: Buffer;
  key: boolean;
  /** デコーダの設定（avcC）が新しく出たときだけ。キーフレームの前に来る */
  config: Buffer | null;
};

/**
 * 画素の大きさから決めるビットレートの上限。
 *
 * 30fps を前提に1枚あたりの量が決まる。960×544 で約1.9Mbps、1280×720 で約3.3Mbps。
 * ★1画素あたり 0.05 bit（960×540 で約0.8Mbps）にしていて、手元の回線でも動かすと粗かった
 *   （本人の指摘）。回線が細ければ rate-control.ts がここから下げるので、上限は回線の太い
 *   ときの画質で決める
 */
export function maxBitrateFor(width: number, height: number, fps = 30): number {
  return Math.round(Math.min(10_000_000, Math.max(300_000, width * height * fps * 0.12)));
}

/**
 * ffmpeg の FLV の出力から映像のタグの本体を取り出す。
 * FLV: [9バイトの見出し][4バイト] のあと [11バイトのタグ見出し][本体][4バイト] の繰り返し
 */
function flvVideoReader(onVideoTag: (body: Buffer) => void): (chunk: Buffer) => void {
  let buf: Buffer = Buffer.alloc(0);
  let headerSkipped = false;
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    if (!headerSkipped) {
      if (buf.length < 13) return;
      buf = buf.subarray(13);
      headerSkipped = true;
    }
    while (buf.length >= 11) {
      const size = buf.readUIntBE(1, 3);
      if (buf.length < 11 + size + 4) return;
      const type = buf[0];
      const body = buf.subarray(11, 11 + size);
      buf = buf.subarray(11 + size + 4);
      // 9 = 映像。ほかはメタデータ（使わない）
      if (type === 9 && body.length >= 5) onVideoTag(Buffer.from(body));
    }
  };
}

/**
 * H.264 の常駐エンコーダ（配信1本につき1つ。大きさかビットレートが変わったら作り直す）。
 * `encode` は**前の結果を待ってから**呼ぶこと（1枚入れて1枚出る前提）
 */
/** 温めるための黒い1枚 */
function blackFrame(pixFmt: "rgb24" | "rgba" | "nv12", width: number, height: number): Buffer {
  if (pixFmt !== "nv12") return Buffer.alloc(width * height * (pixFmt === "rgba" ? 4 : 3));
  const b = Buffer.alloc((width * height * 3) / 2, 128);
  b.fill(16, 0, width * height);
  return b;
}

export class H264Encoder {
  readonly width: number;
  readonly height: number;
  readonly bitrate: number;
  /** 入ってくる画素の形（Unity の ReadPixels は rgb24、AsyncGPUReadback は rgba） */
  readonly pixFmt: "rgb24" | "rgba" | "nv12";
  readonly fps: number;
  private proc: ChildProcessWithoutNullStreams;
  private pendingConfig: Buffer | null = null;
  private waiting: { resolve: (f: EncodedFrame) => void; reject: (e: Error) => void } | null = null;
  private failed: Error | null = null;
  private stderr = "";
  /** 温めるために入れた黒い1枚の出力をまだ捨てていない */
  private dropFirst = false;
  /**
   * 温め終わった（黒い1枚が出てきた＝ffmpeg とハードウェアのエンコーダが起き上がった）。温めないなら最初から true。
   * ★作ってから最初の1枚が出るまで 220〜300ms かかり（tofu の NVENC。ffmpeg の起動と NVENC の初期化）、
   *   配信を開いたとき・大きさを変えたときの待ちのほとんどだった（2026-11-19）
   */
  ready: Promise<void>;
  private markReady: () => void = () => undefined;
  isReady = false;

  constructor(
    info: VideoEncoderInfo,
    width: number,
    height: number,
    bitrate: number,
    pixFmt: "rgb24" | "rgba" | "nv12" = "rgb24",
    fps = 30,
    /** 作ったその場で黒い1枚を入れて温めておく（出力は捨て、次の本物の1枚をキーフレームにする） */
    warm = false
  ) {
    this.ready = new Promise<void>((resolve) => {
      this.markReady = () => {
        this.isReady = true;
        resolve();
      };
    });
    if (!warm) this.markReady();
    this.dropFirst = warm;
    this.width = width;
    this.height = height;
    this.bitrate = bitrate;
    this.pixFmt = pixFmt;
    this.fps = fps;
    this.proc = spawn(
      info.ffmpeg,
      [
        "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", pixFmt, "-s", `${width}x${height}`, "-framerate", String(fps),
        "-i", "pipe:0",
        // Unity の ReadPixels は下の行から並ぶ。NV12 は Unity が上から並べて送る（返さない・色も直さない）
        ...(pixFmt === "nv12" ? [] : ["-vf", "vflip"]),
        "-pix_fmt", pixFmt === "nv12" && info.encoder !== "libx264" ? "nv12" : "yuv420p",
        "-c:v", info.encoder, ...encoderArgs(info.encoder),
        // ★VBV は2枚分（以前は 0.5 秒分で、大きな1枚が来ると数枚分の遅れになった。低遅延の配信の定石は
        //   1〜2枚分。2026-11-13 の調べ）
        "-b:v", String(bitrate), "-maxrate", String(bitrate), "-bufsize", String(Math.round((bitrate / fps) * 2)),
        "-bf", "0", "-g", "600",
        // 温めた1枚（0 枚目）は捨てるので、最初の本物の1枚もキーフレームにする。
        // ★NVENC は言わないと IDR にせず（I フレームでもキーフレームの印が付かない）、画面の WebCodecs が
        //   「configure の後はキーフレームが要る」と断った（2026-11-19）。IDR にさせる
        ...(warm ? ["-force_key_frames", "expr:eq(n,1)", ...(info.encoder === "h264_nvenc" ? ["-forced-idr", "1"] : [])] : []),
        "-f", "flv", "-flvflags", "no_duration_filesize", "-flush_packets", "1",
        "pipe:1",
      ],
      { windowsHide: true }
    );
    const onData = flvVideoReader((body) => this.onVideoTag(body));
    this.proc.stdout.on("data", onData);
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-2000);
    });
    this.proc.on("error", (e) => this.fail(e));
    this.proc.on("exit", (code) => this.fail(new Error(`ffmpeg exited (${code}): ${this.stderr.trim()}`)));
    // 閉じた後に書いた分の EPIPE は exit 側で扱う
    this.proc.stdin.on("error", () => undefined);
    if (warm) this.proc.stdin.write(blackFrame(pixFmt, width, height));
  }

  /** 1枚符号化する。`raw` は RGB24（幅×高さ×3バイト） */
  encode(raw: Buffer, timeoutMs = 5000): Promise<EncodedFrame> {
    if (this.failed) return Promise.reject(this.failed);
    if (raw.length !== (this.pixFmt === "nv12" ? (this.width * this.height * 3) / 2 : this.width * this.height * (this.pixFmt === "rgba" ? 4 : 3))) {
      return Promise.reject(new Error(`Raw frame size mismatch: ${raw.length} bytes for ${this.width}x${this.height}`));
    }
    return new Promise<EncodedFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(new Error("The video encoder did not return a frame in time"));
      }, timeoutMs);
      this.waiting = {
        resolve: (f) => {
          clearTimeout(timer);
          resolve(f);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.proc.stdin.write(raw);
    });
  }

  close(): void {
    this.failed ??= new Error("closed");
    try {
      this.proc.stdin.end();
    } catch {
      // すでに閉じている
    }
    this.proc.kill();
  }

  private fail(e: Error): void {
    this.failed ??= e;
    this.markReady();
    const w = this.waiting;
    this.waiting = null;
    w?.reject(this.failed);
  }

  private onVideoTag(body: Buffer): void {
    const key = body[0] >> 4 === 1;
    const packetType = body[1];
    const payload = body.subarray(5);
    if (packetType === 0) {
      this.pendingConfig = payload;
      return;
    }
    if (packetType !== 1) return;
    if (this.dropFirst) {
      // 温めた黒い1枚。捨てる（デコーダの設定 pendingConfig は次の本物の1枚に付ける）
      this.dropFirst = false;
      this.markReady();
      return;
    }
    const w = this.waiting;
    this.waiting = null;
    const config = this.pendingConfig;
    this.pendingConfig = null;
    w?.resolve({ data: payload, key, config });
  }
}

/** JPEG の大きさ（SOF の見出しから）。読めなければ null */
export function jpegSize(jpeg: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return null;
    const marker = jpeg[i + 1];
    const len = jpeg.readUInt16BE(i + 2);
    // SOF0〜SOF15（DHT・JPG・DAC を除く）
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: jpeg.readUInt16BE(i + 5), width: jpeg.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * JPEG を入れて H.264 にする常駐エンコーダ（画面の中のブラウザ。Chromium の画面の配信は JPEG しか出せない）。
 *
 * ★ffmpeg の JPEG の入口（jpeg_pipe）は、次の JPEG の頭を見るまで1枚の終わりが分からず、さらに中で1枚
 *   溜めるので、1枚入れただけでは2枚前の絵までしか出てこない（ffmpeg 8.1 で実測）。止まったページの
 *   最後の絵が出ないままになるので、**出てくるまで同じ JPEG を足して入れる。** 足した分は同じ絵の
 *   P フレーム（数百バイト〜数 KB）で、画質を詰める役にもなる。足す数は「入れた枚数と出てきた枚数」の
 *   差で決め、ffmpeg の溜め方が版で変わっても合わせる
 */
export class JpegH264Encoder {
  readonly width: number;
  readonly height: number;
  readonly bitrate: number;
  private proc: ChildProcessWithoutNullStreams;
  private written = 0;
  private emitted = 0;
  private out: EncodedFrame[] = [];
  private pendingConfig: Buffer | null = null;
  private wake: (() => void) | null = null;
  private failed: Error | null = null;
  private stderr = "";
  private busy = false;
  /**
   * ffmpeg の入口に溜まる枚数（入れたのに出てこない枚数。ffmpeg 8.1 で 2）。足りなければ下の待って足す方が補う。
   * ★出てきた枚数から覚えさせると、ffmpeg が起き上がる間の遅さで膨らんだまま戻らず、1枚に 7 件出た。
   * ★出てくるまで 25ms ずつ待ってから同じ絵を足していたので、1枚ごとに 25〜50ms 待ち、出る間隔が
   *   0ms と 100ms に割れた（tofu の 1280×800 のスクロールで、100ms を越える途切れが 8 秒に 25 回。
   *   2026-11-19）。溜まる枚数だけ、同じ絵を待たずに続けて入れる
   */
  private readonly depth = 2;

  constructor(info: VideoEncoderInfo, width: number, height: number, bitrate: number) {
    this.width = width;
    this.height = height;
    this.bitrate = bitrate;
    this.proc = spawn(
      info.ffmpeg,
      [
        "-hide_banner", "-loglevel", "error",
        // 入口で溜めない（調べるための先読みをしない）
        "-probesize", "32", "-analyzeduration", "0", "-fpsprobesize", "0", "-fflags", "nobuffer",
        "-f", "jpeg_pipe", "-framerate", "30", "-i", "pipe:0",
        // H.264（4:2:0）は幅・高さが偶数でないと作れない。右・下に1画素足す（押す位置はずれない）
        "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        "-pix_fmt", "yuv420p",
        "-c:v", info.encoder, ...encoderArgs(info.encoder),
        "-b:v", String(bitrate), "-maxrate", String(bitrate), "-bufsize", String(Math.round(bitrate / 2)),
        "-bf", "0", "-g", "600",
        "-f", "flv", "-flvflags", "no_duration_filesize", "-flush_packets", "1",
        "pipe:1",
      ],
      { windowsHide: true }
    );
    this.proc.stdout.on(
      "data",
      flvVideoReader((body) => {
        const packetType = body[1];
        const payload = body.subarray(5);
        if (packetType === 0) {
          this.pendingConfig = payload;
          return;
        }
        if (packetType !== 1) return;
        this.emitted += 1;
        this.out.push({ data: payload, key: body[0] >> 4 === 1, config: this.pendingConfig });
        this.pendingConfig = null;
        this.wake?.();
      })
    );
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-2000);
    });
    this.proc.on("error", (e) => this.fail(e));
    this.proc.on("exit", (code) => this.fail(new Error(`ffmpeg exited (${code}): ${this.stderr.trim()}`)));
    this.proc.stdin.on("error", () => undefined);
  }

  /**
   * 1枚入れ、その絵が出てくるまでに出たもの（前に足した同じ絵の分を含む）を順に返す。
   * 前の呼び出しを待ってから呼ぶこと
   */
  async encode(jpeg: Buffer, timeoutMs = 3000): Promise<EncodedFrame[]> {
    if (this.failed) throw this.failed;
    if (this.busy) throw new Error("JpegH264Encoder.encode called while busy");
    this.busy = true;
    try {
      this.proc.stdin.write(jpeg);
      this.written += 1;
      const target = this.written;
      // 溜まる枚数だけ、同じ絵を続けて入れて押し出す（足した分は同じ絵の P フレームで、数百バイト）
      for (let i = 0; i < this.depth; i++) {
        this.proc.stdin.write(jpeg);
        this.written += 1;
      }
      const deadline = Date.now() + timeoutMs;
      let padded = 0;
      while (this.emitted < target) {
        if (this.failed) throw this.failed;
        if (Date.now() > deadline) throw new Error("The video encoder did not return a frame in time");
        const before = this.emitted;
        await new Promise<void>((resolve) => {
          const t = setTimeout(done, 25);
          function done() {
            clearTimeout(t);
            resolve();
          }
          this.wake = done;
        });
        this.wake = null;
        // しばらく何も出てこない＝入口に溜まっている。同じ絵を足して押し出す
        if (this.emitted === before && this.emitted < target && padded < 6) {
          this.proc.stdin.write(jpeg);
          this.written += 1;
          padded += 1;
        }
      }
      const frames = this.out;
      this.out = [];
      return frames;
    } finally {
      this.busy = false;
    }
  }

  close(): void {
    this.failed ??= new Error("closed");
    try {
      this.proc.stdin.end();
    } catch {
      // すでに閉じている
    }
    this.proc.kill();
  }

  private fail(e: Error): void {
    this.failed ??= e;
    this.wake?.();
  }
}
