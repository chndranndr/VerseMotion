export type LyricLine = {
  start: number;
  end: number;
  duration: number;
  text: string;
};

export const fps = 30;
export const videoWidth = 1920;
export const videoHeight = 1080;
export const durationSeconds = 8;
export const durationInFrames = durationSeconds * fps;

export const lyrics: LyricLine[] = [
  {
    start: 0.5,
    end: 2.4,
    duration: 1.9,
    text: "VerseMotion",
  },
  {
    start: 2.4,
    end: 5.1,
    duration: 2.7,
    text: "local kinetic lyric rendering",
  },
  {
    start: 5.1,
    end: 7.4,
    duration: 2.3,
    text: "bring your own media",
  },
];
