import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  type FlvItem,
  FlvReader,
  type SoundPacket,
  type VideoPacket,
} from "../../../packages/format/dist/index.js";
import {
  prepareVideo,
  VIDEO_CODECS,
  VideoDecoder,
} from "../../../packages/native/dist/video/index.js";
import { flv, flvHeader, flvTag, flvTags } from "../../flv-writer.ts";
import { videoFile } from "../../player/videos.ts";

const SOUND = 8;
const VIDEO = 9;
const SCRIPT = 18;

/** `bytes` read in pieces of the sizes `size` gives. */
function pieces(bytes: Uint8Array, start: "header" | "tag", size: () => number): FlvItem[] {
  const reader = new FlvReader(start);
  const items: FlvItem[] = [];
  for (let at = 0; at < bytes.length; ) {
    const end = Math.min(bytes.length, at + size());
    items.push(...reader.feed(bytes.subarray(at, end)));
    at = end;
  }

  return items;
}

/** What `bytes` hold, the same however they are cut: whole, byte by byte, and at random places. */
function read(bytes: Uint8Array, start: "header" | "tag" = "header"): FlvItem[] {
  const items = pieces(bytes, start, () => bytes.length);
  assert.deepEqual(
    pieces(bytes, start, () => 1),
    items,
  );
  let seed = 1;
  for (let round = 0; round < 20; round++) {
    const random = () => {
      seed = (seed * 48271) % 0x7fffffff;
      return 1 + (seed % 40);
    };
    assert.deepEqual(pieces(bytes, start, random), items);
  }

  return items;
}

/** The one item of a file that has the one tag `body` is of. */
function only(type: number, body: number[]): FlvItem {
  const items = read(flv([flvTag(type, body, { time: 40 })]));
  assert.equal(items.length, 1);
  assert.equal(items[0].time, 40);
  assert.equal(items[0].at, 13);
  return items[0];
}

const bytes = (...values: number[]) => new Uint8Array(values);

test("the header says what the file has, and a longer one is passed over", () => {
  for (const [flags, sound, video] of [
    [5, true, true],
    [4, true, false],
    [1, false, true],
    [0xfa, false, false],
  ] as const) {
    for (const more of [0, 7]) {
      const file = flv([flvTag(SCRIPT, [1])], flvHeader({ version: 2, flags, more }));
      const reader = new FlvReader();
      assert.deepEqual(reader.feed(file.subarray(0, 8)), []);
      assert.equal(reader.header, null);
      const items = reader.feed(file.subarray(8));
      assert.deepEqual(reader.header, { version: 2, sound, video });
      assert.deepEqual(items, [{ type: "script", time: 0, at: 13 + more, data: bytes(1) }]);
      assert.deepEqual(read(file), items);
    }
  }

  // One that says it is shorter than it is, or longer than the file will ever be.
  const short = flv([flvTag(SCRIPT, [1])]);
  short[8] = 0;
  assert.equal(read(short).length, 1);
  short[5] = 0xff;
  assert.equal(read(short).length, 0);
});

test("bytes that are no FLV are refused, and nothing more is read of them", () => {
  const reader = new FlvReader();
  assert.deepEqual(reader.feed(new TextEncoder().encode("<html><body>Not Found")), []);
  assert.equal(reader.refused, true);
  assert.equal(reader.header, null);
  assert.deepEqual(reader.feed(flv([flvTag(SCRIPT, [1])])), []);

  // Too short to tell: no header has come.
  const empty = new FlvReader();
  assert.deepEqual(empty.feed(bytes()), []);
  assert.deepEqual([empty.header, empty.refused, empty.cut], [null, false, false]);
  empty.feed(bytes(0x46, 0x4c));
  assert.deepEqual([empty.header, empty.refused, empty.cut], [null, false, true]);

  // The third byte tells, in whatever pieces they come.
  empty.feed(bytes(0x56));
  assert.deepEqual([empty.header, empty.refused], [null, false]);
  const text = new FlvReader();
  text.feed(bytes(0x46, 0x4c));
  text.feed(bytes(0x4d));
  assert.deepEqual([text.header, text.refused], [null, true]);

  // Nor is it cut short, wherever its pieces end.
  for (const size of [1, 3, 9, 40]) {
    const page = new FlvReader();
    for (let at = 0; at < 40; at += size) {
      page.feed(new Uint8Array(size).fill(0x3c));
    }

    assert.deepEqual([page.refused, page.cut], [true, false], `in pieces of ${size}`);
  }
});

test("each number of a sound's codec has its name and its samples' own rate and channels", () => {
  const RATES = [5512.5, 11025, 22050, 44100];
  for (let flags = 0; flags < 256; flags++) {
    const rate = RATES[(flags >> 2) & 3];
    const channels = flags & 1 ? 2 : 1;
    const of = (codec: string, sampleRate = rate, own: number = channels, sampleSize = 16) => ({
      codec,
      format: { sampleRate, sampleSize, channels: own },
      data: bytes(7, 8, 9),
    });
    const pcm = of("pcm", rate, channels, flags & 2 ? 16 : 8);
    const unknown = { codec: "unknown", format: null, data: bytes(flags, 7, 8, 9) };
    const expected = [
      pcm,
      of("adpcm"),
      of("mp3"),
      pcm,
      of("nellymoser", 16000, 1),
      of("nellymoser", 8000, 1),
      of("nellymoser", rate, 1),
      of("alaw", 8000),
      of("mulaw", 8000),
      unknown,
      null,
      of("speex", 16000, 1),
      unknown,
      unknown,
      of("mp3", 8000),
      unknown,
    ][flags >> 4];
    if (expected) {
      const item = only(SOUND, [flags, 7, 8, 9]);
      assert.deepEqual(item, { type: "sound", time: 40, at: 13, ...expected }, `flags ${flags}`);
    }
  }
});

test("AAC's setup is told apart from its frames, whose tag knows nothing of their samples", () => {
  const items = read(
    flv([
      flvTag(SOUND, [0xaf, 0, 0x12, 0x10], { time: 5 }),
      flvTag(SOUND, [0xaf, 1, 7, 8], { time: 28 }),
    ]),
  );
  assert.deepEqual(items, [
    { type: "setup", time: 5, at: 13, codec: "aac", description: bytes(0x12, 0x10) },
    { type: "sound", time: 28, at: 32, codec: "aac", format: null, data: bytes(7, 8) },
  ]);
});

/** A video packet that starts a one-tag file. */
const frame = (codec: string, data: Uint8Array, more: Partial<VideoPacket> = {}) => ({
  type: "video",
  time: 40,
  at: 13,
  codec,
  key: false,
  delay: 0,
  cutWidth: 0,
  cutHeight: 0,
  data,
  ...more,
});

test("each number of a video's codec has its name, and its frames go without FLV's own bytes", () => {
  assert.deepEqual(only(VIDEO, [0x22, 7, 8, 9]), frame("sorenson", bytes(7, 8, 9)));
  assert.deepEqual(only(VIDEO, [0x23, 7, 8, 9]), frame("screen", bytes(7, 8, 9)));
  assert.deepEqual(only(VIDEO, [0x26, 7, 8, 9]), frame("screen2", bytes(7, 8, 9)));
  assert.deepEqual(
    only(VIDEO, [0x24, 0x5c, 7, 8]),
    frame("vp6", bytes(7, 8), { cutWidth: 5, cutHeight: 12 }),
  );
  // The place of the alpha, in three bytes, is the decoder's to read.
  assert.deepEqual(
    only(VIDEO, [0x25, 0xf1, 0, 0, 9, 7, 8]),
    frame("vp6Alpha", bytes(0, 0, 9, 7, 8), { cutWidth: 15, cutHeight: 1 }),
  );
  for (const codec of [0, 1, 8, 9, 12, 15]) {
    const body = [0x20 | codec, 7, 8, 9];
    assert.deepEqual(only(VIDEO, body), frame("unknown", bytes(...body)), `codec ${codec}`);
  }
});

test("a key frame is one by the file's word, a server's too", () => {
  const keys = [1, 2, 3, 4].map((kind) => (only(VIDEO, [(kind << 4) | 2, 7]) as VideoPacket).key);
  assert.deepEqual(keys, [true, false, false, true]);
});

test("H.264's setup is told apart, and a frame may be shown later than it is decoded, or earlier", () => {
  assert.deepEqual(only(VIDEO, [0x17, 0, 0, 0, 0, 1, 0x64, 0]), {
    type: "setup",
    time: 40,
    at: 13,
    codec: "h264",
    description: bytes(1, 0x64, 0),
  });
  assert.deepEqual(
    only(VIDEO, [0x17, 1, 1, 0, 2, 7, 8]),
    frame("h264", bytes(7, 8), { key: true, delay: 65538 }),
  );
  assert.deepEqual(
    only(VIDEO, [0x27, 1, 0xff, 0xff, 0xfe, 7]),
    frame("h264", bytes(7), { delay: -2 }),
  );
});

test("a tag that says something of the frames is a mark", () => {
  const mark = (name: string) => ({ type: "mark", time: 40, at: 13, mark: name });
  assert.deepEqual(only(VIDEO, [0x17, 2, 0, 0, 0]), mark("sequenceEnd"));
  assert.deepEqual(only(VIDEO, [0x17, 2]), mark("sequenceEnd"));
  assert.deepEqual(only(VIDEO, [0x52, 0]), mark("seekStart"));
  assert.deepEqual(only(VIDEO, [0x52, 1]), mark("seekEnd"));
  // H.264's own bytes before it, or not.
  assert.deepEqual(only(VIDEO, [0x57, 1, 0, 0, 0, 0]), mark("seekStart"));
  assert.deepEqual(only(VIDEO, [0x57, 1]), mark("seekEnd"));
});

test("what the reader does not know, cannot read or is encrypted is given as it is", () => {
  for (const [type, ...body] of [
    // Of no type FLV has, and encrypted ones.
    [0],
    [15, 1, 2],
    [0x20 | SOUND, 0x2f, 1],
    [0x20 | VIDEO, 0x12, 1],
    // Nothing in them, or too little.
    [SOUND],
    [VIDEO],
    [SOUND, 0xaf],
    [VIDEO, 0x17],
    [VIDEO, 0x17, 1, 0, 0],
    // Packet types AAC and H.264 have not.
    [SOUND, 0xaf, 2, 1],
    [VIDEO, 0x17, 3, 0, 0, 0, 1],
    // A command that is none, and frames of no kind, those of "enhanced" FLV among them.
    [VIDEO, 0x52],
    [VIDEO, 0x52, 2],
    [VIDEO, 0x02, 1],
    [VIDEO, 0x62, 1],
    [VIDEO, 0x91, 0x68, 0x76, 0x63, 0x31, 1],
  ]) {
    assert.deepEqual(only(type, body), {
      type: "unknown",
      time: 40,
      at: 13,
      tag: type,
      data: bytes(...body),
    });
  }

  // The two highest bits of a type mean nothing.
  assert.equal(only(0xc0 | SCRIPT, [1]).type, "script");
});

test("a frame of nothing is still a frame", () => {
  assert.deepEqual(only(VIDEO, [0x22]), frame("sorenson", bytes()));
  assert.deepEqual(only(VIDEO, [0x24]), frame("vp6", bytes()));
  assert.equal((only(SOUND, [0x2f]) as SoundPacket).data.length, 0);
});

test("script data is given as its AMF0 bytes, at its time", () => {
  const data = [2, 0, 1, 0x61, 5];
  assert.deepEqual(only(SCRIPT, data), { type: "script", time: 40, at: 13, data: bytes(...data) });
});

test("times have 32 bits with their sign, and stand as the file has them", () => {
  const times = [0, 0xffffff, 0x1000000, 0x7fffffff, -1, -0x80000000, 30, 10];
  const items = read(flv(times.map((time) => flvTag(SCRIPT, [1], { time }))));
  assert.deepEqual(
    items.map((item) => item.time),
    times,
  );
});

test("a wrong size before a tag and a stream id are told before the tag, which comes all the same", () => {
  const tag = (value: number, streamId = 0) => flvTag(SCRIPT, [value], { time: value, streamId });
  const told = (file: Uint8Array) =>
    read(file).map((item) => [item.type === "fault" ? item.fault : item.type, item.time, item.at]);
  assert.deepEqual(told(flv([tag(1), 99, tag(2), tag(3)])), [
    ["script", 1, 13],
    ["sizeBefore", 2, 29],
    ["script", 2, 29],
    ["script", 3, 45],
  ]);
  assert.deepEqual(told(flv([12, tag(1, 0x10000)])), [
    ["sizeBefore", 1, 13],
    ["streamId", 1, 13],
    ["script", 1, 13],
  ]);
  // The last tag's own size has no tag after it.
  assert.deepEqual(told(flv([tag(1), 99])), [["script", 1, 13]]);
});

test("a reader goes on from any tag, with no header", () => {
  const tags = [
    flvTag(VIDEO, [0x12, 1, 2]),
    flvTag(SOUND, [0x2f, 3], { time: 10 }),
    flvTag(VIDEO, [0x22, 4], { time: 20 }),
  ];
  const file = flv(tags);
  const whole = read(file);
  for (const [i, { at }] of whole.entries()) {
    const rest = read(file.subarray(at), "tag").map((item) => ({ ...item, at: item.at + at }));
    assert.deepEqual(rest, whole.slice(i));
  }

  // It starts at the tag itself, not at the size before it, which comes first after a header.
  assert.notDeepEqual(read(flvTags(tags), "tag"), whole);
});

test("a file cut short is told, and one that ends after a tag is not cut", () => {
  const first = flvTag(SOUND, [0x2f, 1, 2, 3]);
  const file = flv([first, flvTag(SOUND, [0x2f])], flvHeader({ more: 3 }));
  const cut: number[] = [];
  const inBody: number[] = [];
  for (let length = 0; length <= file.length; length++) {
    const reader = new FlvReader();
    reader.feed(file.subarray(0, length));
    if (reader.cut) {
      cut.push(length);
    }

    if (reader.inBody) {
      inBody.push(length);
    }
  }

  // Whole: nothing at all; the header, or it and part of the size before a tag or all of it.
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const afterFirst = 16 + first.length;
  assert.deepEqual(cut, [
    ...range(1, 11),
    ...range(17, afterFirst - 1),
    ...range(afterFirst + 5, file.length - 5),
  ]);
  // From the end of a tag's header to its last byte but one.
  assert.deepEqual(inBody, [...range(16 + 11, afterFirst - 1), file.length - 5]);

  const tag = new FlvReader("tag");
  assert.equal(tag.cut, false);
  tag.feed(first.subarray(0, 1));
  assert.equal(tag.cut, true);
  assert.equal(tag.feed(first.subarray(1)).length, 1);
  assert.equal(tag.cut, false);
});

test("a tag that says it is 16 MB takes no memory before its bytes come", () => {
  const forged = flv([flvTag(VIDEO, [0x12, 1, 2, 3])]);
  forged.set([0xff, 0xff, 0xff], 14);
  const before = process.memoryUsage().arrayBuffers;
  const readers = Array.from({ length: 100 }, () => {
    const reader = new FlvReader();
    assert.deepEqual(reader.feed(forged), []);
    return reader;
  });
  // 64 KB a reader, where the sizes said are 1.6 GB in all.
  const taken = process.memoryUsage().arrayBuffers - before;
  assert.ok(taken < 100 * 0x11000, `${taken} bytes`);
  assert.ok(readers.every((reader) => reader.cut));
});

test("a large frame is copied a few times at most, however small its pieces", () => {
  const body = new Uint8Array(3_000_000).fill(5);
  body[0] = 0x12;
  const file = flv([flvTag(VIDEO, body)]);
  // Counted by hand: a mock would keep every array it saw.
  let copied = 0;
  const { set } = Uint8Array.prototype;
  Uint8Array.prototype.set = function (from, at) {
    copied += from.length;
    set.call(this, from, at);
  };
  let items: FlvItem[];
  try {
    items = pieces(file, "header", () => 1024);
  } finally {
    Uint8Array.prototype.set = set;
  }

  assert.equal((items[0] as VideoPacket).data.length, body.length - 1);
  // Once as it comes, and again as its room doubles.
  assert.ok(copied > body.length && copied < body.length * 3.1, `${copied} bytes`);
});

test("a tag whole in its piece is a view of it, any other is of its own bytes", () => {
  const tags = [flvTag(VIDEO, [0x12, 1, 2]), flvTag(VIDEO, [0x22, 3, 4])];
  const file = flv(tags);
  const reader = new FlvReader();
  const cut = file.length - 6;
  const [first] = reader.feed(file.subarray(0, cut)) as VideoPacket[];
  const [second] = reader.feed(file.subarray(cut)) as VideoPacket[];
  assert.equal(first.data.buffer, file.buffer);
  assert.notEqual(second.data.buffer, file.buffer);
  assert.deepEqual([first.data, second.data], [bytes(1, 2), bytes(3, 4)]);
});

test("the frames are as the decoders of embedded video take them", async () => {
  assert.equal(await prepareVideo(), true);
  for (const name of ["sorenson", "vp6-simple", "vp6-alpha"]) {
    const { codec, frames } = videoFile(name);
    const own = codec === VIDEO_CODECS.sorenson ? [] : [0];
    const tags = frames.map((data) => flvTag(VIDEO, [0x20 | codec, ...own, ...data]));
    const packets = read(flv(tags)) as VideoPacket[];
    const decoder = new VideoDecoder(
      VIDEO_CODECS[packets[0].codec as keyof typeof VIDEO_CODECS],
      4096,
      4096,
    );
    assert.deepEqual(
      packets.map((packet) => decoder.decode(packet.data) >= 0),
      frames.map(() => true),
      name,
    );
    assert.deepEqual(
      packets.map((packet) => packet.data),
      frames,
      name,
    );
    decoder.close();
  }
});

/** FFmpeg's Adler-32, which starts from 0 where zlib's starts from 1. */
function adler(data: Uint8Array): number {
  let a = 0;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }

  return ((b << 16) | a) >>> 0;
}

/** The lines `file`.framecrc has for its packets of `kind`, "video" or "audio" (flv/README.md). */
function ffmpegs(file: string, kind: string): string[] {
  const lines = readFileSync(new URL(`./flv/${file}.framecrc`, import.meta.url), "utf8").split(
    "\n",
  );
  const stream = lines.find((line) => /#media_type/.test(line) && line.endsWith(kind))?.at(12);
  return lines
    .filter((line) => line.startsWith(`${stream},`))
    .map((line) => line.replace(/ /g, "").replace(/^(\d+,-?\d+,-?\d+),\d+/, "$1"))
    .map((line) => line.slice(2));
}

for (const [name, setups] of [
  ["sorenson-mp3", []],
  ["h264-aac", ["h264", "aac"]],
] as const) {
  test(`${name}.flv has the packets FFmpeg finds in it`, () => {
    const items = read(new Uint8Array(readFileSync(new URL(`./flv/${name}.flv`, import.meta.url))));
    const line = (packet: VideoPacket | SoundPacket, shown: number, flags: string) =>
      `${packet.time},${shown},${packet.data.length},0x${adler(packet.data).toString(16).padStart(8, "0")}${flags}`;
    const video = items.filter((item) => item.type === "video");
    const sound = items.filter((item) => item.type === "sound");
    assert.deepEqual(
      video.map((packet) => line(packet, packet.time + packet.delay, packet.key ? "" : ",F=0x0")),
      ffmpegs(name, "video"),
    );
    assert.deepEqual(
      sound.map((packet) => line(packet, packet.time, "")),
      ffmpegs(name, "audio"),
    );
    assert.ok(video.length === 10 && sound.length > 20);
    assert.deepEqual(
      items.filter((item) => item.type === "setup").map((item) => item.codec),
      setups,
    );
    // The metadata, the setups and the end of H.264: nothing unknown, nothing wrong.
    assert.equal(
      items.length,
      video.length + sound.length + 1 + (setups.length > 0 ? setups.length + 1 : 0),
    );
  });
}
