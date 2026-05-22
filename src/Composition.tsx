import React from "react";
import {
  createSmoothSvgPath,
  useWindowedAudioData,
  visualizeAudio,
  visualizeAudioWaveform,
} from "@remotion/media-utils";
import {
  AbsoluteFill,
  Easing,
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

export type LyricLine = {
  start: number;
  end: number;
  duration: number;
  text: string;
};

export type VerseMotionProps = {
  sourceType: "video" | "image";
  videoSrc: string;
  imageSrc: string;
  audioSrc: string;
  lyrics: LyricLine[];
  enabledStyles: string[];
  enabledVisualizers: string[];
  overlayOpacity: number;
  lyricFontScale: number;
  lyricGapHideSeconds: number;
  lyricOffsetSeconds: number;
  renderDurationSeconds?: number;
  outputWidth: number;
  outputHeight: number;
  outputFps: number;
  aspectRatio: string;
  resolution: string;
  quality: string;
  imageFit: "cover" | "contain";
  backgroundDarken: number;
  backgroundBlur: number;
  backgroundZoom: number;
  vignetteStrength: number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const splitWords = (text: string) => text.split(/\s+/).filter(Boolean);

const getVisibleActiveIndex = (
  time: number,
  lyrics: LyricLine[],
  lyricGapHideSeconds: number,
) => {
  const active = lyrics.findIndex((line) => time >= line.start && time < line.end);
  if (active !== -1) {
    return active;
  }

  if (lyrics.length === 0) {
    return -1;
  }

  if (time < lyrics[0].start) {
    return -1;
  }

  let previousIndex = -1;
  for (let index = lyrics.length - 1; index >= 0; index -= 1) {
    if (lyrics[index].end <= time) {
      previousIndex = index;
      break;
    }
  }

  if (previousIndex === -1) {
    return -1;
  }

  const previous = lyrics[previousIndex];
  const timeSincePrevious = time - previous.end;

  if (timeSincePrevious <= lyricGapHideSeconds) {
    return previousIndex;
  }

  return -1;
};

const containsEnglish = (text: string) => /[a-z]/i.test(text);

const getAutoFontScale = (text: string, aspectRatio: string) => {
  const compactLength = text.replace(/\s+/gu, "").length;
  const portraitPenalty = aspectRatio === "9:16" || aspectRatio === "4:5" ? 0.82 : 1;

  if (compactLength > 42) {
    return 0.48 * portraitPenalty;
  }

  if (compactLength > 32) {
    return 0.58 * portraitPenalty;
  }

  if (compactLength > 24) {
    return 0.72 * portraitPenalty;
  }

  if (compactLength > 16) {
    return 0.86 * portraitPenalty;
  }

  return portraitPenalty;
};

const resolveMediaSrc = (src: string) => {
  if (/^(https?:|data:|blob:)/u.test(src)) {
    return src;
  }

  return staticFile(src);
};

const visualizerOptions = [
  { key: "bar", label: "Bar visualizer" },
  { key: "circular", label: "Circular visualizer" },
  { key: "waveform", label: "Waveform line" },
  { key: "bass-pulse", label: "Bass pulse" },
];

export const audioVisualizerOptions = visualizerOptions;

type LyricTreatmentProps = {
  index: number;
  localFrame: number;
  progress: number;
  lyrics: LyricLine[];
};

const BasicAppear: React.FC<LyricTreatmentProps> = ({ index, lyrics }) => {
  return <div className="lyricLine basicLine">{lyrics[index].text}</div>;
};

const WordStagger: React.FC<LyricTreatmentProps> = ({
  index,
  localFrame,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const words = splitWords(line.text);
  const emphasis = index % Math.max(words.length, 1);

  return (
    <div className="lyricLine centerLine">
      {words.map((word, wordIndex) => {
        const pop = spring({
          frame: localFrame - wordIndex * 3,
          fps: 30,
          config: { damping: 18, stiffness: 130, mass: 0.7 },
        });
        const y = interpolate(pop, [0, 1], [34, 0]);
        const opacity = interpolate(pop, [0, 0.45, 1], [0, 0.75, 1]);
        const scale = wordIndex === emphasis ? 1 + Math.sin(progress * Math.PI) * 0.12 : 1;

        return (
          <span
            className={wordIndex === emphasis ? "word hot" : "word"}
            key={`${word}-${wordIndex}`}
            style={{
              opacity,
              transform: `translateY(${y}px) scale(${scale})`,
            }}
          >
            {word}
          </span>
        );
      })}
    </div>
  );
};

const MaskReveal: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const reveal = interpolate(progress, [0, 0.22, 0.86, 1], [0, 100, 100, 0]);

  return (
    <div className="maskLayout">
      <div className="overline">0{(index % 9) + 1}</div>
      <div
        className="lyricLine maskLine"
        style={{ clipPath: `inset(0 ${100 - reveal}% 0 0)` }}
      >
        {line.text}
      </div>
      <div className="maskUnderline" style={{ width: `${reveal}%` }} />
    </div>
  );
};

const SplitLayout: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const words = splitWords(lyrics[index].text);
  const pivot = Math.max(1, Math.ceil(words.length / 2));
  const left = words.slice(0, pivot).join(" ");
  const right = words.slice(pivot).join(" ");
  const slide = interpolate(progress, [0, 0.18, 0.86, 1], [80, 0, 0, -50]);

  return (
    <div className="splitLayout">
      <div className="splitPane leftPane" style={{ transform: `translateX(${-slide}px)` }}>
        {left}
      </div>
      <div className="splitRule" />
      <div className="splitPane rightPane" style={{ transform: `translateX(${slide}px)` }}>
        {right}
      </div>
    </div>
  );
};

const VerticalText: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const drift = interpolate(progress, [0, 0.5, 1], [36, 0, -30]);

  return (
    <div className="verticalLayout">
      <div className="verticalGhost">{line.text}</div>
      <div
        className="verticalLine"
        style={{ transform: `translateY(${drift}px) rotate(${interpolate(progress, [0, 1], [-1.5, 1.5])}deg)` }}
      >
        {line.text}
      </div>
    </div>
  );
};

const KineticTracking: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const tracking = interpolate(progress, [0, 0.18, 0.72, 1], [0.22, 0.02, 0.05, 0.28]);
  const scale = interpolate(progress, [0, 0.24, 1], [0.86, 1, 1.04]);

  return (
    <div
      className="lyricLine trackingLine"
      style={{
        letterSpacing: `${tracking}em`,
        transform: `scale(${scale})`,
      }}
    >
      {line.text}
    </div>
  );
};

const WaveMotion: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const words = splitWords(lyrics[index].text);

  return (
    <div className="lyricLine waveLine">
      {words.map((word, wordIndex) => {
        const y = Math.sin(progress * Math.PI * 2 + wordIndex * 0.8) * 16;
        const rotate = Math.sin(progress * Math.PI * 2 + wordIndex) * 3;
        return (
          <span
            className="word"
            key={`${word}-${wordIndex}`}
            style={{ transform: `translateY(${y}px) rotate(${rotate}deg)` }}
          >
            {word}
          </span>
        );
      })}
    </div>
  );
};

const CurvedText: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const words = splitWords(lyrics[index].text);
  const spread = Math.min(115, 48 + words.length * 9);

  return (
    <div className="arcStage">
      {words.map((word, wordIndex) => {
        const t = words.length === 1 ? 0.5 : wordIndex / (words.length - 1);
        const angle = interpolate(t, [0, 1], [-spread / 2, spread / 2]);
        const y = 190 - Math.cos((angle * Math.PI) / 180) * 120;
        const x = Math.sin((angle * Math.PI) / 180) * 430;
        const pulse = interpolate(progress, [0, 0.2, 0.82, 1], [0.3, 1, 1, 0]);

        return (
          <span
            className="arcWord"
            key={`${word}-${wordIndex}`}
            style={{
              opacity: pulse,
              transform: `translate(${x}px, ${y}px) rotate(${angle * 0.26}deg)`,
            }}
          >
            {word}
          </span>
        );
      })}
    </div>
  );
};

const DepthLayer: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const push = interpolate(progress, [0, 0.24, 1], [70, 0, -22]);
  const blur = interpolate(progress, [0, 0.2, 1], [8, 0, 1]);

  return (
    <div className="depthLayout">
      <div className="depthBack">{line.text}</div>
      <div
        className="lyricLine depthFront"
        style={{
          filter: `blur(${blur}px)`,
          transform: `translate3d(0, ${push}px, 0)`,
        }}
      >
        {line.text}
      </div>
    </div>
  );
};

const ShakeLine: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const intensity = Math.sin(progress * Math.PI) * 8;
  const x = Math.sin(progress * 90) * intensity;
  const y = Math.cos(progress * 70) * intensity * 0.35;
  const rotate = Math.sin(progress * 38) * 1.6;

  return (
    <div
      className="lyricLine shakeLine"
      style={{ transform: `translate(${x}px, ${y}px) rotate(${rotate}deg)` }}
    >
      {line.text}
    </div>
  );
};

const CameraPan: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const pan = interpolate(progress, [0, 1], [-60, 60]);
  const rotate = interpolate(progress, [0, 1], [-3, 3]);

  return (
    <div className="cameraCrop">
      <div
        className="lyricLine cameraLine"
        style={{ transform: `translateX(${pan}px) rotate(${rotate}deg)` }}
      >
        {line.text}
      </div>
    </div>
  );
};

const SlideRotate: React.FC<LyricTreatmentProps> = ({
  index,
  progress,
  lyrics,
}) => {
  const line = lyrics[index];
  const enter = interpolate(progress, [0, 0.2, 0.84, 1], [140, 0, 0, -120], {
    easing: Easing.bezier(0.16, 1, 0.3, 1),
  });
  const rotate = interpolate(progress, [0, 0.2, 1], [-7, 0, 1.8]);

  return (
    <div
      className="lyricLine slideRotate"
      style={{ transform: `translateY(${enter}px) rotate(${rotate}deg)` }}
    >
      {line.text}
    </div>
  );
};

const treatments = [
  { key: "word-stagger", label: "Word stagger", Component: WordStagger },
  { key: "mask-reveal", label: "Mask reveal", Component: MaskReveal },
  { key: "split-layout", label: "Split layout", Component: SplitLayout },
  { key: "vertical-text", label: "Vertical text", Component: VerticalText },
  { key: "kinetic-tracking", label: "Kinetic tracking", Component: KineticTracking },
  { key: "wave-motion", label: "Wave motion", Component: WaveMotion },
  { key: "curved-text", label: "Curved text", Component: CurvedText },
  { key: "layered-depth", label: "Layered depth", Component: DepthLayer },
  { key: "subtle-shake", label: "Subtle shake", Component: ShakeLine },
  { key: "camera-pan", label: "Camera pan", Component: CameraPan },
  { key: "slide-rotate", label: "Slide rotate", Component: SlideRotate },
];

export const lyricStyleOptions = treatments.map(({ key, label }) => ({
  key,
  label,
}));

const LyricTreatment: React.FC<
  LyricTreatmentProps & { enabledStyles: string[] }
> = (props) => {
  const treatment = treatments[props.index % treatments.length];
  const Treatment = props.enabledStyles.includes(treatment.key)
    ? treatment.Component
    : BasicAppear;

  return <Treatment {...props} />;
};

const AudioVisualizers: React.FC<{
  audioSrc: string;
  enabledVisualizers: string[];
  overlayOpacity: number;
}> = ({ audioSrc, enabledVisualizers, overlayOpacity }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
    frame,
    fps,
    windowInSeconds: 18,
  });

  if (!audioData) {
    return null;
  }

  const frequencies = visualizeAudio({
    fps,
    frame,
    audioData,
    numberOfSamples: 128,
    optimizeFor: "speed",
    dataOffsetInSeconds,
  });
  const waveform = visualizeAudioWaveform({
    fps,
    frame,
    audioData,
    numberOfSamples: 128,
    windowInSeconds: 0.8,
    dataOffsetInSeconds,
  });
  const bassSamples = frequencies.slice(0, 18);
  const bass =
    bassSamples.reduce((sum, value) => sum + value, 0) / bassSamples.length;
  const pulseScale = 1 + bass * 0.22;
  const pulseOpacity = clamp(0.08 + bass * 0.26, 0.08, 0.28);
  const wavePath = createSmoothSvgPath({
    points: waveform.map((value, index) => ({
      x: (index / Math.max(1, waveform.length - 1)) * width,
      y: height * 0.78 + value * 70,
    })),
  });
  const circularSamples = frequencies.slice(0, 64);
  const barSamples = frequencies.slice(0, 48);

  return (
    <AbsoluteFill
      className="audioVisualizers"
      style={{ opacity: overlayOpacity }}
    >
      {enabledVisualizers.includes("bass-pulse") ? (
        <div
          className="bassPulse"
          style={{
            opacity: pulseOpacity,
            transform: `translate(-50%, -50%) scale(${pulseScale})`,
          }}
        />
      ) : null}
      {enabledVisualizers.includes("bar") ? (
        <div className="barVisualizer">
          {barSamples.map((value, index) => (
            <div
              key={index}
              style={{
                height: `${8 + Math.pow(value, 0.72) * 92}%`,
              }}
            />
          ))}
        </div>
      ) : null}
      {enabledVisualizers.includes("waveform") ? (
        <svg className="waveformVisualizer" viewBox={`0 0 ${width} ${height}`}>
          <path d={wavePath} />
        </svg>
      ) : null}
      {enabledVisualizers.includes("circular") ? (
        <div className="circularVisualizer">
          {circularSamples.map((value, index) => {
            const angle = (index / circularSamples.length) * 360;
            const lineHeight = 16 + Math.pow(value, 0.75) * 82;

            return (
              <span
                key={index}
                style={{
                  height: lineHeight,
                  transform: `rotate(${angle}deg) translateY(-218px)`,
                }}
              />
            );
          })}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

const LyricOverlay: React.FC<{
  lyrics: LyricLine[];
  enabledStyles: string[];
  bassPulseEnabled: boolean;
  lyricGapHideSeconds: number;
  lyricFontScale: number;
  aspectRatio: string;
}> = ({
  lyrics,
  enabledStyles,
  bassPulseEnabled,
  lyricGapHideSeconds,
  lyricFontScale,
  aspectRatio,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const time = frame / fps;
  const activeIndex = getVisibleActiveIndex(time, lyrics, lyricGapHideSeconds);
  const active = lyrics[activeIndex];

  if (!active) {
    return null;
  }

  const lineStart = Math.round(active.start * fps);
  const lineEnd = Math.round(active.end * fps);
  const localFrame = frame - lineStart;
  const progress = clamp((frame - lineStart) / Math.max(1, lineEnd - lineStart), 0, 1);
  const intro = interpolate(progress, [0, 0.08, 0.82, 1], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const emotionalLift = interpolate(activeIndex, [0, lyrics.length - 1], [0, -70]);
  const phraseIsEnglish = containsEnglish(active.text);
  const lyricScale = bassPulseEnabled
    ? 1 + Math.sin(frame / 3) * 0.004
    : 1;
  const autoFontScale = getAutoFontScale(active.text, aspectRatio);

  return (
    <AbsoluteFill className="lyricStage">
      <div
        className="cameraMotion"
        style={{
          transform: `translate3d(${Math.sin(frame / 115) * 18}px, ${
            Math.cos(frame / 140) * 12 + emotionalLift
          }px, 0) scale(${1.01 + Math.sin(frame / 200) * 0.006})`,
        }}
      />
      <div
        className={phraseIsEnglish ? "activeLyric englishPhrase" : "activeLyric"}
        style={{
          opacity: intro,
          transform: `scale(${lyricScale})`,
          "--lyric-font-scale": lyricFontScale,
          "--lyric-auto-scale": autoFontScale,
        } as React.CSSProperties}
      >
        <LyricTreatment
          index={activeIndex}
          localFrame={localFrame}
          progress={progress}
          lyrics={lyrics}
          enabledStyles={enabledStyles}
        />
      </div>
      <div className="progressTrack">
        <div
          className="progressFill"
          style={{ width: `${((activeIndex + progress) / lyrics.length) * 100}%` }}
        />
      </div>
    </AbsoluteFill>
  );
};

export const VerseMotionComposition: React.FC<VerseMotionProps> = ({
  videoSrc,
  sourceType,
  imageSrc,
  audioSrc,
  lyrics,
  enabledStyles,
  enabledVisualizers,
  overlayOpacity,
  lyricFontScale,
  imageFit,
  backgroundDarken,
  backgroundBlur,
  backgroundZoom,
  vignetteStrength,
  lyricGapHideSeconds,
  aspectRatio,
}) => {
  const resolvedVideoSrc = sourceType === "video" ? resolveMediaSrc(videoSrc) : "";
  const resolvedImageSrc = sourceType === "image" ? resolveMediaSrc(imageSrc) : "";
  const resolvedAudioSrc = resolveMediaSrc(audioSrc || videoSrc);
  const safeOverlayOpacity = clamp(overlayOpacity, 0, 1);
  const zoomScale = 1 + backgroundZoom / 100;
  const baseMediaStyle: React.CSSProperties = {
    objectFit: imageFit,
    transform: `scale(${zoomScale})`,
  };

  return (
    <AbsoluteFill className="composition">
      {sourceType === "image" ? (
        <>
          <Img
            src={resolvedImageSrc}
            className="baseImageBackdrop"
            style={{
              filter: `blur(${backgroundBlur}px)`,
              transform: `scale(${1.08 + backgroundZoom / 120})`,
            }}
          />
          <Img
            src={resolvedImageSrc}
            className="baseVideo"
            style={baseMediaStyle}
          />
        </>
      ) : (
        <OffthreadVideo
          src={resolvedVideoSrc}
          className="baseVideo"
          style={baseMediaStyle}
          muted={false}
        />
      )}
      <AbsoluteFill
        className="grade"
        style={{ opacity: clamp(backgroundDarken + safeOverlayOpacity * 0.24, 0, 0.92) }}
      />
      <AbsoluteFill className="vignette" style={{ opacity: vignetteStrength }} />
      {enabledVisualizers.length > 0 &&
      (sourceType === "image" ? resolvedAudioSrc : resolvedVideoSrc) ? (
        <AudioVisualizers
          audioSrc={sourceType === "image" ? resolvedAudioSrc : resolvedVideoSrc}
          enabledVisualizers={enabledVisualizers}
          overlayOpacity={safeOverlayOpacity}
        />
      ) : null}
      <LyricOverlay
        lyrics={lyrics}
        enabledStyles={enabledStyles}
        bassPulseEnabled={enabledVisualizers.includes("bass-pulse")}
        lyricGapHideSeconds={lyricGapHideSeconds}
        lyricFontScale={lyricFontScale}
        aspectRatio={aspectRatio}
      />
    </AbsoluteFill>
  );
};
