// A load's content as a Loader's child, in the frame it comes in: a SWF's
// code run and its root made, an AVM1 SWF's given its VM, an image's Bitmap,
// each put in the Loader, with what its LoaderInfo hears at the frame's end;
// and the content let go of by an unload or the next load.
import type { Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import type { Gathered } from "../avm1/imports.js";
import { BitmapStore } from "../bitmap/bitmap.js";
import { type Container, MovieClip, unloads } from "../display/display.js";
import type { BitmapPixels, Library } from "../display/timeline.js";
import type { Scripting } from "../scripting.js";
import { dispatchEvent } from "./events.js";
import { type Load, live } from "./load.js";

type AsObject = avm2.AsObject;

/**
 * A load's content, in the frame after its bytes came, after ENTER_FRAME
 * and before FRAME_CONSTRUCTED, as Flash: the SWF's code run; its
 * document class constructed, with parent and stage null; ADDED to it
 * while it still has no parent, as Flash does; then the LoaderInfo's
 * content, and the Loader's child, with ADDED again and ADDED_TO_STAGE
 * if the loader is on the stage. Its first frame's script runs with
 * the frame's, and INIT and COMPLETE follow EXIT_FRAME.
 */
export function placeSwf(
  s: Scripting,
  load: Load,
  swf: Swf,
  library: Library,
  run: () => void,
): () => void {
  const info = startContent(s, load, swf);
  // Known before its code runs: an error of its own is its LoaderInfo's to tell.
  s.uncaughtErrors.owns(library, info);
  run();
  s.symbols.addFontLibrary(library);
  const root = new MovieClip(library.root, library);
  root.name = load.name;
  root.loaderInfo = info;
  root.placeFirstFrame();
  const cls = s.rootClass(library, load.domain);
  if (cls === null) {
    return () => {};
  }

  const object = s.constructAs(root, cls);
  dispatchEvent(s, object, s.event("added", true));
  // The SWF's own code has run by now, its document class's constructor
  // among it, which reaches the Loader through loaderInfo.loader.
  if (!live(load)) {
    return () => {};
  }

  return attachContent(s, load, object);
}

/**
 * An AVM1 SWF's content, `made` as the call was where it came from bytes.
 * Its scripts run in AVM1, sharing only the message broker and host services
 * with AS3: from here for one of a URL, from the next frame for one from
 * bytes (Avm1Movies.tick).
 */
export function placeAvm1(
  s: Scripting,
  load: Load,
  swf: Swf,
  library: Library,
  imports: Gathered[],
  made: AsObject | null = null,
): () => void {
  const info = startContent(s, load, swf);
  const object = made ?? s.avm1Movies.object(library, load.name);
  const root: MovieClip = object.$display;
  root.loaderInfo = info;
  const vm = s.avm1Movies.play(load, swf, library, root, imports);
  root.enterFirstFrame();
  const end = attachContent(s, load, object);
  if (load.url !== null) {
    vm.startScripts(swf);
  }

  return end;
}

export function placeImage(
  s: Scripting,
  load: Load,
  pixels: BitmapPixels,
  contentType: string,
): () => void {
  const info = startContent(s, load, null);

  info.$image = { width: pixels.width, height: pixels.height, contentType };
  const rt = s.rt;
  const data = rt.construct(rt.classNamed("flash.display::BitmapData"), 1, 1);
  data.$store = BitmapStore.of(pixels);
  const object = rt.construct(rt.classNamed("flash.display::Bitmap"), data);
  object.$display.loaderInfo = info;
  return attachContent(s, load, object);
}

/**
 * The LoaderInfo as its content comes. A load from bytes told its
 * progress in the call, one of a URL as the bytes came (piecesOf), and
 * what they are once all had come (arrived).
 */
function startContent(s: Scripting, load: Load, swf: Swf | null): AsObject {
  const info = s.loaderInfos.of(load.loader);
  load.loader.$abort = null;
  if (load.url === null && swf) {
    s.loaderInfos.describe(info, load.bytes, swf);
  }

  return info;
}

function attachContent(s: Scripting, load: Load, object: AsObject): () => void {
  const info = s.loaderInfos.of(load.loader);
  const root = object.$display;
  info.$url = load.url ?? info.$dynamic ?? info.$loaderURL;
  info.$typed = true;
  info.$content = object;
  load.loader.$content = object;
  const display: Container = load.loader.$display;
  display.addChildAt(root, display.children.length);
  s.lifecycle.added(root);

  return () => {
    if (!live(load)) {
      return;
    }

    dispatchEvent(s, info, s.event("init"));
    if (!live(load)) {
      return;
    }

    if (load.url !== null) {
      dispatchEvent(s, info, s.httpStatus(load.status, load.redirected));
    }

    // An INIT or status listener that unloads has no COMPLETE, as Flash.
    if (live(load)) {
      dispatchEvent(s, info, s.event("complete"));
    }
  };
}

/**
 * The content let go of, as unload() and a new load do: the Loader's and
 * the LoaderInfo's first, so an unload a listener asks for finds none,
 * then UNLOAD on the LoaderInfo with the child still attached, as Flash's
 * trace has it (the `loads-init` case), then the child out.
 */
export function dropContent(s: Scripting, loader: AsObject): void {
  const content: AsObject | null = loader.$content ?? null;
  loader.$content = null;
  const info: AsObject | undefined = loader.$loaderInfo;
  if (info) {
    s.loaderInfos.forget(info);
  }

  if (content) {
    s.avm1Movies.unload(content.$display);
    unloads.count++;
  }

  if (content && info) {
    dispatchEvent(s, info, s.event("unload"));
  }

  const display: Container = loader.$display;
  if (content?.$display?.parent === display) {
    s.lifecycle.removing(content.$display);
    display.removeChild(content.$display);
  }
}
