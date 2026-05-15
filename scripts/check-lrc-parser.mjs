import assert from "node:assert/strict";
import { parseLrc } from "./lrc-parser.mjs";

const lyrics = parseLrc(`[00:01.00]안녕 world [falsetto]
[00:03.50]You gotta face the world`);

assert.equal(lyrics.length, 2);
assert.equal(lyrics[0].text, "안녕 world");
assert.equal(lyrics[0].start, 1);
assert.equal(lyrics[0].end, 3.5);
assert.equal(lyrics[1].text, "You gotta face the world");
assert.throws(() => parseLrc("no timestamps here"), /does not contain/);

console.log("LRC parser checks passed");
