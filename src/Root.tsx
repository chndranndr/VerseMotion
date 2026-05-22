import "./index.css";
import { Composition } from "remotion";
import {
  audioVisualizerOptions,
  lyricStyleOptions,
  VerseMotionComposition,
  VerseMotionProps,
} from "./Composition";
import {
  durationInFrames,
  durationSeconds,
  fps,
  lyrics,
  videoHeight,
  videoWidth,
} from "./lyrics";

const defaultProps: VerseMotionProps = {
  sourceType: "image",
  videoSrc: "",
  imageSrc:
    "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1920 1080'><rect width='1920' height='1080' fill='%23101116'/><circle cx='1260' cy='360' r='320' fill='%23f4d48a' opacity='0.18'/><circle cx='520' cy='760' r='360' fill='%235c93b8' opacity='0.16'/></svg>",
  audioSrc: "",
  lyrics,
  enabledStyles: lyricStyleOptions.map((option) => option.key),
  enabledVisualizers: audioVisualizerOptions.map((option) => option.key),
  overlayOpacity: 1,
  lyricFontScale: 1,
  lyricGapHideSeconds: 2.5,
  lyricOffsetSeconds: 0,
  renderDurationSeconds: durationSeconds,
  outputWidth: videoWidth,
  outputHeight: videoHeight,
  outputFps: fps,
  aspectRatio: "16:9",
  resolution: "1080p",
  quality: "standard",
  imageFit: "cover",
  backgroundDarken: 0.45,
  backgroundBlur: 0,
  backgroundZoom: 4,
  vignetteStrength: 1,
};

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="VerseMotion"
        component={VerseMotionComposition}
        durationInFrames={durationInFrames}
        fps={fps}
        width={videoWidth}
        height={videoHeight}
        defaultProps={defaultProps}
        calculateMetadata={({ props }) => {
          const lastLine = props.lyrics[props.lyrics.length - 1];
          const lyricDurationSeconds = Math.ceil((lastLine?.end ?? 10) + 2);
          const durationSeconds = Math.ceil(
            props.renderDurationSeconds ?? lyricDurationSeconds,
          );
          const outputFps = props.outputFps ?? fps;

          return {
            durationInFrames: durationSeconds * outputFps,
            fps: outputFps,
            width: props.outputWidth ?? videoWidth,
            height: props.outputHeight ?? videoHeight,
          };
        }}
      />
    </>
  );
};
