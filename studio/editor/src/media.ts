/** Decode a user-selected local audio file for display only. Never estimate peaks. */
export async function analyzePeaks(
  blob: Blob,
  buckets = 500,
): Promise<number[]> {
  if (blob.size > 48 * 1024 * 1024)
    throw new Error(
      "Track too large for browser waveform; native analysis is required.",
    );
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const n = Math.min(buckets, decoded.length),
      out = Array(n).fill(0);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const data = decoded.getChannelData(ch);
      for (let i = 0; i < n; i++) {
        const a = Math.floor((i * data.length) / n),
          b = Math.floor(((i + 1) * data.length) / n);
        for (let j = a; j < b; j++)
          out[i] = Math.max(out[i], Math.min(1, Math.abs(data[j])));
      }
    }
    return out;
  } finally {
    await ctx.close();
  }
}
