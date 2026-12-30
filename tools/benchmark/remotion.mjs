#!/usr/bin/env node
// Headless M0 reference. Production app entry and uploads are never modified.
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseLrc } from "../../scripts/lrc-parser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const profiles = ["simple", "full", "legacy-on", "legacy-off"];
const cli = path.join(root, "node_modules/@remotion/cli/remotion-cli.js");
const entry = path.join(root, "tools/benchmark/remotion-scene.tsx");
const epoch = () => performance.now();

export function sceneProps(f, lrc, profile) {
  if (!profiles.includes(profile))
    throw Error("Unknown Remotion profile: " + profile);
  for (const name of ["width", "height", "fps", "frames", "concurrency"])
    if (!Number.isSafeInteger(f[name]) || f[name] < 1)
      throw Error(`Invalid fixture ${name}`);
  if (f.width % 2 || f.height % 2 || f.crf !== 23)
    throw Error("Expected even dimensions and CRF 23");
  if (
    f.schemaVersion !== 1 ||
    f.fontFamily !== "DejaVu Sans" ||
    !f.caption ||
    f.caption.position !== "center" ||
    !/^#[a-f0-9]{6}$/i.test(f.caption.color) ||
    !["fontSize", "fadeMs", "moveMs", "movePixels"].every(
      (k) => Number.isFinite(f.caption[k]) && f.caption[k] > 0,
    )
  )
    throw Error("Unsupported fixture version, font or caption settings");
  if (
    !Number.isFinite(f.durationSeconds) ||
    f.durationSeconds <= 0 ||
    Math.abs(f.frames / f.fps - f.durationSeconds) > 1e-6
  )
    throw Error("Fixture duration does not match frame count");
  const lyrics = parseLrc(lrc).flatMap((line) => {
    const end = Math.min(f.durationSeconds, line.end);
    return end > line.start
      ? [{ ...line, end, duration: end - line.start }]
      : [];
  });
  if (!lyrics.length) throw Error("No visible caption cues");
  return {
    profile,
    width: f.width,
    height: f.height,
    fps: f.fps,
    frames: f.frames,
    video: "source.mp4",
    lyrics,
    caption: f.caption,
  };
}

async function localAsset(base, name) {
  if (
    typeof name !== "string" ||
    !name ||
    path.isAbsolute(name) ||
    /^[a-z]+:/i.test(name)
  )
    throw Error("Expected a relative fixture asset");
  const real = await fs.realpath(path.resolve(base, name));
  const rel = path.relative(base, real);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(".." + path.sep) ||
    path.isAbsolute(rel) ||
    !(await fs.stat(real)).isFile()
  )
    throw Error("Invalid fixture asset: " + name);
  return real;
}
function run(cmd, args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      cwd: root,
      stdio: ["ignore", capture ? "pipe" : process.stderr, process.stderr],
    });
    let data = "";
    if (capture)
      proc.stdout.setEncoding("utf8").on("data", (x) => {
        data += x;
        if (data.length > 1e6) proc.kill();
      });
    proc.once("error", reject);
    proc.once("close", (code, sig) =>
      code === 0
        ? resolve(data)
        : reject(Error(`${path.basename(cmd)} exited ${code ?? sig}`)),
    );
  });
}
export async function renderRemotion({ fixture, profile, output }) {
  if (!fixture || !output || !profiles.includes(profile))
    throw Error(
      "Usage: node tools/benchmark/remotion.mjs --fixture fixture.json --profile simple|full|legacy-on|legacy-off --output fresh/output.mp4",
    );
  const manifestPath = await fs.realpath(fixture);
  const base = path.dirname(manifestPath);
  const f = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const [video, lrc, font] = await Promise.all(
    [f.video, f.lrc, f.font].map((p) => localAsset(base, p)),
  );
  const props = sceneProps(f, await fs.readFile(lrc, "utf8"), profile);
  const target = path.resolve(output);
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (
    await fs.lstat(target).then(
      () => true,
      (e) => (e.code === "ENOENT" ? false : Promise.reject(e)),
    )
  )
    throw Error("Refusing to overwrite " + target);
  const trial = await fs.mkdtemp(path.join(path.dirname(target), ".remotion-"));
  const assets = path.join(trial, "public");
  const tempVideo = path.join(trial, "video.mp4");
  const muxed = path.join(trial, "final.mp4");
  const propsFile = path.join(trial, "props.json");
  try {
    await fs.mkdir(assets);
    await Promise.all([
      fs.copyFile(video, path.join(assets, "source.mp4")),
      fs.copyFile(font, path.join(assets, "font.ttf")),
      fs.writeFile(propsFile, JSON.stringify(props)),
    ]);
    if (profile === "full") {
      const features = await localAsset(base, f.features);
      const samples = JSON.parse(await fs.readFile(features, "utf8"));
      if (
        samples.fps !== f.fps ||
        samples.frames?.length !== f.frames ||
        !samples.frames.every(
          (x) =>
            Number.isFinite(x.bass) &&
            x.bass >= 0 &&
            x.bass <= 1 &&
            Array.isArray(x.waveform) &&
            x.waveform.length === 128 &&
            x.waveform.every((v) => Number.isFinite(v) && Math.abs(v) <= 1),
        )
      )
        throw Error("Invalid fixture audio features");
      await fs.copyFile(features, path.join(assets, "features.json"));
    }
    const started = epoch();
    await run(process.execPath, [
      cli,
      "render",
      entry,
      "M0Reference",
      tempVideo,
      "--codec=h264",
      "--muted",
      "--pixel-format=yuv420p",
      `--crf=${f.crf}`,
      "--x264-preset=medium",
      `--concurrency=${f.concurrency}`,
      `--props=${propsFile}`,
      `--public-dir=${assets}`,
      ...(process.env.VERSEMOTION_BROWSER
        ? [`--browser-executable=${process.env.VERSEMOTION_BROWSER}`]
        : []),
    ]);
    const rendered = epoch();
    await run(process.env.FFMPEG || "ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-n",
      "-i",
      tempVideo,
      "-i",
      video,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ar",
      "48000",
      "-t",
      String(f.durationSeconds),
      "-movflags",
      "+faststart",
      muxed,
    ]);
    const finished = epoch();
    const { streams } = JSON.parse(
      await run(
        process.env.FFPROBE || "ffprobe",
        [
          "-v",
          "error",
          "-count_frames",
          "-show_entries",
          "stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames,duration,sample_rate",
          "-of",
          "json",
          muxed,
        ],
        { capture: true },
      ),
    );
    const v = streams.find((s) => s.codec_type === "video");
    const a = streams.find((s) => s.codec_type === "audio");
    const [num, den] = String(v?.avg_frame_rate).split("/").map(Number);
    if (
      v?.codec_name !== "h264" ||
      v.width !== f.width ||
      v.height !== f.height ||
      num / den !== f.fps ||
      Number(v.nb_read_frames) !== f.frames ||
      a?.codec_name !== "aac" ||
      a.sample_rate !== "48000" ||
      !Number.isFinite(Number(a.duration)) ||
      Math.abs(Number(a.duration) - f.durationSeconds) > 1 / f.fps
    )
      throw Error("Output verification failed: " + JSON.stringify(streams));
    // Publish only a verified file. Hard-link is same filesystem and cannot overwrite.
    await fs.link(muxed, target);
    return {
      backend: "remotion",
      profile,
      output: target,
      wallThroughMuxSeconds: (finished - started) / 1000,
      renderSeconds: (rendered - started) / 1000,
      muxSeconds: (finished - rendered) / 1000,
      verifySeconds: (epoch() - finished) / 1000,
      streams,
    };
  } finally {
    await fs.rm(trial, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  try {
    const { values } = parseArgs({
      options: {
        fixture: { type: "string" },
        profile: { type: "string" },
        output: { type: "string" },
      },
    });
    console.log(JSON.stringify(await renderRemotion(values)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
