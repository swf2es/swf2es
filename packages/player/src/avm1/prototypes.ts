// The prototypes native classes fill. Flash gives TextField, TextFormat,
// Button, XML, NetStream, PrintJob and Video their properties not as it
// makes the classes but as it makes an object, on the prototype that
// object gets, a subclass's or one a script put in the class's place.
import { avm1 } from "@swf2es/runtime";

const filled = new WeakSet<avm1.Avm1Object>();

/**
 * `proto`, the prototype a class's new object has, given the class's
 * properties by `fill`: over what is there, and once to each object,
 * whichever class comes first and whatever a script deletes since (Flash
 * Player 32, the corpus's lazy_prototype_shared). A primitive takes none.
 */
export function fillPrototype(proto: avm1.Value, fill: (proto: avm1.Avm1Object) => void): void {
  if (proto instanceof avm1.Avm1Object && !filled.has(proto)) {
    filled.add(proto);
    fill(proto);
  }
}

/**
 * Whether `o` holds native data of any class, which a constructor run on it
 * by super() leaves as it is: a native class's object, an array, a Date, a
 * boxed primitive, a function or a display object.
 */
export function holdsNative(o: avm1.Avm1Object): boolean {
  return (
    avm1.nativeObjects.has(o) ||
    o.primitive !== undefined ||
    o.array ||
    o.display !== null ||
    o instanceof avm1.Avm1Function
  );
}
