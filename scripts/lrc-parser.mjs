export const parseLrc = (source, options = {}) => {
  const tailSeconds = options.tailSeconds ?? 8;
  const rows = source
    .split(/\r?\n/)
    .flatMap((line) => {
      const matches = [...line.matchAll(/\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g)];
      if (matches.length === 0) {
        return [];
      }

      const text = line
        .replace(/\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g, "")
        .replace(/\s*\[[^\]]+\]\s*$/u, "")
        .trim();

      if (!text) {
        return [];
      }

      return matches.map((match) => ({
        start: Number(match[1]) * 60 + Number(match[2]),
        text,
      }));
    })
    .sort((a, b) => a.start - b.start);

  if (rows.length === 0) {
    throw new Error("The LRC file does not contain any timed lyric lines.");
  }

  return rows.map((row, index) => {
    const next = rows[index + 1];
    const end = next ? next.start : row.start + tailSeconds;

    return {
      ...row,
      end,
      duration: end - row.start,
    };
  });
};

export const durationFromLyrics = (lyrics) => {
  const lastLine = lyrics.at(-1);
  return Math.ceil((lastLine?.end ?? 10) + 2);
};
