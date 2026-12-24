// What page.ts plays work-counts.ts's scenes on, so that what is counted
// follows from the scene alone: a clock that stands still but for the
// frames and what is charged for draws and waits, by which the automatic
// drawer then chooses as it would on such a machine, a GPU's name for the
// renderer, and a device font of its own, as machines have others.
import type { DeviceFontProvider } from "@swf2es/player";
import type { RenderView } from "@swf2es/player/scene";
import type { WorkCosts } from "./work-options.ts";

interface Timer {
  id: number;
  at: number;
  /** 0 for a timeout. */
  every: number;
  run: () => void;
  /** The browser's own, while the page still loads. */
  native?: number;
}

/** The page's clock, animation frames and timers, moved by `pass` alone. */
export class WorkClock {
  // The same on every run, as sums of times round by how large they are.
  private now = 10_000;
  private timers: Timer[] = [];
  private frames: FrameRequestCallback[] = [];
  private ids = 1_000_000;
  private held = false;
  private readonly unset = globalThis.clearTimeout.bind(globalThis);

  /** In place of the browser's, for the page's life: each scene has a page of its own. */
  constructor() {
    performance.now = () => this.now;
    globalThis.requestAnimationFrame = (callback) => {
      this.frames.push(callback);
      return ++this.ids;
    };
    const set = globalThis.setTimeout.bind(globalThis);
    globalThis.setTimeout = ((run: () => void, ms = 0) => {
      const timer: Timer = { id: ++this.ids, at: this.now + ms, every: 0, run };
      // What the page loads with waits for the browser's: `hold` ends that.
      timer.native = this.held ? undefined : (set(() => this.fire(timer), ms) as unknown as number);
      this.timers.push(timer);
      return timer.id;
    }) as unknown as typeof setTimeout;
    globalThis.setInterval = ((run: () => void, ms = 0) => {
      this.timers.push({ id: ++this.ids, at: this.now + ms, every: ms, run });
      return this.ids;
    }) as unknown as typeof setInterval;
    globalThis.clearTimeout = (id) => this.clear(id as number | undefined);
    globalThis.clearInterval = globalThis.clearTimeout;
  }

  /** The page has loaded: from here on no timer runs but by `pass`. */
  hold(): void {
    this.held = true;
    for (const timer of this.timers) {
      this.unset(timer.native);
    }
  }

  private clear(id: number | undefined): void {
    const at = this.timers.findIndex((timer) => timer.id === id);
    if (at >= 0) {
      this.unset(this.timers[at].native);
      this.timers.splice(at, 1);
    }
  }

  private fire(timer: Timer): void {
    if (timer.every > 0) {
      timer.at += timer.every;
    } else {
      this.timers.splice(this.timers.indexOf(timer), 1);
    }

    timer.run();
  }

  /** What takes `ms`: no timer runs in it, as the page is busy. */
  charge(ms: number): void {
    this.now += ms;
  }

  /** `ms` pass, the timers due run, and then the animation frame asked for. */
  pass(ms: number): void {
    this.now += ms;
    for (const timer of [...this.timers]) {
      // One before it may have cleared it.
      if (timer.at <= this.now && this.timers.includes(timer)) {
        this.fire(timer);
      }
    }

    for (const callback of this.frames.splice(0)) {
      callback(this.now);
    }
  }
}

/** Every context made from here on says it draws on a GPU, as the machines of those who play do. */
export function nameGpu(): void {
  const { getParameter } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.getParameter = function (name) {
    // UNMASKED_RENDERER_WEBGL.
    return name === 0x9246 ? "a GPU" : getParameter.call(this, name);
  };
}

/** The draws `view` has the CPU make and its waits for the GPU charged to `clock`, as `costs` has them. */
export function chargeDraws(view: RenderView, clock: WorkClock, costs: WorkCosts): void {
  const { companion } = view as unknown as {
    companion: { trySnapshotArgb(...args: unknown[]): unknown } | null;
  };
  if (!companion) {
    throw new Error("no automatic drawer");
  }

  const { trySnapshotArgb } = companion;
  companion.trySnapshotArgb = function (...args) {
    const { length } = args[1] as { length: number };
    const [width, height, n] = args.slice(8) as number[];
    clock.charge(
      (width * height * n * n * costs.samples) / 1024 / 1024 + (length * costs.entries) / 1000,
    );
    return trySnapshotArgb.apply(this, args);
  };

  const first = [...(costs.firstWaits ?? [])];
  const waited = () => clock.charge(first.shift() ?? costs.wait);
  const gl = view.gl as unknown as Record<string, (...args: unknown[]) => unknown>;
  const { readPixels, getBufferSubData } = gl;
  gl.readPixels = function (...args) {
    readPixels.apply(this, args);
    if (typeof args[6] !== "number") {
      waited();
    }
  };
  gl.getBufferSubData = function (...args) {
    getBufferSubData.apply(this, args);
    waited();
  };
}

/** A device font of blocks, of widths that let its characters fall between the texels. */
export function blockFont(): DeviceFontProvider {
  const sizeOf = (font: string) => Number(/([\d.]+)px/.exec(font)?.[1]);
  const wide = (char: string) => (char === " " ? 0.27 : 0.4 + (char.charCodeAt(0) % 8) * 0.037);
  const advance = (font: string, text: string) => {
    let width = 0;
    for (const char of text) {
      width += wide(char) * sizeOf(font);
    }

    return width;
  };
  return {
    measureText(font, text) {
      const size = sizeOf(font);
      const width = advance(font, text);
      const ink = text.trim() ? 1 : 0;
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: ink * width * 0.9,
        actualBoundingBoxAscent: ink * size * 0.7,
        actualBoundingBoxDescent: 0,
        fontBoundingBoxAscent: size * 0.9,
        fontBoundingBoxDescent: size * 0.2,
      };
    },
    rasterize(_font, _text, { width, height }) {
      return new Uint8ClampedArray(width * height * 4).fill(255);
    },
  };
}
