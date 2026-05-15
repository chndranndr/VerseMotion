import "./index.css";
import { Composition } from "remotion";
import {
  audioVisualizerOptions,
  lyricStyleOptions,
  VerseMotionComposition,
  VerseMotionProps,
} from "./Composition";
import { durationInFrames, fps, lyrics, videoHeight, videoWidth } from "./lyrics";

const defaultProps: VerseMotionProps = {
  sourceType: "video",
  videoSrc: "I-Wanna-Be_free.mp4",
  imageSrc: "I-Wanna-Be_free.mp4",
  audioSrc: "I-Wanna-Be_free.mp4",
  lyrics,
  enabledStyles: lyricStyleOptions.map((option) => option.key),
  enabledVisualizers: audioVisualizerOptions.map((option) => option.key),
  overlayOpacity: 1,
  lyricGapHideSeconds: 2.5,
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

          return {
            durationInFrames: durationSeconds * fps,
            fps,
            width: videoWidth,
            height: videoHeight,
          };
        }}
      />
    </>
  );
};
