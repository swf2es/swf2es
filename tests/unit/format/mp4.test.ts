import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ClientValue,
  type InfoPacket,
  type MediaPacket,
  Mp4Reader,
  type Named,
} from "../../../packages/format/dist/index.js";
import {
  amf0,
  avc1,
  box,
  esds,
  fullBox,
  joined,
  type Layout,
  mp4,
  mp4a,
  type Sample,
  soundEntry,
  type Track,
  table,
  textSample,
  tx3g,
  u32,
  uuidBox,
  XMP,
} from "../../mp4-writer.ts";

const AVC = [1, 77, 0, 30, 0xff, 0xe1, 0, 0];
/** AAC LC at 44.1 kHz in one channel. */
const AAC = [0x12, 0x08];

/** `count` samples whose bytes tell which they are, every `key`-th a key frame. */
const samples = (count: number, { length = 40, key = 1, size = 3, first = 0 } = {}): Sample[] =>
  Array.from({ length: count }, (_, i) => ({
    data: new Uint8Array(size + (i % 3)).fill(first + i),
    length,
    key: i % key === 0,
  }));

/** Pictures of 40 ms, a key frame every 5th, in units of 1 ms. */
const pictures = (count: number, more: Partial<Track> = {}): Track => ({
  scale: 1000,
  entries: [avc1(AVC, 160, 120)],
  samples: samples(count, { key: 5 }),
  ...more,
});

const sound = (count: number, more: Partial<Track> = {}): Track => ({
  scale: 44100,
  entries: [mp4a(AAC)],
  samples: samples(count, { length: 1024, first: 100 }),
  ...more,
});

/** All the packets to be had now. */
function rest(reader: Mp4Reader): MediaPacket[] {
  const packets: MediaPacket[] = [];
  for (let packet = reader.next(); packet; packet = reader.next()) {
    packets.push(packet);
  }

  return packets;
}

/** `packets` with what they tell in place of what makes it. */
const plain = (packets: readonly MediaPacket[]) =>
  packets.map((packet) => (packet.type === "info" ? { ...packet, value: packet.value() } : packet));

/** The reader of `bytes`, which reads them the same however they are cut: whole, byte by byte, and at random places. */
function read(bytes: Uint8Array): { reader: Mp4Reader; packets: MediaPacket[] } {
  const cut = (size: () => number) => {
    const reader = new Mp4Reader();
    const packets: MediaPacket[] = [];
    for (let at = 0; at < bytes.length; ) {
      const end = Math.min(bytes.length, at + size());
      reader.feed(bytes.slice(at, end));
      packets.push(...rest(reader));
      at = end;
    }

    reader.finish();
    return { reader, packets: [...packets, ...rest(reader)] };
  };
  const whole = new Mp4Reader();
  whole.feed(bytes);
  whole.finish();
  const packets = rest(whole);
  let seed = 1;
  const random = () => {
    seed = (seed * 48271) % 0x7fffffff;
    return 1 + (seed % 90);
  };
  for (const size of [() => bytes.length, () => 1, random, random, random]) {
    const other = cut(size);
    assert.equal(other.reader.state, whole.state);
    assert.equal(other.reader.over, whole.over);
    assert.deepEqual(plain(other.packets), plain(packets));
  }

  return { reader: whole, packets };
}

/** Each packet's kind, its time and what its data starts with. */
const brief = (packets: readonly MediaPacket[]): string[] =>
  packets.map((packet) => {
    const first = "data" in packet ? `:${packet.data[0]}` : "";
    return `${packet.type}@${Math.round(packet.time * 10) / 10}${first}`;
  });

/** What the packet of `handler` tells. */
function told(packets: readonly MediaPacket[], handler: string): ClientValue[] {
  return packets
    .filter((packet): packet is InfoPacket => packet.type === "info" && packet.handler === handler)
    .map((packet) => packet.value());
}

const fieldsOf = (value: ClientValue): Named["fields"] => (value as Named).fields;
const metaData = (packets: readonly MediaPacket[]) => fieldsOf(told(packets, "onMetaData")[0]);
/** What onMetaData says of a file with `tracks`. */
const metaOf = (tracks: Track[], layout?: Layout) => metaData(read(mp4(tracks, layout)).packets);

const state = (bytes: Uint8Array): string => read(bytes).reader.state;

test("packets come in the order they play in, whatever order the file has them in", () => {
  const expected = [
    ...["info@0", "setup@0", "video@0:0", "setup@0", "sound@0:100", "sound@23.2:101"],
    ...["video@40:1", "sound@46.4:102", "sound@69.7:103", "video@80:2", "sound@92.9:104"],
    ...["sound@116.1:105", "video@120:3", "video@160:4", "video@200:5"],
  ];
  const layouts: Layout[] = [
    {},
    { index: "last" },
    { order: "track" },
    { order: "reversed" },
    { order: "reversed", index: "last", wide: true },
    { wide: true },
  ];
  for (const layout of layouts) {
    const tracks = [pictures(6, { chunk: 2 }), sound(6, { chunk: 4, wide: layout.wide })];
    const { reader, packets } = read(mp4(tracks, layout));
    assert.deepEqual(brief(packets), expected);
    assert.deepEqual([reader.video, reader.sound, reader.over], ["h264", "aac", true]);
  }
});

test("a packet has its data, where that is in the file, and what its decoder is to know", () => {
  const file = mp4([pictures(2), sound(1)], { order: "track" });
  const { packets } = read(file);
  const [, setup, first, soundSetup, heard, second] = packets;
  const at = file.length - 3 - 4 - 3;
  assert.deepEqual(setup, {
    ...{ type: "setup", codec: "h264", time: 0, at },
    description: Uint8Array.from(AVC),
  });
  assert.deepEqual(first, {
    ...{ type: "video", codec: "h264", time: 0, at, key: true, delay: 0 },
    ...{ cutWidth: 0, cutHeight: 0, data: Uint8Array.of(0, 0, 0) },
  });
  assert.deepEqual(second, {
    ...{ type: "video", codec: "h264", time: 40, at: at + 3, key: false, delay: 0 },
    ...{ cutWidth: 0, cutHeight: 0, data: Uint8Array.of(1, 1, 1, 1) },
  });
  assert.deepEqual(soundSetup, {
    ...{ type: "setup", codec: "aac", time: 0, at: at + 7 },
    description: Uint8Array.from(AAC),
  });
  assert.deepEqual(heard, {
    ...{ type: "sound", codec: "aac", time: 0, at: at + 7, format: null },
    data: Uint8Array.of(100, 100, 100),
  });
});

test("a packet comes as soon as its bytes are there, and the index needs none of the frames", () => {
  const file = mp4([pictures(3)]);
  const start = file.length - 3 - 4 - 5;
  const reader = new Mp4Reader();
  reader.feed(file.slice(0, start - 9));
  assert.deepEqual([reader.state, reader.next()], ["waits", null]);
  reader.feed(file.slice(start - 9, start - 8));
  assert.equal(reader.state, "ready");
  assert.deepEqual(brief(rest(reader)), ["info@0"]);
  reader.feed(file.slice(start - 8, start + 2));
  assert.deepEqual(brief(rest(reader)), []);
  reader.feed(file.slice(start + 2, start + 9));
  assert.deepEqual(brief(rest(reader)), ["setup@0", "video@0:0", "video@40:1"]);
  assert.equal(reader.over, false);
  reader.feed(file.slice(start + 9));
  assert.deepEqual(brief(rest(reader)), ["video@80:2", "end@120"]);
  assert.equal(reader.over, true);
});

test("a file takes up twice its length at most, in pieces of whatever lengths it comes", () => {
  const count = 8000;
  const file = mp4([pictures(count, { samples: samples(count, { key: 50, size: 100 }) })]);
  // Each piece has whole frames, so that what holds it is among their buffers.
  for (const lengths of [[300], [300, 0x4000], [0x3fff, 0xc002], [300, 0x10000], [300, 0x20000]]) {
    const reader = new Mp4Reader();
    const buffers = new Map<ArrayBufferLike, number>();
    let frames = 0;
    for (let at = 0, i = 0; at < file.length; i++) {
      const end = at + lengths[i % lengths.length];
      reader.feed(file.slice(at, end));
      at = end;
      for (let packet = reader.next(); packet; packet = reader.next()) {
        if (packet.type === "video") {
          const { at: place, data } = packet;
          assert.ok(Buffer.from(data).equals(file.subarray(place, place + data.length)));
          buffers.set(data.buffer, data.buffer.byteLength);
          frames++;
        }
      }
    }

    assert.equal(frames, count);
    const held = [...buffers.values()].reduce((sum, length) => sum + length, 0);
    assert.ok(held < 2 * file.length + 0x10000, `${lengths}: ${held} of ${file.length}`);
  }
});

test("pictures alone end where the last of them does", () => {
  const long = [...samples(2), { data: Uint8Array.of(9), length: 1000 }];
  const { packets } = read(mp4([pictures(0, { samples: long })]));
  assert.deepEqual(brief(packets).slice(-2), ["video@80:9", "end@1080"]);
  assert.equal(read(mp4([pictures(2), sound(1)])).packets.at(-1)?.type, "video");
});

test("each time is its own count's, and pictures may be shown before or after it", () => {
  const ntsc = Array.from({ length: 30_000 }, () => ({ data: Uint8Array.of(1), length: 1001 }));
  const file = mp4([pictures(0, { samples: ntsc, scale: 30_000, chunk: 1000 })]);
  const reader = new Mp4Reader();
  reader.feed(file);
  const times = rest(reader).filter(({ type }) => type === "video");
  assert.equal(times[7].time, (7 * 1001 * 1000) / 30_000);
  assert.equal(times[29_999].time, (29_999 * 1001 * 1000) / 30_000);

  const shifts = [2, 5, -3, 0, 0].map((shift) => ({ data: Uint8Array.of(1), length: 25, shift }));
  for (const version of [0, 1]) {
    // The same numbers with a sign in both versions of the table.
    const ctts = table(
      "ctts",
      [
        [1, 2],
        [1, 5],
        [1, -3],
        [2, 0],
      ],
      version,
    );
    const track = pictures(0, { samples: shifts, scale: 500, tables: { ctts } });
    const delays = read(mp4([track])).packets.flatMap((packet) =>
      packet.type === "video" ? [packet.delay] : [],
    );
    assert.deepEqual(delays, [4, 10, -6, 0, 0]);
  }
});

test("an MP4 is told by its first box, as in Flash", () => {
  const whole = mp4([pictures(1)]);
  const bare = whole.slice(20);
  assert.equal(state(whole), "ready");
  assert.equal(state(bare), "ready");
  assert.equal(state(joined([box("wide"), bare])), "ready");
  for (const name of ["free", "skip", "mdat", "uuid", "abcd"]) {
    assert.equal(state(joined([box(name, [1, 2]), bare])), "foreign", name);
  }

  // What it does not know is passed over from there on.
  assert.equal(state(mp4([pictures(1)], { before: [box("free", [1]), box("abcd")] })), "ready");
  assert.equal(state(new TextEncoder().encode("FLV is another kind")), "foreign");
  assert.equal(state(new TextEncoder().encode("12345678")), "foreign");
  // Of less than a box's header nothing is known.
  assert.equal(state(whole.slice(0, 7)), "waits");
  assert.equal(state(new Uint8Array(0)), "waits");
});

test("a file cut in its index, or without one, is broken, and one cut in its frames plays up to there", () => {
  const first = mp4([pictures(4), sound(4)]);
  const last = mp4([pictures(4), sound(4)], { index: "last" });
  assert.equal(state(first.slice(0, 8)), "broken");
  assert.equal(state(first.slice(0, 20)), "broken");
  assert.equal(state(first.slice(0, 400)), "broken");
  assert.equal(state(last.slice(0, -1)), "broken");

  // Four pictures of 3, 4, 5 and 3 bytes, then the sounds: the second picture is not whole.
  const { reader, packets } = read(
    mp4([pictures(4), sound(4)], { order: "track" }).slice(0, -(15 + 15 - 5)),
  );
  assert.deepEqual(brief(packets), ["info@0", "setup@0", "video@0:0"]);
  assert.deepEqual([reader.state, reader.over], ["ready", false]);

  // The sound is missing from its second on: no picture that comes later is given.
  const cut = mp4([pictures(4), sound(4)], { order: "track" }).slice(0, -12);
  assert.deepEqual(brief(read(cut).packets).slice(-2), ["setup@0", "sound@0:100"]);

  const open = mp4([pictures(4)], { index: "last", open: true });
  assert.equal(state(open), "broken", "the frames' box goes on to the end of the file");
  assert.equal(read(mp4([pictures(4)], { open: true })).reader.over, true);
});

test("of two indexes the first counts", () => {
  const other = mp4([pictures(3), sound(9)]);
  const from = Buffer.from(other).indexOf("moov") - 4;
  const moov = other.slice(from, from + Buffer.from(other).readUInt32BE(from));
  const file = (layout: Layout) => brief(read(mp4([pictures(2)], layout)).packets);
  assert.deepEqual(file({ between: [moov] }), file({}));
  assert.deepEqual(file({ after: [moov] }), file({}));
});

test("an index to the end of the file is read at that", () => {
  const file = mp4([pictures(1)], { index: "last" });
  const at = Buffer.from(file).lastIndexOf("moov") - 4;
  file.set(u32(0), at);
  const reader = new Mp4Reader();
  reader.feed(file);
  assert.equal(reader.state, "waits");
  reader.finish();
  assert.equal(reader.state, "ready");
});

test("the first pictures and the first sound that can be played are, whatever else there is", () => {
  const foreign = (name: string, more: Partial<Track> = {}): Track => ({
    ...pictures(2),
    entries: [avc1(AVC).map((byte, i) => (i >= 4 && i < 8 ? name.charCodeAt(i - 4) : byte))],
    ...more,
  });
  const chosen = (...tracks: Track[]) => {
    const { reader, packets } = read(mp4(tracks));
    const first = ["video", "sound"].map(
      (type) => brief(packets.filter((packet) => packet.type === type))[0],
    );
    return [reader.state, ...first];
  };
  const second = pictures(2, { samples: samples(2, { first: 50 }) });
  const heard = sound(2, { samples: samples(2, { length: 1024, first: 150 }) });
  assert.deepEqual(chosen(pictures(2), second, sound(2), heard), [
    ...["ready", "video@0:0", "sound@0:100"],
  ]);
  for (const left of [
    ...[foreign("hvc1"), foreign("avc3"), foreign("mp4v")],
    ...[pictures(0), pictures(2, { entries: [avc1([])] }), pictures(2, { headless: true })],
    ...[pictures(2, { scale: 0 }), pictures(2, { length: 0 }), pictures(2, { entries: [] })],
    ...[pictures(2, { tables: { stts: null } }), pictures(2, { tables: { stsc: null } })],
    ...[pictures(2, { tables: { stco: null } }), pictures(2, { tables: { stsz: null } })],
    pictures(2, { tables: { stts: table("stts", []) } }),
  ]) {
    assert.deepEqual(chosen(left, second), ["ready", "video@0:50", undefined]);
    assert.deepEqual(chosen(left, sound(2)), ["ready", undefined, "sound@0:100"]);
    assert.deepEqual(chosen(left), ["unplayable", undefined, undefined]);
  }

  // Of text alone, or script data, a file plays too.
  const text = { scale: 1000, samples: samples(3, { length: 300 }) };
  for (const entry of [tx3g(), amf0()]) {
    assert.deepEqual(chosen({ ...text, entries: [entry] }), ["ready", undefined, undefined]);
    const { packets } = read(mp4([{ ...text, entries: [entry] }]));
    assert.deepEqual([packets.length, brief(packets).at(-1)], [5, "end@600"]);
    assert.equal(metaData(packets).duration, 0.9);
  }

  assert.deepEqual(chosen(), ["unplayable", undefined, undefined]);
});

test("sound is AAC or MP3, by what its entry says", () => {
  const codecs = (entry: Uint8Array) => {
    const { reader, packets } = read(mp4([sound(1, { entries: [entry] })]));
    const { audiocodecid, aacaot, audiochannels, audiosamplerate } =
      reader.state === "ready" ? metaData(packets) : {};
    return [reader.sound, audiocodecid, aacaot, audiochannels, audiosamplerate];
  };
  const aac = ["aac", "mp4a", 2, 1, 44100];
  const options = { channels: 2, rate: 22050 };
  // AAC's own setup data counts, not what the entry says beside it.
  assert.deepEqual(codecs(soundEntry("mp4a", options, esds(AAC))), aac);
  assert.deepEqual(codecs(soundEntry("mp4a", options, esds(AAC, 0x67))), aac);
  // QuickTime's entries are longer, and may have it in a box of their own.
  assert.deepEqual(codecs(soundEntry("mp4a", { version: 1 }, esds(AAC))), aac);
  assert.deepEqual(codecs(soundEntry("mp4a", { version: 2 }, box("wave", esds(AAC)))), aac);
  for (const entry of [
    soundEntry(".mp3", options),
    soundEntry("mp4a", options, esds(null, 0x6b)),
    soundEntry("mp4a", options, esds(null, 0x69)),
  ]) {
    const name = String.fromCharCode(...entry.subarray(4, 8));
    assert.deepEqual(codecs(entry), ["mp3", name, undefined, 2, 22050]);
  }

  const mp3 = read(mp4([sound(1, { entries: [soundEntry(".mp3", options)] })])).packets;
  assert.deepEqual(brief(mp3), ["info@0", "sound@0:100"]);
  assert.deepEqual(mp3[1].type === "sound" && mp3[1].format, {
    ...{ sampleRate: 22050, sampleSize: 16, channels: 2 },
  });
  for (const nothing of [soundEntry("mp4a"), soundEntry("mp4a", {}, esds(null)), box("mp4a")]) {
    assert.deepEqual(codecs(nothing)[0], null);
  }
});

test("onMetaData tells what the index says, by Flash's names", () => {
  const tracks = [pictures(6), sound(6, { language: "fin" })];
  const file = mp4(tracks);
  const moov = Buffer.from(file).indexOf("moov") + 4;
  const meta = told(read(file).packets, "onMetaData")[0] as Named;
  const identity = { kind: "matrix", numbers: [1, 0, 0, 1, 0, 0] };
  const object = (fields: Named["fields"]): Named => ({ kind: "object", fields });
  const info = (length: number, timescale: number, language: string, sampletype: string) =>
    object({ length, timescale, language, sampledescription: [object({ sampletype })] });
  const frames = Buffer.from(file).indexOf("mdat") + 4;
  // Five pictures, then all six sounds, as the last two are due before the sixth picture.
  const sixth = frames + 3 + 4 + 5 + 3 + 4 + (3 + 4 + 5 + 3 + 4 + 5);
  assert.equal(meta.kind, "array");
  assert.deepEqual(meta.fields, {
    duration: 0.24,
    moovposition: moov,
    ...{ width: 160, height: 120, videocodecid: "avc1", avcprofile: 77, avclevel: 30 },
    videoframerate: 25,
    ...{ audiocodecid: "mp4a", aacaot: 2, audiosamplerate: 44100, audiochannels: 1 },
    seekpoints: [object({ time: 0, offset: frames }), object({ time: 0.2, offset: sixth })],
    trackinfo: [info(240, 1000, "und", "avc1"), info(6144, 44100, "fin", "mp4a")],
    movieHeaderBoxMatrix: identity,
    trackHeaderBoxMatrix: [identity],
  });
  const names = (...of: Track[]) => Object.keys(metaOf(of)).sort().join(" ");
  assert.equal(
    names(sound(1)),
    "aacaot audiochannels audiocodecid audiosamplerate duration moovposition movieHeaderBoxMatrix trackinfo",
  );
  assert.equal(
    names(pictures(6)),
    "avclevel avcprofile duration height moovposition movieHeaderBoxMatrix seekpoints trackHeaderBoxMatrix trackinfo videocodecid videoframerate width",
  );
  // Their times are in whole ms.
  const { seekpoints } = metaOf([
    pictures(12, { scale: 30000, samples: samples(12, { length: 1001, key: 5 }) }),
  ]);
  assert.deepEqual(
    (seekpoints as Named[]).map(({ fields }) => fields.time),
    [0, 0.167, 0.334],
  );
  // Without a table of key frames there is nothing to seek by.
  assert.equal("seekpoints" in metaOf([pictures(5, { tables: { stss: null } })]), false);
  // A track left out is in trackinfo alone, without what its samples are in.
  const left = metaOf([pictures(3, { length: 0 }), sound(1)]);
  assert.equal(left.duration, 1024 / 44100);
  assert.deepEqual((left.trackinfo as ClientValue[])[0], {
    ...object({ length: 0, timescale: 1000, language: "und", sampledescription: [] }),
  });
  // H.264 without setup data has its matrix told besides.
  const bare = metaOf([pictures(3, { entries: [avc1([])] }), sound(1)]);
  assert.deepEqual(bare.trackHeaderBoxMatrix, [identity]);
  assert.equal("width" in bare, false);
});

test("the pictures' size is told as their track is turned, absurd as Flash's", () => {
  const one = 0x10000;
  const turned = (a: number, b: number, c: number, d: number) => {
    const matrix = [a, b, 0, c, d, 0, 5 * one, 6 * one, 0x40000000];
    const { packets } = read(mp4([pictures(5, { matrix })], { matrix }));
    const meta = metaData(packets);
    assert.deepEqual(meta.trackHeaderBoxMatrix, [meta.movieHeaderBoxMatrix]);
    assert.deepEqual(meta.movieHeaderBoxMatrix, {
      kind: "matrix",
      numbers: [...[a, b, c, d].map((value) => value / one), 5, 6],
    });
    const [first] = packets;
    return [meta.width, meta.height, first.type === "info" && first.size];
  };
  assert.deepEqual(turned(one, 0, 0, one), [160, 120, { width: 160, height: 120 }]);
  assert.deepEqual(turned(2 * one, 0, 0, 3 * one), [320, 360, { width: 320, height: 360 }]);
  assert.deepEqual(turned(0, one, -one, 0), [4294967177, 4294967178, null]);
  assert.deepEqual(turned(-one, 0, 0, -one), [4294967137, 4294967177, null]);
  assert.deepEqual(turned(0, -one, one, 0), [120, 4294967177, null]);
});

test("onMetaData has the tags of iTunes' list and of 3GPP", () => {
  const item = (name: string, kind: number, ...bytes: number[]) =>
    box(name, box("data", u32(kind, 0), bytes));
  const text = (value: string) => [...new TextEncoder().encode(value)];
  const list = box(
    "ilst",
    item("\xa9nam", 1, ...text("A title")),
    item("trkn", 0, 0, 0, 0, 3, 0, 9, 0, 0),
    item("tmpo", 21, 0, 120),
    item("cpil", 21, 1),
    item("covr", 14, 1, 2, 3),
    box("----", box("mean", u32(0), text("x")), box("data", u32(1, 0), text("own"))),
    box("none"),
  );
  const title = (name: string, value: string) =>
    fullBox(name, 0, 0, [0x55, 0xc4], text(value), [0]);
  const hdlr = fullBox("hdlr", 0, 0, u32(0, 0, 0, 0, 0));
  const about = (meta: Uint8Array) => box("udta", meta, title("titl", "T"), title("abcd", "no"));
  for (const meta of [fullBox("meta", 0, 0, hdlr, list), box("meta", hdlr, list)]) {
    assert.deepEqual(metaOf([pictures(1)], { more: [about(meta)] }).tags, {
      kind: "array",
      fields: {
        "\xa9nam": "A title",
        ...{ trkn: [3, 9], tmpo: 120, cpil: 1, covr: [Uint8Array.of(1, 2, 3)], "----": "own" },
        "titl-und": "T",
      },
    });
  }

  assert.equal("tags" in metaOf([pictures(1)], { more: [box("udta", box("meta"))] }), false);
});

test("text and script data come at their times, with the track's place in the file", () => {
  const texts = (...values: string[]): Track => ({
    scale: 1000,
    entries: [tx3g()],
    samples: values.map((value) => ({ data: textSample(value), length: 50 })),
  });
  const script: Track = {
    ...texts(),
    entries: [amf0()],
    samples: [{ data: Uint8Array.of(2, 0, 1, 97), length: 1 }],
  };
  // All of text, where its entry is whole, but of script data the first track alone.
  const bare: Track = { ...texts("no"), entries: [tx3g().slice(0, -10)] };
  const { packets } = read(
    mp4([pictures(3), texts("one", "", "ä\u{1f600}"), script, sound(1), texts("2"), script, bare]),
  );
  assert.equal(read(mp4([pictures(1), { ...script, entries: [box("amf0")] }])).packets.length, 4);
  assert.equal(
    told(packets, "onTextData").every((value) => (value as Named).kind === "array"),
    true,
  );
  assert.deepEqual(
    brief(packets).filter((line) => /info|script/.test(line)),
    ["info@0", "info@0", "script@0:2", "info@0", "info@50", "info@100"],
  );
  assert.deepEqual(told(packets, "onTextData").map(fieldsOf), [
    ...[
      { text: "one", trackid: 1 },
      { text: "2", trackid: 4 },
    ],
    ...[
      { text: "", trackid: 1 },
      { text: "ä\u{1f600}", trackid: 1 },
    ],
  ]);
  const wide = { data: Uint8Array.of(0, 6, 0xfe, 0xff, 0, 65, 0, 66), length: 1 };
  const other = read(
    mp4([pictures(1), { ...texts(), samples: [wide, { ...wide, data: Uint8Array.of(0) }] }]),
  );
  assert.deepEqual(told(other.packets, "onTextData").map(fieldsOf), [
    ...[
      { text: "AB", trackid: 1 },
      { text: "", trackid: 1 },
    ],
  ]);
  const described = metaData(packets).trackinfo as Named[];
  const number = { startchar: 0, endchar: 0, fontid: 1, facestyleflags: 0, fontsize: 12 };
  assert.deepEqual(described[1].fields.sampledescription, [
    {
      kind: "object",
      fields: {
        ...{ sampletype: "tx3g", displayflags: 0, horizontaljustification: 1 },
        ...{ verticaljustification: 255, backgroundcolor: 0 },
        defaulttextbox: { kind: "object", fields: { top: 0, left: 0, bottom: 40, right: 160 } },
        defaultstyle: { kind: "object", fields: { ...number, textcolor: 0xffffffff } },
      },
    },
  ]);
});

test("XMP is told after onMetaData where it comes before the frames or the index", () => {
  const xmp = uuidBox(XMP, new TextEncoder().encode("<x/>"));
  const other = uuidBox("00112233445566778899aabbccddeeff", [1, 2]);
  const layouts: [Layout, boolean][] = [
    [{ before: [other, xmp] }, true],
    [{ between: [xmp] }, true],
    [{ after: [xmp] }, false],
    [{ index: "last", before: [xmp] }, true],
    [{ index: "last", between: [xmp] }, true],
    [{ index: "last", after: [xmp] }, false],
    [{ before: [other] }, false],
  ];
  for (const [layout, comes] of layouts) {
    const { packets } = read(mp4([pictures(1)], layout));
    assert.deepEqual(told(packets, "onXMPData").map(fieldsOf), comes ? [{ data: "<x/>" }] : []);
    assert.deepEqual(brief(packets).slice(0, 3), [
      ...["info@0", comes ? "info@0" : "setup@0", comes ? "setup@0" : "video@0:0"],
    ]);
  }
});

test("samples of another description have its setup data, and those of none the first's", () => {
  const other = [...AVC, 9];
  const mixed = samples(6).map((sample, i) => ({ ...sample, entry: [0, 0, 1, 1, 2, 7][i] }));
  const entries = [avc1(AVC), avc1(other), box("hvc1")];
  const { packets } = read(mp4([pictures(0, { entries, samples: mixed })]));
  const seen = packets.flatMap((packet) => {
    const setup = packet.type === "setup" ? `${packet.description.length}` : "v";
    return packet.type === "info" ? [] : [setup];
  });
  assert.equal(seen.slice(0, 9).join(" "), "8 v v 9 v v 8 v v");
});

test("a seek goes to the last key frame at or before its time, and tells all again only at the start", () => {
  const file = mp4([pictures(12), sound(21)]);
  const reader = new Mp4Reader();
  assert.equal(reader.seek(0), null);
  reader.feed(file);
  rest(reader);
  const to = (time: number) => {
    const place = reader.seek(time);
    return place && [place.time, place.exact, brief(rest(reader)).slice(0, 4).join(" ")];
  };
  const second = "setup@200 video@200:5 setup@209 sound@209:109";
  assert.deepEqual(to(200), [200, true, second]);
  assert.deepEqual(to(239), [200, true, second]);
  assert.deepEqual(to(240), [200, false, second]);
  assert.deepEqual(to(399), [200, false, second]);
  assert.deepEqual(to(199), [0, false, "info@0 setup@0 video@0:0 setup@0"]);
  assert.deepEqual(to(0), [0, true, "info@0 setup@0 video@0:0 setup@0"]);
  assert.deepEqual(to(464), [400, false, "setup@400 video@400:10 setup@418 sound@418:118"]);
  // The last sound starts at 464.4, the last picture at 440.
  assert.equal(to(465), null);
});

test("sound alone goes to the last piece at or before the time, and pictures alone to their end too", () => {
  const heard = new Mp4Reader();
  heard.feed(mp4([sound(10)]));
  // Pieces start at 23.2, 46.4, 69.7: a time is that of a whole ms.
  for (const [time, from, exact] of [
    ...([
      [46, 46.4, true],
      [45, 23.2, true],
      [70, 69.7, true],
      [69, 46.4, true],
    ] as const),
    ...([
      [5, 0, true],
      [209, 209, true],
    ] as const),
  ] as const) {
    const place = heard.seek(time);
    assert.deepEqual([Math.round((place?.time ?? -1) * 10) / 10, place?.exact], [from, exact]);
  }

  assert.equal(heard.seek(210), null);
  heard.seek(70);
  assert.deepEqual(brief(rest(heard)).slice(0, 2), ["setup@69.7", "sound@69.7:103"]);

  const seen = new Mp4Reader();
  seen.feed(mp4([pictures(7)]));
  assert.deepEqual(seen.seek(279), { time: 200, exact: false });
  assert.deepEqual(brief(rest(seen)), ["setup@200", "video@200:5", "video@240:6", "end@280"]);
  assert.deepEqual(seen.seek(280), { time: 280, exact: false });
  assert.deepEqual(brief(rest(seen)), ["end@280"]);
  assert.equal(seen.seek(281), null);
});

test("a seek goes to what has not come yet, and waits there", () => {
  const file = mp4([pictures(12)]);
  const reader = new Mp4Reader();
  const ends = file.length - 20;
  reader.feed(file.slice(0, ends));
  assert.deepEqual(reader.seek(410), { time: 400, exact: true });
  assert.equal(reader.next(), null);
  reader.feed(file.slice(ends));
  assert.deepEqual(brief(rest(reader)), ["setup@400", "video@400:10", "video@440:11", "end@480"]);
});

test("without a table of key frames only the first is one", () => {
  for (const stss of [null, table("stss", [])]) {
    const { reader, packets } = read(mp4([pictures(4, { tables: { stss } })]));
    const keys = packets.flatMap((packet) => (packet.type === "video" ? [packet.key] : []));
    assert.deepEqual(keys, [true, false, false, false]);
    assert.deepEqual(reader.seek(150), { time: 0, exact: false });
  }
});

test("tables that say too much, too little or nonsense are read as far as they go", () => {
  const times = (tables: Track["tables"], count = 6) =>
    read(mp4([pictures(count, { tables })]))
      .packets.filter(({ type }) => type === "video")
      .map(({ time }) => time);
  const all = [0, 40, 80, 120, 160, 200];
  assert.deepEqual(times({}), all);
  // Lengths: the last one goes on, and those of no sample are passed over.
  assert.deepEqual(
    times({
      stts: table("stts", [
        [2, 10],
        [1, 30],
      ]),
    }),
    [0, 10, 20, 50, 80, 110],
  );
  assert.deepEqual(
    times({
      stts: table("stts", [
        [0, 7],
        [1, 10],
        [0, 9],
        [90, 5],
      ]),
    }),
    [...[0, 10, 15, 20, 25, 30]],
  );
  assert.deepEqual(times({ stts: table("stts", [[6, 0]]) }), [0, 0, 0, 0, 0, 0]);
  // A number of rows that the box has no room for.
  const claims = (name: string, rows: number[][], count: number) => {
    const made = table(name, rows);
    made.set(u32(count), 12);
    return made;
  };
  assert.deepEqual(times({ stts: claims("stts", [[6, 40]], 0xffffffff) }), all);
  assert.deepEqual(times({ stss: claims("stss", [[1], [6]], 0x7fffffff) }), all);
  // Chunks: a run of none, samples that no chunk has, and a first run that says it is not the
  // first chunk's: of its two samples in each chunk the last is not in the file.
  assert.deepEqual(
    times({
      stsc: table("stsc", [
        [1, 9, 1],
        [1, 5, 1],
      ]),
    }),
    all,
  );
  assert.deepEqual(
    times({
      stsc: table("stsc", [
        [1, 5, 1],
        [2, 0, 1],
      ]),
    }),
    all.slice(0, 5),
  );
  assert.deepEqual(times({ stsc: table("stsc", [[3, 2, 1]]) }), all.slice(0, 3));
  assert.deepEqual(times({ stsc: table("stsc", [[1, 0, 1]]) }), []);
  // Key frames out of order, of sample 0 and past the last.
  const keys = read(
    mp4([pictures(6, { tables: { stss: table("stss", [[0], [3], [2], [6], [9]]) } })]),
  );
  assert.deepEqual(
    keys.packets.flatMap((packet) => (packet.type === "video" && packet.key ? [packet.time] : [])),
    [80, 200],
  );
  assert.equal(keys.reader.seek(50)?.time, 0);
});

test("samples of no bytes are passed over, and those that are not in the file end it", () => {
  const some = samples(6).map((sample, i) => ({
    ...sample,
    data: i % 2 ? sample.data : new Uint8Array(0),
  }));
  assert.deepEqual(brief(read(mp4([pictures(0, { samples: some })])).packets), [
    ...["info@0", "setup@40", "video@40:1", "video@120:3", "video@200:5", "end@240"],
  ]);

  const far = (at: number) => {
    const tables = { stco: table("stco", [[at], [at]]) };
    const { reader, packets } = read(mp4([pictures(6, { tables })]));
    assert.deepEqual([reader.state, reader.over, packets.length], ["ready", false, 1]);
  };
  far(0xffffffff);
  far(100_000);
  const huge = fullBox("stsz", 0, 0, u32(0xffffffff, 0xffffffff));
  const { reader, packets } = read(mp4([pictures(6, { tables: { stsz: huge } })]));
  assert.deepEqual([reader.over, packets.length], [false, 1]);
});

test("a small file cannot claim samples without end", () => {
  // A million chunks' worth of one-byte samples, all at the same place and the same time.
  const count = 0xffffffff;
  const tables = {
    stsz: fullBox("stsz", 0, 0, u32(1, count)),
    stts: table("stts", [[count, 0]]),
    stsc: table("stsc", [[1, count, 1]]),
    stco: table(
      "stco",
      Array.from({ length: 1000 }, () => [0]),
    ),
    stss: null,
  };
  const file = mp4([pictures(6, { tables })]);
  const reader = new Mp4Reader();
  reader.feed(file);
  reader.finish();
  const given = rest(reader).length;
  assert.ok(given > 100 && given < file.length, `${given} samples of ${file.length} bytes`);
  // A seek starts to count anew.
  assert.deepEqual(reader.seek(0), { time: 0, exact: false });
  assert.equal(rest(reader).length, given);
});

test("boxes that end past what they are in, or before they start, are cut or end it", () => {
  const file = mp4([pictures(3)]);
  const trak = Buffer.from(file).indexOf("trak") - 4;
  const larger = file.slice();
  larger.set(u32(0x7fffffff), trak);
  assert.equal(state(larger), "ready");
  const smaller = file.slice();
  smaller.set(u32(7), trak);
  assert.equal(state(smaller), "unplayable");
  const none = file.slice();
  none.set(u32(3), Buffer.from(file).indexOf("moov") - 4);
  assert.equal(state(none), "broken");
  const long = file.slice();
  long.set(u32(1), Buffer.from(file).indexOf("moov") - 4);
  assert.equal(state(long), "broken");
});
