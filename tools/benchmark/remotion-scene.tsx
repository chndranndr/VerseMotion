import React, { useEffect, useState } from "react";
import {
  AbsoluteFill,
  Composition,
  OffthreadVideo,
  cancelRender,
  continueRender,
  delayRender,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from "remotion";
import {
  VerseMotionComposition,
  lyricStyleOptions,
  type LyricLine,
} from "../../src/Composition";
import { captionAt, type CaptionStyle } from "./remotion-layout";
import "../../src/index.css";

type Features = { bass: number; waveform: number[] };
type Props = {
  profile: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  video: string;
  lyrics: LyricLine[];
  caption: CaptionStyle;
};
const defaults: Props = {
  profile: "simple",
  width: 1920,
  height: 1080,
  fps: 30,
  frames: 900,
  video: "source.mp4",
  lyrics: [],
  caption: {
    fontSize: 64,
    color: "#FFFFFF",
    position: "center",
    fadeMs: 120,
    moveMs: 180,
    movePixels: 24,
  },
};

// Production layout and treatment selection; not an equivalence candidate for the parity scene.
const Legacy: React.FC<Props> = (p) => (
  <VerseMotionComposition
    sourceType="video"
    videoSrc={p.video}
    audioSrc={p.video}
    imageSrc=""
    lyrics={p.lyrics}
    enabledStyles={lyricStyleOptions.map((s) => s.key)}
    enabledVisualizers={
      p.profile === "legacy-on" ? ["waveform", "bass-pulse"] : []
    }
    overlayOpacity={1}
    lyricFontScale={1}
    lyricGapHideSeconds={2.5}
    lyricOffsetSeconds={0}
    outputWidth={p.width}
    outputHeight={p.height}
    outputFps={p.fps}
    aspectRatio="16:9"
    resolution="1080p"
    quality="standard"
    imageFit="cover"
    backgroundDarken={0.45}
    backgroundBlur={0}
    backgroundZoom={4}
    vignetteStrength={1}
  />
);

const Scene: React.FC<Props> = (p) => {
  const frame = useCurrentFrame();
  const [handle] = useState(() =>
    delayRender("M0 pinned font and audio features"),
  );
  const [ready, setReady] = useState(false);
  const [features, setFeatures] = useState<Features[] | null>(null);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const font = await new FontFace(
        "M0Pinned",
        `url(${staticFile("font.ttf")})`,
      ).load();
      if (!active) return;
      document.fonts.add(font);
      if (p.profile === "full") {
        const response = await fetch(staticFile("features.json"));
        if (!response.ok) throw Error(`Feature load: ${response.status}`);
        const data = await response.json();
        if (data.fps !== p.fps || data.frames.length !== p.frames)
          throw Error("Feature timebase mismatch");
        if (active) setFeatures(data.frames);
      }
      if (active) setReady(true);
    };
    void load().catch((err) => {
      if (active) cancelRender(err);
    });
    return () => {
      active = false;
    };
  }, [p.profile, p.fps, p.frames, handle]);
  useEffect(() => {
    if (ready) continueRender(handle);
  }, [ready, handle]);
  if (p.profile.startsWith("legacy-"))
    return (
      <>
        <style>{":root{font-family:M0Pinned,sans-serif}"}</style>
        <Legacy {...p} />
      </>
    );
  const full = p.profile === "full";
  const f = features?.[frame];
  const { cue, alpha, dy } = captionAt(frame, p.fps, p.lyrics, p.caption);
  const scale = p.height / 1080;
  const radius = 180 * scale * (1 + 0.22 * (f?.bass ?? 0));
  const pts = f?.waveform
    .map((v, i) => `${(i * p.width) / 127},${0.78 * p.height + 70 * scale * v}`)
    .join(" ");
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <OffthreadVideo
        muted
        src={staticFile(p.video)}
        style={{
          position: "absolute",
          width: "100%",
          height: "100%",
          objectFit: "cover",
          transform: full ? "scale(1.04)" : "none",
        }}
      />
      {full && (
        <>
          <AbsoluteFill
            style={{
              background:
                "radial-gradient(ellipse 50% 50% at center, rgba(0,0,0,0) 40%, rgba(0,0,0,.45) 100%)",
            }}
          />
          <svg
            width={p.width}
            height={p.height}
            style={{ position: "absolute", inset: 0 }}
          >
            <circle
              cx={p.width / 2}
              cy={p.height / 2}
              r={radius}
              fill="rgba(244,212,138,.12)"
            />
            {pts && (
              <polyline
                points={pts}
                fill="none"
                stroke="white"
                strokeWidth={2 * scale}
              />
            )}
          </svg>
        </>
      )}
      {cue && (
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: `translate(-50%, -50%) translateY(${dy}px)`,
            whiteSpace: "pre",
            fontFamily: "M0Pinned",
            fontSize: p.caption.fontSize,
            lineHeight: 1,
            fontWeight: 400,
            color: p.caption.color,
            opacity: alpha,
          }}
        >
          {cue.text}
        </div>
      )}
    </AbsoluteFill>
  );
};
const Root = () => (
  <Composition
    id="M0Reference"
    component={Scene}
    defaultProps={defaults}
    durationInFrames={defaults.frames}
    fps={defaults.fps}
    width={defaults.width}
    height={defaults.height}
    calculateMetadata={({ props: p }) => ({
      width: p.width,
      height: p.height,
      fps: p.fps,
      durationInFrames: p.frames,
    })}
  />
);
registerRoot(Root);
