// AS2's LocalConnection. Argument copies use the player's AMF0 codec;
// names, status ordering and argument validation are checked against adl.
import { avm1 } from "@swf2es/runtime";
import {
  LOCAL_MESSAGE_LIMIT,
  type LocalEndpoint,
  localDomain,
  localMethodAllowed,
} from "../../localconnection.js";
import { Reader, Writer } from "../amf.js";
import { MessageClasses } from "../amf-classes.js";
import type { Avm1 } from "../avm1.js";
import type { Builtins } from "../builtins.js";
import type { Thrown } from "./XMLNode.js";

type Obj = avm1.Avm1Object;

/** Each connection's end, whichever set of builtins made it. */
const states = new WeakMap<Obj, LocalEndpoint>();

export function localConnectionClass(set: Builtins, movie: Avm1): avm1.Avm1Function {
  const { realm } = set;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self) => {
      const origin = localDomain(movie.currentSwf().url);
      const endpoint: LocalEndpoint = {
        owner: movie,
        ...origin,
        key: null,
        // An unloaded movie's connections live on (Avm1.unloadFromLoader).
        alive: () => !movie.halted && !movie.destroyed,
        allows: (sender) => {
          const v = movie.version;
          const insecure = endpoint.secure && !sender.secure && v >= 7;
          const name = insecure ? "allowInsecureDomain" : "allowDomain";
          return avm1.toBoolean(
            movie.localMessages.invoke(
              self,
              name,
              [sender.domain],
              !insecure && endpoint.domain === sender.domain,
            ),
            v,
          );
        },
        defer: (deliver) => movie.localMessages.defer(deliver),
        status: (success) => {
          const info = realm.newObject(movie.version);
          info.define("level", success ? "status" : "error", 0);
          movie.localMessages.invoke(self, "onStatus", [info]);
        },
        receive: (method, message) => {
          const bytes = message.encoding === 0 ? message.bytes : message.legacy();
          const classes = new MessageClasses(set, movie);
          const args = new Reader(
            bytes,
            realm,
            movie.version,
            false,
            undefined,
            classes,
          ).arguments();
          movie.localMessages.invoke(self, method, args, undefined, () => classes.construct());
        },
      };
      states.set(self, endpoint);
      return self;
    },
    () => undefined,
  );
  const method = (name: string, native: avm1.Native) =>
    proto.define(name, realm.method(native), avm1.DONT_ENUM | avm1.DONT_DELETE | avm1.VERSION_6);
  method("connect", (self, args) => {
    const state = states.get(self);
    return typeof args[0] !== "string" || movie.net.offline
      ? false
      : state === undefined
        ? undefined
        : movie.localConnections.connect(state, args[0]);
  });
  method("close", (self) => {
    const state = states.get(self);
    return state !== undefined && movie.localConnections.close(state);
  });
  method("domain", () => localDomain(movie.currentSwf().url).domain);
  method("send", (self, args, v) => {
    const name = args[0],
      target = args[1],
      state = states.get(self);
    if (
      typeof name !== "string" ||
      name === "" ||
      typeof target !== "string" ||
      !localMethodAllowed(target) ||
      !state ||
      movie.net.offline
    ) {
      return false;
    }

    const thrown: Thrown = { error: null };
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const writer = new Writer(
        (c) => set.classes.registeredName(c),
        v,
        null,
        {
          first: 1,
          local: true,
          xmlText: (o) => movie.xmlText(o, thrown),
        },
        LOCAL_MESSAGE_LIMIT,
      );
      // The last first, as Flash writes them.
      writer.arguments(args.slice(2).reverse());
      bytes = writer.finish();
    } catch (error) {
      if (error instanceof RangeError) {
        return false;
      }

      throw error;
    }

    movie.localConnections.send(state, name, target, { encoding: 0, bytes });
    if (thrown.error !== null) {
      throw thrown.error;
    }

    return true;
  });

  return constr;
}
