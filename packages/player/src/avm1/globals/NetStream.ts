// AVM1's NetStream class, over the movie's streams (streams.ts), as Flash
// Player 32 and adl have it: its methods, and a stream's state, which the
// prototype gets with the first stream made on a connection.
import { avm1 } from "@swf2es/runtime";
import { resolve } from "../../urls.js";
import type { Avm1 } from "../avm1.js";
import type { Builtins } from "../builtins.js";
import { fillPrototype } from "../prototypes.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;
type State = NonNullable<ReturnType<Avm1["streams"]["stateOf"]>>;

const HIDDEN = avm1.DONT_ENUM | avm1.DONT_DELETE;

/** What a stream's state says, in the order Flash defines it, which for..in reverses. */
const STATE: [name: string, read: (state: State) => Value][] = [
  ["time", ({ stream }) => stream.time],
  ["currentFps", ({ stream }) => stream.currentFPS],
  ["bufferTime", ({ stream }) => stream.bufferTime],
  ["bufferLength", ({ stream }) => stream.bufferLength],
  ["liveDelay", () => 0],
  ["bytesLoaded", ({ stream }) => stream.bytesLoaded],
  // An int, -1 while the file's length is not known.
  ["bytesTotal", ({ stream }) => (stream.bytesTotal === 0xffffffff ? -1 : stream.bytesTotal)],
  ["decodedFrames", ({ stream }) => stream.decodedFrames],
  ["videocodec", ({ stream }) => stream.videoCodec],
  ["audiocodec", ({ stream }) => stream.soundCodec],
];

/** What only a server's stream does, or one that is published: nothing here, as with a file in Flash. */
const OF_SERVERS: [name: string, flags: number][] = [
  ["attachAudio", avm1.VERSION_6],
  ["attachVideo", avm1.VERSION_6],
  ["getInfo", avm1.VERSION_10],
  ["onPeerConnect", 0],
  ["play2", 0],
  ["publish", 0],
  ["receiveAudio", 0],
  ["receiveVideo", 0],
  ["send", avm1.VERSION_6],
];

/**
 * `_global.NetStream`: what plays a stream from SWF 5, what publishes or
 * closes one from SWF 6, getInfo from SWF 10. A stream made on a
 * NetConnection that connect took, failed not yet, by a call without `new`
 * too, gives its prototype enumerable getters of a stream's state from SWF
 * 6 (fillPrototype); on any other object they, and every method, give
 * undefined.
 */
export function netStreamClass(set: Builtins, movie: Avm1): avm1.Avm1Function {
  const { realm } = set;
  const { streams } = movie;
  const fill = (o: Obj) => {
    for (const [name, read] of STATE) {
      const p = o.define(name, undefined, avm1.VERSION_6);
      p.get = realm.method((self) => {
        const state = streams.stateOf(self);
        return state && read(state);
      });
    }
  };
  const made = (self: Obj, args: Value[]) => {
    if (streams.make(self, args[0], set)) {
      fillPrototype(self.proto, fill);
    }
  };
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self, args) => {
      made(self, args);
      return self;
    },
    (self, args) => {
      made(self, args);
      return undefined;
    },
  );
  const method = (
    name: string,
    flags: number,
    call: (state: State, args: Value[], version: number) => void,
  ) =>
    proto.define(
      name,
      realm.method((self, args, version) => {
        const state = streams.stateOf(self);
        if (state) {
          call(state, args, version);
        }

        return undefined;
      }),
      HIDDEN | flags,
    );
  for (const [name, flags] of OF_SERVERS) {
    method(name, flags, () => {});
  }

  method("play", 0, (state, [file]) => {
    const { plays, checkPolicyFile } = state;
    // A name alone is played: whatever else is given is passed over, a String object too.
    if (typeof file !== "string" || !plays) {
      return;
    }

    const url = file && movie.net.resolve(file);
    if (url && checkPolicyFile) {
      movie.net.policyFile(resolve(url, "/crossdomain.xml"));
    }

    streams.play(state, url);
  });
  method("pause", 0, ({ stream }, [pause]) => {
    switch (pause) {
      case true:
        stream.pause();
        break;
      case false:
        stream.resume();
        break;
      default:
        stream.togglePause();
    }
  });
  method("seek", 0, ({ stream }, [seconds], version) => {
    stream.seek(avm1.toNumber(seconds, version));
  });
  method("close", avm1.VERSION_6, ({ stream }) => stream.end());
  method("setBufferTime", avm1.VERSION_6, ({ stream }, args, version) => {
    if (args.length > 0) {
      stream.bufferTime = avm1.toNumber(args[0], version);
    }
  });

  for (const name of ["backBufferTime", "checkPolicyFile", "maxPauseBufferTime"]) {
    const p = proto.add(name, undefined, HIDDEN);
    const kept = name === "checkPolicyFile";
    p.get = realm.method((self) => (kept ? streams.stateOf(self)?.checkPolicyFile : undefined));
    p.set = realm.method((self, args, version) => {
      const state = streams.stateOf(self);
      if (kept && state) {
        state.checkPolicyFile = avm1.toBoolean(args[0], version);
      }

      return undefined;
    });
  }

  return constr;
}
