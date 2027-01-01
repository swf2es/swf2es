import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ActionBlock,
  ButtonCondition,
  ClipEvent,
  clipActionsOffset,
  readActions,
  readButton,
  readPlace,
  readSwf,
  type Swf,
  tags,
} from "@swf2es/format";
import * as w from "../../swf-writer.ts";

const STOP = [0x07, 0x00];
const PLAY = [0x06, 0x00];
const NEXT = [0x04, 0x00];

function movie(version: number, list: Uint8Array[]): Swf {
  return readSwf(w.swf({ version, width: 10, height: 10, frameCount: 2, tags: list }));
}

/** A PlaceObject2 of depth 1 whose CLIPACTIONS are `body`, as given. */
function placeWith(body: w.BitWriter): Uint8Array {
  return w.tag(26, new w.BitWriter().u8(0x80).u16(1).raw(body.done()).done());
}

function bytesOf(swf: Swf, block: ActionBlock): number[] {
  return [...swf.bytes.subarray(block.offset, block.offset + block.length)];
}

test("a SWF's blocks are listed in tag order, each with its owner and its bytes", () => {
  const swf = movie(6, [
    w.doInitAction(5, PLAY),
    w.sprite(5, 2, [w.showFrame(), w.doAction(NEXT), w.showFrame(), w.end()]),
    w.doAction(STOP),
    w.place({
      depth: 3,
      character: 5,
      clipActions: w.clipActions(6, [
        { events: ClipEvent.load | ClipEvent.enterFrame, actions: PLAY },
        { events: ClipEvent.keyPress, key: 13, actions: NEXT },
        { events: ClipEvent.construct, actions: STOP },
      ]),
    }),
    w.showFrame(),
    w.button(8, 5, PLAY),
    w.button2(9, 5, [
      { conditions: ButtonCondition.idleToOverUp | ButtonCondition.overUpToIdle, actions: NEXT },
      { conditions: (32 << 9) | ButtonCondition.overDownToOverUp, actions: STOP },
    ]),
    w.doAction([]),
    w.showFrame(),
    w.end(),
  ]);
  const list = readActions(swf);

  assert.equal(list.version, 6);
  assert.deepEqual(
    list.blocks.map((b) => [b.index, b.owner, bytesOf(swf, b)]),
    [
      [0, { type: "init", sprite: 5, timeline: null, frame: 0 }, PLAY],
      [1, { type: "frame", timeline: 5, frame: 1 }, NEXT],
      [2, { type: "frame", timeline: null, frame: 0 }, STOP],
      [3, { type: "clip", timeline: null, frame: 0, depth: 3, events: 3, key: 0 }, PLAY],
      [4, { type: "clip", timeline: null, frame: 0, depth: 3, events: 1 << 17, key: 13 }, NEXT],
      [5, { type: "clip", timeline: null, frame: 0, depth: 3, events: 1 << 18, key: 0 }, STOP],
      [6, { type: "button", button: 8, conditions: 0x08, key: 0 }, PLAY],
      [7, { type: "button", button: 9, conditions: 0x03, key: 0 }, NEXT],
      [8, { type: "button", button: 9, conditions: 0x08, key: 32 }, STOP],
      [9, { type: "frame", timeline: null, frame: 1 }, []],
    ],
  );

  const place = swf.tags[3];
  assert.equal(place.code, tags.PlaceObject2);
  assert.deepEqual(list.byTag.get(place.offset), [3, 4, 5]);
  assert.deepEqual(readPlace(swf.bytes, place, list).actions, [3, 4, 5]);
  assert.equal(readPlace(swf.bytes, place).actions, null);
  assert.equal(readPlace(swf.bytes, place, list).depth, 3);
  assert.deepEqual(readButton(swf.bytes, swf.tags[5], list).actions, [6]);
  const two = readButton(swf.bytes, swf.tags[6], list);
  assert.deepEqual(two.actions, [7, 8]);
  assert.equal(two.records.length, 1);
});

test("SWF 5's clip event flags are 16 bits, so its keyPress and construct bits are none", () => {
  const swf = movie(5, [
    w.place({
      depth: 1,
      character: 1,
      clipActions: w.clipActions(5, [
        { events: ClipEvent.mouseDown, actions: PLAY },
        { events: ClipEvent.data | ClipEvent.release, actions: STOP },
      ]),
    }),
    w.showFrame(),
    w.end(),
  ]);

  assert.deepEqual(
    readActions(swf).blocks.map((b) => [
      b.owner.type === "clip" && b.owner.events,
      bytesOf(swf, b),
    ]),
    [
      [ClipEvent.mouseDown, PLAY],
      [ClipEvent.data | ClipEvent.release, STOP],
    ],
  );

  // The same records read as SWF 6's take each 16-bit flags and the next two bytes as one.
  const as6 = { ...swf, header: { ...swf.header, version: 6 } };
  assert.notDeepEqual(
    readActions(as6).blocks.map((b) => bytesOf(swf, b)),
    [PLAY, STOP],
  );
});

test("a clip action runs only for the events the place's field of all events has", () => {
  const body = new w.BitWriter()
    .u16(0)
    .u32(ClipEvent.load | ClipEvent.mouseUp)
    .u32(ClipEvent.load | ClipEvent.enterFrame)
    .u32(2)
    .raw(STOP)
    .u32(ClipEvent.enterFrame)
    .u32(2)
    .raw(PLAY)
    .u32(ClipEvent.mouseUp)
    .u32(2)
    .raw(NEXT)
    .u32(0);
  const swf = movie(6, [placeWith(body), w.end()]);

  assert.deepEqual(
    readActions(swf).blocks.map((b) => [
      b.owner.type === "clip" && b.owner.events,
      bytesOf(swf, b),
    ]),
    [
      [ClipEvent.load, STOP],
      [ClipEvent.mouseUp, NEXT],
    ],
  );
});

test("a sprite's frames are its own, nested in another's or not", () => {
  const swf = movie(8, [
    w.doAction(PLAY),
    w.sprite(2, 2, [
      w.doAction(NEXT),
      w.showFrame(),
      w.sprite(3, 3, [w.showFrame(), w.showFrame(), w.doAction(STOP), w.showFrame(), w.end()]),
      w.doInitAction(3, PLAY),
      w.place({
        depth: 4,
        character: 3,
        clipActions: w.clipActions(8, [{ events: ClipEvent.unload, actions: STOP }]),
      }),
      w.showFrame(),
      w.end(),
    ]),
    w.showFrame(),
    w.doAction(NEXT),
    w.showFrame(),
    w.end(),
  ]);

  assert.deepEqual(
    readActions(swf).blocks.map((b) => b.owner),
    [
      { type: "frame", timeline: null, frame: 0 },
      { type: "frame", timeline: 2, frame: 0 },
      { type: "frame", timeline: 3, frame: 2 },
      { type: "init", sprite: 3, timeline: 2, frame: 1 },
      { type: "clip", timeline: 2, frame: 1, depth: 4, events: ClipEvent.unload, key: 0 },
      { type: "frame", timeline: null, frame: 1 },
    ],
  );
});

test("PlaceObject3's clip actions follow its own fields", () => {
  const swf = movie(10, [
    w.place({
      depth: 2,
      character: 1,
      name: "a",
      blendMode: 3,
      visible: true,
      clipActions: w.clipActions(10, [{ events: ClipEvent.enterFrame, actions: NEXT }]),
    }),
    w.end(),
  ]);
  const list = readActions(swf);

  assert.equal(swf.tags[0].code, tags.PlaceObject3);
  assert.deepEqual(
    list.blocks.map((b) => bytesOf(swf, b)),
    [NEXT],
  );
  assert.equal(readPlace(swf.bytes, swf.tags[0], list).name, "a");
});

test("PlaceObject4's metadata follows its clip actions and stays inside the tag", () => {
  const metaData = new Uint8Array([10, 11, 1, 1, 1]);
  const clipActions = w.clipActions(36, [
    { events: ClipEvent.enterFrame, actions: NEXT },
    { events: ClipEvent.keyPress, key: 65, actions: STOP },
  ]);
  const swf = movie(36, [
    w.place({
      depth: 2,
      character: 1,
      name: "a",
      matrix: { tx: 40 },
      blurs: [2],
      blendMode: 3,
      cacheAsBitmap: true,
      visible: true,
      opaqueBackground: 0xff112233,
      clipActions,
      metaData,
    }),
    w.place({ depth: 3, character: 1, metaData: new Uint8Array() }),
    w.end(),
  ]);
  const list = readActions(swf);
  const place = readPlace(swf.bytes, swf.tags[0], list);

  assert.equal(swf.tags[0].code, tags.PlaceObject4);
  assert.deepEqual(
    list.blocks.map((b) => bytesOf(swf, b)),
    [NEXT, STOP],
  );
  assert.equal(place.depth, 2);
  assert.equal(place.name, "a");
  assert.equal(place.matrix?.tx, 40);
  assert.equal(place.blendMode, 3);
  assert.equal(place.opaqueBackground, 0xff112233);
  assert.deepEqual(place.metaData, metaData);
  assert.equal(place.metaData?.buffer, swf.bytes.buffer);
  assert.equal(readPlace(swf.bytes, swf.tags[1]).metaData, null);

  // An action length beyond the tag must not turn the following tag into metadata.
  const bad = movie(36, [
    w.place({
      depth: 1,
      character: 1,
      clipActions: new w.BitWriter().u16(0).u32(1).u32(1).u32(1000).done(),
      metaData,
    }),
    w.place({ depth: 2, character: 1, metaData }),
    w.end(),
  ]);
  assert.equal(readPlace(bad.bytes, bad.tags[0]).metaData, null);
});

test("clip actions cut short or of odd flags are read as Flash reads them", () => {
  // The second record's length runs past the tag: Flash stops the SWF, so the first has no block either.
  const past = new w.BitWriter().u16(0).u32(3).u32(1).u32(2).raw(STOP);
  past.u32(2).u32(100).raw(PLAY);
  // A final record's flags cut to 2 bytes, as SWFs in the wild have them, end the list.
  const short = new w.BitWriter().u16(0).u32(1).u32(1).u32(2).raw(STOP).u16(0);
  // keyPress with no room for its key code stops the SWF.
  const keyless = new w.BitWriter()
    .u16(0)
    .u32(1 << 17)
    .u32(1 << 17)
    .u32(0);
  // keyPress of length 0: its key is the next record's first byte, and that record follows.
  const empty = new w.BitWriter()
    .u16(0)
    .u32((1 << 17) | 1)
    .u32(1 << 17)
    .u32(0)
    .u32(1)
    .u32(2)
    .raw(NEXT)
    .u32(0);
  // Flags of none of the known events are a record Flash skips, not the list's end.
  const unknown = new w.BitWriter()
    .u16(0)
    .u32((1 << 31) | 1)
    .u32(1 << 31)
    .u32(2)
    .raw(STOP)
    .u32(1)
    .u32(2)
    .raw(PLAY)
    .u32(0);
  // No room for a record's length stops the SWF.
  const lengthless = new w.BitWriter().u16(0).u32(1).u32(1).u16(2);
  const swf = movie(6, [
    placeWith(past),
    placeWith(short),
    placeWith(keyless),
    placeWith(unknown),
    placeWith(lengthless),
    placeWith(empty),
    w.end(),
  ]);
  const list = readActions(swf);

  assert.deepEqual(
    list.blocks.map((b) => [b.tag, bytesOf(swf, b)]),
    [
      [swf.tags[1].offset, STOP],
      [swf.tags[3].offset, PLAY],
      [swf.tags[5].offset, []],
      [swf.tags[5].offset, NEXT],
    ],
  );
  assert.deepEqual(
    list.blocks.slice(-2).map((b) => b.owner.type === "clip" && b.owner.key),
    [1, 0],
  );
  assert.equal(readPlace(swf.bytes, swf.tags[2], list).actions, null);
  assert.deepEqual(list.corrupt, [swf.tags[0].offset, swf.tags[2].offset, swf.tags[4].offset]);
  // The events of each one's field of all events, at the first of which Flash stops.
  assert.deepEqual(
    [...list.corruptEvents],
    [
      [swf.tags[0].offset, 3],
      [swf.tags[2].offset, 1 << 17],
      [swf.tags[4].offset, 1],
    ],
  );
});

test("a malformed button action ends the button's list; an action offset of 0 has none", () => {
  const head = (id: number, offset: number) =>
    new w.BitWriter()
      .u16(id)
      .u8(0)
      .u16(offset)
      .u8(0x0f)
      .u16(1)
      .u16(1)
      .ub(1, 0)
      .ub(1, 0)
      .ub(5, 0)
      .align()
      .ub(1, 0)
      .ub(1, 0)
      .ub(4, 0)
      .align()
      .u8(0);
  // A size of 2 is shorter than its own head.
  const tooShort = head(1, 1).u16(6).u16(1).raw(STOP).u16(2).u16(1).raw(PLAY);
  // A size past the tag's end.
  const tooLong = head(2, 1).u16(40).u16(1).raw(STOP);
  // Records that end without a last one of size 0 end at the tag's end.
  const unended = head(3, 1).u16(6).u16(4).raw(NEXT);
  const swf = movie(6, [
    w.tag(tags.DefineButton2, tooShort.done()),
    w.tag(tags.DefineButton2, tooLong.done()),
    w.tag(tags.DefineButton2, unended.done()),
    w.button2(4, 1),
    w.tag(tags.DefineButton2, head(5, 0).u16(0).u16(1).raw(STOP).done()),
    w.end(),
  ]);

  assert.deepEqual(
    readActions(swf).blocks.map((b) => [b.owner, bytesOf(swf, b)]),
    [
      [{ type: "button", button: 1, conditions: 1, key: 0 }, STOP],
      [{ type: "button", button: 3, conditions: 4, key: 0 }, NEXT],
    ],
  );
});

test("DoInitAction too short for its sprite id has no block, nor a tag the file ends inside", () => {
  // As Flash Player 32's projector: a tag whose rest never comes is not run as far as it came.
  const whole = w.doAction([0x07, 0x00]);
  const cut = w.doAction([0x96, 0x05, 0x00, 0x00, 0x61, 0x62, 0x00, 0x26, 0x00]);
  const file = w.swf({
    version: 7,
    width: 1,
    height: 1,
    frameCount: 1,
    tags: [w.tag(tags.DoInitAction, new Uint8Array([5])), whole, cut],
  });
  const swf = readSwf(file.subarray(0, file.length - 3));
  const list = readActions(swf);

  assert.equal(swf.truncated, true);
  assert.deepEqual(
    list.blocks.map((b) => [b.owner.type, bytesOf(swf, b)]),
    [["frame", [0x07, 0x00]]],
  );
});

test("clipActionsOffset says where a placement's clip actions start, -1 without any", () => {
  const swf = movie(6, [
    w.place({ depth: 3, character: 5, name: "a" }),
    w.place({
      depth: 4,
      character: 5,
      name: "b",
      clipActions: w.clipActions(6, [{ events: ClipEvent.load, actions: PLAY }]),
    }),
    w.showFrame(),
    w.end(),
  ]);
  const places = swf.tags.filter((tag) => tag.code === tags.PlaceObject2);
  assert.deepEqual(clipActionsOffset(swf.bytes, places[0]), { depth: 3, offset: -1 });

  const { depth, offset } = clipActionsOffset(swf.bytes, places[1]);
  assert.equal(depth, 4);
  // CLIPACTIONS begins with a reserved 0, then all its events' flags.
  assert.deepEqual([...swf.bytes.subarray(offset, offset + 6)], [0, 0, 1, 0, 0, 0]);
});
