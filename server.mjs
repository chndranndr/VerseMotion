import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseLrc } from "./scripts/lrc-parser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = Number(process.env.PORT ?? 4000);
const jobsRoot = path.join(__dirname, "jobs");
const rendersRoot = path.join(__dirname, "renders");
const publicRenderRoot = path.join(__dirname, "public", "render-jobs");
const uiRoot = path.join(__dirname, "web");
const jobs = new Map();
const lyricStyleKeys = [
  "word-stagger",
  "mask-reveal",
  "split-layout",
  "vertical-text",
  "kinetic-tracking",
  "wave-motion",
  "curved-text",
  "layered-depth",
  "subtle-shake",
  "camera-pan",
  "slide-rotate",
];
const audioVisualizerKeys = ["bar", "circular", "waveform", "bass-pulse"];
const compositorBinDir = path.join(
  __dirname,
  "node_modules",
  "@remotion",
  "compositor-win32-x64-msvc",
);
const ffmpegPath = path.join(
  compositorBinDir,
  process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
);
const ffprobePath = path.join(
  compositorBinDir,
  process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
);

const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true });
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const sanitize = (value) =>
  value
    .replace(/\.[^.]+$/u, "")
    .replace(/[^a-z0-9]+/giu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 48)
    .toLowerCase() || "versemotion";

ensureDir(jobsRoot);
ensureDir(rendersRoot);
ensureDir(publicRenderRoot);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const uploadDir = path.join(jobsRoot, "incoming");
      ensureDir(uploadDir);
      cb(null, uploadDir);
    },
    filename: (_req, file, cb) => {
      cb(null, `${Date.now()}-${sanitize(file.originalname)}${path.extname(file.originalname)}`);
    },
  }),
  limits: {
    files: 3,
    fileSize: 1024 * 1024 * 1024 * 2,
  },
});
const uploadFields = upload.fields([
  { name: "video", maxCount: 1 },
  { name: "image", maxCount: 1 },
  { name: "audio", maxCount: 1 },
  { name: "lrc", maxCount: 1 },
]);

const handleUpload = (req, res, next) => {
  uploadFields(req, res, (error) => {
    if (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Invalid upload",
      });
      return;
    }

    next();
  });
};

const setJob = (jobId, patch) => {
  const existing = jobs.get(jobId);
  if (!existing) {
    return;
  }

  jobs.set(jobId, {
    ...existing,
    ...patch,
  });
};

const runCommand = ({ command, args, cwd, jobId, onProgress }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      shell: false,
    });

    let stderr = "";
    const read = (chunk) => {
      const text = chunk.toString();
      stderr += text;
      onProgress?.(text);
    };

    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(stderr.trim() || `Command failed with code ${code}`));
    });

    setJob(jobId, { child });
  });

const probeDurationSeconds = (filePath) =>
  new Promise((resolve, reject) => {
    const child = spawn(ffprobePath, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ], {
      cwd: __dirname,
      windowsHide: true,
      shell: false,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `ffprobe failed with code ${code}`));
        return;
      }

      const duration = Number.parseFloat(stdout.trim());
      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error("Could not read source media duration."));
        return;
      }

      resolve(duration);
    });
  });

const parseRenderProgress = (text, jobId) => {
  const rendered = text.match(/Rendered\s+(\d+)\/(\d+)/u);
  if (rendered) {
    const done = Number(rendered[1]);
    const total = Number(rendered[2]);
    const progress = Math.max(12, Math.min(88, Math.round((done / total) * 76) + 12));
    setJob(jobId, {
      status: "rendering",
      progress,
      message: `Rendering frames ${done}/${total}`,
    });
  }

  const encoded = text.match(/Encoded\s+(\d+)\/(\d+)/u);
  if (encoded) {
    setJob(jobId, {
      status: "rendering",
      progress: 90,
      message: `Encoding video ${encoded[1]}/${encoded[2]}`,
    });
  }
};

const getRequestOptions = (body) => {
  const requestedStyles = Array.isArray(body.styles)
    ? body.styles
    : body.styles
      ? [body.styles]
      : [];
  const requestedVisualizers = Array.isArray(body.visualizers)
    ? body.visualizers
    : body.visualizers
      ? [body.visualizers]
      : [];

  return {
    enabledStyles: requestedStyles.filter((style) => lyricStyleKeys.includes(style)),
    enabledVisualizers: requestedVisualizers.filter((visualizer) =>
      audioVisualizerKeys.includes(visualizer),
    ),
    overlayOpacity: clamp(Number(body.overlayOpacity ?? 100) / 100, 0, 1),
    lyricGapHideSeconds: clamp(Number(body.lyricGapHideSeconds ?? 2.5), 0, 20),
  };
};

const prepareUploadJob = ({ files, body, prefix }) => {
  const sourceMode = body.sourceMode === "image" ? "image" : "video";
  const video = files.video?.[0];
  const image = files.image?.[0];
  const audio = files.audio?.[0];
  const lrc = files.lrc?.[0];

  if (!lrc) {
    throw new Error("Upload an LRC file.");
  }

  if (sourceMode === "video" && !video) {
    throw new Error("Upload a base video and an LRC file.");
  }

  if (sourceMode === "image" && (!image || !audio)) {
    throw new Error("Upload an image, an audio file, and an LRC file.");
  }

  const primary = sourceMode === "image" ? image : video;
  const jobId = `${prefix}-${new Date().toISOString().replace(/[:.]/gu, "-")}-${sanitize(primary.originalname)}`;
  const inputDir = path.join(jobsRoot, jobId, "input");
  const renderDir = path.join(rendersRoot, jobId);
  ensureDir(inputDir);
  ensureDir(renderDir);

  const videoPath = video ? path.join(
    inputDir,
    `${sanitize(video.originalname)}${path.extname(video.originalname) || ".mp4"}`,
  ) : "";
  const imagePath = image ? path.join(
    inputDir,
    `${sanitize(image.originalname)}${path.extname(image.originalname) || ".png"}`,
  ) : "";
  const audioPath = audio ? path.join(
    inputDir,
    `${sanitize(audio.originalname)}${path.extname(audio.originalname) || ".mp3"}`,
  ) : videoPath;
  const lrcPath = path.join(
    inputDir,
    `${sanitize(lrc.originalname)}${path.extname(lrc.originalname) || ".lrc"}`,
  );
  if (video && videoPath) {
    fs.renameSync(video.path, videoPath);
  }
  if (image && imagePath) {
    fs.renameSync(image.path, imagePath);
  }
  if (audio && audioPath) {
    fs.renameSync(audio.path, audioPath);
  }
  fs.renameSync(lrc.path, lrcPath);

  return {
    id: jobId,
    sourceType: sourceMode,
    videoPath,
    imagePath,
    audioPath,
    lrcPath,
    renderDir,
    ...getRequestOptions(body),
  };
};

const buildRenderProps = (job, lyrics) => {
  const publicJobDir = path.join(publicRenderRoot, job.id);
  ensureDir(publicJobDir);
  const copyPublic = (filePath) => {
    if (!filePath) {
      return "";
    }

    const publicName = path.basename(filePath);
    fs.copyFileSync(filePath, path.join(publicJobDir, publicName));
    return `render-jobs/${job.id}/${publicName}`;
  };

  const videoSrc = copyPublic(job.videoPath);
  const imageSrc = copyPublic(job.imagePath);
  const audioSrc = copyPublic(job.audioPath);

  return {
    sourceType: job.sourceType,
    videoSrc,
    imageSrc,
    audioSrc,
    lyrics,
    enabledStyles: job.enabledStyles,
    enabledVisualizers: job.enabledVisualizers,
    overlayOpacity: job.overlayOpacity,
    lyricGapHideSeconds: job.lyricGapHideSeconds,
    renderDurationSeconds: job.renderDurationSeconds,
  };
};

const renderJob = async (job) => {
  try {
    setJob(job.id, {
      status: "preparing",
      progress: 5,
      message: "Reading LRC and preparing render inputs",
    });

    const lrcSource = fs.readFileSync(job.lrcPath, "utf8");
    const lyrics = parseLrc(lrcSource);
    const sourceDurationSeconds = await probeDurationSeconds(job.audioPath);
    job.renderDurationSeconds = sourceDurationSeconds;
    const videoOnlyPath = path.join(job.renderDir, "video-only.mp4");
    const finalPath = path.join(job.renderDir, "final.mp4");
    const props = buildRenderProps(job, lyrics);

    setJob(job.id, {
      progress: 10,
      message: `Parsed ${lyrics.length} timed lyric lines; source duration ${Math.round(sourceDurationSeconds)}s`,
    });

    await runCommand({
      command: process.execPath,
      cwd: __dirname,
      jobId: job.id,
      args: [
        path.join(__dirname, "node_modules", "@remotion", "cli", "remotion-cli.js"),
        "render",
        "src/index.ts",
        "VerseMotion",
        videoOnlyPath,
        "--codec=h264",
        "--overwrite",
        "--muted",
        "--props",
        JSON.stringify(props),
      ],
      onProgress: (text) => parseRenderProgress(text, job.id),
    });

    setJob(job.id, {
      status: "muxing",
      progress: 94,
      message: "Muxing original audio into rendered video",
    });

    await runCommand({
      command: ffmpegPath,
      cwd: __dirname,
      jobId: job.id,
      args: [
        "-hide_banner",
        "-y",
        "-i",
        videoOnlyPath,
        "-i",
        job.audioPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-shortest",
        finalPath,
      ],
    });

    setJob(job.id, {
      status: "complete",
      progress: 100,
      message: "Render complete",
      outputUrl: `/renders/${job.id}/final.mp4`,
      child: null,
    });
  } catch (error) {
    setJob(job.id, {
      status: "failed",
      progress: 100,
      message: error instanceof Error ? error.message : "Render failed",
      child: null,
    });
  }
};

app.use(express.static(uiRoot));
app.use("/renders", express.static(rendersRoot));

app.post(
  "/api/render",
  handleUpload,
  (req, res) => {
    try {
      const uploadJob = prepareUploadJob({
        files: req.files ?? {},
        body: req.body,
        prefix: "render",
      });
      const job = {
        ...uploadJob,
        status: "queued",
        progress: 0,
        message: "Queued",
        outputUrl: null,
        child: null,
      };

      jobs.set(job.id, job);
      res.json({ jobId: job.id });
      void renderJob(job);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Invalid upload",
      });
    }
  },
);

app.post(
  "/api/preview",
  handleUpload,
  async (req, res) => {
    try {
      const job = prepareUploadJob({
        files: req.files ?? {},
        body: req.body,
        prefix: "preview",
      });
      const lrcSource = fs.readFileSync(job.lrcPath, "utf8");
      const lyrics = parseLrc(lrcSource);
      const props = buildRenderProps(job, lyrics);
      const firstLyricFrame = Math.max(0, Math.round((lyrics[0]?.start ?? 0) * 30));
      const previewFrame = Math.max(0, firstLyricFrame + 18);
      const outputPath = path.join(job.renderDir, "preview.png");

      await runCommand({
        command: process.execPath,
        cwd: __dirname,
        jobId: job.id,
        args: [
          path.join(__dirname, "node_modules", "@remotion", "cli", "remotion-cli.js"),
          "still",
          "src/index.ts",
          "VerseMotion",
          outputPath,
          "--frame",
          String(previewFrame),
          "--scale",
          "0.5",
          "--props",
          JSON.stringify(props),
        ],
      });

      res.json({
        previewUrl: `/renders/${job.id}/preview.png`,
        frame: previewFrame,
      });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Preview failed",
      });
    }
  },
);

app.get("/api/jobs/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);

  if (!job) {
    res.status(404).json({ error: "Job not found" });
    return;
  }

  res.json({
    status: job.status,
    progress: job.progress,
    message: job.message,
    outputUrl: job.outputUrl,
  });
});

app.listen(port, () => {
  console.log(`VerseMotion running at http://localhost:${port}`);
});
