// A native's class-typed parameters, checked where the compiler did not:
// callBound, and the wrapper an untyped set calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { avm2 } from "@swf2es/runtime";
import {
  type CountedMethod,
  installMethod,
  nativeFactory,
} from "../../../packages/runtime/dist/avm2/method-factories.js";
import {
  ClassRef,
  methodKey,
  Traits,
  untypedSetKey,
} from "../../../packages/runtime/dist/avm2/traits.js";

const object = new Traits("Object", null);
const animal = new Traits("zoo::Animal", object);
const dog = new Traits("zoo::Dog", animal);
const plant = new Traits("zoo::Plant", object);

/** A reference to a class, resolved already, as one the compiler wrote is once used. */
function ref(traits: Traits): ClassRef {
  const type = new ClassRef(null as never, traits.name, null as never);
  type.traits = traits;
  return type;
}

/** A runtime whose natives named are all `f`, each installed at the dispatch id of its place, with its types. */
function setup(f: avm2.Method, ...params: (ClassRef | string | null)[][]) {
  const rt = avm2.createRuntime({ debugger: true });
  const home = new Traits("zoo::Keeper", object);
  params.forEach((types, d) => {
    const key = `zoo::Keeper#m${d}`;
    rt.natives[key] = () => f;
    const factory = nativeFactory(rt, key, types.length, types.length);
    installMethod(rt, home, d, factory(null as never, null), factory, types as never);
  });
  const method = (d: number) => home.proto[methodKey(d)] as CountedMethod;
  return { rt, home, method };
}

test("an untyped call coerces a native's arguments, the first wrong one refused before it runs", () => {
  const ran: unknown[][] = [];
  const { rt, method } = setup(
    (...args: unknown[]) => {
      ran.push(args);
    },
    [ref(animal), "int", ref(plant)],
  );
  const [cat, rex, fern] = [animal, dog, plant].map((traits) => traits.instance());
  const call = (...args: avm2.Value[]) => rt.callBound(method(0), null, args);

  call(cat, "7", fern);
  call(rex, 1.5, null);
  // The subclass again, by the reference's memo, then the class itself.
  call(rex, 1, undefined);
  call(cat, 1, undefined);
  assert.deepEqual(ran, [
    [cat, 7, fern],
    [rex, 1, null],
    [rex, 1, null],
    [cat, 1, null],
  ]);

  assert.throws(
    () => call(fern, 0, cat),
    /#1034: Type Coercion failed: cannot convert zoo::Plant@\w+ to zoo\.Animal\.$/,
  );
  assert.throws(() => call(rex, 0, cat), /cannot convert zoo::Animal@\w+ to zoo\.Plant\.$/);
  assert.throws(() => call(rex, 0), /#1063/);
  assert.equal(ran.length, 4);
});

test("an untyped set coerces the value", () => {
  const kept: unknown[] = [];
  const { home } = setup((v: unknown) => kept.push(v), [ref(animal)]);
  const set = home.proto[untypedSetKey(0)] as avm2.Method;
  const rex = dog.instance();
  set.call(null, rex);
  set.call(null, undefined);
  assert.throws(() => set.call(null, plant.instance()), /#1034/);
  assert.deepEqual(kept, [rex, null]);
});

test("one function two natives share is coerced by each one's own types", () => {
  const { rt, method } = setup((v: unknown) => v, [ref(animal)], [ref(plant)], ["int"]);
  const [cat, fern] = [animal, plant].map((traits) => traits.instance());
  assert.equal(rt.callBound(method(0), null, [cat]), cat);
  assert.equal(rt.callBound(method(1), null, [fern]), fern);
  assert.equal(rt.callBound(method(2), null, ["3"]), 3);
  assert.throws(() => rt.callBound(method(0), null, [fern]), /to zoo\.Animal/);
  assert.throws(() => rt.callBound(method(1), null, [cat]), /to zoo\.Plant/);
});
