# AVM1

ActionScript 1 and 2 in swf2es: what AVM1 bytecode is compiled to,
where each piece lives, and how the runtime and the player run it. The
[compatibility page](https://swf2es.dev/compatibility/) says how many of
Ruffle's `avm1/` tests pass ([coverage.md](coverage.md#ruffles-corpus));
what the player leaves out is under "Known gaps". [architecture.md](architecture.md) describes the rest of
the player.

AVM1 is compiled, not interpreted. The same `codegen.wasm` that compiles
ABCs compiles a SWF's action blocks to an ES module, in the browser as
the SWF loads and ahead of time in the `swf2es` command, with the same
output in both. swf2es has no AVM1 interpreter, not even as a reference
to test the compiler against: what Flash traces and draws decides, from
Ruffle's corpus (Flash Player's traces of thousands of SWFs) and from
AIR's `adl` (`node oracle/flash.ts`).

AVM1 code is small and dynamic: almost every action looks a name up by
string, through a scope chain that `with`, `tellTarget` and paths such as
`_root.a:b` or `../x` change at run time, with semantics that depend on the
SWF's version. Little of that can be decided while compiling, so the
compiler stays simple, a decoder and a dispatcher, and the effort goes to
the runtime.

## Where each piece lives

| Piece | Where | Depends on |
|---|---|---|
| A SWF's action blocks, found and listed | `format/src/actions.ts` | — |
| Decoding, control flow, emission | `codegen/zig/src/avm1/` | — |
| What both bytecodes' emitters share (`Output`, the source map) | `codegen/zig/src/` beside `avm2/` | — |
| Values, conversions, objects, functions, scopes, the language's classes | `runtime/src/avm1/` | format |
| Paths and targets on the display list, the action queue, events, the display, input and I/O classes | `player/src/avm1/` | runtime, codegen, format |
| AVM1 modules ahead of time | `cli` | codegen, format |

This keeps the package boundaries as they are: `runtime` has no display
list, so what needs one, `_root`, a clip's `_x` or `loadMovie`, is the
player's, reached through an interface the runtime declares
(`runtime/src/avm1/host.ts`) and the player implements, as AS3's
playerglobal natives are the player's and the language's natives the
runtime's. `codegen` knows the AVM1 runtime's function names but never
imports it. `player/src/avm1/` mirrors `playerglobal/`: the frame's AVM1
work at its top, the AS2 classes the player provides in `globals/`, a
file per class.

## A SWF's action blocks

AVM1 code is spread through a SWF, not kept in one tag:

- **DoAction** (12): a timeline frame's actions, the root's or a
  DefineSprite's, run when the clip enters the frame;
- **DoInitAction** (59): a sprite's `#initclip` actions, in a frame of
  the root's timeline, run once, as the tag is reached, before that
  frame's DoAction (Ruffle's `run_stack_frame_for_init_action`);
- **clip actions**: a PlaceObject2 or 3's CLIPACTIONRECORDs, each a set of
  event flags (16 bits up to SWF 5, 32 from 6), a key code for
  `keyPress`, and its actions;
- **button actions**: DefineButton's one block, run on release, and
  DefineButton2's BUTTONCONDACTIONs, each a set of state transitions and
  a key code with its actions.

`format` lists them all, in tag order and within a tag in record order,
as `ActionBlock`s: the bytes, what they belong to and their index, which
is how the player finds a block's compiled code. The list is a pure
function of the SWF's bytes, so the JIT and AOT modules agree on it. It
has the blocks of an ActionScript 3 SWF too, whose FileAttributes flag
says it runs none of them.

Where adl reads clip actions otherwise than Ruffle, adl decides: only
flags of 0 end a place's records (one of unknown events is skipped), a
record runs only for the events the place's field of all events also has,
and a record that runs past its tag stops the whole SWF, every timeline
of it, none of the place's records run. Flash reads a place's records as
the first event of its field of all events comes, and stops there: as it
places the clip for `load` and `initialize`, before any of the frame's
actions; after the frame's DoInitActions for `construct`; at the next
frame for `enterFrame`; and as an `unload`, a key, the pointer or `data`
comes for those, never if none does (adl, the SWF's whole player hung).
Such a tag has no blocks and is in the list's `corrupt`, its field of all
events in `corruptEvents`, for the player to stop the SWF there. A
malformed button action keeps the records before it; adl defines the
button, and whether those run there is not checked yet.

## Compiling

`Codegen.compileActions(bytes, actions)` compiles a SWF's whole list of
blocks to one ES module, which `swf2es compile` writes as `avm1.js`.
`compileActionBlocks` compiles blocks alone, each byte for byte its entry
in the module, which the player does as a block first runs
(`player/src/avm1/compile.ts`), so code for scenes never entered is never
generated or parsed. The SWF's version is an input, as the compiler
picks the version's operations, and part of the module's key
(`actionsKey`). A block's region array keeps its identity as its
placeholder is replaced, so defined functions and ExternalInterface
still know the code's SWF by it. AVM1 needs no domain: a block links to
nothing at compile time.

Given a module cache (`Avm1Options.moduleCache`) that may hold AVM1
modules (`holdsAvm1`), as `precompiledModules` of the command's output
does, the player asks it for
each SWF's module by that key before the SWF's actions first run, and
where it holds one, takes every block, function body and unit from it,
imported from its URL or evaluated, and compiles nothing of the SWF
(`player/src/avm1/precompiled.ts`): imported, the SWF plays on a page
whose Content-Security-Policy has no `'unsafe-eval'`. The main movie, the
SWFs `loadMovie` and ImportAssets bring and those an AS3 `Loader` loads
from a URL are each found by their own key; one loaded from bytes by AS3
compiles as it runs (docs/architecture/modules.md, "Modules compiled
ahead of time in the player").

A block needs the whole SWF, which its backward jumps may reach, so the
wrapper copies a SWF into Wasm once and holds it (`actionsHold`) for the
four SWFs it compiled last: a copy for each block cost some 2 ms a block
for a SWF of 35 MB. It collects after each block, so the compiler's
memory is bounded by the block being compiled. In
`codegen/zig/src/avm1/`, by stage:

- `actions/`: the decoder reads every action reachable from a block's
  start, following jumps, and decodes each offset once, so a jump into
  the middle of an action, as obfuscators write, decodes from there as
  Flash reads it. An unknown opcode is skipped, as adl does. An operand
  or a length past the block's end, and a `Push` of a value type Flash
  does not know, stop the whole SWF there, as adl does, even with the
  SWF's next tag behind it: the emitter writes `V.halt(cx)`, which the
  player takes as it takes `corrupt` (Flash Player 9 and Ruffle skip the
  unknown value type), and tells the host's log (`Avm1.unreadable`). But a
  tag the file itself ends inside, as a response cut short leaves the last
  one, is none to Flash, which waits for its rest: `readActions` lists no
  block of it, and the SWF, and what loaded it, play on (Flash Player 32's
  projector). Errors are sticky flags, never a trap.
- `flow/`: blocks and regions. A block starts at a jump's target, an
  `If`'s, a `WaitForFrame`'s skip, and after each. A **region** is code
  Flash runs as an activation of its own: a block's whole code, or a
  DefineFunction's body. Flash runs a region until its program counter
  leaves its end: a jump past the end, or the code running off it, leaves
  the region (for a function, returns), and a jump back before its start
  stays in it, running the bytes there, any earlier byte of the SWF (adl
  runs a function's body that jumps back before its `DefineFunction`, and
  Ruffle's `run_actions` over a subslice does the same). So an offset
  reached from two regions is in each, and a body that jumps back before
  its own `DefineFunction` defines itself again with the same region:
  regions form a graph, cycles included, and the emitter writes each
  once. A region is compiled within its **home**, the block's own bytes,
  and goes on in **units** (below) outside them. Where one `ConstantPool`
  reaches a `Push` on every path, its strings are literals, and a
  constant past the pool's end `undefined`, as Ruffle pushes it; where
  none or several may, the push reads the activation's pool at run time,
  `cx.pool[i]` (`flow/pool.ts`).

  `With` and `Try` bodies are not regions, though Ruffle runs them as
  activations: in adl their code runs in the activation that reached
  them, and the `With`'s scope or the `Try`'s handler holds while the
  program counter stays in their bytes. A jump out of a body, back before
  it or past its end, drops them, and a jump into one from outside finds
  none; code running off a try body runs the catch's bytes and the
  finally's after them, thrown or not, which is why compilers end a try
  body with a jump past its catch. So a body's bounds start blocks, where
  the emitter drops what is no longer held.
- `emit/`: a block as an array of its regions' functions, its own code
  first, then the bodies of the functions it defines; strings as
  JavaScript literals, read as adl reads them. Up to SWF 5 a string is
  its bytes, each the character of its value (0x80 is U+0080, not
  Windows-1252's euro, which Ruffle reads). From SWF 6 it is UTF-8 read
  leniently, as Unicode's old `ConvertUTF.c` sums a sequence: a lead byte
  takes the bytes its high bits ask for, continuation bytes or not, so
  overlong forms read and `C3 41` is U+0081; a byte that leads nothing is
  its own character; a surrogate or a code point past U+10FFFF is
  U+FFFD; and a code point of 0, or a sequence the string's end cuts
  short, ends the string there.

### Units

Obfuscators jump back into other tags' bytes: other frames' code, or
data that decodes as junk. Compiled into each block that reaches it,
that code made each a closure of most of the SWF before it: an
obfuscated real-world SWF of 2.2 MB of actions compiled to 128 MB of
JavaScript, a block of 3 KB to 1 MB. So where control leaves a region's
home while staying in the region, the region returns `V.far(cx, at, end,
bound, five)`: go on at offset `at` of the SWF in a region that ends at
`end`, whose actions' bytes end at `bound`, as a SWF 5's function if
`five`. V.far runs **units** until control leaves the region.

A unit is the code from `at` that it reaches within the bytes up to the
next bound of a block, at most 32 KB (`emit/units.ts`), compiled once for
the SWF rather than in every block that jumps there. It returns where
control goes on, an offset, or -1 where the region ends and -2 where it
returns, and V.far looks the next unit up, counting down the script
timeout's budget as a jump back does. A region keeps all it reaches
where a unit could not run its code as it runs: where control leaves the
home from a With's or a Try's bytes, while what they hold stays on the
activation, and in a DefineFunction2 with registers of its own, `let`s a
unit cannot see. What a unit compiles to depends on `end` and `bound`
only where it reaches them, so V.far first asks for the unit that ends
at the next bound of a block, which most regions can share. Units are
compiled on first use, byte for byte their entries in the module's
`units(rt)` export, and units whose code is the same are written once.

On the obfuscated SWF above, with the folding of pushes (below), the
module is 33 MB, of which the blocks' own code is 11.5 MB, its 3 KB block
16 KB; after a replay of its first minutes in Chrome, V8 holds 29 MB of
code rather than 132 MB, and the JS heap is 55 MB rather than 192 MB.

### The dispatcher

Each region is written in the dispatcher form the AVM2 emitter falls back
to, `let b = 0; for (;;) switch (b) { case 0: ...; b = 3; continue; }`, a
case per block, which handles any control flow compilers and obfuscators
write. A region of one block that nothing jumps back into is written
straight.

The operand stack is a JavaScript array, `cx.st`, whose `pop()` gives
`undefined` on an empty stack, as Flash's AVM1 does. In adl it is one
stack, not one an activation: what a frame's block leaves on it the next
block run in that frame pops, a DoInitAction's and a clip event's
included, and a function's body pops its caller's values below its own
and leaves what it does not pop under the value the call pushes. So
every activation of a frame's actions gets the same array, emptied
between frames. A stack's depth is not fixed at a merge (`Enumerate`
pushes as many names as an object has) and a region may pop below its
start, so there are no registers for stack slots, as AVM2's `s0`.

- **Jump** and **If**: `b = k; continue;`, and `if (V.toBoolean(st.pop()))`
  before it. A jump out of the region is the region's exit.
- **WaitForFrame** and **WaitForFrame2** ask the host whether the frame is
  loaded. The player has the whole SWF before it plays, so every frame
  is, but the branch stays for SWFs that test it.
- **With**: `V.with(cx, st.pop(), from, to)` puts the object on the
  activation's scope chain, held over the body's blocks, `from` to `to`.
  It gives false, and the code goes on past the body, for `undefined`
  and `null`, in adl as in Ruffle, and where the chain is full.
- **Try**: `V.try(cx, ...)` puts its handlers on the activation, held over
  the try and catch bodies' blocks. The loop of a region with a `Try`
  runs in a JavaScript `try`/`catch` whose catch asks `V.caught` which
  block to go on at, and sets the register a catch took the value into;
  so in such a region every block sets `b` as control falls into it. An
  error of the host's, a bug's, or the recursion limit's passes through
  every catch and finally.
- **Leaving a body**: a branch or a fall-through out of a try, catch or
  finally body goes through `b = V.leave(cx, k); continue;`, which takes
  off the Trys that do not hold over block `k`, and where a finally that
  a throw or a Return reached is left, throws or returns instead. A
  scope comes off one action late, as adl has it: a block that an edge
  out of a With's or a catch's body reaches calls `V.scopes(cx, k)` after
  its first action, before it where that action branches, ends the block
  or opens a body. A region without a `With` or a `Try` pays for neither.
- **Return** is `return st.pop();` in a function's region; in a frame's
  block it ends the block, the value popped all the same, and a region
  that runs off its end returns undefined. In a try or catch body with a
  finally it is `b = V.ret(cx); continue;`: the finally runs first, and
  the region returns the stack's top as control leaves it, through its
  dispatcher's case `-1`, `return cx.ret;`.

A module's default export, given the runtime, gives an entry per block,
in the order `readActions` lists them, each an array of its regions'
functions, which take the activation, `cx`: its scope chain, target,
`this`, constant pool, operand stack, registers and the SWF's host. An
action is a call of its version's operation with the values it pops,
the top first, `st.push(V.subtract(st.pop(), st.pop()));`, with the
activation where it needs it, `V.getMember(cx, ...)`, popping its
operands itself where their number is on the stack (`V.callMethod(cx)`);
`PushDuplicate` and `StackSwap` are inline. An unknown opcode is
skipped, an action Flash cannot read is `V.halt(cx)`, and a block the
flow finds too large `V.tooLarge()`. Where an action takes the value the
one before it pushed, nothing coming between them, the push and the pop
fold into the value itself, `V.trace(cx, "frame")`, evaluated where the
push was and popped first as the top is, so every call sees what it
would have; only the top folds.

### Version-dependent semantics

What an action does depends on the version of the SWF whose code runs it,
not the version of the objects it touches: `Add2` of `undefined` is `0` up
to SWF 6 and `NaN` from 7, `ToString(undefined)` is `""` up to 6 and
`"undefined"` from 7, names are case-insensitive up to 6, a string is
true by its number up to 6 and by its length from 7, a boolean is the
string `1` or `0` up to SWF 4, and a string is bytes up to SWF 5. So the
emitter picks the operations as it compiles: `rt.version(v)` gives a
table of them for versions like `v`, made once per version and shared,
so a call site sees one function, never a version test. The corpus's
version-specific quirks, each in Ruffle with a test, come with it:
SWF 4's `Divide` by zero pushes `"#ERROR#"`, `-0x10` is `NaN` while
`0x10` reads as hex from SWF 6, `>>>` is signed in SWF 8 and 9,
`SetTarget2(undefined)` resets the target differently up to SWF 6, and
`this` is case-insensitive up to SWF 5.

What adl traces of the operators at SWF 4, 5, 6, 7, 8 and 10 (the
`avm1-operators-swf*` player cases), where it is not what Ruffle does or
what the specification says:

- Every comparison and logical action pushes a boolean in every version,
  SWF 4's `Equals`, `Less`, `And`, `Or`, `Not` and `StringEquals` too (not
  the specification's 1 and 0); a SWF 4 traces it as `1` or `0`.
- Flash has a NaN equal to a copy of itself and to no other NaN, in
  `Equals2` and `StrictEquals`: the global `NaN` read twice is equal, but
  `0/0 == 0/0`, and two pushed NaNs, are not (its numbers are references
  to doubles, compared first by reference). SWF 4's `Equals` has none
  equal. A JavaScript number has no identity, so swf2es takes every NaN
  equal to every other there, as Ruffle does: the corpus's `NaN == NaN`
  and `x != x` of a variable answer as Flash does, two NaNs computed
  apart do not. The player cases compare no NaN with another.
- A division by zero from SWF 5 takes the zero as unsigned: `1 / -0` is
  `Infinity`, `-1 / -0` `-Infinity` (Ruffle divides as IEEE does).
- `Less2` and `Greater` have the empty string after every other string:
  `"" < "a"` is false and `"a" < ""` true (Ruffle compares them as
  ECMAScript does). Other strings compare by code unit, a SWF 5 one by
  byte. Up to SWF 5, `StringLess` and `StringGreater` of the empty string
  and a string from a byte 0x80 up have neither less than the other, and
  each greater (Ruffle orders them).
- A string with no digit is no number: `"."` is `NaN` from SWF 5, as `""`
  is (Ruffle reads it as 0).
- Up to SWF 5 a string is bytes: `AsciiToChar` takes the code's low byte
  (Ruffle a UTF-16 unit), `MBAsciiToChar` writes a code past 0xFF as two
  bytes, the high one first (Ruffle one character), `StringLength`,
  `CharToAscii` and their MB actions count and read bytes, as a
  single-byte locale such as adl's has the MB actions do, and `trace`
  writes the bytes as UTF-8, what is not UTF-8 as U+FFFD (Ruffle reads a
  SWF 5 string as Windows-1252). A double-byte locale's MB actions
  (Shift-JIS) are left out. From SWF 6 the char actions take UTF-16
  units, a surrogate as U+FFFD, as in Ruffle.
- `StringExtract` and `MBStringExtract` take their start as `index - 1`
  in 32 bits, so an index of -2^31 starts past the end (Ruffle clamps it
  to the first character). From SWF 6, each half of a surrogate pair they
  cut is U+FFFD wherever it is compared or joined, so the halves joined
  again are two U+FFFD, not the pair (Ruffle keeps the halves). adl's
  trace of a cut low half alone writes three U+FFFD; swf2es writes one.
- Numbers are written alike in every version, and read alike from SWF 6;
  adl hangs on a string such as `"1e2147483648"` as a number, scaling by
  ten once per unit of its exponent, which swf2es reads as `Infinity`.

### Functions and registers

`DefineFunction` and `DefineFunction2` make a function of a region of the
block, `V.defineFunction(cx, k, "name", ["a", "b"])`, not a JavaScript
closure: an AVM1 closure captures the scope chain, which the function
object keeps with the activation's constant pool, target and `this`, so
each block is written alone, as the JIT/AOT invariant asks. A call makes
an activation object for its local variables above the chain it closes
over, its parameters without a register set on it (undefined past the
arguments given, the later of two of a name).

A DefineFunction2's registers below its register count are the region's
own `let`s, since their indices are in the code: its preloads (`this`,
`arguments`, `super`, `_root`, `_parent`, `_global`, in that order from
`r1`, each where its flag is set, one also suppressed undefined but
`arguments`, which preload and suppress loads) and then its parameters
with a register are set on entry, a later parameter over an earlier one
of the same register. A parameter whose register is at or past the count
is neither a register nor a variable, and a preload past it is dropped.
A root takes no register for `_parent`: `_global` takes its place (the
corpus's `define_function2_preload_order`; adl's harness gives its root
a parent). Every other register is one of the movie's four, `cx.g[i]`,
which the frame's blocks share and which are undefined again as the next
frame starts; `StoreRegister` to one from 4 stores nothing, and leaves
its value on the stack.

Local variables live on the activation object, since `eval` and
`GetVariable` of a computed name can reach them; `arguments` and
`super`, which most functions never read, are made on it as a lookup
first misses them (`Avm1Object.lazy`). One that `DefineLocal` made is
DontDelete, a function's named function from SWF 6 too: `Delete2` of it
gives false and leaves it, in a function that closes over it as well. A
parameter without a register, and what code sets on the activation object
as a function's `this`, can be deleted.

What adl traces of them at SWF 5 to 10 (the `avm1-functions-swf*` player
cases), where it is not what Ruffle does:

- `this` is the object a method was found on (`CallMethod`), the object a
  path names (`CallFunction("o.f")`), and for a name the scope that had
  it, a function's activation object too (a function called by name
  inside another gets that one's activation object); in a SWF 5 a
  function found on an activation object gets the target's clip.
  `CallMethod` of an empty name calls the object with `this` undefined.
  A primitive's method gets the primitive boxed.
- A DefineFunction2 that preloads or suppresses `this` has, as its
  `this`, the `this` of the activation that defined it, undefined in a
  SWF 5 (Ruffle: its caller's).
- From SWF 6 a function closes over the scope chain it was defined in; a
  SWF 5 function runs above the clip of its `this`, or else of its
  caller's target, as Flash 5 did, its variables not found reaching the
  timeline (`counter()` of a SWF 5 counts on the root). A SWF 5
  function's named `DefineFunction` sets it as a variable is set, on that
  clip where neither a local variable nor a With's object has the name,
  where `DefineLocal` still makes a local variable.
- `arguments` is an array of the arguments, `callee` and `caller`
  DontEnum on it, `caller` the function that called, null from a block; a
  new one each call, not tied to the parameters. `Delete2` removes it,
  but not `super`.
- `super` is made where a method is called on an object: by
  `CallMethod`, `new`, a getter or setter, `Function.call` and `apply`; a
  function called by name has none, and a SWF 5 none at all (Ruffle makes
  one wherever `this` is an object). `super(...)` runs the
  `__constructor__` of the prototype above the one the method was found
  on, with the method's `this`; `super.m()` finds `m` from the prototype
  above, a method on the object itself counting as on its prototype, so a
  chain of three classes calls each level once. That is from SWF 7, a
  method a getter gives counting as found where the getter was; up to
  SWF 6 a method's `super` is the prototype above `this`'s wherever the
  method was found, and `super.m()`'s one above that. A method the player
  or a native class calls by name has the same (`callMember`): a
  conversion's `toString` and `valueOf`, a listener's and a timer's, an
  XML's `parseXML` and `onLoad`, what flash.geom's methods call of each
  other's. `__resolve`'s and a watcher's `super` is the prototype above
  the object's in every version.
- `new` gives the object it made, whatever the constructor returns;
  `Function.call` and `apply` take null or undefined as the global
  object, a primitive boxed, and `apply` an array or anything with a
  `length`; `Function()` of nothing is an object without a prototype.
  Flash's classes written in ActionScript (Error, Color, ContextMenu,
  ContextMenuItem and `flash.geom`'s Point, Rectangle and Matrix) do to
  `this` what they do to a new object when they are called as functions,
  as one that is an object's method is, and return nothing. A second `super()` leaves a
  ColorTransform, a TextFormat, a filter, a Number and an Array as the
  first made it. FileReference, FileReferenceList and NetConnection
  called as functions still differ from Flash's.
- A SWF up to 6 runs no getter, setter or watcher of a property inside
  another of the same property: the getter gives the stored value, the
  setter and watcher are skipped. From SWF 7, 65 run one inside another,
  as Ruffle has it for every version (the corpus's `*_recursion_swf6`
  are Ruffle's known failures).
- Function calls go 999 deep, the 1000th disabling every action of the
  movie, the rest of its frame and every frame after, while its
  timelines play on (Flash Player's documentation says 256, Ruffle stops
  at 255). In adl the actions of every AVM1 SWF loaded after it stay
  disabled too, so the player cases that reach the limit are drawn in an
  adl of their own. A SWF's `ScriptLimits` tag sets the depth, `n`
  allowing `n - 1` calls (the frame's actions are a level of their own:
  1 or 0 runs no action at all); it takes effect as its frame comes,
  before the frame's actions, and of two in a frame the later
  (`avm1-script-limits`). JavaScript's own stack running out, which a
  `toString` that calls itself can do, disables the actions as well; so
  can a limit set high, or a chain near the default limit whose
  JavaScript frames are large (in node, `apply` runs out after some 680
  levels and a DefineFunction2 of 64 registers after some 730).
- Not reproduced: the activation object a function called by name inside
  another gets as `this` lists `arguments` in `for..in`, after its
  variables, but not `super`, and its `arguments` read from the inner
  function is the inner function's; a parameter named `arguments` given
  null or undefined leaves `arguments` there, one named `super` gives way
  to `super`, and a local variable named `this`, a parameter too, is what
  `this` reads in the function.

### With and Try

What adl traces of them at SWF 5 to 10 (the `avm1-control-swf*` player
cases), where it is not what Ruffle does, which runs each body as an
activation of its own:

- A With's object, a primitive boxed, is above the chain while control
  is in its body and at the first action past it, which control reaches
  by running off the body's end or by a jump to it, and comes off after
  that action. So `with (o) { ... }` followed at once by a function's
  definition gives the function `o` in the chain it closes over, and a
  GetVariable that is the first action past a body finds `o`'s
  properties. Control going anywhere else takes the scope off at once,
  and a jump into a body from outside finds none; a branch at that first
  action back into the body keeps it. adl looks only at the scope on
  top: a With that is the first action past a body puts its object over
  the scope, which stays under it until both come off past the second
  body.
- A With is skipped, as `with (undefined)` is, where the scope chain
  already holds 15 scopes, `_global` and the clip included: 13 Withs one
  in another in a frame's code, 12 in a function's from SWF 6 (its
  activation object is one more), but 13 in a SWF 5 function's, and fewer
  in a function that closes over Withs or a catch. Ruffle has no limit.
- `DefineLocal` in a With's body defines a function's local variable,
  whatever the With's object has: a read in the body still finds the
  object's. A timeline's is set as a variable is: on the first With's
  object that has the name itself, as a display property or by a setter
  it inherits, else on the clip (the `avm1-locals-swf*` cases, and Flash
  Player 32; Ruffle sets both on the With's object where it has the
  name). `DefineLocal2` makes a local variable the function does not have
  yet, and a timeline's only where the name is nowhere on the chain.
- A catch into a variable makes an object for it, held over the catch
  body above the chain, as a With's object is (Ruffle sets the variable
  as SetVariable does): the variable is gone after the catch, an outer
  one of the name is unchanged, a function defined in the catch closes
  over it, and the name is never a path. A throw in a With's body, or at
  the first action past it, caught outside it, keeps the With's object
  over the catch body, under the variable's, and over the next catch's
  where the catch throws again. A finally reached by a throw or a
  `Return` keeps a scope only as a jump there would.
- A throw cuts the operand stack back to its height as the `Try` ran, as
  Ruffle does; a value nothing catches leaves it as it is.
- Code running off a try body runs the catch's bytes, the variable not
  set, then the finally's. A jump out of a try or catch body runs no
  finally; a `Return` in one runs the finally, the stack cut back to its
  height as the `Try` ran and the value left on top of it while it runs,
  and then returns what is on top of the stack: what a finally pushes is
  returned, the value under it left on the stack, and a finally's own
  `Return` returns its value and leaves the first. A finally reached by a
  throw or a `Return` throws or returns as control leaves it, at once,
  even by a jump; a throw or a `Return` in it takes their place.
- A thrown value nothing catches ends its block, function calls included,
  and writes nothing; `undefined` can be thrown too. Past the recursion
  limit no catch or finally runs.
- A throw in a function a native calls, a getter, a setter, `__resolve`,
  `valueOf`, `toString`, `Function.call` or `apply`, a constructor, goes
  through the native to the caller's catch, the rest of the native's work
  undone (`Array.join` calls no other `toString`). `trace` of an object
  whose `toString` throws writes `[type Object]`, or `[type Function]`,
  then throws; a watcher that throws sets the property to undefined, then
  throws. Ruffle does neither.
- `Try` and `Throw` run in a SWF 5 and 6 too, and `Error` is there in
  every version, on `_global` and not enumerated: `new Error(m)` has its
  own `message` where `m` is given and not undefined, the prototype's
  `message` and `name` are `"Error"` and listed by `for..in`, with its
  `toString`, which gives `this.message`, and `Error(...)` called as a
  function gives undefined.

### The constant pool

What adl does with `ConstantPool`:

- A frame's `DoAction` blocks share a pool: a block without a
  `ConstantPool` of its own reads the one the frame's last block set. A
  frame's pool is not the next frame's, and neither a `DoInitAction`'s
  nor a clip event's pool reaches the blocks after it.
- A function keeps the pool of the activation that ran its
  `DefineFunction`, as it was then: a `ConstantPool` after the
  definition does not change what the body reads. A `ConstantPool` in its
  body sets its own activation's pool, not its caller's, nor the
  frame's, nor what its next call starts with.
- A `With`'s and a `Try`'s bodies run in their activation, and a
  `ConstantPool` in them holds after them; a catch or finally starts with
  the activation's pool, as a throw reaches it from anywhere in the try
  body.
- A constant past the pool's end, an empty pool's included, is
  `undefined`. One read where no pool was set (a frame's first block, a
  `DoInitAction`, a clip event, a function defined before any pool)
  reads whatever adl's memory holds there: most often `""`, at times
  bytes of other strings, and in a `Push` of several values it can end
  the block. No compiler writes that; swf2es reads `undefined` there.

## The runtime

`runtime/src/avm1/` holds AS1 and AS2 as a language, with no display
list, so its unit tests run in node.

### Values

An AVM1 value is a JavaScript primitive, `undefined`, `null`, a boolean, a
number (always a double: AVM1 has no int type, and `Push`'s integer type
is a number) or a string, or an `Avm1Object`. AVM1 values are not AS3
values: an AS3 object never appears in AVM1 code and an AVM1 object never
in AS3; what crosses between them is copied (see "AVM1 and AVM2").

The conversions are per version, as Ruffle's `Value` has them
(`coerce_to_f64`, `coerce_to_string`, `abstract_eq`, `abstract_lt`): a
string to a number reads hex, an exponent and spaces as Flash does, which
is neither JavaScript's `Number` nor AS3's, and a number to a string has
AVM1's own formatting (15 significant digits, its own exponent form),
which `numbers.ts` writes, apart from AS3's avmplus-derived one. Both are
Ruffle's, translated with the carry's bugs (-9999999999999996 is `-e+16`),
and adl traces them alike (the `avm1-hello` case). `trace` writes
`undefined` whatever the version, as Flash does, and its text as it is:
Flash's log breaks a line at a carriage return as at a line feed (the
corpus's `trace`, and AS3's `edittext_newline_stripping`), where adl's
stderr keeps the `\r`, so the tests' harnesses break lines so, in the
player's traces and adl's alike (`oracle/flash.ts`,
`tests/player/page.ts`); a host writing a log does the same.

Converting an object calls its `valueOf` or `toString`: `ToNumber`,
`Less2` and `Equals2` (both sides first, up to SWF 5) ask `valueOf`,
`Add2` asks it but a Date's `toString` from SWF 6, `ToString` asks
`toString`, a clip writes its path. Each calls the method as Flash's
"special" calls do, without `__resolve`, a method that is missing or no
function giving undefined, so a bare object's `valueOf` is undefined and
`_global == null` is true. An object compared with `null` or `undefined`
by `Equals2` goes through its `valueOf` too, as in adl and Ruffle.

### Objects

An `Avm1Object` keeps its properties in a JavaScript `Map` by their exact
names, in the order they were added, each with its value or its getter
and setter and its attributes (`ASSetPropFlags`: don't enum 1, don't
delete 2, read only 4, and the version bits that hide a builtin from
SWFs before the version that introduced it). Lookups take the calling
SWF's case sensitivity, so a SWF 6 and a SWF 7 that share an object each
find names as their version does: a SWF from 7 asks for the exact name
alone; a SWF up to 6 asks for the exact name first, as code mostly
spells a name one way, then the name folded to lower case, then, on a
miss, an index of the names that folding changes, built only as such a
lookup first misses. Folding is Flash's lower case, code unit by code
unit (`lowercase.ts`), not JavaScript's: adl folds `İ` to `i` and `Σ` to
`σ` alone, and leaves `ẞ`, Cherokee, Glagolitic and the later Latin
letters as they are. Where two spellings of a name exist (set by SWF 7
code), a SWF 6 finds the exact one, else the lower-case one, else the
first added.

`__proto__` is a property like any other, which the object also keeps at
hand for the walks up its chain. A walk takes `__proto__` only where its
version sees it: a function's `__proto__` has the bit that hides it from
SWF 5, so a SWF 5 finds nothing on a function's prototype, not even
`toString` (adl: `Object.toString()` is undefined in a SWF 5, and
`trace(Object)` writes `[type Function]`). A lookup goes up 256
prototypes; where there is one more, as on a chain that comes back to
itself, it disables the movie's actions, as too deep a recursion does: a
read, a set, `for..in`, `instanceof`, a conversion's `valueOf`, but no
`delete` (Flash Player 32).

`get` takes the first property the version sees along the chain, calling
its getter with the receiver as `this`; where none has it, the first
`__resolve` on the chain that holds an object is called with the name (a
primitive one skipped, one that is no function giving undefined),
whatever version bits it has. `set` calls the object's watcher of the
name first, whose result is the value set; then a property of the object's
own takes it (its setter called, the value kept unless read only, and a
set over a hidden builtin clearing its version bits), else the first
getter on the prototypes takes it through its setter, or ignores it
without one, else the object gets a new property. A primitive's members
are its class's: `"abc".length` and up to SWF 6 `constructor` are the
box's own, the rest is looked up from the class's `prototype` with the
primitive as `this`, without making the box, while `_global`'s `String`,
`Number` or `Boolean` is the builtin; one a SWF replaced boxes it as
Flash does, by constructing it. A set on a primitive is lost.

`for..in` (`Enumerate`, `Enumerate2`) pushes `undefined`, as adl and
Ruffle do (not the specification's null), then the names, so that the
first to visit is on top: a prototype's names first, the deepest
prototype's first, then the object's own, the last added first, a name
deleted and set again last added; DontEnum ones left out. A prototype's
name is left out where the object lists the same name itself, but not
where the object's own is DontEnum (adl lists `constructor` from an
`Object.prototype` whose flags were cleared, though `{}` has its own,
DontEnum; Ruffle leaves it out). An array's indices come as `2 1 0`, and
`{10: 1, 2: 2, 1: 3}` as `10 2 1`, insertion order reversed.

What adl showed of the rest (the `avm1-objects-swf5` to `-swf10` cases),
where it is not what Ruffle does:

- `ASSetPropFlags(o, names, set, clear)` finds the names whatever their
  case, in every version; the names are a string split at commas, or what
  an array converts to, and null is every property, `__proto__` and
  `constructor` included. The version bits hide a property as Ruffle's
  masks have it: 0x80 from SWF 5, 0x100 from SWF 6 alone, 0x400 from 5
  and 6, 0x1000 up to 7, 0x2000 up to 8, 0x4000 up to 9; 0x200 and 0x8000
  hide nothing. `set` and `clear` are ints whose low 16 bits are taken
  (65537 is 1, -1 is 0xffff, NaN 0). A set shows the property again, but
  a SWF 6's set leaves 0x400, so the property stays hidden from it.
  `hasOwnProperty` is false for a property with 0x100, in every version.
  Not reproduced: bit 0x800 hangs adl's script; `ASSetPropFlags` on an
  array, by name or with null, empties it; and version bits on
  `__proto__` change the walk up it in adl (a SWF 5 stops at any bit that
  hides from it, a SWF 6 only at 0x400, a later SWF at none).
- `addProperty` takes a function as getter and a function or null as
  setter (null: read only), and gives false for anything else, an object
  that is no function included (Ruffle takes any object). The property is
  listed by `for..in` and is `hasOwnProperty`'s, and on an array an
  index's property lengthens it as its element would.
- `watch(name, callback, data)` is false without a function callback,
  and replaces an earlier `watch` of the name. The callback gets the name
  (the property's own spelling where it has one), the stored old value
  (no getter called), the new one and the data, the object as `this`.
- InitObject's object has its own `constructor` (`_global.Object`, don't
  enum and don't delete) before its `__proto__`, in every version; `new`
  gives `__proto__`, then `constructor` up to SWF 6, then
  `__constructor__`, both deletable (Ruffle: none on InitObject's, and
  `__constructor__` first). InitObject's and InitArray's count is
  truncated, then taken where it is from 0 to 2^31 - 1: -0.5 makes an
  empty one, NaN, -1 and 2^31 undefined, popping nothing; 1.7 pairs are 1.
- A set of an index past an array's `length` grows it: up to SWF 6 a
  name's leading spaces, sign and digits are its index whatever follows
  (`3abc` is 3, `1.9` is 1), from SWF 7 only alone; the digits wrap to 32
  bits (`4294967298` is 2). Up to SWF 6, `LENGTH` is `length`, and a
  `__PROTO__` set on an object without `__proto__` is its prototype.
- `NaN` and `Infinity` are getters on `_global` that give undefined to a
  SWF 4, so its `x == NaN` is `x == 0`; Flash's own globals leave a
  variable `o`, null.

A getter, a setter, a watcher or `__resolve` is called with the depth a
method call has (a getter's and a setter's `super` is their object's
prototype's), under the property recursion limit. A property read is a
`Map` lookup per prototype walked, with no allocation: in node about 5
to 7 ns for an own property, 12 for one of `Object.prototype`'s (22 in a
SWF 6), 28 to 38 for a global variable. AVM1 objects have no shapes to
key an inline cache on, so a site's cache would hold an object and a
property and need invalidating as properties change along chains.

A function's `prototype` is an object whose `constructor` it is, and
`new` makes an object whose `__proto__` is that `prototype`, then calls
the function; AS2's classes, which the AS2 compiler turns into
prototypes, `Extends`, `ImplementsOp` and `CastOp`, need nothing more.

### Scopes, targets and names

An activation's scope chain is a list, searched from the top: a frame's
or an event's block has the clip it belongs to above `_global`; a
function has its own activation object above the chain it captured; a
`With`, or a catch into a variable, puts its object above either. The
activation also has a **target**, the clip that timeline actions act on
and names without a path resolve in. It starts as the clip the code
belongs to, `SetTarget` and `SetTarget2` (`tellTarget`) change it, and a
`SetTarget` of `""` gives back the original.

`GetVariable`, `SetVariable`, `GetProperty`, `SetProperty`, `CallFunction`
and `eval` take names that may be paths: `/a/b:x` (slash syntax, SWF 4),
`_root.a.b.x`, `_level1.a`, `../x`, `_parent._parent.x`, or `this.x`
(`scope.ts`, as Ruffle's `get_variable`, `set_variable` and
`resolve_target_path`). A name with a `:`, or a `.` from SWF 5, is a path
and a variable after its last one; the path is resolved from each scope in
turn, top down, and the variable read where the first object it reaches
has it (GetVariable) or set on the first object it reaches (SetVariable).
A path's steps are a clip's children by name or else properties, `..` a
clip's parent, a leading `/` the root, and `this`, `_root` and `_levelN`
at its start; the host gives what needs the display list (`root`,
`level`, `parent`, `child`). `_root` is the code's own: the clip whose
code runs, a function's the one that defined it, gives its level, or the
first clip up from it whose `_lockroot` is set (Ruffle's `avm1_root`). A
name with a `/` and no variable, from SWF 5, is the object the path
names. In a movie an AS3 Loader holds, whose clips' own paths begin
`_root`, a step `_root` of a clip's is the movie's root whatever clip
locks the code's, but after a `this`, whose steps are read as members
are; `_root` alone, a member `_root` and a leading `/` are the locked
root (Flash Player 32). A name without a path is read from the first scope object that
has it on its chain; a name none has is `_root`, `_parent`, `_global`
(from SWF 6) or `_levelN`, else undefined: a variable is never resolved
by `__resolve`.

`this` is the activation's `this`, case-insensitively in SWF 5 and 6, in
a function too (Ruffle has it case-sensitive in a SWF 5 function), and
so is a path's first step (with `_root`, and `_global` from SWF 6),
though a SetVariable path in a timeline's code takes no `this`: adl sets
nothing for `this.x` there, where a function's sets it. adl keeps a
frame's `this` as a variable that `Delete2` can remove, which is not
reproduced. A variable set without a path goes where the chain has it,
else on the target's clip. A `with`'s object takes it where it has the
name of its own, as a display property or by a setter it may inherit; one
that only inherits a value is passed by, so that
`with (clip) { enabled = false; }` sets the timeline's `enabled` (adl and
Flash Player 32 at SWF 5 to 9). `DefineLocal` makes a function's local
variable, and sets a timeline's so. `Delete2` takes the first object on
the chain that has the name itself, a DontDelete one stopping it, and
passes over one that inherits it or has a child of the name.

### Builtins

The language's classes are the runtime's, in `runtime/src/avm1/globals/`:
`Object` (but `registerClass`, which binds a symbol and is the
player's), `Function`, `Array`, `String`, `Number`, `Boolean`, `Math`,
`Date`, `Error`, `AsBroadcaster`, and the global functions. Each is
installed on `_global` with the version flags Flash gives it, so a SWF 5
does not see what SWF 6 added, and a class's properties are defined in
the order adl lists them once `ASSetPropFlags` shows them all (a
prototype's `constructor` before its `__proto__`).

### Two sets of builtins

Flash Player has two sets of all of them, `_global` and the player's
classes included: one for the SWFs up to version 6 and one for those from
version 7. The two are separate. What a script puts on `_global`,
`Object.prototype` or `MovieClip.prototype` is there for the SWFs of its
own set only, and a class made by one is not known by name to the other,
though each can use the objects it is handed. Both live as long as the
player: when level 0 loads a SWF of the other kind and then one of the
first kind again, that one finds its `_global` as it was. The rules below
are what Flash Player 32 traced, but where one says otherwise, and
`tests/unit/player/avm1/builtins.test.ts` holds them.

A set is a `Realm` of the runtime (`runtime/src/avm1/realm.ts`) with the
player's classes on it (`Builtins`, `player/src/avm1/builtins.ts`). What
does not depend on the set is one object that both have, `Shared`
(`runtime/src/avm1/shared.ts`): the activation running, the depth of the
calls, the four global registers, the timers, the generator of random
numbers and what the script timeout counts. The player makes a set as the
first SWF that needs it is adopted, so a movie whose SWFs are all of one
kind has one set and pays nothing for the other.

Which set is it?

- **Code** has the set of its SWF (`Avm1Swf.late`), and so have the
  objects, arrays and functions its literals and `new` make, `arguments`,
  the prototypes that primitives find their methods on, and `_global`,
  also when it is read from a clip of the other kind. A function keeps
  its set, whoever calls it. A symbol that a SWF imports has the
  importer's set, though its code runs by the rules of its own version.
- **A native** has the set it is read from. An array of a SWF 6 that is
  sliced by a SWF 8 gives an array of the SWF 6's set, and
  `Function.prototype.call` boxes `this` by its own. The native data of an
  object belongs to the object, so a method of one set works on an object
  of the other. A few natives make what they give of the classes of the
  code that calls them (`Realm.running`): a clip's `transform` and
  `scrollRect`, what a `Transform` gives, `BitmapData.rectangle` and
  `getColorBoundsRect`, and a displacement map's `mapPoint`.
- **A clip, button, field or video** has its class's prototype from the
  set of the SWF it is in, whoever attaches, creates or duplicates it.
  Only a field that `createTextField` makes is of the later set also where
  just the main SWF has that one.
- **A clip that a load fills** has the prototype it had until the SWF is
  there, and that SWF's set's from then on. But where an `onLoadStart`
  listener asks the clip for a member that it does not have, a method of
  `MovieClip.prototype` for example, it keeps the one it had. In Flash it
  does so too where a script asks between the first of the answer and the
  SWF's header, as a preloader that calls `getBytesLoaded` each frame may;
  here only `onLoadStart` counts. An image or
  a load that fails changes nothing, and an unloaded clip is of its
  parent's SWF.
- **`Object.registerClass`** has a registry for each set, and a clip takes
  its class from that of its SWF's set. The set up to SWF 6 finds a name
  in any case.
- **Listeners** of `Key`, `Mouse`, `Stage` and `Selection` hear the
  player in both sets, the later set's first, whichever kind the main SWF
  is (traced for `Key` and `Selection`, the other two taken to be alike).
- **`SharedObject`** has one object for a file, of the classes of the set
  that asks for it first, so what SWFs of both kinds save in one file is
  one save. (`getLocal` without a path names a file of each SWF's own.)
  `flush`, `getSize` and `clear` of either set work on it, and write a
  typed object by the name `registerClass` gave its class in their own
  set. A class registered in both has a name in the last alone. What is
  written as the movie closes has the names of the set that flushed the
  object last, else of the one that asked for it first (not measured).
  `getRemote` gives one object for a name, address and persistence.
- **`Camera.get` and `Microphone.get`** give one object for a device, of
  the set that asks first (traced for `Microphone`). What `onStatus` is
  given is of the same set, as for a NetConnection (not measured here).
- **Settings of the player** are common: `System.useCodepage`,
  `TextRenderer`'s two, `Stage`'s, the names of LocalConnections.
  `System.exactSettings` is each set's own.

The page's scripting ("The page's scripting") sees the main SWF's
`_global`. A name it gives, and a class it asks about, is looked up there
first and then in the other set.

### Array and String

An array keeps its elements apart from its other properties, by index,
so that `a[i]` with a number and Array's methods need no name and no
`Map`. One filled from its end or with an element deleted has holes
there. Only where most are missing, as with ids for indices, do they
move into the `Map`, and back once enough were filled. Each property has
the sequence number of its adding, which for..in lists them by: adl
lists an array's names in the order they were set, and its methods set
elements again in their own orders.

Array's methods read and write an object's own elements as adl does
(the `avm1-array-swf*` cases at SWF 5, 6, 7, 8 and 10):

- A read takes the element's stored value: no getter is called, nothing
  is inherited (`Array.prototype[0]` is not an array's), a hole is
  undefined; `length` is the own `length` as an int, whatever the object.
- A write tells the element's watcher, and before it an array's
  `length`'s watcher where it grows, then stores the value unless the
  element is read-only; no setter is called (Ruffle calls no watcher).
  Most writes delete the element first, so it comes last in for..in's
  order and loses its attributes, unless it cannot be deleted: `reverse`
  sets each pair in turn, `shift` each element down then `length`,
  `sort` only the elements that moved; `splice` sets `length` to 0, which
  deletes all, then sets every element again (Ruffle moves only those
  past the cut); `unshift` sets `length`, moves the elements up from the
  last, sets the first ones undefined, sets `length` again and then the
  new ones, and does nothing with nothing to add; `push` sets each new
  element, an array's `length` growing with it; `pop` deletes the last
  and sets `length`. adl's `shift` and `unshift` tell no watcher of an
  element but the first's once an array has five elements, or four
  after `sort` moved some: that is not reproduced.
- `length`'s watcher is told of each of these sets of it, and of an
  element set past the end (before the element's watcher), but what it
  gives is not kept: the methods keep their number.
- A `length` set shorter deletes the elements past it, but those that
  cannot be deleted, and only if the old `length` is a number; set
  longer it makes no elements; it is stored as given (`"3"` stays a
  string, `1.9` a fraction). Under a watcher, adl sets an array's
  `length` twice, as the array and then as the set: the watcher is told
  of both, the elements are cut to the length set, and what the second
  call gives is stored. An element set at 2^31 - 1 wraps it to -2^31,
  which deletes them all.
- `splice` gives undefined for no start, an undefined count or a
  negative one.
- `sort` and `sortOn` sort as Flash's quicksort does, as Ruffle has it
  (the leftmost element the pivot), which a comparator that traces its
  calls shows; an object that is no function sorts by the default order
  (Ruffle compares nothing then). `sortOn` reads its fields as own stored
  values.
- Called on another object (`Array.prototype.push.call(o)`), they tell
  its watchers in Ruffle's order, not in adl's own.

String's methods take `this` unboxed, so a string's method call makes no
String object. Up to SWF 5 a string is its bytes: the methods count and
cut bytes, the case mappings map a byte only to a byte, `fromCharCode`
writes a code past 0xFF as two bytes, `charCodeAt` past the end is 0, and
`split` splits only at one character: at a comma by default, an empty or
longer delimiter leaving the string whole, an empty one whatever the
limit (Ruffle: an empty one is a comma too). From SWF 6, `split` without
a delimiter gives the string whole whatever its limit, and so does an
empty string by any but `""`. `substring` from the end on is `""`,
whatever its end (Ruffle swaps the two first: `"abcdef".substring(10, 2)`
is `cdef`). From SWF 6 the methods cut UTF-16 code units, keeping half a
surrogate pair as it is, so the halves joined again are the pair (adl;
StringExtract's halves are U+FFFD each); `trace` writes half a pair as
U+FFFD, as Flash's log does. `toUpperCase` and `toLowerCase` are Flash's
own tables (`case.ts`, measured in adl over every code unit), one code
unit to one. `String.prototype.valueOf` of anything that is no String
gives it as a string, by its `toString` (Ruffle: undefined), `toString`
undefined.

### Number, Boolean and Math

Number's and Boolean's methods give undefined for anything but their own
kind (Number's `valueOf` too, unlike String's);
`Boolean()` of nothing is undefined. `toString(radix)` from 2 to 36 but 10
casts the number to an int as Flash casts one where it clamps (x86's
cast: NaN, the infinities and anything out of range are -2^31), whose
digits Flash writes as the remainders it takes, each negative:
`(1e20).toString(16)` is `-(0000000`, NaN's in base 3
`-/.//./..././/0.0./0.`, adl and the corpus alike. Number's constants are
read-only, as Math's are.

Math's methods are ASnative(200, i): each converts its first two arguments
whether it uses them or not, and a SWF up to 6 gets NaN from one given
fewer than it takes (min and max of none are the infinities); `round` is
`floor(x + 0.5)`, and min and max take two arguments, NaN from either.
`pow` is C's, as the corpus's math tests have it: 1 to any power is 1
(`Math.pow(true)`, NaN's power, is 1 in `math_swf6` to `math_swf8`, Flash
Player's own traces), and so, by C's rules, is -1 to an infinite one,
where adl's and JavaScript's are NaN. adl is AIR's runtime under Wine,
whose pow is not the Flash Player's that recorded the corpus: it is also
off JavaScript's elsewhere, by a last bit (`Math.pow(2, 0.5)`) or from
the ninth digit (`Math.pow(1.0000001, 1e9)`), which the corpus's tests
leave to their tolerance. So swf2es takes the corpus's special cases and
JavaScript's precision, and the cases trace no result adl and Flash
Player may differ in. RandomNumber (`random(n)`) is an int below its max
cast as Rust casts one (saturated), 0 for a max below 1: the next value
of Flash's generator modulo the max, as avmplus' Random. RandomNumber and
Math.random draw from one generator, the player's, as adl's interleaved
sequences show; it is AS3's (docs/architecture/runtime.md, "Random
numbers"), so Math.random's values are multiples of 2^-31.

### Date

Date's calendar and methods are Ruffle's (`globals/date.ts`). Local time
is Flash's on Windows, as adl has it: today's standard offset in every
year, plus daylight saving's by today's rule (its month, weekday and
time, read from the host's offsets this year), 1900, 1938 and 2050
alike, not the zone's history (Ruffle adds a constant offset, no daylight
saving at all; AVM2's Date follows avmshell's `localtime_r` instead).
Local fields go back to UTC as Windows compares them with the rule's
local standard times, so a time in the spring-forward gap comes out an
hour earlier and one in the hour that repeats as it falls back is the
later, standard one, east of UTC and west alike. From SWF 7, `setMonth`
without a day keeps the day within the month it sets (Ruffle leaves this
a TODO); `setMonth()` of nothing is January. The player's cases trace
only what holds in any zone, as the tests run in the host's;
`tests/unit/runtime/avm1-date-zone*.test.ts` pin adl's local times in
Helsinki's and New York's. adl under Wine takes its zone from `TZ`, so
`TZ=Australia/Sydney node oracle/flash.ts` shows another zone's (the
oracle keys its cache by `TZ` where it is set).

### Classes

`Extends` gives the subclass a new `prototype` whose prototype is the
superclass's, with `__constructor__` (hidden from SWF 5) and no
`constructor` of its own (adl; Ruffle gives one), through a set, which
leaves a read-only `prototype`: `Object`'s, `Number`'s and `Date`'s are
(adl), not `Function`'s, `Array`'s, `String`'s or `Boolean`'s.
`InstanceOf` walks the object's prototypes for the class's own stored
`prototype` (no getter, a primitive one boxed by `_global`'s class), and
each prototype's interfaces, and theirs; a primitive is no instance.
`CastOp` gives the object or null, boxing a primitive first for nothing,
as Flash does. `ImplementsOp` gives the constructor's prototype its
interfaces' prototypes only the first time, even in a SWF 6 (Ruffle: each
time replaces them, from SWF 7). A primitive where these take an object,
but undefined and null, changes nothing and writes Flash's line to the
log, `Parameters of primitive types are no longer coerced into the
required type - Object.`, and an object for ImplementsOp's count
`Parameters of type Object are no longer coerced into the required
primitive type - number.`, as adl writes them (`inheritance.ts`).

### AsBroadcaster

Flash writes AsBroadcaster in ActionScript, Ruffle in Rust, swf2es in
TypeScript as adl runs it: `addListener` calls the object's
`removeListener`, then pushes the listener, so a listener added again
comes last (Ruffle keeps its place); `removeListener` splices out the
first listener equal to it by `==`; `broadcastMessage` calls each
listener's method of the name, or the listener itself for an empty name,
with the listener as `this`, a string or a number as an object of its
class, and gives true, or undefined without a name or a listener that is
not null. From SWF 7 it calls the listeners as they were when
it was called; up to SWF 6 the array as it is by then, so that a
listener another removes is not called (Ruffle: by index, a removed
one's place skipped). `initialize` sets a new `broadcastMessage` each
time and the `addListener` and `removeListener` that
`_global.AsBroadcaster` has by then on the
object, and a new `_listeners`, each hidden from SWF 5 but there. The
prototypes of TextField, MovieClipLoader, FileReference and
FileReferenceList are initialized so, and their constructors give each
object only a `_listeners` of its own, a TextField and a MovieClipLoader
first in theirs (Flash Player 32). The
player's Key, Mouse, Selection, Stage and `System.IME`, made for a SWF 5
main movie, have them for the SWF 6 movies it loads, and for a SWF 5
script that clears their flags; what the player sends, Key's and
Mouse's events, Selection's focus, Stage's resize and a text field's
changes, it sends as SWF 6 sees it, so that their listeners in those
movies hear it (adl; `loaded-broadcasters.as`). MovieClipLoader is a
class of SWF 7: a SWF 5 or 6 movie sees the class and an instance's own
`_listeners` but nothing of its prototype, neither its methods, its
broadcaster's, its `constructor` nor its `__proto__` (so not Object's
methods either), hidden from 6 and below, the broadcaster's members from
5 even when only the version-6 flag is cleared; its loads are told as
SWF 7 sees them, their names matched by case, as adl calls a SWF 7
movie's listeners under a SWF 5 or 6 one (`movieclip-loader.as`).

### The global functions

`escape` writes each byte but a letter or digit as `%XX`, of a SWF 5's
string its bytes, of a later one's its UTF-8; `unescape` reads them back,
`+` a space, and a SWF 6's bytes as its strings' UTF-8 is read
(leniently: `%e9%C3%A9` is U+A0E9; Ruffle replaces what is not UTF-8). A
`%` takes the character after it, and the next one too if that is a hex
digit, and drops what it took where they are not two digits, another `%`
among them (`A%4%42` is `A42`). The text's last character goes too, as in
the corpus's `unescape`, where the projectors of Flash Player 11 and 32
and adl keep one that is no hex digit (`100%!` is `100!`). `%00` ends the
string up to SWF 8 and stays `%00` from SWF 9. Where they write nothing, both give a SWF 5
undefined. A form's variables (`LoadVars.decode`, `loadVariables`) are
read by the same rule before they are split, so a `%` cut short takes the
`=` or `&` after it: `a=%&b=1` is `a` alone, `b=1` (Flash Player 32).
`parseInt` is Ruffle's,
which adl agrees with, `parseFloat` the conversions' own; `isNaN` and
`isFinite` convert by version.

`ASnative(category, index)` gives a new function of Flash's table each
call: 4 ASSetNative and ASSetNativeAccessor, 100 escape, unescape,
parseInt, parseFloat and trace, 101 Object's methods, 103 Date's, 200
Math's, 250 the timers', 252 Array's. An index past a table's natives
gives a function of none, returning undefined (Math's NaN). Category 2's
tells the function that calls it whether `new` called that one, whatever
the index, and not for a `super()` (Flash Player 32). Any index of
Flash's other categories gives a function of none too (1, 3, 5, 9, 11 to
15, 102 to 107, 110 to 113, 251, 253, the display, text, sound and I/O
classes' up to 2401, as adl has them); any other category gives
undefined.
`ASSetNative` and `ASSetNativeAccessor` set methods and accessors from it
as Ruffle has them, a version before a name hiding it from earlier SWFs.

`_global.trace` and ASnative(100, 4) write to the log, as Flash's
authoring tool shows them in its Output panel, where the corpus's
`asnative` was recorded, though Flash Player's `flashlog.txt` and adl get
nothing from them: content that calls them means them to be seen.

## The player

### The player's parts

`Avm1` (`player/src/avm1/avm1.ts`) is an AVM1 movie as the rest of the
player, the hosts and the builtins see it. It makes the parts below and
keeps what they share: the main SWF and which SWF a clip is of (`swfOf`),
the sets of builtins, an activation of code, and the movie's start and
end. Each part has a file in `player/src/avm1/` and is the only one that
writes its state:

| What | File |
|---|---|
| The blocks of its SWFs, found, compiled and let go of | `code.ts` |
| What compiled code asks of the player, `fscommand` and `getURL` | `host.ts` |
| Imports: fetched, then given to the SWFs that ask | `imports.ts`, `import-links.ts` |
| A frame, the first one, and what comes between two | `frame.ts` |
| What a clip queues as it enters a frame or an event comes | `events.ts`, `handlers.ts` |
| The queue, and the callbacks that do not go through it | `queue.ts`, `callbacks.ts` |
| The clock and `setInterval`'s timers | `timers.ts` |
| The AVM1 object of a clip, a button or a field | `faces.ts`, `text-fields.ts`, `clip-native.ts` |
| The display properties, depths and paths | `display-properties.ts`, `depths.ts`, `paths.ts` |
| Levels, `_root` and `_target` | `levels.ts` |
| The clips that play, and those that leave | `playing-clips.ts`, `removals.ts` |
| What scripts make and remove | `clips.ts` |
| Loads, and what they show in a clip | `loads.ts`, `contents.ts` |
| The network, and policy files | `net.ts` |
| LocalConnection's messages | `local-messages.ts` |
| The stage's quality, a right click's menu | `quality.ts`, `menu.ts` |
| Keys and pointer, focus, sounds, the page | `input.ts`, `focus.ts`, `sound.ts`, `external.ts` |

### Hosting AVM1 objects

An AVM1 movie's display objects have, beside their AS3 face, an `avm1`
one, the AS2 object a script sees, made as the clip is placed: a
`MovieClip`, `Button` or `TextField` whose natives read and write the
display object as playerglobal's do. The display list, the timeline,
text layout and drawing are the same for both VMs. Its `display`, a
`DisplayNative` the player gives it, puts after the object's own
properties, and before its prototypes', `_root`, `_parent`, `_global`
and `_levelN`, its children by instance name, then the display
properties `_x` to `_ymouse` in any case, as Ruffle's `stage_object.rs`
orders them;
a set of a display property's name goes to the display object where the
object has no property of its own of the name; for..in lists its
children last, the highest depth first. `typeof` a clip is `movieclip`, a
button's or a text field's `object`; any of them converts to its path
from its level, `_level0.a.b`, and `_target` is its slash path, `/a/b`,
`_level1/a` below another level and `/` for any level itself. Under a
clip whose `_lockroot` is set `_target` is from that clip, itself `/`,
where it is of a SWF 8 or later or a SWF was loaded into it, else from
the level; `_droptarget` is from the level (Flash Player 32), in a movie
an AS3 Loader holds too, where Flash's goes through the Loader's own
parents and so finds nothing. A clip, a
button, a text field and a video get one as they are made; a shape, a
morph, a bitmap or static text has none, and its name finds its
parent's. A clip, a button or a text field without a name is named
`instance1`, `instance2`... as it is made (the corpus's
`default_names`), the root never.

AVM1 references to clips are by path in Flash: a variable holding a clip
finds the clip that has its path now, if the one it was taken from was
removed and another placed by the same name. That path is the one the clip
had as a script first got it as a value, or as its own code first ran, and
no later rename of the clip or of one around it changes it (Flash Player
32, SWF 6 and 8, the `avm1-saved-references-swf*` cases): a name in
`for..in`, a path given to `setProperty` or `tellTarget` and a
`duplicateMovieClip` action get no clip as a value, while a handler its
prototype has gets one as `this`, and a load into it, the focus's events
and `onMouseWheel` one as an argument, whether or not a script hears them. So a clip's AS2 object
is marked as it is given to a script (`DisplayNative.given`), a rename
writes down the paths of those given by then (`ClipNative.kept`), and a
removal those of the rest; an action taking the object of a removed clip
as a value reaches what is at that path now, or nothing, as Ruffle's
`MovieClipReference` does. Its `typeof` is of what it reaches, and
`movieclip` where that is nothing.

Where another object answers to the path of a clip still there, a sibling
of the same name below it, or one below a clip around it, the natives that
take a clip by its path act on that other, a button or a text field too,
found again at each call, and the rest on the clip itself (Flash Player
32, SWF 6 to 8; `DisplayNative.found` against `live`):

- By the path: `localToGlobal`, `globalToLocal`, `getBounds`, `getRect`,
  `hitTest` and `swapDepths`, of the clip they are called on and of one
  given them, though a path given `hitTest`, `getBounds` or `getRect` as
  text is read from the clip itself; the mask given to `setMask`; `Color`, at each use;
  `Selection.setFocus`; GetProperty, SetProperty, CloneSprite,
  RemoveSprite and StartDrag; and what takes a string anyway, `tellTarget`,
  `loadMovie`, `unloadMovie`, `loadVariables` and `Sound`.
- The clip itself: its members and display properties, its other methods
  (`gotoAndStop`, `attachMovie`, `getDepth`, the drawing API,
  `duplicateMovieClip`, `removeMovieClip`, `setMask`'s own clip), `with`,
  its `transform` and a `Transform` of it, `BitmapData.draw` and
  `MovieClipLoader.getProgress`. `startDrag` as a method is taken for one
  of these, not measured.

A field so copied by CloneSprite is as its tag has it, and a script's an
empty input field of no size, each with the matrix and colour of the one
copied (Flash Player 32).

A path that finds nothing, a clip's inside a hidden one whose namesake
has none of its name, makes the first do nothing: undefined, false from
`hitTest`, `setMask` and `setFocus`, the point as it was. The path is
read again as text: a `.` in a name parts it, so that "a.b" finds the
`b` in `a`, but two or more after a name are part of it, with all that
follows them, and a clip named "" stands for the one that holds it. A
`/` or `:` parts a name in Flash too, where here nothing is found. A
clip kept for its `onUnload` goes below depth -32768 and is the first of
its name till it goes, by its path and by its name. One removed is at
the path it had for them all, a `Transform` made before included, whose
properties are undefined while nothing is there, as `BitmapData.draw` of
it gives -2; for GetProperty and the actions beside it, and those of
`loadMovie`, `unloadMovie` and `loadVariables`, its path is then the
empty one, the target's: a `loadMovie` of a reference to nothing
replaces the movie its code is on. Where the target is gone too, or
`tellTarget` found none, the empty path is nothing's: a clip's handler
that removes the clip and then calls `unloadMovie(this)` leaves the
movie as it is. `loadClip` and `unloadClip` of one
that is gone give true and do nothing.

A container whose clips are so asked for keeps how many of its children
have each name, and which is the first (`ChildNames`), told of each child
that comes, goes, moves or is renamed: mostly every clip has a name of its
own, and is then the first of it without a search, however a game sorts
them by depth. One found since the display list last changed is not looked
for at all.

A text field with a variable name (DefineEditText's `VariableName`, or
`variable` set) shows a variable on the clip its path names, resolved
from the field's parent past any button, and a change to either updates
the other (after Ruffle's `try_bind_text_field_variable`): the runtime
tells a clip's `DisplayNative.changed` before it stores any property, and
the field shows the value as HTML. As a field is made it takes the
variable's value, or gives it its text where the variable has none; one
whose path names no object yet waits, tried again as each display object
is made, and the fields bound to a clip that is unloaded wait again.

As in Flash 4, where fields were no objects, the variable's own value has
the field's `scroll`, to read and set, and `maxscroll`: `msg.scroll`,
`clip.msg.maxscroll`, `eval("/clip:msg").scroll += 1` (Flash Player 32,
in SWFs of every version that has members). A string, a number or a
boolean has them, before anything of its prototype's, and only right as it
is read of the variable: kept in another variable or an array it is a
value like any. With several fields on the variable, the last bound
counts. So the compiler writes the read before a push of either name as
`V.getTextVariable` or `V.getTextMember`, which note the field by the
value's place on the stack (`Activation.texts`), and GetMember and
SetMember of a primitive look there; no other read costs more. In a
function, whose constant pool is the activation's, it takes the name to be
in the pool of the code that defined it. Flash also knows such a value as
a function's argument that is in a register, past a `? :`, or asked by a
name put together, which this does not see.

### The prototypes native classes fill

`TextField`, `TextFormat`, `Button` (`tabIndex` alone), `XML`,
`NetStream`, `PrintJob` and `Video` start without their properties.
Flash gives them to the prototype an object gets as the object is made,
by `new`, by `super()` in a subclass or by a timeline or a script placing
it: over what is there, and once to each prototype object, whichever of
the classes comes first and whatever a script deletes since. A primitive
in the prototype's place gets none (`avm1/prototypes.ts`; the corpus's
`*_prototype_lazy`, Flash Player 32). An XML takes `ignoreWhite` and
`contentType` as scripts stored them on its own prototype, so that
`XML.prototype.ignoreWhite = true` holds for every XML and for none of a
subclass; from then on they are its own, as `loaded`, `status` and
the declarations are, each kept as the type it has and left by undefined.
`idMap` is its own from SWF 8, once it has read an `id`.

A new clip, button or field gets `_global.MovieClip.prototype`,
`Button`'s or `TextField`'s as it is then in its set ("Two sets of
builtins"). `getTextExtent` is each
TextFormat's own.

### Text fields

`TextField.prototype` (after Ruffle's `text_field.rs`) has accessors that
read and write the same text, formats and layout AS3's `TextField` has,
finding the field each time, so another object given them reads
undefined. Each field is a broadcaster that hears itself first.
`TextFormat`'s numbers are ints from SWF 8, rounded half to even and out
of range -2^31, before it wrapped. `createTextField` makes a field in
whole pixels, which only a clip of a SWF 8 gives back; `_width` and `_height` set a
field's own size in whole twips, whatever its scale. Setting the text or
HTML a field already has changes nothing, its formats included, unless
`setNewTextFormat` came between. The default format after `replaceText`,
`replaceSel` and a selection is in
[text.md](architecture/text.md).
`TextField.StyleSheet` keeps each style copied in `_css` and its
TextFormat in `_styles`; a field with a sheet reads its text as HTML
styled by it and gives back the HTML as set, and a new sheet styles that
HTML again, or what the first one found in the field, though the field
has been without a sheet and given other text since (Flash Player 32).
`StyleSheet.load` loads as `LoadVars.load` does, but with no
`onHTTPStatus` (adl), its default `onData` calling the overridable
`parse`, false for a missing or empty response or invalid CSS.

Input fields use AS3's editor: keys edit the focused field, with
`restrict`, `maxChars` and the clipboard, unless a button or clip took
the character's keyPress. An edit by the user sets the bound variable,
then broadcasts `onChanged(field)`; a script's does not broadcast it.

A click on a field's link, or its menu's Open, calls the function of an
`asfunction:` address, in any case, with what follows the first comma as
its one argument, or none without a comma; the function's path is found
from the clip the field is in, for a button's text the clip that holds
the button. Any other address is `getURL`'s, an `FSCommand:` one with the
link's target as its arguments. What a click is, and which window a page
opens in, is in [input.md](architecture/input.md). A clip in button mode takes the press
from its fields' links.

`MovieClip.setMask`, from SWF 6, takes an object or a path, null or
undefined clearing the mask, and a path that finds nothing giving false,
the mask left as it was. The drawing API, from SWF 6, draws into the
same `Drawing` as AS3's: coordinates cut to twips, line widths to whole
pixels, alpha a percentage, before SWF 8 a whole one, as an int
(`avm1-alphas`). Bounds take in paths without a style; before
SWF 8 they are the control points padded by the whole line width, from
SWF 8 the curves' extremes padded by half of it, grown with each segment.

`beginGradientFill`, from SWF 6, and `beginBitmapFill` and
`lineGradientStyle`, from SWF 8, give it the paints of AS3's
(`avm1/globals/fills.ts`; `avm1-gradients`, `avm1-fills` and
`avm1-fill-reads`); there is no `lineBitmapStyle`. They read an object's
own members alone, a getter's as undefined. A call Flash refuses leaves
the fill or line before it: a type but `linear` and `radial` (none at all
ends the fill), lists of different lengths, a ratio out of a byte,
another count of arguments than 5 (to 8 from SWF 8), or a matrix that is
no box, `flash.geom.Matrix` or, without a `matrixType`, 3 by 3 one with
all of its members. Before SWF 8 a gradient takes 8 stops, not 16, only
numbers in its lists, and whole percentages of alpha. A bitmap fill
refuses only what is no `BitmapData`: a matrix short of a member is the
identity, and a disposed bitmap draws nothing.

`TextSnapshot` (as Ruffle's) is a clip's static texts' text, its own
children's in the order they are drawn, as it was when made: `new
TextSnapshot(clip)`, or `clip.getTextSnapshot()`, which makes one by
whatever `_global.TextSnapshot` is then. `getCount`, `getText(from, to,
newlines)` (at least one character, the indices clamped, a "\n" between
texts with newlines) and `findText(from, text, caseSensitive)` (using Flash's
Unicode case mapping for case-insensitive searches) answer undefined for other argument counts, as Flash's do.
`setSelected` and `getSelected` address authored glyphs by index.
`getSelectedText(true)` includes line endings; `setSelectColor(rgb)` changes
the highlight. Taking another snapshot clears the selection and restores
yellow. Snapshots share the current selection on the texts at the captured depths.
`getTextRunInfo(from, to)` includes both ends. Each glyph record holds its
font, colour, selection, index within the text record, height, matrix and
four corners. `hitTestTextNearPos(x, y[, distance])` takes coordinates in
the snapshot clip. It returns the index of the glyph under the point, or
of the nearest glyph whose centre falls within the search radius. A miss
returns -1.
Its methods are enumerable, from SWF 6, and `_global` defines it last,
so it is the first name enumerated, as in Flash.

### The frame

A movie's `Frames` (`player/src/avm1/frame.ts`) plays each frame. An AVM1
main SWF needs no AS3 runtime and no playerglobal, as AVM1 has a pointer
and a keyboard of its own. The order of a frame is Flash's, as Ruffle has
it (`Avm1::run_frame`, `MovieClip::run_frame_avm1`, `ActionQueue`) and
the corpus checks it, which is not AS3's: AVM1 clips run in the reverse
of the order they were made, the newest first, each dispatching `load` on
its first frame and `enterFrame` after, then running its timeline's tags,
which queue its DoAction blocks. Then the queue runs, by priority, each
time the most urgent first: initialization (`onClipEvent(initialize)`),
the root's DoInitAction blocks, construction (a registered class's
prototype, `construct`, then the class's constructor), then the rest,
frame actions, events and the AS2 methods in the order queued, skipping
what belongs to a clip removed meanwhile but its `unload`. The player
keeps AVM1's execution list as clips are made and removed, not by walking
the tree each frame.

The timeline tells AVM1 of each DoAction tag it reaches in tag order
(`TimelineActions` in `display/timeline.ts`), so a child placed before a
frame's actions runs its first frame first. A goto queues the frame it
lands on (none past the last frame, nor one to the frame it is on), the
children it makes on frames before it running their first frames first,
then the frame's places and actions in tag order, as adl orders them
(Ruffle runs the target frame's actions before every child the frame
places); a goto from the queue queues the frames it enters. A rewind
keeps what is at a script's depths, a timeline's clip swapped there too,
and removes a script's clip at the timeline's depths (Ruffle's
`survives_rewind`).

A root frame runs its DoInitAction blocks first, each sprite's once,
then its DoAction blocks, in tag order, sharing the operand stack and
the constant pool as "The dispatcher" and "The constant pool" say (the
`avm1-hello` case: an init whose tag comes after the frame's DoActions
runs first, and the next frame's `trace` of the empty stack writes
`undefined`). A tag in `corrupt` stops the SWF where its first event
comes, and a stopped SWF, there or by `V.halt`, advances no timeline and
runs no action again.

An AVM1 timeline has as many frames as its ShowFrame tags end, whatever
its header says, and Flash plays and loops it so (the corpus's
`looping_real_*`), where an AS3 timeline has its header's count. What
follows the last ShowFrame is no frame of its own: its places place
nothing, and its DoActions run with the last frame where the timeline
loops, one of two frames or more ending in an End tag; a timeline of one
frame, or without an End tag, stops on its last frame and runs them
once, as the next frame comes (the corpus's `looping_child_*`). A place
at a depth already taken writes `Warning: Failed to place object at depth
N.` to the log, as Flash's does.

### Clips and paths

The main timeline starts with an ordinary, enumerable `$version`
property, writable and deletable, using the same platform and player
version as AS3's `Capabilities.version`. `getVersion()` compiles to
GetVariable of `/:$version`, so it reads that property even when a local
variable shadows it; there is no global function named `getVersion`.
Each SWF a load puts in a level has its own afresh, level 0's
replacement too, whatever the old one's was, so `getVersion()` in a
level reads its own level's; child clips, SWFs loaded into them and
AVM1 movies loaded by AS3 have no initial `$version`, and a SWF loaded
into a clip with `_lockroot` reads none through `getVersion()`.
These behaviours were checked in adl both with a SWF as the application's
main content and through the usual AS3 Loader harness, and the levels'
in Flash's plug-in (PepperFlash 32); the main-content traces are asserted
in `tests/unit/player/avm1/avm1.test.ts`, the levels' in `loads.test.ts`.

`System` has `capabilities`, the values AS3's `Capabilities` reports, as
plain, enumerable, writable values; `security`, whose `allowDomain`
and, from SWF 7, `allowInsecureDomain` return true and grant nothing
more, `loadPolicyFile`, which gives the host the file as AS3's does
(`Avm1`'s `loadPolicyFile` option) and returns false for no URL alone, and
`sandboxType` the host's
(`Avm1`'s `sandboxType` option, "remote" by default; "remote" for an
AVM1 SWF an AS3 one loaded from the network), which reports and gates
nothing;
`useCodepage` false; and from SWF 6 `exactSettings`, true from SWF 7.
`setClipboard` puts its argument, as a string, on the system's clipboard
by the host AS3's goes through (architecture/input.md), but only while a
mouse button, key or menu selection is handled: a page's plug-in needed
that from Flash Player 10, though the projector writes at any time. It
returns undefined and tells no refusal, and an empty string or no
argument leaves the clipboard as it was (Flash Player 32).

What adl traces of clips at SWF 4 to 8 (the `avm1-clips-swf*`,
`avm1-gotos-swf*`, `avm1-paths-swf*` and `avm1-scopes-swf*` cases), and
the corpus, where it is not what Ruffle does:

- `_x` and `_y` are whole twips, cut toward zero (`1.234` is `1.2`), and
  what does not fit an int -2^31 twips; `_alpha` is an 8.8 multiplier,
  the percentage's 256ths cut toward zero (`33` is `32.8125`); `_xscale`
  and `_yscale` give back the percentage set, so integer steps reach
  exact ends (`avm1-scale-ramp`), and one of 32768 times or more, either
  way, draws at -32768;
  `_rotation` is set modulo 360 into -180 to 180; a clip that got its
  matrix whole, from a place or as a `duplicateMovieClip`'s copy, reads
  the lengths of its columns and the first one's angle, so the copy of a
  clip set to 150, 75 and 45 degrees reads 150.00124076489,
  75.0006203824452 and 45, and of one set to -100, 100 and 180 degrees
  (`avm1-duplicate-transform-swf*`); `_width` and `_height`
  are the box around the corners of each drawing in the clip, taken through
  its whole matrix and the clip's, and `getBounds` in another clip's space
  the box of the clip's own box, as AS3's
  ([rendering](architecture/rendering.md#bounds-and-hit-tests)); set, they
  go over a base, that box by the clip's rotation with its matrix's sines,
  unscaled, in whole twips: the
  side set scales to the value over its base, the other to its size now
  over its base, both positive (not Ruffle's `set_width`), a negative one
  ignored;
  undefined, null and NaN leave any of them be. `_visible` takes a
  number. `_droptarget` is `""` in every version (Ruffle: undefined up to
  SWF 5). `_quality` is `HIGH`, which ToggleQuality toggles, drawn by
  from the next frame; `_soundbuftime` is 5 and `_focusrect` a SWF 5's
  1, a later one's null on a clip.
- SetTarget and SetTarget2 resolve their path from the code's own clip,
  not from the target, so a tellTarget inside another names from there;
  the target set, in a With's body or as the first action past one, stays
  as the With's object comes off;
  one that finds nothing leaves no target. Names, `_root` among them, then
  resolve on level 0's clip, whatever level or `_lockroot` clip the code
  is loaded into, and so do the paths of GetProperty, SetProperty,
  CloneSprite and the like, while GotoFrame2 and CallFrame move or run it;
  the other timeline actions do nothing (Flash Player 32, SWF 5 to 9). In
  a movie an AS3 Loader holds that clip is the movie's root. SetTarget2 of
  undefined is the code's own clip up to SWF 6 and no target from 7.
  GetProperty and SetProperty truncate their index.
- A path's empty step names nothing first or after a slash (`//a`, `.a`)
  or at the end after a colon (`a::`), and is no step at all after a dot
  or a colon (`a..`, `a:/`); `..` of a level is the level, but where a
  slash follows; `_levelN` is any name starting so, its N the digits that
  follow, none 0 (`_level0..:_flash0` is the root). Ruffle fails these.
  A step at a primitive, where a clip's path is taken as an object
  (GetProperty, SetProperty, tellTarget, Delete2) writes `Parameters of
  primitive types are no longer coerced into the required type -
  Object.` to the log from SWF 5.
- A SWF 4's variables are apart from what a clip is: `_x`, `_quality` or a
  child's name as a variable is undefined until it is set, and then what it
  was set to, where GetProperty and SetProperty take the property. A
  string SetProperty is given is a number as SWF 5 reads one, and changes
  nothing where it is none. A SWF 4's functions run as a SWF 5's (`V5`).
- Up to SWF 5 a button or a text field, by its name, a path or a clip's
  `_parent`, is the clip it is in, whose properties are then read and set
  (both Flash Player 32).
- A clip compares as NaN with anything, Less2 and Greater giving
  undefined, and a clip as `__resolve` is skipped as a primitive is.
  Equals2 and StrictEquals compare two references to clips, buttons or
  fields by the paths of what they reach now, in the case they are
  written: two of one name under one parent are equal, whatever their
  depths, and so are any two that reach nothing, though not to undefined
  (Flash 32).
- `gotoAndStop` takes a whole number as a frame, anything else as a
  frame's number or label, after a path's last `:` or `.` (`b:start`),
  labels in any ASCII case; a frame past the last goes there, its
  actions not run, 0 and below nothing.
- Code whose clip a call, a `new` or a CallFrame takes off the display
  list returns right after it, as Ruffle's
  `continue_if_base_clip_exists` has it: a block ends, a function
  returns undefined, and its caller goes on unless its own clip went
  too. A function's clip is the one it was defined in, from SWF 6, and
  in a SWF 5 the clip of its `this` or of the caller's target. A goto,
  in a tellTarget too, is no such call, nor a method of undefined or
  null: the code after them runs (the corpus's
  `removed_clip_halts_script`).
- Once its own clip is gone, a function from SWF 6 finds its variables,
  `_parent` and `_name` on another (Flash Player 32, the
  `avm1-saved-functions-swf*` cases). That is the clip now at the path a
  reference to its own would find. Where none is there, it is the clip
  or text field code calls or `new`s it as a method of, and the clip
  whose event it handles; for any other call code makes, the caller's
  target, whatever `this` is: by its name, by a path
  (`_root.clip.f` as CallFunction's name), as a member a `with` finds,
  by `super`, as a method of any other object. And it is level 0 where
  a native calls it (`Function.call`, a getter's read, `sort`, a
  broadcast, a timer) or the focus's `onSetFocus` and `onKillFocus`. The
  locals and `with` objects it closes over stay, and a function it
  defines is of the clip that is gone too. In a movie an AS3 Loader
  holds, whose level 0 is the AS3 movie's, the AVM1 root is taken for
  it.
- `hitTest(x, y)` is in the root's space against the box on the stage
  around all the clip holds, each thing's corners through its whole
  matrix, and `hitTest(clip)` against the other's, to the twip up to SWF
  10 and in whole pixels for a clip of a SWF from 11 on
  ([rendering](architecture/rendering.md#bounds-and-hit-tests)),
  `hitTest(x, y, true)` against a sample of what it draws, as AS3's
  `hitTestPoint`, by the picture last drawn
  ([rendering](architecture/rendering.md#the-picture-a-script-tests)),
  `localToGlobal` and `globalToLocal` work in twips, rounding as
  Flash's matrices do; `getBounds` of nothing is 6710886.35 each way, and
  in another clip's space 6710886.4 for good once code of SWF 8, or any
  code under a root of SWF 8, has called `getBounds` or `getRect`. What
  either gives has no prototype, so no `valueOf`, and is `==` to null.
  In a movie an AS3 Loader holds, `hitTest`'s points are in the space of
  the AS3 main root, `localToGlobal`'s and `globalToLocal`'s on the
  stage, and off the stage no shape is hit (`hit-hosted`).
- Not reproduced: `_width` of a turned clip scaled past 32768 times is
  off by a few twips, and so are the bounds of a clip turned by a script
  of a SWF 6 or 7, whose matrices are 16.16 fixed point in Flash: by a
  twip in one of some 20 of a random tree's.

adl's harness loads a SWF as an `AVM1Movie`, whose root traces as
`_root`, with a name and a parent of the harness's, where a main
movie's root is `_level0`, as the corpus shows; so the player cases
trace no root's path or name.

### Clip events and buttons

A place's clip actions are registered on its clip by event: `load`,
`enterFrame`, `unload`, `mouseMove`, `mouseDown`, `mouseUp`, `keyDown`,
`keyUp`, `keyPress` with its key, `data`, `initialize`, `construct`, and
the button-like `press`, `release`, `releaseOutside`, `rollOver`,
`rollOut`, `dragOver`, `dragOut`. From SWF 5 each runs its block with the
clip as target and `this`, and from SWF 6 the methods of the same names
(`onLoad`, `onPress`...), without `__resolve`, run after it; `initialize`
and `keyPress` have none, `construct` has `onConstruct`, and `onData`
follows the variables a clip loads. A clip with clip actions gets
its `load` as it enters its first frame, before its tags run, and every
clip its `enterFrame` each frame after, before it
plays, whether it plays or not, and while it is empty of frames too,
unloaded or its load failed (the `avm1-emptied-frames-swf*` cases). In a
SWF of version 10 or later, what the first frame of a clip attached or
duplicated by a script places, and what is placed in that, sits out the
frame after: no `enterFrame`, and its timeline stays where it is. The clip
itself plays on, and so does what a later frame or a goto places in it,
even a goto right after the attach (Flash Player 32,
`PlayingClips.wait`).

A method is called only where its clip has one as the event comes, by
what it is remembered to have (below); the function is looked up as the
queue reaches it. One that a timer, a script or an earlier clip gives the
clip meanwhile first runs at the next event; one put in another's place
runs at once, and so does a prototype's where the clip's own is deleted. The `onLoad` of the root, of a loaded movie and of a clip
with clip actions is only looked up as it runs, up to SWF 6 in any case.

#### Remembered handlers

Flash Player remembers which event methods each clip and button has, and
looks again only once a handler may have been given to one: a finding of
Randomno's (ruffle-rs/ruffle#25815), who has it from Flash Player 8 on.
What follows was measured in Flash Player 32's debug projector with SWFs
of version 6, 7, 8 and 10 (some of it at 6 and 8 alone, the names and what
counts as giving one at 9 and 15 too), all alike but where it says; the
`avm1-handlers-swf*` cases trace most of it in adl.

- The names are `onPress`, `onRelease`, `onReleaseOutside`,
  `onRollOver`, `onRollOut`, `onDragOver`, `onDragOut`, `onLoad`,
  `onUnload`, `onEnterFrame`, `onMouseMove`, `onMouseDown`, `onMouseUp`,
  `onKeyDown`, `onKeyUp`, `onData`, `onConstruct` and `onInitialize`:
  the first two letters small, the rest in any case, in every version. So
  from SWF 7 a clip with an `onpress` is a button nothing is called on,
  and up to SWF 6 one with an `OnPress` is none, though `onPress` finds
  it. The other `on` names, those of listeners and loads, are not among
  them, and nor is `__resolve` asked or a child so named.
- An object has the handlers it was given, by the names they were set
  as and whatever their value, until a `delete` by such a name removes a
  property of its own. A clip has its own and its prototypes', as far as
  the first prototype that is a clip, a button or a text field.
- Any set of one of the names, on any object, is news to every clip: in a
  literal, by `addProperty` or an inherited getter, through a path, by a
  native (`LoadVars.decode`), by a SWF 5. So is a prototype that has one, as
  `__proto__` is set to it, or `new`, `extends` or a clip made of its
  class links to it. A read, a delete, `ASSetPropFlags`, `watch`, a
  set of a read-only property and `F.prototype =` are not.
- As a frame begins with news, before its timers and what the network
  answered, every clip and button is looked at, and remembers the
  handlers it has now besides those it did. Until the next frame begins
  with news a clip has those alone; between a handler given and the
  look, those it has as it is asked too.
- A clip forgets a handler as its own is deleted, and all of them as a
  load or an unload empties it. So once a clip of a registered class has
  had its own `onEnterFrame` deleted, the class's does not come back until
  a handler is given to anything; while one deleted from the class's
  prototype still counts for the clips that remember it, which stay
  buttons that take the pointer, and call nothing.

What a clip has so decides whether its methods are called, whether it is a
button to the pointer, the hand cursor and the focus, and whether its
removal waits for its `onUnload`. `onSetFocus`, `onKillFocus` and what
`Mouse`, `Key` and `Stage` send their listeners are looked up each time.

`Avm1Object.handlers` has an object's own as bits
(`packages/runtime/src/avm1/handlers.ts`), `ClipNative.remembered` a
clip's, and the player's `ClipHandlers` (`avm1/handlers.ts`) looks at them
as a frame begins, so that a frame passes by a clip with no `onEnterFrame`
and no clip actions with a test of a bit. What a page listens for is
asked only of the clips it listens to. Differences:

- Flash Player is said to walk a cycle of prototypes for good as it
  looks for handlers; here that walk ends after 256.
- A press whose `onMouseDown` makes a clip a button above the one under
  the pointer still presses that one in Flash; here it presses neither.

What adl traces of them at SWF 5 to 8 (the `avm1-events-swf*`,
`avm1-construct-swf*`, `avm1-depths-swf*` and `avm1-initclip` cases), and
the corpus, where it is not what Ruffle does:

- A clip the timeline places has its `initialize` events queued as it is
  made, before its children's, and its construction after: the class
  `Object.registerClass` binds to its symbol's export name as the queue
  reaches it, which its prototype becomes, then its `construct` events and
  its `onConstruct`, then the class's constructor on it, with `__constructor__` (and
  `constructor` up to SWF 6) as `new` gives them. Its `initialize` events
  see MovieClip's prototype, not the class's (Ruffle gives the class's as
  the clip is made). Only a sprite's clip takes a class: a button of a
  registered symbol stays a Button.
- The root's DoInitAction blocks run as the root enters their frame, in
  tag order, a sprite's once, after the `initialize` events of what the
  frame places and before its constructions (Ruffle runs them all as the
  SWF loads), so a class an `#initclip` registers after its frame's
  places is theirs. An attachMovie of a sprite whose `#initclip` has not
  run attaches it all the same. An ExportAssets name is found as the root
  reaches its frame. A goto registers the exports and queues the
  initializations of the frames it skips, even one beyond the last
  frame, but runs none of their DoAction blocks. A rewind replays exports
  from frame 1; a sprite's initialization still runs only once.
- A clip a script makes, by `attachMovie`, `duplicateMovieClip` (with the
  source's matrix, colour and clip actions) or `createEmptyMovieClip`, is
  placed, its first frame entered and its first frame's actions queued,
  after its `load` where it has one; then it is constructed at once: its
  class's prototype, its `construct` events, its `onConstruct`, which
  nothing it throws leaves, the init object's properties, set in the
  reverse of for..in's order, and its class's constructor. Up to SWF 6
  the init object's come before the `construct` events, so that an
  `onConstruct` sees them only there. Its `initialize` events wait in the
  queue. Ruffle runs neither event for such a clip, and `onConstruct`
  only for `createEmptyMovieClip`'s. Until its constructor has returned
  nothing a script does takes it, or a clip it is in, off the display
  list: `this.removeMovieClip()` in an `onConstruct` does nothing, nor
  does an `attachMovie`, a `duplicateMovieClip` or the like onto its
  depth, which gives undefined (Flash Player 32 at SWF 6 to 10; a
  timeline's clip goes as at any other time). `attachMovie`, like
  `duplicateMovieClip`, gives a SWF 5 nothing back. Of a shape, a bitmap
  or a static text, which have no object, it gives the clip it is called
  on, as `getInstanceAtDepth` does; of a font, a sound or data too, which
  take the depth and show nothing (Flash Player 32).
- A duplicate is of the character, not of what scripts made of it: it has
  what a script drew in the clip, lines and an open fill going on in each,
  but no clip or field a script made there, nor a variable, `_visible`,
  `enabled`, `blendMode`, `filters` or `scrollRect` it set. A text field
  duplicated, alone or in its clip, is as its tag has it, whatever text,
  format or colours it was given, but for the matrix and the colour
  transform of the one duplicated itself (Flash Player 32).
- `onConstruct` runs for the timeline's clips too, one MovieClip's
  prototype has also for those of no class and no clip actions, but not
  for a level's root; a SWF 5's clips have none, and take no class,
  whichever SWF registered it.
- A clip with clip actions, of whatever events, gets its `load` as it
  enters its first frame: queued before the frame's actions, its `load`
  clip events and then `onLoad`, looked up as it runs, whoever assigned it
  by then. So does a clip a load has filled. Any other clip gets none
  there: a clip without a class never has its `onLoad` called, be it its
  own, its init object's or MovieClip's prototype's, and one with a class
  has it queued as its constructor returns, where its object has an
  `onLoad` by then, its class's, its constructor's or its init object's.
  That is after its first frame's actions and its children's, and for a
  timeline's clip after its parent's frame's. An `onLoad` assigned once
  `attachMovie` returned is therefore not called, but one that replaces
  the class's is, as the method is looked up when it runs (the
  `avm1-onload-swf*` cases; Flash Player 32 and adl agree at SWF 5 to 10
  and 15).
- Where a function of the SWF's, called by CallFunction, CallMethod or
  `new`, returns to code the queue runs, the initializations and
  constructions queued by then run, before the code goes on (Ruffle runs
  them only in the queue's order). They do not as it returns to a function,
  which may so set up what it attached before the constructors of the clips
  in that run: they wait for the outermost one, and for the next one where
  a native called it, as `Function.call` does (Flash Player 32).
- `removeMovieClip` and RemoveSprite remove only what is at a script's
  depths from 0 (a timeline's clip swapped there too) to 1048575 in code
  up to SWF 8, whatever the main SWF's version, and to 2130690031 from 9
  (Ruffle has the latter for all); `attachMovie`, `duplicateMovieClip` and
  CloneSprite place at timeline depths up to 2130706428, a script's
  2130690044, and `createEmptyMovieClip` anywhere, its depth wrapped as
  an int, which `getDepth` reads back whole. `swapDepths` moves no clip to
  or from a depth outside -16384 to 2130690044, and `getInstanceAtDepth`
  and `getNextHighestDepth` pass by what is above it, though not what
  wrapped (Flash 32). CloneSprite takes its depth as it is,
  which Flash's compiler biases.
- A clip removed with an `unload` handler, a clip event's or, from SWF 6,
  an `onUnload` it is remembered to have, or with such a clip in it, gets
  its `unload` now, the children's first, and stays, found by its name, at a
  depth below the timeline's until the frame's actions have run: it is gone
  for the picture of the frame and for the timers after it (Flash Player
  32, adl; the `avm1-timer-queue-swf*` cases), where Ruffle keeps it to the
  next frame. What it queued before runs where it has no clip actions of
  its own, and does not where it has (Ruffle runs none of it); a clip
  removed without such a handler runs none of it. One that an input's
  handler removes stays for the press that follows its `mouseDown`, and
  is gone for what comes after. A clip that code outside the queue removes
  has no `unload` ("Time and the script timeout").
- The main movie's root gets its `load` once its first frame's actions
  have run, so an `onLoad` they set is called (the corpus's
  `root_onload`, a known failure of Ruffle's); adl's harness, whose root
  is a loaded movie's, calls none.
- `super(...)` by name, CallFunction of `super`, runs the class above's
  constructor, as CallMethod of it does.
- Flash Player's debug projector writes `Warning: Uncaught exception, ...`
  to its log for a value thrown that nothing catches, where adl and the
  release player write nothing; the player follows them unless asked for
  the debug projector's warnings (Avm1Options' `warnings`, which the
  corpus's page asks for, and a page or a node test by `avm1Warnings`). The text is the value's string at the SWF's
  version (`undefined`, or nothing up to SWF 6); one whose `toString`
  throws is written as `trace` writes it, `[type Object]` or `[type
  Function]`, and what it threw is warned of next. A getter the player
  calls for itself, as a `hitArea`'s, warns of nothing (the corpus's
  `hitarea_sweep`).

The pointer (`avm1/pointer.ts`) follows AVM1's rules in Ruffle's order
(`update_mouse_state`, `mouse_pick_avm1`, `event_dispatch`). Each input
first goes to every clip, the newest first, as `mouseMove`, `mouseDown`
or `mouseUp` (the left button's alone), and what they queue runs; then
the object under the pointer is picked again and gets its button
events (a `press` only if it was under the pointer before those clip
events too, Flash's rule in docs/architecture/input.md), all queued
before the queue runs once: as the hover moves with
the button up, `rollOut` of what it was over and `rollOver` of what it
is over; with it down, `dragOut` and `dragOver`, any button's as a
menu's items have them, none while a script drags a clip; then `press`,
or a `release` where the pointer is over what it pressed (or what a goto
made again in its place, at its depth, of its character), else
`releaseOutside` of that and a `rollOver` of what it is over.

Only a button, or a clip in button mode, takes the pointer: one whose
clip actions have a button event, or, below the root and from SWF 6,
whose object has or inherits one of the seven button methods (`onPress`,
`onRelease`, `onReleaseOutside`, `onRollOver`, `onRollOut`, `onDragOver`,
`onDragOut`), as it is remembered to ("Remembered handlers"). Levels are
searched from the top: in a button, what its state shows, then its hit
test state; a clip in button mode takes the pointer itself, its buttons
and text fields with it, where its `hitArea` or it is drawn, what is
hidden in the clip left out and in the area not (Flash Player 32); an area
removed since counts for nothing, but where another stands at its path.
Other clips' children are searched topmost first.
What a mask leaves out takes no pointer, a mask given by `setMask` or a
timeline's mask layer, over the button, clip or field or over what holds
it, wherever its `hitArea` is; of what is over the `hitArea` alone, its own
mask counts, but not one of what holds it, nor a layer, and a script's
`hitTest` minds no layer (Flash Player 32).
A text field in the clip, in its `hitArea` or in a button's hit test
state counts by its whole box, with text there or not (Flash Player 32's
mouse), so a list's rows may be buttons of a field alone; in the state a
button shows, a selectable one takes the press from the button. A hidden button that
is up gets no button event, one not up all of them, and a hidden clip
only those of the pointer leaving it, `rollOut`, `dragOut` and
`releaseOutside`, as Flash Player 32 sent them to clips hidden from
under a still pointer by a frame, an interval, their own `onRollOver` or
`onPress`, or a press's `onMouseDown` (Ruffle's `filter_clip_event`
lets the last alone through); one whose `enabled` is false gets none, and with
the first it misses, whichever it is, the pointer lets go of it, so that
enabled again it begins with a `rollOver`, and a button goes up, where a
clip stays on the frame it showed (Flash Player 32). After each frame
the pointer is picked again where nothing was under it or what was is
hidden or gone, so a button that comes under an idle pointer gets its
`rollOver`. The hand shows over a button, or a clip whose nearest
ancestor in button mode has it, whose `useHandCursor` and `enabled` are
true; these and `hitArea` are read as code reads them, a getter
`addProperty` gave included.

`startDrag` drags one clip at a time, its centre on the pointer where it
locks it, within its bounds in the parent's space, at whole twips. The
bounds are cut to whole pixels and taken either way round, and one the
method is not given, or that is no number, is 0: `startDrag(true, 20)`
keeps the clip from 0 to 20 across and at 0 down. Only an undefined left
leaves it unbounded, where the action's counts as 0 too (Flash Player 32).
`_xmouse` and `_ymouse` (Ruffle's `local_mouse_position`) go through the
matrix from the clip's twips to the screen's pixels (`Avm1.pixelRatio` a
stage pixel), whose translation a matrix keeps in whole screen pixels,
and back to whole twips, each rounded half to even; where that matrix
cannot be inverted, as for a clip scaled to nothing, the screen pixels
are taken as its twips (the corpus's `mouse_pos*`). After a move's
handlers and after each frame's scripts, not as `startDrag` or `stopDrag`
is called, a dragged clip's `_droptarget` becomes the slash path of what
is under the pointer, the clip left out (`""` for nothing), picked as the pointer
picks but where a clip's own drawing and any text field count too, the
topmost deciding, and in a clip in button mode what is in it, not the
clip nor its `hitArea` (the corpus's `drag_drop`; Flash Player 32 names
`/button/inner` and `/button/field`). A button there names the clip it is
in, and what a level shows itself, a button too, gives `""` (Flash
Player 32).

A button's condition blocks run on the transition their flags name,
with the button's parent as target: `rollOver` idle to over up,
`rollOut` over up to idle, `press` over up to over down, `release` over
down to over up, `releaseOutside` out down to idle, `dragOut` over down
to out down, `dragOver` out down to over down; idle to over down and
over down to idle come of none. The button's blocks are queued, it plays
the transition's sound, the drags' none, goes to the state, over for
`dragOut`, and from SWF 6 its AS2 method is queued. A clip in button
mode goes to the event's frame label and stops, where it has one (`_up`
for `rollOut` and `releaseOutside`, `_over` for `rollOver`, `release`
and `dragOut`, `_down` for `press` and `dragOver`), then queues its clip
actions and method, itself their target.

A key pressed goes to every clip's `keyDown` clip actions, the newest clip
first as a mouse event does (Flash Player 32 at SWF 5 to 9; Ruffle has
them as they are drawn), the focused clip's `onKeyDown` after its own
(another's waits for focus, and a focused button's comes before every
clip's, where Flash has it at the button's own place among them), then to
Key's listeners'
`onKeyDown`; then, if the key is a keyPress, to the first button or
clip, in drawing order, whose keyPress it is: a button's condition
blocks with that key, enabled or not, or a clip's `on (keyPress)`. A
hidden clip takes none, nor what is in it, a hidden button none while it
is up, and a button in a button none. A key let go goes to the clips'
`keyUp` and Key's listeners' `onKeyUp`. A keyPress's key is Flash's own
code (Ruffle's `ButtonKeyCode`): a printable ASCII character's, or one
below 20 for an editing key (Left 1, Right 2, Home 3, End 4, Insert 5,
Delete 6, Backspace 8, Enter 13, Up 14, Down 15, Page Up 16, Page Down
17, Tab 18, Escape 19).

`Key` has Flash's key constants, `isDown` (the mouse's buttons are keys
1, 2 and 4), `isToggled` (each press of a key, a mouse button's too,
turns it on or off, a held key's repeats not), and `getCode` and
`getAscii`, the last key pressed or let go. `Mouse`'s listeners hear
`onMouseMove`, `onMouseDown` and `onMouseUp` after every clip's clip
events, and `onMouseWheel(delta, target)`; `hide` and `show` give 1
where the pointer showed before, else 0, as adl gives them (Ruffle the
opposite). A listener that is a clip taken off the display list hears
nothing, as a clip is found by its path.

The focus (`avm1/focus.ts`) is as Ruffle's FocusTracker has it. A
button, or a clip below the root in button mode or whose `focusEnabled`
is true, may be focused; `Selection.setFocus` of nothing gives false, of
undefined or null takes the focus away, and of an object or a path from
the code's target focuses it where it may be and gives true, else false;
`getFocus` gives the target path, or null. As the focus changes, at once
and not queued, the object that had it hears `onKillFocus(new)`, the one
that has it `onSetFocus(old)`, then Selection's listeners
`onSetFocus(old, new)`; focusing it again tells none. What had the focus
has it still in its `onKillFocus`, by `getFocus` too, a field without its
selection. A move made there is made whole, that `onKillFocus` again
included, and then the first goes on, from what had the focus to where it
was going: to nothing where the handler took the focus away last
(`setFocus(null)`) or removed what it was going to. Where it went to a
text field, by `setFocus` or Tab, the focus then goes on to what a handler
asked for last, if that is another object, and all hear of that move too:
so a field that takes the focus back in its `onKillFocus` has it in the
end, the usual check of a form, and of two fields that both do, the one
that had it, with no third round. Where it went to a clip, a button or
nothing, or by a press, it stays there. A focused object
removed, or hidden by its own `_visible`, loses the focus, and so does a
clip hidden while the focus is on its way to it, though not a field (all as
Flash Player 32).

What the pointer is over goes with the focus: `setFocus` of a clip or a
button, the one that has it too, rolls out what the pointer was over and
rolls that one over, once the script has run; of a field or of nothing it
only rolls out, and Tab does so before the focus's own events. The
pointer is over what is under it again as it next moves, not as a frame
ends. With the button down, the pressed one is dragged out and gets
`onReleaseOutside`, and what is under the pointer after the input's
events is dragged or rolled over, up to five times where each of them
moves the focus again. A field focused in the press of something else
loses the focus after it. A press where `onMouseDown` moved the focus
presses no clip (all Flash Player 32 under a real mouse and keyboard).
In a movie an AS3 Loader holds the focus moves no hover.

`setSelection` takes two arguments and does nothing with any other number
of them. The highlight
shows as the focus moves where the object draws something and its
`_focusrect` (from SWF 6 its own where set, else the stage's; in SWF 5
any clip's sets the stage's) is true, a later change leaving it as it is;
a left press makes it inactive, and below SWF 9 any press, release or move
does, until the focus moves again. While it shows, the view draws the
yellow rectangle around the object, as AS3's (docs/architecture/input.md),
all measured in Flash Player 32's projector at SWF 5, 6 and 8. While it is not inactive the focused
object hears `onKeyDown` and `onKeyUp` (from SWF 6), after its keyDown
clip actions; while it shows, Enter and Space that no keyPress took
press and release it, if enabled. The
key's own handlers run before the press, and the press's before the release,
so each may give the object the handler that comes next, disable it or move
the focus: one disabled, or that lost the focus, hears no more.

Tab, and Shift+Tab, that no keyPress took moves the focus through the
tab order, after what the key queued runs, round past the end. The order
is walked as the list is drawn, each object before what is in it,
leaving out what is hidden or in a clip whose `tabChildren` is false: a
button or an input text field unless its `tabEnabled` is false, a clip
whose `tabEnabled` is true or, not set, one in button mode or with a
`tabIndex`. Once any has a `tabIndex` (an int, -1 none; a clip and a
button take the least for what is no number, a field 0), the order is by it, equal ones as walked,
those without one left out; else by place, 6 × y + x of the top left
corner on the stage in twips (a button's hit area's), the first walked
at a place alone kept. A field given the focus has all its text selected
once the focus's events have run, which see no selection, and loses its
selection with the focus; Selection's indices are the focused field's,
-1 without one.

### Time and the script timeout

The timers of `setInterval` and `setTimeout` go by the player's clock,
with ids from 1 and an interval of at least 10 ms (Ruffle's minimum).
Flash Player 32 looks at them some 60 times a second, and in each look
fires each one that is due once, in the order they were set, however many
there are and whichever fell due first; Ruffle does the same now. One set
in a look waits for the next, so a `setTimeout(f, 0)` that sets itself
again runs once a look, and one cleared in it does not fire. The times a
timer missed while a script or a hidden page held the player are lost, not
caught up with. What was measured, by a 1 ms timer that notes each look, at
2, 12, 24, 25 and 30 frames a second:

- A timer shorter than a frame comes in any look, between frames or with
  one, and keeps its own beat: 20 ms come 49 times a second, though the
  looks are 17 ms apart, 33 ms 30 times and 10 ms in every look.
- One as long as a frame or longer comes only with a frame, the first it is
  due by, and counts from there again (`setTimeout` as `setInterval`): at 12
  frames a second, one of 100 ms comes every second frame, 6 times a second,
  not 10. With a frame, the timers fire once its clips have played on and
  before its actions run, so a clip one attaches plays on from the next
  frame, and what they queue runs after the frame's own actions. Beside a
  shorter timer, one of exactly a frame comes between frames at times.
- A timer counts from the time it is set, not from its frame's or from when
  the timer that set it was due. The first call of a short one is a look
  early at times in Flash, which no rule found explains (20 ms came after
  16 in 13 of 15, 30 ms after 15 in 2 of 8); here it never is.

Player.advance is the look here: a frame's, or the call's own where it plays
none, 60 a second on most displays, more on a faster one, where a 10 ms
timer then comes up to 100 times a second. A timer as long as a frame goes
by the time its frame fell due, not by the call's, which comes up to a
display's frame after it, so one of exactly a frame's length comes once in
every frame. In Flash it is never twice either, but misses frames by the
jitter of its own looks: 40 ms at 25 frames a second come in 61 of 100, 25 at
40 in 50 and 50 at 20 in 70. For the same reason, one a little longer than a
frame comes in every second frame here, where Flash has it in some more (34
ms at 30: 15 a second, Flash 18). An AVM1 movie in an AS3 one goes by the
AS3 player's time and has the same looks (`HostClock`, `Timers.fired`).
With `realTime: null`, as the tests have it, a frame's duration passes after
each frame's actions, a look each 60th of a second.

A method's timer on a clip, a button or a field calls what is at its path
as it fires, another put there since among them, and stops for good where
nothing is (Flash 32); one without the method then is passed over.
`getTimer` gives whole ms since the start: on the frame clock, which stands
still through a frame, a script asking again and again sees a ms pass every
fifth call from the twentieth, as Ruffle has it, so a wait for it ends.

The timers due at once run one after another, and then, not after each,
what they queued: the frame actions of the clips they attached or sent to
a frame, their children's constructions and `onLoad`s. `updateAfterEvent`
in one draws the stage as its code returns, before the next one and before
the queue. A clip that a timer's code removes is there until that code
returns, then gone, for the next timer too, and has no `unload`: not its
`onUnload`, its clip event's nor those of a clip in it, whether
`removeMovieClip`, a goto or another clip at its depth removed it. An
`unloadMovie` waits for the end of the next frame's actions ("Loading
movies"). All of it was the same at SWF 5, 6, 7, 8, 10 and 15 in Flash
Player 32, and in adl (`Callbacks.unqueued`; the `avm1-timer-queue-swf*` cases).

So do the other callbacks the player makes itself, each measured alone:
LoadVars' `onLoad` and `onData`, XML's `onLoad`, XMLSocket's `onConnect`,
`onData` and `onClose`, NetConnection's `onStatus`, a Sound's `onLoad` and
`onSoundComplete`, LocalConnection's methods and `onStatus`,
`Stage.onResize`, a context menu's `onSelect` and its items', and the
focus's `onSetFocus` and `onKillFocus` as the pointer or Tab moves it;
`onHTTPStatus`, `onID3` and a camera's or microphone's, not measured, are
run as these are. The handlers that the queue
runs give what they remove its `unload` at once, as a frame's actions do:
the mouse's, the keys' and the buttons', in clip events, methods and
listeners alike, a field's `onChanged` and `onScroller`, a clip's `onData`
and MovieClipLoader's events; and so does a callback that a script brings
about, as `Selection.setFocus` in one of these does. FileReference's events
and the page's calls, which were not measured, are run as those are.

Scripts that run past the script timeout, Flash's 15 seconds or the
SWF's ScriptLimits', have the movie's actions disabled from there, its
timelines playing on, as past the recursion limit: Flash Player asks
whether to stop them, Ruffle stops them, and adl hangs. The time counts
from when the player starts running scripts, a frame or a pass of the
timers, and the timers fired after a frame's actions share its budget.
The check costs a loop nothing measurable: a jump back counts down
`V.budget`, a call and a step of the queue `Shared.budget`, and only as
one runs out, every 100000, is the clock read.

### Sound, Color and SharedObject

These follow Ruffle's classes. A `Color` keeps its target as given, a
clip or a path, and finds the clip again each time it is used. A `Sound`
keeps a path, a clip's where its reference reaches (none for a removed
clip's, which then names nothing, not a clip made later where it was), and
finds the clip by it each time it is used: a path that begins `_levelN`
from that level; in a movie an AS3 Loader holds, one that begins `_root`
from the movie's root, whatever `_root` the code sees, so that code under
a `_lockroot` clip finds the root by `_root` in a clip's path or a
string's (adl); any other from the code's target, as in a movie of its
own, whose `_root` in a string honours `_lockroot` (Flash Player 32's
projector). `attachSound` and `stop(name)`
look the name up from the clip's SWF, whichever movie's code asks (adl).
The global Sound finds nothing in a movie an AS3 Loader holds (adl), and
in a movie of its own looks in level 0's SWF, whether the code that asks
is that one's, a loaded movie's (`_lockroot` or not), another level's or
an imported SWF's (Flash Player 32's projector). In a movie an AS3 Loader
holds, Flash names a root a load filled by its AS3 path
(`_level0.instance1.instance2.holder`): a Sound made of it there finds
its clip from the code of any loaded movie, which can follow `_level0`,
and not from the main movie's, which has none (adl).
A Sound's transform is its clip's, which every sound under the clip
plays by, or with no target the global one; the sounds it starts are the
timeline's kind, held to the same 32 and stopped with them, StopSounds
included, and `onSoundComplete` runs after the frame's actions, of
several sounds over by one frame the last started first. A loaded
movie's own sounds stop as the movie goes, removed, unloaded or replaced
by another load, a movie it loaded going with it: a sound of its library
a Sound plays on a clip of it never completes (adl), though the movie
removed that clip or put another at its depth before (Flash Player 32),
and the event sounds its timeline started there, which AVM1 cannot
observe, go too. Of the 32, the sounds of SWFs before version 8, whoever
loaded them, hold at most eight among themselves, their timelines' and
those `loadSound` loaded whole included, and one past them does not play;
those of later SWFs, and what `loadSound` streams, do not count (Flash
Player 32). A Sound that a script stored and that is in no property any
more, each set to something else or deleted, hears no `onSoundComplete`:
Flash counts references and has freed it, so that a movie that keeps its
Sounds by name may replace one as it plays, its handler not stopping the
new one. The runtime notes for a Sound and a NetConnection alone what they
were stored in (`holders.ts`; ["Streams"](#streams) tells what counts), and
one whose holder is itself out of reach, which Flash frees too, is still told.
Other
sounds play on and complete (adl): the parent's Sound on the clip a load
fills, through the load, a failed one, the unload and the clip's removal;
one on a clip of a movie's own that it removes, or that unloadMovie
emptied though nothing was loaded into it; and the global Sound's. A Color
keeps the clip's colour transform as a clip keeps one, the multipliers
in 8.8 fixed point and the offsets whole, 16 bits each, wrapped. A
`SharedObject` keeps its data in the host's storage as the .sol file
Flash writes for AVM1, AMF0, under the key AS3's SharedObject uses, so a
SWF's saves are found whichever AVM reads them. As Flash Player 32 writes
it: an XML document as its text, among the references, though its reader
counts none for it; an object of native data (a Sound, a TextFormat, a
BitmapData, a filter, an XMLNode that is no document, a String, Number or
Boolean object and the like, which the runtime's `nativeObjects` holds)
unsupported, outside them; a typed object read back as the class
Object.registerClass gave its name, its properties set, then its
constructor called with no arguments once the save is read and open. A
save's dates are of the class `_global.Date` gives, asked once and by a
save with a date alone; where that is a script's, `getLocal` gives
undefined, and reads the save again the next time. A secure save is one
asked for with `true` itself, and what the toString of an XML's attribute
throws goes on from `flush` once the file is written (the corpus's
`shared_object_*`).

### Sounds loaded by URL

`Sound.loadSound` (from SWF 6) asks for an MP3 as `loadMovie` asks for a
movie, by the host's fetch as content, and `avm1/loaded-sound.ts` keeps
what comes. All of this is measured in Flash Player 32's debug projector
over HTTP, and in adl, which agree but where it says otherwise (the
`avm1-loaded-sounds` cases):

- An event sound tells its exact bytes as they come and has no duration
  until it has loaded; `start` does nothing before that, and is not
  remembered. After, each `start` plays beside the others and has an
  `onSoundComplete` of its own.
- A streaming one plays from its first frames, whatever `_soundbuftime`
  says. Where it runs out, and on a `start` while it still loads, it waits
  until that many seconds are ahead, or all has come. A `start` moves the
  one stream, whatever its loops; `stop` leaves the load going.
- `onLoad(true)` comes for whatever a server answers without an error, an
  HTML page and an empty file too, which are silent, and for a connection
  that broke after the headers, with what had come. `onLoad(false)` is a
  404's or no answer's.
- Another `loadSound` stops what the object loaded before. One still
  loading is let go, with `onLoad(false)` at once, inside the call.
  `position` stays where it was, and a stream's goes on from there until a
  `start`, though it plays from its beginning.
- What an object loaded plays under a transform of the object's own, full
  after each load, and the global Sound's, not its clip's; it goes on when
  the clip is removed. `stop` then stops that sound alone; the global
  Sound's `stop`, on an object that has loaded nothing, and
  `stopAllSounds` stop it too.
- `new Sound(clip).stop()` stops what Sounds and the timeline started under
  that clip, but not the clip's own streamed sound, which plays on.
  `stopAllSounds` and the global Sound's `stop` silence streams as well,
  each until its clip stops, jumps or loops, but not in the main SWF's first
  frame, before Flash has started them (recorded in Flash Player 32;
  [sound.md](architecture/sound.md#the-frames-keep-to-a-stream)).
- The first `attachSound` or `loadSound` gives `Sound.prototype` the
  properties `id3`, `duration` and `position`, once: one deleted does not
  come back.
- `onID3(true)` comes for a stream as its ID3v2 tag is in, and again at
  the end for an ID3v1 one; for an event sound once, before `onLoad`.
  `id3` is a new object at each read (`media/id3.ts` has the fields).
- A stream's last frame counts and plays only where nothing or another
  frame follows it: a file with an ID3v1 tag is 26 ms shorter as one.

What differs from Flash: `onLoad` never comes inside `loadSound`, as it
does in Flash for a file on disk; a stream tells the bytes it has, where
Flash Player 32 tells fewer; one without a Content-Length plays, where
Flash Player 32 plays nothing; a stream plays on when no variable holds
its Sound any more; and a load asked for inside `onLoad(false)` gives way
to the one that caused it. An event sound loaded before an `attachSound`
stays what `start` plays, as in adl, where Flash Player 32 plays nothing.
`checkPolicyFile` is kept as set: the browser's rules decide what may be
loaded. `areSoundsInaccessible`, undefined in Flash, is left out.

### flash.geom

`_global.flash` (from SWF 8, DONT_ENUM) holds `geom`'s classes, as
Ruffle's have them. `Point`, `Rectangle` and `Matrix` are plain objects,
as Flash writes them in ActionScript: their methods read and write `x`,
`width`, `a`... by name, so any object with them will do, a constructor
keeps its arguments as given, NaN and `{}` among them, and what a method
makes is made by the class `flash.geom` has then, -1 where it has none.
Methods call each other, the accessors and `Math` by name too, so a
script's replacements are used, in the order Flash Player 32 calls them;
and where Flash adds with `+`, a string is joined: the `right` of a
rectangle from "1", "3" wide, is "13". Where a matrix or a rectangle holds
plain numbers and nothing it calls is replaced, `rotate`, `scale`,
`createBox`, `concat`, `intersects`, `intersection` and `union` work on the
numbers without those calls, which nothing could see.
In doubles where Ruffle works in floats: `rotate`,
`scale` and `translate` apply after the matrix, `concat` applies its
argument after; `invert` takes each axis alone where neither `b` nor `c`
is set, so that one scaled to 0 comes out infinite and the other as it
is, while a singular matrix with either set is the identity;
`createBox` without a rotation is NaN; `createGradientBox` scales by
1/1638.4. A rectangle's `topLeft` and `size` are points of its values as
they are; `contains*` of a NaN is undefined; `union` treats a size not
above 0 as empty, so NaNs go into it; `equals` asks for an object of the
class and compares by `==`.
`normalize` leaves a point of no length as it is.

`ColorTransform` keeps its eight values as given, its accessors defined
alpha first, as for..in lists them backwards; `rgb` gives the offsets as
Color's `getRGB` does, signed, each cast to an int and one over 255 or
below 0 reaching into the bits above it (offsets of 0, -1, 0 are -256),
and sets them, zeroing the multipliers. `Transform` holds a clip's AVM1
object, read again as it is used, so it follows the clip, and the one at
its path once it is gone: `matrix` a new Matrix in pixels, set where all
six fields are its own, the translation cut to whole twips as `_x` is,
toward zero, one that does not fit, NaN among them, to -107374182.4, and
the rest in single precision (`0.1` reads 0.100000001490116);
`colorTransform` set as a clip keeps one, the multipliers in 8.8 fixed
point and the offsets whole, each cut toward zero to an int of which 16
bits are kept (32768 is -32768, what fits no int 0), as Color's
`setTransform` cuts its multipliers. The concatenation of the parents'
rounds each product down instead, in 16 bits at each step
(`concatenatedColorTransform`: -523 × 127.5 is -1147), from the root
down, which tells from three in a row on; `concatenatedMatrix` and
`pixelBounds` by the renderer's own matrix, in quarters of a pixel, as
AS3's ([rendering](architecture/rendering.md#bounds-and-hit-tests)).
A clip's `transform` is a new
Transform of it each read, and one assigned gives it the matrix and
colour transform of the Transform's clip.

### BitmapData

`flash.display.BitmapData`, as Ruffle's bitmap_data.rs has it, holds the
player's bitmap, whose operations AS3's BitmapData shares. What AS3
throws, AS2 answers with a number: -1 for too few arguments or a
disposed bitmap, -2 for a source that is none, -3 for a disposed one, -4
for a rectangle that is none. The constructor takes at least two
arguments and sizes Flash makes (0 never; up to SWF 9 2880 a side; to 12
under 8192 a side and 2^24 pixels; then up to 0x6666666 a side and under
2^29), else `new` gives undefined; a transparent or fill given as
undefined is false or 0, one not given true or 0xFFFFFFFF. `width`,
`height`, `transparent` and `rectangle` are -1 once disposed.

A rectangle and a point are read as their own fields, as stored and as
ints: an inherited field is none, a getter is not called and gives NaN,
and NaN and a number past an int's range are int's least, which covers
and copies nothing. A rectangle's right edge is the whole of its whole x
and its width as given, so a width of -1.5 from 3 ends at 1 (Flash
Player 32). A point short of a field is (0, 0).

`getPixel` and `getPixel32` are signed; `setPixel`, `setPixel32`,
`fillRect` and `copyPixels` (an alpha bitmap counts only with its point given, and
mergeAlpha is false unless given) give 0; `draw` takes a BitmapData, a
clip or button or a path to one from the code's target, drawn by the host's renderer at the stage's quality
(`Avm1.drawer`), and a blend mode by BlendMode's name or PlaceObject3's
number, anything else normal (adl); `clone` keeps the prototype;
`floodFill` gives 0 for a point off the bitmap or its own colour,
`scroll` 0, `colorTransform` -1 even done, as Flash; `loadBitmap` gives
the bitmap a name finds from the running code's SWF, transparent, but
none by the name an import gave it ("Loading movies" below). The rest
run AS3's operations with AVM1's conversions, ints where AS3 takes
uints, and AVM1's answers (the corpus's `bitmap_data_thorough`):
`copyChannel`, `merge` (its multipliers clamped to 0 to 256, the alpha
one optional), `paletteMap` (its tables' entries summed as they are; no
red table, -1) and `threshold` (an unknown operation is "<") take a rect
spanning back from a negative size, as AS3's do; `noise`, `perlinNoise`
(a base's sign dropped), `pixelDissolve` (five arguments at least, a
negative count a uint's; a seed past the generator's states steps down
as any state, and one a count of 0 or a rect it cannot dissolve leaves
unused comes back, 0 as the tap), `getColorBoundsRect` and `hitTest`
(its errors -2 to -4; a point needs an alpha above 0, a rect not at
threshold 0; another bitmap's threshold is 1 left out, 0 given as
undefined). `threshold` and `getColorBoundsRect` compare the pixels as
they are kept, premultiplied, unlike AS3's, and threshold writes its
colour premultiplied by its own alpha. Flash leaves the alpha it writes
into an opaque bitmap, which its getPixel32 reads back; here an opaque
bitmap keeps every alpha at 255, as its drawing, copies and filters take
it to, so only getPixel32 of threshold's and pixelDissolve's copies
differs. `compare` gives -1 for no argument, -2 for no live bitmap, -3
and -4 for other sizes, 0 for the same pixels, else a bitmap of the
differences. `applyFilter` gives -4 for no rect, -5 for no filter
object, -6 for a glow, shadow or bevel into an opaque bitmap or a rect or
filter AS3 refuses, and 0 done; `generateFilterRect` -1 for no
rect, -2 for no filter object (adl). A clip's `attachBitmap` shows a
BitmapData at a depth, with no AVM1 object of its own, its later changes
showing: real content caches its art so, a level's tiles drawn from its
clips once, then attached.

### Stage dimensions

`Stage.width` and `Stage.height` read the player's stage size, for AVM1
content AS3 loaded too, and stay as they are when scripts transform the
root or load another SWF into a clip or a level but 0. Flash Player 32
has them as enumerable, deletable getters: assigning them does nothing,
even after clearing their property flags. Stage has AsBroadcaster's
listener methods from SWF 6.

A movie that plays by itself has a stage of its own (`MainStage`), which
the element lays out as it does an AS3 SWF's: `scaleMode` and `align` are
the element's `scale` and `salign` until a script sets them, and what it
sets places the stage before the setter returns. In noScale the stage is
the size of the element, which `Stage.width` and `height` read; in the
other modes it is the SWF's. `onResize` goes to Stage's listeners when a
noScale stage has another size: within the setter as a script asks for
noScale, and as the element is resized, but not as another mode gives the
stage the SWF's size back (Flash Player 32, its projector in full
screen). Without a host to lay it out, as in node, noScale's stage is the
SWF's size too.

`Stage.displayState` is `"normal"` or `"fullScreen"`, set in any case. It
asks the host as AS3's does (see [Full
screen](architecture/services.md#full-screen)), but a name of neither and a
request the host refuses change nothing, without an error. Before the
setter returns, `onFullScreen` goes to Stage's listeners, with whether the
stage is in full screen; the user's Esc sends it too. In noScale
`onResize` comes on the way in before it, where the host's box has changed
by then, and after it, and on the way out after it alone. A movie an AS3
SWF loaded takes that SWF's stage, whose `FullScreenEvent` goes first, and
reads the interactive kind as `"fullScreen"` too.
`fullScreenSourceRect`, `fullScreenWidth` and `fullScreenHeight` work from
SWF 9; before it they are names with no value, which a script may set. The
rectangle reads back as an object of `xMin`, `xMax`, `yMin` and `yMax`
with no prototype, whose far sides are wrong in Flash Player 32 and right
here. All of it was measured in Flash Player 32's projector, which lets
any script in at any time.

A SWF loaded into level 0 brings its stage size and its frame rate, in
any way of loading it and as often as one is; `onLoadStart` finds the new
size already. An image brings its size. Scale mode, alignment and quality stay. The stage's colour
is that of the first SWF that has a SetBackgroundColor, whether it is the
main one or was loaded into a level or a clip, and stays from then on
(Flash Player 32). The element keeps its own size on the page.

### flash.filters

`flash.filters`' nine classes and BitmapFilter (as Ruffle's) hold the
record a display object's filters keep, its values kept as Flash keeps
them, which their getters read back: an alpha in a byte, a strength in
256ths up to 255, an angle within a turn by `%`, kept in radians, blurs
clamped to 0 to 255, a quality to 0 to 15, colour and convolution
matrices in floats (a colour matrix's twenty NaN past a list given, a
convolution's grown to its size, never shrunk), a gradient's colours in
sixteen slots whose alphas and ratios outlast a shorter list, a bevel's
or gradient's type `inner`, `outer` or else `full`. Their properties are
getters and setters on each prototype, listed, from SWF 8; the
prototypes extend BitmapFilter's, whose `clone` copies a filter. A
clip's, a button's and a text field's `filters` read back new objects of
its records each time and take the filter objects of a list up to its
length (an object without a length sets none; a list's length is read up
to 2^20, as Function.apply's), a displacement map's pixels as they are
then, as AS3's are; the renderer draws them as AS3's.

A clip's and a button's `blendMode`, from SWF 8 (a button's listed),
reads its mode's name and takes BlendMode's name or PlaceObject3's
number, a byte, undefined and null as normal; anything else leaves it as
it was, where BitmapData's `draw` takes it as normal (adl). Their
`cacheAsBitmap`, from SWF 8 too, reads whether Flash draws the object
from a bitmap it keeps, which a filtered one always is, as AS3's reads
it, and takes what the script asks for, as Ruffle has it; with
`setMask`, both cached make an alpha mask
([architecture/compositing.md](architecture/compositing.md#masks-and-scroll-rectangles)).

A clip's `opaqueBackground`, from SWF 8 (buttons and text fields have
none), takes the last 24 bits of a number and is `undefined` for none, as
anything but a number makes it, a string of digits too. It draws as AS3's
([architecture/compositing.md](architecture/compositing.md#opaque-backgrounds)).

What Flash Player 8 brought to a display object keeps the timeline from
moving it, as setting `_x` does, only where the SWF it is of is of version
9 or later: its `blendMode`, `filters`, `cacheAsBitmap`, `scrollRect` and
`opaqueBackground`, whatever they are set to but a mode or a rectangle that
is none, its `scale9Grid` whatever it is set to, and `transform` with its
matrix and colours, where `Color` always does (Flash Player 32,
`globals/touch.ts`, `avm1-opaque-background-swf8`, `avm1-scale9-swf8` and
`-swf9`). A movie loaded into a clip counts for the
clip, and the version of the code that sets it does not. In an earlier SWF
the timeline's next place moves the object on, and gives it what it says.
A rewind that keeps the object takes away more there, though a script has
set its `_x` or its matrix, which stay with its colours, its variables and
its `scale9Grid`: its `blendMode`, `filters` and `cacheAsBitmap` are its
place's again, and a clip's `opaqueBackground`, which its place may give
too, and `scrollRect`. One at a script's depth is no part of it (Flash
Player 32 and adl; the `avm1-rewind-looks` cases).

A clip's `scrollRect`, from SWF 8 (buttons and text fields have none), reads
a new `flash.geom.Rectangle` each time, undefined where it has none.
Undefined and null take it off. Any other value gives the clip one, but
only an object with an `x`, `y`, `width` and `height` of its own says
which: anything else brings back the last, from before one was taken off
too, or an empty one, which shows nothing. The four are cut to whole
pixels (AS3's are rounded) and kept in 32 bits of twips, and one with a
getter is 0, the getter not called. As AS3's it takes effect as the frame
is rendered ([architecture/compositing.md](architecture/compositing.md#masks-and-scroll-rectangles)),
so a script reads the clip's old size and points until the next frame. All
this is Flash Player 32's projector's; the `avm1-scroll-rect` case has what
adl draws.
In the one frame that moves a scrolled clip, Flash hits its shape by a
region it has moved only in part, which swf2es does not copy.

A clip's or a button's `scale9Grid`, from SWF 8 (text fields have none), is
the one its DefineScalingGrid gave it until a script sets another. It reads
a new `Rectangle` each time, cut to whole pixels, undefined where there is
none. One set is read as `scrollRect`'s is; anything that is no rectangle,
or has a negative side, takes the grid away, the tag's too, and nothing asks
that it lie within the bounds, as AS3's must. A duplicate of a clip has the
one a script gave it, though of one taken away the tag's again (Flash
Player 32's projector; the `avm1-scale9` cases).

### getURL and fscommand

`GetURL` and `GetURL2` (`urls.ts`), which `getURL`, `fscommand`,
`loadMovie`, `loadMovieNum`, `unloadMovie`, `loadVariables` and
`loadVariablesNum` compile to, route as Ruffle's `action_get_url` and
`action_get_url_2` do, and the host acts:

- A URL `FSCommand:` in any case is fscommand, the target its arguments.
  Without a host's handler, "quit" stops the SWF once its frame has run,
  as a projector quits and Ruffle's test harness ends a test, and the
  rest are dropped; the web element passes every command to its page,
  "quit" too, stopping nothing, as the plug-in did, where its
  allowScriptAccess allows the callers, known as ExternalInterface's are.
- `GetURL` with a target `_levelN` loads into that level, nothing where
  N is not an int; `GetURL2` reads N as a float and truncates it, and
  `_level` alone is level 0. Its flags pick `loadVariables` into the
  target's clip or level (a path's clip that is not the root opens a page
  after all), `loadMovie` into a clip or a level (an empty URL unloads),
  `loadMovieNum` into a level, or else a page. `GetURL2` converts its
  target before its URL.
- A page opens in the window named, "blank" in any case and with or
  without its underscore as "_blank". A method of GET or POST sends the
  innermost scope's variables, but `loadMovieNum` sends none. The player
  refuses by default a target that would replace the page; the test page
  opens none, and traces them for a corpus test with `log_fetch`.

### ExternalInterface

`flash.external.ExternalInterface` (from SWF 8 but `call`) talks to the
page through the bridge AS3's Scripting takes, in Flash's XML: `call`
offers the call to the host's `evalJS` where it has one, then sends it
to `callOut` as an `<invoke>` and reads the answer back with the realm's
`XML`, as content would; `addCallback(name, instance, method)` takes a
function only, and the page's call is read the same way, the method run
and its answer written as AVM1 code between frames. A native call
converts at most 2^16 values in all, an array-like's claimed length
included, so that an object shared down a tree of them stops there and
not after an exponential walk; an object met inside itself is null.

Without a bridge, or one whose `allows` refuses the calling SWF's URL,
`available` is false, `call` null and `addCallback` false. The calling
SWF is the one whose block or function is running, known by its code; a
native called with none running, by a timer, a network callback or the
page, needs every SWF that has had code so far allowed, as AS3's natives
ask when they cannot tell their caller, so that a child from another
origin cannot call the page through `setInterval(ExternalInterface.call,
...)`. A native called implicitly, by a getter, a watcher or a listener,
is the call of the code that set it off, as in Flash.

The underscored helpers Flash's own AS2 class is built of (`_escapeXML`,
`_toXML`, `_toAS`, `_arrayToXML`, `_argumentsToAS`...) are there for
content to call, answering as Flash's do: an empty string escapes to
null and serialises as `<string>null</string>`, an object with an own
`length` (a String object too) is an array, `_argumentsToXML` skips the
first element, the function's name, and `_toAS` reads a node's
`nodeName` only as a string or a String object and a number by AVM1's
conversion (the corpus's `external_interface_*`). `_arrayToAS` and
`_objectToAS`, which Ruffle leaves empty, read a node's `<property id>`
children.

### The page's scripting

`@swf2es/web`'s controls of an AVM1 movie (docs/guide.md, "ActionScript 1
and 2"), which the player has (`page.ts`), go through `Avm1.external`, each
call in the root's activation as a timer's callback runs, at the main SWF's
version, what it queued run after it. `construct` reads a dotted name from
`_global` as code reads members and constructs as NewObject does; a name
that the main SWF's `_global` does not lead to a function by is read from
the other set's, as are a hook's and `definitions`' ("Two sets of
builtins"). `new` of a class registered for a symbol
makes an object with no clip (adl: `typeof` "object", `_x` undefined), so a
page attaches the symbol.

`newFunction` makes a native function with a `prototype`, as a SWF's
functions have, and without a `length`, which AVM1's lack (adl). It takes
`this` unboxed. The controls give `this` to a JavaScript function as
its own `this` and as `movie.self`: an arrow function has none, and an
argument more would shift ActionScript's. `self` is right or null,
never another call's: a page function runs to its end before another does,
and the outer's comes back after an inner one. What the page's code throws
is an `Avm1Throw`, an Error made of a JavaScript error, never the
JavaScript object itself, and of the builtins of the code that called the
page, so that `instanceof Error` holds where it is caught. What ActionScript throws out of the page's call,
read or write (`callOut`) is a JavaScript Error, which thrown on is the
value it was, and is the page's own error where one of its functions threw
it. Its stack is read as it is made, as V8 keeps the movie by an unread
one's frames. `ExternalInterface`'s callbacks stay with `callIn`, whose
throws give `undefined`. `Runtime.call` gives an uncaught throw to the host
with the throw itself, by which one of the page's is known and given to
`reportError`; the SWF's own stay silent.

A page's listener (`listeners.ts`) is kept in a `WeakMap` by its object,
never as a property, so nothing the SWF does finds it. It is called where
the player calls the handler of its name:

- `Runtime.callMethod`, by which the player calls events' methods: the
  first listener puts one in its place on the movie's own `Runtime`, which
  tells the listeners after it.
- `Shared.called`, a method that does nothing until the first listener puts
  one in its place too: `broadcastMessage` calls it for each listening
  object and then for the broadcaster, and the natives that call a handler
  themselves (`LoadVars`' and `XML`'s `onData`) through `callHandler`. No
  other code calls it, member reads, calls and frames among them.

Where the player asks whether a clip has a handler (`ClipHandlers.has`,
"Remembered handlers"), a listener counts as one while it is there: listening
to a clip marks it, and only a marked clip that has no such handler itself
is looked up among the listeners. So a listener has a clip called each
frame, makes it a button, or keeps it a frame for its `onUnload`. The
hand, Tab and `Selection.setFocus` follow, as in adl, where a clip can be
focused with an `onRelease`, even an undefined one, and not once it is
deleted. The wheel asks of `Mouse`, and a camera of `onActivity` and
`onStatus`, only as they come.

What stops a listener refers to it weakly, as the page may keep that past
the clip and its closure often holds the clip's handle.

A page's hook (`hooks.ts`) is on the function itself. Every call of a
SWF's function, `new`, `super()` and accessors among them, goes through its
`ScriptFunction`'s `call`, so a hooked one gets a `call` of its own, which
runs the hooks and then the prototype's with the depth it was called at,
and `super` works. The function stays the object the SWF knows, and
nothing asks whether one is hooked.
Natives are refused: the compiler writes `stop()` and others as
instructions, which a hook would miss in silence.

A hook has a target and a name. The target is the object it was given or,
for a class by its name, what the path from `_global` leads to now
(`game`, `Hero`, `prototype`), each step looked up as the name is, no
getter called. It runs for a call whose `this` is the target, or was before
the class was made anew, or inherits from one. While the name gives the
target's own function, it also runs for a call of it with any other `this`,
but an object that has the function under the same name. A function the
name no longer gives keeps the first rule alone, and not for the object
whose hook is running: one the SWF wraps in another runs it once.

To follow the names, each object the lookup passes has a `watchers` list,
an empty one where the SWF has no watch on it, with a `changed` that `set`,
`delete`, `addProperty`, an unload, a placed clip's class and Array's methods
call. A set looks at `watchers` once as it is, so an object no hook follows
pays for a delete's null check alone. Not followed is `ASSetPropFlags`, which
can hide a function from a SWF's version or show it: the next set of the name
finds what is there then.

A hook follows an object by the names it looked up there alone, and
`__proto__` where it went on past it, and only a change of one of those has it
look again. A look leaves what it still follows as it is. So what a set costs
goes by the hooks it concerns, however many there are: 400 functions of one
clip, hooked before the frame that makes it, take three looks each, two as
the clip comes and one as the function does.

A name is looked up at the version of a clip's own SWF, and at the main
one's for any other object, whose SWF is not known. The root holds its
hooks, `_global` a class's by its name; functions and prototypes, which
outlive a clip, refer to them weakly, and a hook added to a function drops
those gone.

What `original` throws is a JavaScript Error to the hook, as from any call
of the page's. What stops the scripts for good or for the rest of the
frame goes on after the hook whatever it catches.

A hook that calls the function through `call.self` recurses. It ends as any
recursion of the SWF's does, at the recursion limit or where JavaScript's
stack runs out: the scripts are disabled and nothing is told, with hooks or
without. Where the stack runs out in the page's own code, the page gets
that RangeError instead, and it is reported as its other errors are.

`describe.ts` reads the stored properties, never `get`, and finds a class's
name by walking `_global` through plain objects to a function with that
prototype. An array's elements are data and are left out, wherever it
keeps them.

### A test's scripting

`playInNode`'s `avm1` option (docs/guide.md, "Test an ActionScript 1 or 2
SWF") gives a test the page's controls (`page.ts`) and more (`testing.ts`),
before `Player.start`. The first frame is placed by then, unless the SWF
imports from another, and its actions wait in the queue, which runs none
until the movie is loaded: a variable the test sets is there as they run.

A test's hook goes through the same `PageHooks`, with two differences.
Where it finds no function it waits, following the names as any hook does.
And a text may be a path to a clip or an object (`stored.ts`), whose steps
find a clip's children as code does: its own property, then the lowest child
of that name, then its prototypes. What a path finds changes with a child
put, taken, renamed or moved as well, which its parent's `ChildNames`
(`paths.ts`) are told of anyway: they tell the hooks in turn (`changed`),
null where there are none, and `Faces.made` does once a clip has its object. A
level has no name and counts as a child "" of the stage. A hook on a path leaves what the path
led to before, where a class's hook keeps the last class's instances. A
variable on the path that refers to a clip is followed as it is set, not as
the clip it refers to is made again.

A hook by a class's name or a path from `_global`, the page's too, asks for
`_global` at each look: the main SWF's and then the other set's ("Two sets
of builtins"), for the first that leads to a function of the SWF's. It looks
again (`ExternalCalls.realmsChanged`) as the second set is made and as level
0 gets another SWF. A path in a test's snapshot starts the same way.

A clip that `loadMovie` fills stays the same display object with the same
object, emptied of its variables (`Contents.empty`), so the hook finds the new
SWF's function, and the snapshot's `id`, which goes by that object, stays.

A snapshot (`snapshot.ts`) reads the stored properties, the matrices in
twips (`twips.ts`) and the timeline itself, never through `callIn`, which
runs the queue, nor through `get`, which calls getters, nor `ClipNative.get`,
which marks a clip as given to a script and has it keep its path. What is
hidden on the prototype of one of the player's classes is the player's and
is left out; what the SWF put there is not.

The calls around a frame are `ExternalCalls.beforeFrame` and `afterFrame`,
which `Player.start` calls around the first frame's actions and
`Player.tick` around each other's. On the frame clock a frame's duration
passes after its actions, so the short timers due until the next frame fire
before `afterFrame`, and input between two steps reads the next frame's
time. No code of the SWF's runs between an `afterFrame` and the next
`beforeFrame` then, but what input and the test's calls run; on a real clock
the short timers do.

Whatever ends a hook is an error of the test's, but for what its own
`original` threw: ActionScript's exceptions, and that the movie has ended,
which the hook may have asked for. It is told as it is thrown, before
ActionScript can catch it. Where nothing does, it comes out again
(`ExternalCalls.report`), and it may pass other hooks and listeners on its
way: it is told once a turn, known by what was thrown first (`origin`),
as a primitive comes back to the page in a new Error each time. One that a
call of the test's own throws to it (`delivered`) is not told again by the
next step.

By hand, what the network brought is delivered in the order it was asked for
(`loadsInOrder`, `repeat.ts`), each step having waited for all that was asked
before it, and a response is told in reads of 8 KB, wherever the network cut
it. A connection's events, which nothing asks for, come after the answers to
what was asked before them.

`randomSeed` seeds the generator that both sets of builtins have, and
`startDate` replaces their `Shared.date`, which is `Date.now` otherwise
(`repeat.ts`). It counts by
`getTimer`'s own count, so a script that waits for the date to change, on a
frame clock that stands still, ends as one that waits on `getTimer` does.

### The network: XML, LoadVars, loadVariables and XMLSocket

Requests go through the host fetch AS3's `URLLoader` uses, resolved
against the movie's base (in the web element the page's or its `base`,
[web.md](architecture/web.md); else the SWF's URL), as getURL's windows
are, and marked "data" for a host that judges requests as Flash did; `XMLSocket`
connects through the
`SocketHost` AS3's sockets use. Without either, a load fails as a
missing file does (`onHTTPStatus(0)`, `onData(undefined)`) and a connect
with `onConnect(false)`, never an error. Answers are delivered between
frames, in the root's activation, as Flash's network callbacks come,
each inside a call of its own, so a setter, watcher or timeout it sets
off ends that one alone; a SWF stopped for good has its loads aborted
and its connections closed. LoadVars' `send` and `sendAndLoad` read
their variables whether or not they go anywhere, as Flash does, and
`send` and `sendAndLoad` give true whatever becomes of what they sent.

`Avm1`'s `allowNetworking` is the page's of that name. Under "internal"
`getURL`, `fscommand` and the two `send`s do nothing; under "none" loads
fail as a missing file does, `XMLSocket.connect`,
`NetConnection.connect` to a URL and LocalConnection's `connect` and
`send` give false, and `SharedObject.getLocal` and `getRemote` null.
AVM1 throws for none of them (the corpus's `allow_networking`, Flash
Player's). `getRemote` otherwise gives an object that never connects.
`XMLSocket` refuses a port outside 0 to 65535 as AS3's Socket does,
fails a connection not open by its `timeout` with `onConnect(false)`, and
closes one whose message passes 16 MB without its zero byte. The tree
builds, prints and clones in loops, however deep.

XML and XMLNode follow Ruffle's `xml.rs`, `xml_node.rs` and `tree.rs`,
and adl where they part (cases written to a SharedObject, adl tracing no
AVM1): the parser's statuses are Flash 8's list (an unclosed element -9,
an end tag of the element around the open one -9 and any other wrong one
-10, both ending the document there, an unquoted value -6, an unterminated one -8, any `<?` but the declaration
-6); `<!x>` is an element; attributes need no space between them and
keep a name's first value; `&nbsp;` decodes, and `&#0;` ends its text;
`ignoreWhite` drops text written as whitespace, not CDATA or `&#32;`; the
declaration and DOCTYPE are found in any case and toString writes them
first; `new XML(undefined)` parses nothing; an `XMLNode` without a type
and a value is no node; and the prototypes' properties are in Flash's
for..in order, XMLSocket's hidden. An attribute declares a prefix as
`xmlns:` and the prefix, and the default namespace where its name and
`xmlns` are the same as far as the shorter goes (`xml` and `xmlnsx` do),
the first written of them; an empty URI hides an outer one and is null to
`getNamespaceForPrefix`, as no declaration is; `namespaceURI` is worked
out as it is first read and kept until the node is renamed (Flash
Player 32).

The text `XML`, `LoadVars`, `StyleSheet` and `loadVariables` load is read
by one rule (`loadedText`, `avm1/net.ts`; the `avm1-loaded-text-swf*`
cases, and the projector the same): UTF-16 of either order or UTF-8 as
its byte order mark says, whatever an XML declaration or `useCodepage`
says, and that mark alone left out; without one UTF-8, read leniently as
a string constant where it is not valid. The first zero ends it, so a
UTF-32 file, or a UTF-16 one without a mark, is cut short, and a zero
follows a UTF-16 file's odd last byte. Where the main SWF is up to
version 5, whose strings are bytes, the text is the file's bytes to the
first zero, a mark's among them (Flash Player 32's projector; a SWF 5 that
AS3 loaded has the marks read, as adl has it), and `loadVariables` reads
them as Windows-1252. What XMLSocket receives there is its UTF-8's bytes.

### NetConnection

`NetConnection` (as Ruffle's) connects locally for `connect(null)`, at
once, telling `onStatus` `NetConnection.Connect.Success`, and to Flash
Remoting for an http or https URL; a new connection closes the one
before (`Connect.Closed`). `connect` gives true for anything given,
connecting or not, and undefined for nothing, which connects nothing;
undefined, up to SWF 6, gives false and connects nothing, and from SWF 7
connects locally. An RTMP URL fails at the end of its frame, telling
`onStatus` `NetConnection.Connect.Failed` at level error, as adl's does
without a server; anything else neither connects nor fails. `uri` reads
what was given, and the functions are SWF 6's (adl). Remoting calls are queued, and at the frame's
end each connection's go as one AMF0 packet POSTed to its URL with its
headers (`addHeader`, one of a name, its case aside); an answer's
`/n/onResult` or `/n/onStatus` goes to the n-th call's responder, and a
failed request tells nothing. The values are AMF0 as a .sol file's, but
a call's arguments share one table of references, the arguments' array
its first and a header's value its own first (adl, through a server it
POSTed to), an array of indices alone is a strict array, an XML document
its text, which takes a place among the references below an object alone,
not as an argument or in an array of them, any other XMLNode unsupported,
a function in an array undefined, a
date's zone 0, and a typed object goes by the name
Object.registerClass last gave its constructor. What the toString of an
XML's attribute throws is thrown once the call is queued: its text is
then `[type Object]`, as is that of each attribute after it whose
toString is a script's, which is not called.

The dates and XML documents of an answer, and of a LocalConnection's
message, are of the classes `_global` names (`avm1/amf-classes.ts`, the
corpus's `netconnection_deserialize_amf0` and
`localconnection_deserialize_*`). Each date looks `_global.Date` up: a
script's class is not called at once but after the method that takes the
message has returned, without a throw, the last date read first; another
native class makes its object of nothing, and what is no function gives
undefined. An XML is Flash's own, of the `prototype` `_global.XML` has. A value writes at most
2^20 values and cuts nesting at the reader's depth limit of 1,024, so a
script's length of 2^31 - 1 or a long chain cannot hang the page.

### Loading movies

`loadMovie`, `loadMovieNum` and `MovieClipLoader.loadClip` load a SWF or
an image into a clip or a level, and `unloadMovie` and `unloadClip`
empty one. The player keeps each AVM1 SWF it runs apart (`Avm1Swf`): its
blocks, library, frames, exports and the DoInitAction blocks it has run;
a queued action carries the SWF whose block it runs. SWFs up to version 6
share `_global`, its classes and the names Object.registerClass binds,
and so do those from version 7 ("Two sets of builtins"; the corpus's
`register_class`, `global_swf5_6_7_8_9` and
`loadmovienum_cross_version_prototype`).

A load goes through the host's fetch, as AS3's Loader's does ("content",
which allowNetworking "internal" allows and "none" refuses), the clip's
variables sent where a method is given. Its URL resolves against the
movie's base, whichever SWF asks, as Flash's plug-in resolves every
relative URL against the page's `base` or the page (the embedder's
choice, [web.md](architecture/web.md)), where AIR's adl takes the asking
SWF's; that URL, or the one a redirect took it to, is the loaded movie's
`_url`, its query included, and the one its access is checked by.
It arrives between frames, its images decoded and its code compiled.
Loads into one clip, or by one MovieClipLoader, arrive in the order
asked, as Ruffle's test runner has them, one slow to answer holding the
next two seconds at most; a second load into a clip replaces one under
way, which is neither read nor told of.

While a load waits for its answer, its clip is as `unloadMovie` leaves
one (below): the code after the call still finds what it showed, which
goes as the actions that asked end, its unload events run and its sounds
stopped. From then on the clip has no frames, no children and 0 bytes,
`_url` and `getSWFVersion()` its parent's, its place in the display list
and its transform its own, and its `onClipEvent (enterFrame)` goes on
(Flash Player 32, over HTTP, the same from SWF 5 to 10, by GetURL2,
`loadMovie` or `loadClip`, asked in a frame script, an event or a
timer). `attachMovie` finds its parent's SWF's names in it, and a goto
goes nowhere. Each load asked unloads the clip once more, as each
`unloadMovie` does. A level, though, shows what it did until the answer
begins.

An empty URL, which `unloadMovie` compiles to, unloads the clip and asks
for nothing where the main movie is SWF 6 or later, whatever the version
of the SWF that asks; where the main movie is up to SWF 5 it is a relative
URL as any other, and the player asks for the directory it names and
loads what comes, by GetURL2, `loadMovie` and `unloadMovie` alike. A
level is always unloaded, and `loadClip` of an empty URL, true, tells its
listeners nothing. `loadVariables` of an empty URL asks for the directory
into a clip up to SWF 5 alone, but into a level at every version, as the
`load` of LoadVars and XML does (Flash Player 32, over HTTP).

As a load arrives:

- its clip is emptied again, of all that scripts gave it as it waited or
  what a level showed, whatever its attributes (a level 0's too), with
  another unload event, which Flash has too, though not each time; it has
  the load's `_url`, 0 bytes of -1 and `_framesloaded` -1, still without
  frames, and a MovieClipLoader's listeners hear onLoadStart. What it
  gets from then on stays. Its `scrollRect` and `blendMode` go with what it
  showed, whether a script or its place set them, `_visible` is true and
  `_focusrect` null again, and so they are after an unload (Flash Player
  32 and adl), its transform and alpha staying. A mask set on it, or that
  it was, a mask layer's too, goes with them, so that what it masked shows
  whole from the frame that asked. Its `cacheAsBitmap` and `filters` go
  too where the SWF it is placed in is below version 9, and stay from
  there on; a level, placed in none, always loses them;
- a SWF, sniffed by its bytes and not its name, takes the clip's place
  as Flash keeps the clip: its name, depth, transform, clip actions and
  `_lockroot` stay, its timeline becomes the SWF's root's, entered as the
  next frame plays (below); the URL's query becomes its variables, and the
  listeners hear onLoadProgress and onLoadComplete(clip, status);
- a JPEG, PNG or GIF shows as a bitmap at depth 1 of the emptied clip, a
  movie of no version (`getSWFVersion()` -1);
- other bytes leave the clip in Flash's error state: no frames,
  `_framesloaded` -1, -1 bytes in all, no version; onLoadProgress(0, 0)
  and onLoadComplete; a missing file leaves it so too, with
  onLoadError(clip, "URLNotFound", status) and no more.

While a SWF comes, its clip's `getBytesTotal` is the length its header
tells, the SWF compressed or not and its response telling a length or
not, and `getBytesLoaded` never reaches it before the movie is there.
Flash reads the frames as the bytes come and plays those it has, so all
the bytes and all the frames are there at once (Flash Player 32, over
HTTP), and a game may go by the bytes alone: one asks for the next file
only where the frames are there too, but goes on either way. Here the
movie is read once all of it came and its images take frames to decode,
so the last of the bytes is told with it. Until then the clip has no
frames, where Flash's plays its first ones. An image is the same; where
its response told no length, `getBytesTotal` is -1 until it is there.

As the next frame plays, the load events of the clips loaded since come
first, in the order they came, and then each has its enterFrame, where it
has a handler by then, before the children its first frame places and that
frame's actions: `_currentframe` is 1 in both events, and so a counter in
`onClipEvent (enterFrame)` sees each frame of the loaded movie. A clip
plays as the newest from then on, before those there, as it does from an
unload, one asked by a load too; a level loaded again keeps its place, and
a new one takes it as its answer begins (Flash Player 32, SWF 5 to 9). A
SWF 5's clip actions have another load event there as their clip is
emptied, which the player leaves out.

Each load that loaded has its loader's onLoadInit queued after the next
frame's clips have played, after the loaded movie's first frame's
actions, the latest load's first: the frame's queue runs out first, so
the frames its gotos entered have run their actions too (adl: a first
frame that sends a clip to a frame that stops it, then an onLoadInit
that sends it back to play, leaves it playing; Ruffle queues onLoadInit
before those frames, which stop it again).

A load goes by its clip's path, as an unload does (Flash Player 32's
projector, over HTTP): into what is there as its answer begins, the clip
it was asked into or one a script has made there since, and nowhere, its
listeners told nothing, where that clip was removed or renamed and none
was made. So a preloader can remove its holder, make it again and load
into it in one go, though the holder's name still finds the old clip for
that frame where that has an `onUnload`. Nothing there as the actions
that asked end, a frame's or a button event's, and the load is lost,
whatever is made there later. `loadVariables` into a clip goes the same
way. Once its answer has begun, a load keeps to its clip, and one whose
clip is removed is told no more.

An unload cancels nothing as it is asked: it goes as the frame's actions
end, or the next frame's for one asked in a listener between frames, and
ends the load whose answer has begun by then. So over HTTP a clip
unloaded right after its `loadClip`, or while the load waits, is loaded
all the same, and one unloaded in onLoadStart is told what came until the
frame's end: progress alone where more is to come, and all of it where
the answer came at once, onLoadComplete, its first frame's actions and
onLoadInit, before it is emptied. A file's answer begins as it is asked
for, and one unloaded in the same frame tells onLoadStart as it arrives,
and no more (the corpus's `load_cancel_*`, which Flash Player 32 follows
from a file alone, and Ruffle fails). An onLoadInit waits for the frame's
actions, so one asked to unload its clip in that frame or in
onLoadComplete is told of it still, while a clip its first frame's
actions removed is not, whatever they made in its place, nor one still
there for its `onUnload` (Flash Player 32).

A clip's clip actions are the blocks of the SWF whose timeline placed it,
and run by its version: an imported clip's are the importer's, or the
library's that places what it imports itself, while its frames, the clips
in it and an imported button's actions are its own SWF's (the
`avm1-imported-clips-swf*` cases, and Flash Player 32's plug-in for the
pointer's and the keys' events). On a clip whose load failed, a SWF 5's
run on at every event, but as SWF 4 code (Flash Player 32 and the
`avm1-failed-load-swf*` cases): `this` and `_root` are nothing there, so
that a handler that counts in `_root` seems to have stopped, while a
slash path still finds its variable. The player compiles those blocks
again as SWF 4's as the first of them runs (`Avm1Code.blocksOn`), and from a
module compiled ahead of time takes them with SWF 4's operations. Flash
goes further: a clip action runs by the version of the SWF its clip
shows, whichever placed it, and one of SWF 6 or later on a failed clip as
SWF 6 code, where here both run by their own SWF's; and SWF 4 code finds
no `Math`, `Key` or other global, nor `_x` by its name alone, where here
it does. A clip's AS2 event methods run by the version of the SWF it
shows, or where that has none (an image, the error state, nothing) of the
SWF that placed or made it. Filling level 0 makes the SWF the main one,
whose version and length the movie gives from then on, and whose size and
frame rate the stage has ("Stage dimensions").

A level is a clip on the stage at its number as depth; a load into a
level that is not there makes it empty at once, of the SWF whose code
asked. Its `_parent` is none, `_root` in its SWF's code is itself, its
`getDepth()` its number less 16384. `_url`, `getSWFVersion`,
`getBytesLoaded` and `getBytesTotal` are those of the SWF whose
timeline a clip is in, decompressed; MovieClipLoader's `getProgress`
gives the size as it came, compressed, once a movie is there, as the
corpus's `mcl_getprogress` has it, where Flash Player 32 and 11 give the
decompressed length for that very SWF. `_lockroot`, any value as a
boolean, makes a clip `_root` for the code in it, a SWF loaded into it
among it, and stays across a load; on a clip of a SWF up to 6 it counts
only where a SWF was loaded into that clip (Flash Player 32).

`unloadMovie` and `unloadClip` do nothing at the call: once the frame's
actions have run, the clip's unload events run, its variables still
there, and then it is an empty movie of its parent's SWF without a
variable, its handlers and its registered class gone, so that a function
saved from it finds nothing on it (Flash Player 32, whether the timeline
placed the clip, a script made it or a load filled it). A load that
arrives in it before then empties it first. Asked twice, it unloads
twice, its clip events with it. One asked between frames goes as the next
frame's actions end, or before that with the pointer's next event to a
button or a clip in button mode, once its actions have run, whether they
asked it or a `Mouse` listener did before them: so what `onPress` or
`on (release)` unloads is gone before the next frame.
A key's event is none such, on (keyPress) and Enter's or Space's press
of what has the focus among them, nor is a press on a text field.

What goes then is what is at the path the clip had as it was asked
(the `avm1-unload-paths-swf*` cases): the clip a script has made there
since, in place of one it removed or renamed, and nothing where a rename
of the clip or of one around it left nothing there. Of two clips of a
name it is the lower, whichever was asked, and for a clip named "" what
holds it.

An ActionScript 3 SWF loaded by AS2 plays as AVM1, as Ruffle forces it:
its timeline plays, and none of its code runs.

ImportAssets and ImportAssets2 (`avm1/imports.ts`) are fetched with what
they import before the importing movie's first frame, the main one's or
a loaded one's as it arrives. Each SWF a movie imports is kept apart as
its own `Avm1Swf`, but none of its frames plays: a clip of it plays its
own SWF's actions, and its #initclip, every frame's, runs on the
importer's root where the importer's first frame reaches its ImportAssets
tag, after the importer's own before that tag (the corpus's
`do_init_action_child`).
An import's URL resolves against the movie's base as a load's does,
whichever SWF asks: the main one, one loaded into a clip or a level, or
a library that imports in turn from another directory. So Flash Player
32 asks for them, its projector (SWF 5 to 9) against the main SWF, its
plug-in against the page or its `base`; adl takes the asking SWF's URL,
as for its loads.
Each movie's import makes its own copy from bytes read once, as Ruffle
makes a movie of each import, so the copy goes with the movie that
imported it, and another movie's import of the same SWF runs its
#initclip again. Of its images only those its exports are or show are
decoded (`avm1/exported.ts`): as no root of it is made, nothing else in
it can come to be shown, and a shared library may be mostly images its
importer never names.

What a name finds is one rule (`Avm1Swf.lookup`), which Flash Player 32's
projector and adl share, in SWF 5 to 8 without regard to case:

- A SWF names characters by its ExportAssets and ImportAssets, as the
  root reaches their frame, the last to give a name having it.
- A name it does not give is looked for in the SWFs it imports from, of
  which it need not import that name, every frame of theirs read, and in
  those they import from. The first that has the name decides, whatever
  it names. Flash asks several in no order of theirs (it varies with how
  they come); here it is that of the tags, each before the next with all
  it imports, which is what Flash gives most often over HTTP.
- `attachMovie` asks the clip's SWF, then, for a clip of an imported one,
  the movie that imports it. A movie loaded into a clip is one of its own:
  neither it nor the one that loads it finds the other's.
- `loadBitmap` asks the same way from the code's SWF, but the name an
  import gave a bitmap finds nothing, and hides one of that name further
  on. The bitmap is found if the importer does not name it, or exports it
  again, under that name or another.
- `attachSound` finds the name the same way from its clip's SWF, then
  takes the character with that id in that SWF itself: right for a sound
  it exports or imports by name, and for one it does not name nothing, or
  a sound of its own that happens to have the id.
- An import's name is looked for in the imported SWF by the same rule, so
  one that it imports in turn is found too; one not found names nothing.
  A SWF with none of the names an import asks for is not used: nothing
  else in it is found, and its #initclip does not run.
- A SWF 5 has its exports alone: what it imports is placed, but not found
  by name.
- A SWF up to 7 imports by ImportAssets and one from 8 by ImportAssets2;
  the other tag does nothing.

### AVM1 and AVM2

An AVM1 SWF loaded by AS3 runs its actions with builtins of its own,
its compiler, host services and LocalConnection broker the parent
player's; the pointer reaches its buttons and clips by AVM1's rules
(`input/avm1.ts`). Its `fscommand` and `ExternalInterface` reach the page
through the parent's bridge, beside the host's own calls and callbacks,
as the plug-in passed every movie's on; AS3 hears none of its
fscommands, as in Flash. It has no levels, as Flash Player 32's projector
traced it (`tests/unit/player/scripting/avm1-loads.test.ts`): its root is
`_root`, which is what it converts to and `targetPath` gives, its clips
`_root.a.b` and `_target` `/a/b`; `_level0` and every `_levelN` are
undefined, and the root has no `_parent`. Nothing loads into a level or
the root itself, or unloads it: `loadMovieNum`, `loadVariablesNum`,
`unloadMovieNum`, the root's `loadMovie`, `loadVariables` and
`unloadMovie` do nothing, and `MovieClipLoader.loadClip` into a level
gives false; `MovieClipLoader`, a clip's `loadMovie` and `loadVariables`,
and `LoadVars` load into its clips and objects. A `loadClip` into the
root gives true in the projector, which then traced nothing more, the
host's frames included; the player loads it. Not yet followed: Flash
gives the AS3 display list to the SWFs loaded into such a movie's clips,
whose `_level0` is the host's root, a MovieClip to them, with its
children by name (the corpus's `avm2/avm1_root`), and the path of a clip
a MovieClipLoader loaded into runs through it,
`_level0.loader.movie.clip`, the root's own `_parent` then becoming its
Loader.

`LocalConnection` carries messages from AVM1 to AVM1 and between AVM1
and AVM2 within a player. Names are case-insensitive; a leading
underscore opts out of the domain prefix. `send` copies its arguments
into AMF0, the last first as Flash does, keeping references and cycles,
and queues the delivery; every XML takes a place among the references,
which AVM1's reader does not count, so that a reference after one lands an
object on, and one to nothing read is undefined, or as an argument what
is in the argument after it (Flash Player 32);
arguments over 40 KiB give false. An array goes by what for..in lists of
it and its length, as Flash writes every one (a full one is written as a
strict array here, which reads back the same), so its holes, hidden
elements and functions are missing on the other side, which `NetConnection`
writes undefined, and one filled out of order keeps its order; a property
with a getter goes as the value it was put over, the getter never called
(Flash Player 32). An AS3 `new Array(5)` arrives at an AVM1 movie without
its length, which AMF3 does not carry. Under an AS3 host, AS3's and its
movies' deliveries share one queue, which delivers up to 16 a frame, so
that a message a handler sends arrives in the same frame unless a chain
keeps sending (`HostEvents.deferLocal`): Flash delivers as it polls, in real
time, which adl shows as a median of 10 to 25 a frame at 30 fps and
Flash Player 32's projector as 2 to 4, so the tests trace no frame
numbers for it. A standalone AVM1 player delivers on its network's
queue, the next frame. AS3 sends AMF3, which the broker turns into AMF0
only for an AVM1 receiver, so AS3-only types survive between AS3 peers.
The receiver's methods, `allowDomain`, `allowInsecureDomain` and
`onStatus` run in the receiver's or the sender's own activation, and the
actions they queue run after them, as the frame script of a
`gotoAndStop` in a handler runs at once in adl and the projector; the
status says whether a listener was found, even where its domain callback
refuses the call, which is asked of the sender's domain whether it is
the receiver's or not. A method the receiver lacks, or a property that
is no function, is passed over in silence; in AS3, what the method
throws, or a sealed client's #1069, is an AsyncErrorEvent. A movie an
AS3 Loader unloads with no unload handler in it (an `onUnload`, or a clip
event's, on any of its clips) keeps its connections, as Flash Player 32 and adl
keep them even after `unloadAndStop`, a removal and a collection: it
plays no more, but takes messages and answers them, its sends' onStatus
comes, and its names stay taken until it closes them or the player ends;
a send still to be delivered keeps it too, as a movie unloaded by the
first of its two messages still delivers the second
(`Avm1.unloadFromLoader`; the `avm1-local-connection` case). Then, or
once it stops for good, it is destroyed, its code let go of. One with a
handler goes whole as the frame ends, its names free from the next, in
both too (loading.md has the rest of an unload). Connections
are not shared with other tabs or applications.

### Printing

A mouse button, key or menu selection can start a [PrintJob](https://open-flash.github.io/mirrors/as2-language-reference/PrintJob.html)
in the browser or desktop app. Call `start`, `addPage` and `send` in the
same handler. Each page captures a clip, a clip path or a numeric level
as it looks at that call. A frame number asks for its timeline art
without moving the playhead or running scripts. The print area is in
pixels relative to the registration point after scaling. A failed
`addPage` stops further pages but `send` still prints the earlier ones.

A job's prototype gets the measures as it is made ("The prototypes native
classes fill"). They read 0 before
a successful start, and undefined on anything but a job. The methods
are SWF 7's. Up to SWF 6 the prototype inherits nothing (adl).
Without a renderer, a print dialog or a user gesture, `start` returns
false. The dialog opens at `send`, as for [AS3](architecture/player.md).

The older [print actions](https://open-flash.github.io/mirrors/as2-language-reference/global_functions.html#print())
are GetURL or GetURL2 instructions with `print:` or `printasbitmap:` URLs,
including the `Num` forms that target a level. They print the frames
labelled `#p`, or all frames without such labels. The box fitted to the
page is the `#b` frame's bounds or the movie's Stage (`bmovie`), the union
of the printable frames' bounds (`bmax`), or each frame's own (`bframe`).
Long jobs reduce the resolution to fit the same pixel budget as AS3.
Both print paths use raster images. The bitmap option uses one sample
per pixel instead of supersampling.

### Devices and streams

`Camera`, `Microphone`, `NetStream`, `Video`, `Accessibility`,
`System.IME` and, from SWF 8, `flash.text.TextRenderer` use Flash's
names and version flags (`globals/media.ts`,
`Accessibility.ts`, `TextRenderer.ts`, `System.ts`). They are all there
from SWF 5, but their members come later. Most are SWF 6's: the device
setters, `NetStream`'s publishing side, `Accessibility`'s functions and
`IME`'s broadcaster. `IME`'s functions are SWF 8's, and `getInfo` and
the microphone's codec settings SWF 10's (adl). Without a capture host, both
device classes return null from `get()` and list no names, as in adl
without devices. `isActive` is false, and the IME is disabled in
the `UNKNOWN` mode with each function failing.

A stream made on a connection
that `connect` took and that has not failed (local, RTMP before its
failure, or any other but remoting's), without `new` too, gives its prototype
enumerable getters of a stream's state from SWF 6. One that has played
nothing reads 0 for every number, audio codec 128, video codec 2048 and
`checkPolicyFile` false; a stream made without such a connection reads
them undefined. A SWF 5 main movie does not see those a SWF 6
movie it loads adds, even with their flags cleared, as Flash keeps a
NetStream for each (`global_swf6_7_8`, under "Known gaps"). Flash keeps
the getters for the player, past the movie (`netstream.as` runs alone in
adl for that). What a stream plays is under [Streams](#streams).
`Accessibility`'s functions are read-only. `TextRenderer` keeps
`displayMode` and `maxLevel` as Flash checks them, though text is drawn
the same whatever they are. `tests/player/avm1/devices.as` holds them to
adl. With a [capture host](camera-microphone.md#avm1-capture), a placed
`Video` shows a camera attached by `attachVideo` and `MovieClip.attachAudio`
plays a microphone through the clip. Both devices report permission changes
and activity through AS2 callbacks. A SWF 5 also sees `LocalConnection`,
without its functions, and no `TextField.prototype`.

### Streams

A `NetStream` on `connect(null)`'s connection plays FLV and MP4 files, by the
core that AS3's plays them with
([bitmaps.md](architecture/bitmaps.md#netstream): the clock, codecs, H.264 and
AAC among them, seeks and buffer). `Avm1Streams` (`avm1/streams.ts`) is what
ActionScript 1 and 2 have of their own, as Flash Player 32's projector does it.

**Events** call the stream's own methods: `onStatus`, and one by the name of
each script tag in the file (`onMetaData`, `onCuePoint` or any other), with
its values read by the version and the builtins of the SWF that made the
stream. An MP4 has `onMetaData` of its index, as in AS3 but without the
matrices, and a cover among its `tags` is 0. The names AS3 never calls are not
called here either. An error (`level` "error") with no function for it on the
stream goes to its connection's `onStatus`, then to `System.onStatus`; any
other status unheard is dropped. There is no `onPlayStatus`. Which events come
goes by the version of the SWF that made the stream: before SWF 12 no
`SeekStart`, `Pause` or `Unpause`, and before SWF 11 a second `Buffer.Flush`
ahead of `Play.Stop`.

They come between frames and before a frame's clips play, never inside a
script but for `Seek.Failed`. What is due at one look is told first, then the
timers due fire, then the actions a handler queued run, a goto's for one. A
page that reads or calls the movie in between causes none of it.

**What the methods take.** `play` a primitive string alone. `pause` true or
false, and any other value toggles. `seek` and `setBufferTime` turn theirs
into a number as their SWF's version does: `undefined` and null fail to seek
from SWF 7 and are 0 in SWF 6. A buffer's time that is no number is
4294967.295, one under 0.1 is 0.1.

**Sound** plays under the root of the movie: `Sound(_root)` and the global
`Sound` change it. `clip.attachAudio(stream)` moves it to that clip, whose
volume and pan, and its parents', then count, as for a sound attached to it.
A clip has one stream and a stream one clip. Any primitive takes it off;
the clip's removal, unload or `loadMovie` does too, and the stream plays on
under the root.

**Pictures**: `Video.attachVideo(stream)`. The last one stays until another
comes or `clear()` is called: when the stream closes, is taken off or plays
another file. An embedded video's frame stays under a stream until its first
picture, and a later frame of its own covers the stream until its next. From
SWF 15 on Flash keeps no picture of a stream taken off, in AVM1 and in AS3.

**Life.** A stream plays while a script has its object, or while its
connection lets it:

- Only scripts' references count. A `Video` or a clip does not keep a stream,
  as AS3's Video does. One that nothing has ends when the browser collects
  garbage.
- Flash counts the references to a `NetConnection`, and with the last one its
  streams are closed. So a stream in `_global` stops as the clip whose
  variable had its connection is unloaded. Here the properties that hold a
  connection are followed (`holders.ts` in the runtime, which `Sound` uses
  too): set to something else, deleted, or gone with their clip.
- A function's variables and parameters hold a connection only once the
  function made another function, or ran a `with`: Flash then keeps them all,
  for good. What it has in a register is never held. A function
  holds the `this` of the one it was made in too, if DefineFunction made that,
  as up to SWF 6.
- `setInterval`'s and `setTimeout`'s arguments hold one until the timer is
  over, `watch`'s user data until the name is watched with another, even once
  unwatched.
- One in a cycle or an array that lives on keeps its streams playing past the
  clip's unload, in Flash and here.
- A stream that played nothing as its connection went, or was closed, can still
  play.
- `close()` of the connection leaves its streams playing.
- A movie whose own script ran too long has its actions disabled, but its
  streams play on. An AS3 Loader's `unloadAndStop`, an AS3 script that ran too
  long and the player's `destroy` end them.

What differs from Flash:

- A connection that was never stored, only had in a local variable of a
  function, is gone in Flash as the function returns, and its stream with it.
  Here it plays on, as that cannot be told from a function still running.
- Where Flash closes a stream at once because what held its connection is itself
  gone, it plays on here for as long as a script has the stream: a connection
  in a plain object that only the unloaded clip had, one in the variables of a
  function whose inner function never left it, and one passed to a function
  that reads its `arguments`. So it does once more than 64 properties hold its
  connection at a time, as those are not followed any further.
- Two kinds of stream are cut here that play on in Flash. The connections are
  looked at four times a second, so where one is let go of as its stream plays,
  and a later frame has that play another file before the next look, the look
  stops the new file. And a function that runs a `with` on the connection after
  the stream was made keeps it for good in Flash.
- Streams go by the real clock, the timers by the time the host gives
  `advance`. If the host stops calling it, a stream's `time` jumps ahead as it
  goes on, and an interval fires once.
- A Video whose stream is taken off as it plays shows the picture it had. Flash
  shows the next one, which it has decoded already.

`tests/player/avm1/streams.as` (SWF 6 to 9) and the cases
`avm1-streamed-video-frames` and `streamed-video-frames` are held to adl.

## Testing against Flash

- **Ruffle's corpus**: `avm1/` has 715 tests at the pinned commit, all
  with Flash's `output.txt`; 66 have recorded input, which `replay.ts`
  plays, and 41 are Ruffle's own known failures. Most were built by
  Flash's authoring tool at versions 4 to 10, as content was; some 250
  are version 15, built by other compilers. `pnpm corpus` runs them in
  Chrome, the trace compared line by line, each test's standing in
  `baseline.json`, which a change may not lower. The runner stops a
  test's script at its script timeout, as Flash would, so a test that
  loops forever on what the player lacks still ends.
- **adl**: the harness loads a SWF with a `Loader`, so an AVM1 SWF runs
  as an `AVM1Movie`, and adl prints its AVM1 traces with AS3's, given two
  frames at least: adl prints nothing of the movie's first frame until
  its second, which prints both frames' traces, and from there a frame
  each, so a test of one frame takes two (`check-references.ts`, and
  `run.ts --update` for a case). A player case of its own is an AVM1 SWF
  assembled from actions (`tests/avm1-assembler.ts`), or AS1 source
  (`tests/player/avm1/*.as`) that a small compiler in the tests
  (`tests/avm1-script.ts`, without classes or `try`) turns into what
  Flash's own compiler writes: a constant pool, batched pushes, and from
  SWF 7 DefineFunction2 with its preloads and variables in registers.
  Actions no compiler writes stay assembled by hand. An AS2 compiler in
  the oracle's image (MTASC, or Ruffle's test compiler) would let cases
  use AS2's classes. What only a main AVM1 SWF shows, `_level0` as the
  root of the stage or `Stage.width`, comes from the corpus.
- **Conformance**: semantics with no display get unit tests in node,
  their expected output from a corpus test or an adl case; avmshell runs
  no AVM1.
- **The compiler**: `tests/fuzz/avm1.ts` fuzzes the decoder and the
  emitter (mutated blocks never trap, their modules import, each block
  alone is its entry); `tests/unit/codegen/avm1-emit.test.ts` runs
  modules with a stub runtime that records its calls; and `pnpm
  determinism` compiles the tests' blocks, and the corpus's AVM1 SWFs
  where it is fetched, in each of its orders, each block alone and in
  its module.

## Code taken from other implementations

Where a file takes code from another implementation it keeps that code's
licence and copyright header at its top, as
`as3/playerglobal/src/flash/net/XMLSocket.as` does, and the file says what
it took. Nothing of avmplus goes into an Apache-2.0 file; avmplus has no
AVM1, so nothing is expected from it.

- **Ruffle** (`core/src/avm1/`, `swf/src/avm1/`; MIT or Apache-2.0): the
  primary reference for what each action and builtin does by version,
  its event and queue order and its loads. Its code is Rust, so what
  swf2es takes is the algorithm and its tables, translated, under its
  header. Some of its globals are AS1 source (`globals.as`,
  `AsBroadcaster.as`, `Error.as`, `flash/geom`'s), compiled into its
  build; swf2es writes those in TypeScript.
- **AwayFL** (`@awayfl/avm1`; Apache-2.0, much of it Shumway's, Copyright
  Mozilla Foundation): TypeScript to start from where it is not bound to
  its interpreter or its scene graph, such as its conversions, property
  bag, builtins, geometry classes, `XML` and `LoadVars`. Its interpreter,
  path resolution and display classes carry fixes for particular content
  and are not taken; a file taking from it keeps Mozilla's header and
  adds AwayFL's notice.
- **Flash Player**, through the corpus and adl, decides where they differ.

## Known gaps

- **AS3 and AVM1 together.** `AVM1Movie.call` and `addCallback` throw
  #2014, as they do in Flash Player 32. See
  [loading AVM1 into AS3](architecture/loading.md). An AS3 SWF
  that AS2 loads runs none of its code.
- **The compiler.** No structured output, registers for stack slots,
  local variables as `let`s (in a function that names all its variables
  with constants and has no `eval`, `with` or nested function), or
  inline caches for names; each is to be measured on the corpus's
  heaviest SWFs and kept only for a gain that repeats.
- **Loading.** A clip that the main movie's first frame loads into, or
  unloads, shows what it did for one frame more in Flash Player 32's
  projector, though not in adl; a clip whose load has begun has the
  frame count and the version of the SWF's header in Flash once those
  have come, where here it has no frames until it is all there, and one
  stopped by then stays before its first frame, what scripts made in it
  since the answer began still there, where here it plays, emptied; a
  level that is not there, which Flash makes as the answer to a load or a
  `loadVariables` into it begins, and here a load at once and
  `loadVariables` never, `loadClip` finding none by the name "_levelN"; a
  clip made in one whose load failed, which finds no name to attach in
  Flash, and here its parent's SWF's; a load into a text field's path,
  which Flash makes a clip;
  two loads into one clip, or a load and then an unload before its
  answer begins, where over HTTP Flash has every load arrive, the last
  answer staying; a clip whose `__proto__` alone an `onLoadStart` listener reads keeps that
  one in Flash, and here gets the loaded SWF's set's where that is
  another; an unloaded level, which Flash Player 32 takes away with no
  `onUnload`, stays, empty; it keeps the library it showed, and what that
  imported, until another movie fills it, as does a clip whose load
  failed; where what a load replaces has an `onUnload`
  or an onClipEvent (unload), Flash runs it after onLoadComplete for a
  file on disk, the old variables there until then, and tells no
  onLoadInit, where here it runs before onLoadStart; in an unload Flash
  has taken the children without a handler of their own by then; a
  reference from before a clip was emptied or filled finds nothing in
  Flash once that clip is renamed, be it before or after, and the clip
  here; "LoadNeverCompleted", which a load that breaks off gives in Flash;
  `System.useCodepage`'s guess of a file's encoding; and a frame that
  imports, past the first: Flash halts there until the SWF has come (the
  projector), which here comes before the first frame.
- **Events.** A constructor's throw ends the actions that called
  `attachMovie` in Flash, and here it goes on; a class registered by a
  SWF 5's code is taken by a SWF 6's clips here, and by none in Flash
  Player 32; a goto that takes away the clip a script is making, or one
  it is in, leaves it there in Flash, and takes it here. The constructions that wait as a function
  of the SWF's returns also run as `unloadMovie`, `loadMovie`,
  `loadVariables` and `getURL` do, called as methods, in Flash Player 32,
  but not as `removeMovieClip`, `stop` or `gotoAndPlay` do: with
  `attachMovie("B", "b", 1); b.unloadMovie(); nextFrame();` a class's
  `onLoad` for a clip in B comes before the next frame's script there,
  and after it here. `initialize` clip events and DoInitAction blocks of
  one frame of a SWF without imports run in the order of their tags in
  Flash (adl), and here all the `initialize` events first.
- **Classes and natives.** `System` has no `showSettings`,
  `privateBytes` or `Product`, and `useCodepage` changes
  nothing. `Accessibility` is a stub. A
  `NetStream` plays files alone ([Streams](#streams)); media servers
  are missing. ASnative's display,
  text, sound and I/O tables give functions that do nothing, and
  `ASconstructor` is left out. A class a script puts in place of
  `_global.TextField`, `Button` or `MovieClip` gives a placed object its
  prototype, but its constructor is not called for it, as Flash Player 32
  calls it.
- **Display.** In a SWF 8, a move with a list of filters takes a clip's
  `scrollRect` and `opaqueBackground` away in Flash Player 32, and leaves
  them here; two clips of one character that swapped depths keep their
  names through a rewind there, and take their places' here. MovieClip's
  undocumented `beginMeshFill` is not there. What a clip reads of a matrix it got
  whole differs in small ways: the angle Flash works out is up to 0.0004
  degrees from the true one, which is what is read here; and a main
  movie up to SWF 7 rounds the scales to 65536ths, in the clips of its
  own SWF and of loaded ones up to 7 (Flash Player 32).
- **Input and text.** Touches reach only an AS3 movie's pointer.
  HTML parsing for SWF 6 and 7 fields still differs from Flash. So does
  `textWidth` in device fonts, whose widths are the browser's. The
  heights of their lines, and `maxscroll` with them, are Flash's in the
  fonts measured ([text.md](architecture/text.md), "Device fonts' line
  heights") and the browser's in others, but for a scaled field's, and in
  SWF 7 `textHeight` counts the last line's leading.
- **The corpus.** `from_gnash/` (404 tests, Gnash's test suite for each
  class at SWF 5 to 8, many of them Ruffle's known failures) is not run,
  and the
  16 tests with `[approximations]` compare exactly, their tolerance
  unread.
