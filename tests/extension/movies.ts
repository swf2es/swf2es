// The ActionScript 1 movies the tests play, written byte by byte.
const u16 = (n: number) => [n & 255, n >> 8];
const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];
const text = (s: string) => [...Buffer.from(s), 0];
const tag = (code: number, body: number[]) => [
  ...u16((code << 6) | 63),
  ...u32(body.length),
  ...body,
];

/** Numbers as SWF packs them: [value, bits] after one another. */
function bits(...fields: [value: number, size: number][]): number[] {
  const all = fields
    .map(([n, size]) => (n & (2 ** size - 1)).toString(2).padStart(size, "0"))
    .join("");
  return (all.match(/.{1,8}/g) ?? []).map((byte) => Number.parseInt(byte.padEnd(8, "0"), 2));
}

const rect = (w: number, h: number) => bits([16, 5], [0, 16], [w * 20, 16], [0, 16], [h * 20, 16]);
const action = (code: number, body: number[]) => [code, ...u16(body.length), ...body];
const push = (...values: (string | number)[]) =>
  action(
    0x96,
    values.flatMap((v) => (typeof v === "string" ? [0, ...text(v)] : [7, ...u32(v)])),
  );
const GET = 0x1c;
const SET = 0x1d;
const MEMBER = 0x4e;
const SET_MEMBER = 0x4f;
const CALL = 0x52;
const ADD = 0x0a;
const POP = 0x17;

const side = 100 * 20;
const edge = (dx: number, dy: number): [number, number][] => [
  [1, 1],
  [1, 1],
  [13, 4],
  [1, 1],
  [dx, 15],
  [dy, 15],
];
const square = [
  ...u16(1),
  ...rect(100, 100),
  1,
  0,
  255,
  102,
  0, // one fill, orange
  0, // no lines
  0x10, // one bit to name a fill
  ...bits(
    [0, 1],
    [5, 5],
    [0, 5],
    [1, 1],
    ...edge(side, 0),
    ...edge(0, side),
    ...edge(-side, 0),
    ...edge(0, -side),
    [0, 6],
  ),
];

/** A movie of `frames`, each a list of tags. */
function movieOf(...frames: number[][][]): Buffer {
  const body = [
    ...rect(200, 150),
    ...u16(24 * 256),
    ...u16(frames.length),
    ...tag(9, [0, 51, 204]), // blue
    ...frames.flatMap((tags) => [...tags.flat(), ...tag(1, [])]),
    ...tag(0, []),
  ];
  return Buffer.from([...Buffer.from("FWS"), 6, ...u32(body.length + 8), ...body]);
}

const movie = (...tags: number[][]) => movieOf(tags);

export const child = movie();
/** 0x80 loads variables; 0 a movie. */
const load = (flags: number) => action(0x9a, [flags]);
/** Loads the movie its FlashVars' `child` names. */
export const loader = movie(tag(12, [...push("child"), GET, ...push("_level1"), ...load(0), 0]));
/** Posts its variables to its FlashVars' `vars`. */
export const poster = movie(tag(12, [...push("vars"), GET, ...push("_level0"), ...load(0x82), 0]));

const ask = [...push("next"), GET, ...push("_level2"), ...load(0), 7];
/**
 * Loads variables from its FlashVars' `vars`, then the movie that `next` among them names once `ok` is there: that it
 * is asked for tells that this one could read the variables.
 */
export const reader = movieOf(
  [tag(12, [...push("vars"), GET, ...push("_level0"), ...load(0x80), 0])],
  [tag(12, [...push("ok"), GET, 0x12, ...action(0x9d, u16(ask.length)), ...ask, 0])],
  [tag(12, [...action(0x81, u16(1)), 6, 0])], // back to the second frame, and play
);
const answered = [...push("/got.swf?", "d"), GET, 0x21, ...push("_level2"), ...load(0)];
/** Sends "ping" by an XMLSocket to its FlashVars' `host` and `port`, and asks for a movie named by what comes back. */
export const socket = movie(
  tag(12, [
    ...push("x", 0, "XMLSocket"),
    0x40,
    SET,
    ...push("x"),
    GET,
    ...push("onData"),
    ...action(0x9b, [...text(""), ...u16(1), ...text("d"), ...u16(answered.length)]),
    ...answered,
    SET_MEMBER,
    ...push("port"),
    GET,
    ...push("host"),
    GET,
    ...push(2, "x"),
    GET,
    ...push("connect"),
    CALL,
    POP,
    ...push("ping", 1, "x"),
    GET,
    ...push("send"),
    CALL,
    POP,
    7,
    0,
  ]),
);
/** An orange square on blue that counts its plays in a SharedObject and loads child.swf. */
export const main = movie(
  tag(2, square),
  tag(26, [6, ...u16(1), ...u16(1), 0]),
  tag(12, [
    // so = SharedObject.getLocal("plays"); so.data.n = so.data.n + 1; so.flush();
    ...push("so", "plays", 1, "SharedObject"),
    GET,
    ...push("getLocal"),
    CALL,
    SET,
    ...push("so"),
    GET,
    ...push("data"),
    MEMBER,
    ...push("n"),
    ...push("so"),
    GET,
    ...push("data"),
    MEMBER,
    ...push("n"),
    MEMBER,
    ...push(1),
    ADD,
    SET_MEMBER,
    ...push(0, "so"),
    GET,
    ...push("flush"),
    CALL,
    POP,
    ...action(0x83, [...text("child.swf"), ...text("_level1")]),
    7,
    0, // stop(); and the end
  ]),
);
