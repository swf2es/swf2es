// The classes the dates and XML documents of a message are of, a
// LocalConnection's or Flash Remoting's, where a script has put its own in
// place of `_global.Date` and `_global.XML` (the corpus's
// localconnection_deserialize_* and netconnection_deserialize_amf0, Flash
// Player's traces).
import { avm1 } from "@swf2es/runtime";
import type { ReaderClasses } from "./amf.js";
import type { Builtins } from "./builtins.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What a message's classes ask of the movie. */
export interface MessageHost {
  readonly version: number;
  /** `body`'s value in the root's activation; undefined, what it threw told, where it throws. */
  guarded(body: () => Value): Value;
}

/** One message's. */
export class MessageClasses implements ReaderClasses {
  /** The dates made of a script's class, whose constructors have not run. */
  private readonly unconstructed: [Obj, avm1.Avm1Function][] = [];

  constructor(
    /** The builtins of the object that hears the message. */
    private readonly set: Builtins,
    private readonly host: MessageHost,
  ) {}

  /**
   * A date of the class `_global.Date` is then, a getter asked for each and
   * the property found whatever hides it: Flash's own of `time`, another
   * native class's made of nothing, a script's with its constructor left to
   * construct(); undefined where it is no function.
   */
  date(time: number): Value {
    const { realm } = this.set;
    const { version } = this.host;
    const binding = realm.global.own("Date", version);
    const getter = binding?.get;
    const constr = getter
      ? this.host.guarded(() => avm1.invoke(getter, realm.global, [], version))
      : binding?.value;
    if (constr === realm.Date.constr) {
      return realm.construct(realm.Date.constr, [time], version);
    }

    if (!(constr instanceof avm1.Avm1Function)) {
      return undefined;
    }

    if (constr.construct !== null) {
      return this.host.guarded(() => realm.construct(constr, [], version));
    }

    const o = realm.allocate(constr, version);
    this.unconstructed.push([o, constr]);
    return o;
  }

  /**
   * An XML document of `text`, whatever `_global.XML` is: of its
   * `prototype`, as stored, but made by Flash's own constructor. Without a
   * function there, it has no prototype.
   */
  xml(text: string): Value {
    const { realm } = this.set;
    const { version } = this.host;
    const constr = realm.global.own("XML", version)?.value;
    const o =
      constr instanceof avm1.Avm1Function
        ? realm.allocate(constr, version)
        : new avm1.Avm1Object(undefined);
    return this.set.documentOf(o, text, version);
  }

  /**
   * The script's constructors of the dates, run with no arguments once the
   * method given them has returned, the last read first. One that throws
   * ends them, told as an undefined thrown.
   */
  construct(): void {
    const { version } = this.host;
    for (const [o, constr] of this.unconstructed.splice(0).reverse()) {
      try {
        constr.initialize(o, [], version);
      } catch (error) {
        throw error instanceof avm1.Avm1Throw ? new avm1.Avm1Throw(undefined) : error;
      }
    }
  }
}
