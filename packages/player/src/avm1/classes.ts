// Object.registerClass's classes: the constructor a symbol's clips are
// constructed as, bound by the symbol's export name, and the name each was
// registered by, which SharedObject types objects by.
import { avm1 } from "@swf2es/runtime";

type Value = avm1.Value;

/** The registry each constructor was last registered in, the one alone that has a name for it (Flash Player 32). */
const registries = new WeakMap<avm1.Avm1Function, RegisteredClasses>();

/**
 * The classes one set of builtins' Object.registerClass bound, by symbol
 * name, for the clips of the SWFs that have the set (Flash Player 32).
 */
export class RegisteredClasses {
  private readonly registered = new Map<string, avm1.Avm1Function>();
  /**
   * The name each key was last registered by, in the case it was given,
   * which AMF0 writes, and when: a constructor of two names is the later's.
   */
  private readonly spelled = new Map<string, { name: string; at: number }>();
  private registrations = 0;

  /** `caseSensitive`, the set of SWF 7 on's: that of the SWFs up to 6 finds a name in any case. */
  constructor(private readonly caseSensitive: boolean) {}

  private key(name: string): string {
    return this.caseSensitive ? name : avm1.fold(name);
  }

  /** The name Object.registerClass gave `constr`, as SharedObject's AMF0 types an object; null for none. */
  registeredName(constr: Value): string | null {
    if (!(constr instanceof avm1.Avm1Function) || registries.get(constr) !== this) {
      return null;
    }

    let found: { name: string; at: number } | null = null;
    for (const [key, registered] of this.registered) {
      const spelled = this.spelled.get(key) ?? { name: key, at: -1 };
      if (registered === constr && (found === null || spelled.at > found.at)) {
        found = spelled;
      }
    }

    return found?.name ?? null;
  }

  /** The class Object.registerClass bound to `name`; null for none. */
  registeredClass(name: string): avm1.Avm1Function | null {
    return this.registered.get(this.key(name)) ?? null;
  }

  /** Object.registerClass(name, constructor): true where it binds or unbinds (null) the name. */
  registerClass(args: Value[], version: number): Value {
    if (args.length < 2) {
      return false;
    }

    const constr = args[1];
    if (constr !== undefined && constr !== null && !(constr instanceof avm1.Avm1Function)) {
      return false;
    }

    const name = avm1.stringOf(args[0], version);
    const key = this.key(name);
    if (constr instanceof avm1.Avm1Function) {
      this.registered.set(key, constr);
      registries.set(constr, this);
      this.spelled.set(key, { name, at: this.registrations++ });
    } else {
      this.registered.delete(key);
      this.spelled.delete(key);
    }

    return true;
  }
}
