// The stage of an AVM1 movie that plays by itself: what its Stage reads and
// sets, and what the host that shows it lays it out by. One an AS3 SWF
// loads has that SWF's (scripting/avm1-movies.ts).
import { picturesFlushed } from "../display/picture.js";
import type { FullScreenHost } from "../hosts.js";
import { type StageLayout, type StageScaleMode, stageAlignment } from "../stage.js";
import { Avm1FullScreen } from "./full-screen.js";
import type { StageHost } from "./globals/Stage.js";

export class MainStage implements StageHost, StageLayout {
  stageScaleMode: StageScaleMode = "showAll";
  stageAlign = "";
  showMenu = true;
  onStageLayout: (() => void) | null = null;
  readonly fullScreen: Avm1FullScreen;
  /** A script's setting takes precedence over the embedding's defaults. */
  private scaleModeSet = false;
  private alignSet = false;

  constructor(
    public stageWidth: number,
    public stageHeight: number,
    /** Told as noScale's stage has another size: Stage.onResize. */
    private readonly resized: () => void,
    host: FullScreenHost | null = null,
    /** Told of full screen taken and left: Stage.onFullScreen. */
    told: (fullScreen: boolean) => void = () => {},
  ) {
    this.fullScreen = new Avm1FullScreen(host, () => this.onStageLayout?.(), told);
  }

  setStageDefaults(scaleMode: StageScaleMode, align: string): void {
    if (!this.scaleModeSet) {
      this.stageScaleMode = scaleMode;
    }

    if (!this.alignSet) {
      this.stageAlign = stageAlignment(align);
    }
  }

  resizeStage(width: number, height: number): void {
    if (width === this.stageWidth && height === this.stageHeight) {
      return;
    }

    this.stageWidth = width;
    this.stageHeight = height;
    if (this.stageScaleMode === "noScale") {
      this.resized();
    }
  }

  /**
   * The movie is of another size, `width` by `height`: laid out anew by a
   * host, whose noScale keeps the size it shows, or of that size without.
   */
  resizeMovie(width: number, height: number): void {
    if (this.onStageLayout) {
      this.onStageLayout();
    } else {
      this.resizeStage(width, height);
    }
  }

  get scaleMode(): string {
    return this.stageScaleMode;
  }

  /** The host lays the stage out before this returns, and a noScale of another size tells onResize (Flash Player 32). */
  set scaleMode(mode: string) {
    this.scaleModeSet = true;
    if (mode !== this.stageScaleMode) {
      this.stageScaleMode = mode as StageScaleMode;
      picturesFlushed();
      this.onStageLayout?.();
    }
  }

  get align(): string {
    return this.stageAlign;
  }

  set align(align: string) {
    this.alignSet = true;
    if (align !== this.stageAlign) {
      this.stageAlign = align;
      picturesFlushed();
      this.onStageLayout?.();
    }
  }
}
