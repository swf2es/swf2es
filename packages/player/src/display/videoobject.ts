import { embeddedVideo, framesPlayed } from "../media/embedded-video.js";
import type { VideoSource } from "../media/video.js";
import { CONTENT, DisplayObject, PIXELS } from "./displayobject.js";
import type { Places } from "./places.js";
import type { VideoCharacter } from "./timeline.js";

/** Video's display box is independent of the attached frame's dimensions. */
export class VideoObject extends DisplayObject {
  boxWidth = 320;
  boxHeight = 240;
  private smooth = false;
  private camera: VideoSource | null = null;
  /** What scripts have of the stream attached, which lives as long as this shows it; null for none. */
  playedBy: object | null = null;
  private clearedVersion = -1;
  /** The stream whose frames its places pick, by their ratio; null for a box without any. */
  private stream: VideoCharacter | null = null;
  /** The stream's frame it is at; -1 before the timeline placed it. */
  frame = -1;
  /** What its frame is deblocked by, of the stream's own `deblocking` as it went there (goTo). */
  frameDeblocking = 0;
  /** Whether its stream was smoothed as it was made, or a script smoothed this very video since. */
  private smoothable = false;
  /** framesPlayed as it was placed, or went back to an earlier frame. */
  private startedAt = 0;
  /** Whether an AVM1 script cleared it, until its next frame. */
  private blank = false;

  /** A timeline's video, of the stream `character`, whose size is its box. */
  show(character: VideoCharacter): void {
    this.character = character;
    this.boxWidth = character.width;
    this.boxHeight = character.height;
    this.smoothable = character.smoothing;
    if (character.frames.length > 0) {
      this.stream = character;
    }
  }

  get smoothing(): boolean {
    return this.character?.type === "video" ? this.character.smoothing : this.smooth;
  }

  set smoothing(value: boolean) {
    const stream = this.character;
    if (stream?.type !== "video") {
      this.smooth = value;
      return;
    }

    if (this.stream && value && !this.smoothable) {
      this.smoothable = true;
      this.pixelsChanged(false);
    }

    if (stream.smoothing === value) {
      return;
    }

    stream.smoothing = value;
    stream.embedded?.redraw();
    for (const ref of stream.views) {
      const video = ref.deref();
      if (video) {
        video.pixelsChanged(false);
      } else {
        stream.views.delete(ref);
      }
    }
  }

  /**
   * Whether its picture is drawn smoothed. All of a stream's videos tell
   * scripts the value last set on one of them, but of those that show its
   * frames one is smoothed by it only if it was made or once set so itself.
   */
  get smoothed(): boolean {
    return this.smoothing && (this.smoothable || !this.stream || this.camera !== null);
  }

  /** The camera's picture a script attached, live or the last one kept; null for none. */
  get attached(): VideoSource | null {
    return this.camera;
  }

  /** What it shows: what is attached, else its stream's frame, decoded as it is asked for. */
  get source(): VideoSource | null {
    return this.camera ?? (this.stream && embeddedVideo(this.stream).sourceOf(this));
  }

  set source(source: VideoSource | null) {
    this.camera?.views.delete(this.ref);
    this.camera = source;
    this.playedBy = null;
    source?.views.add(this.ref);

    // Only placements with an image can need redrawing when another sets smoothing.
    if (this.character?.type === "video") {
      if (source) {
        this.character.views.add(this.ref);
      } else {
        this.character.views.delete(this.ref);
      }
    }

    this.clearedVersion = -1;
    this.invalidate(CONTENT);
  }

  get picture(): VideoSource["picture"] {
    if (this.camera) {
      return this.camera.version !== this.clearedVersion ? this.camera.picture : null;
    }

    return this.blank ? null : (this.source?.picture ?? null);
  }

  /** Its place's ratio picks the frame of its stream. */
  override applyPlace(places: Places, i: number): void {
    super.applyPlace(places, i);
    if (this.stream) {
      const frame = this.ratio % this.stream.frames.length;
      if (frame !== this.frame) {
        this.goTo(this.stream, frame);
      }
    }
  }

  private goTo(stream: VideoCharacter, frame: number): void {
    // Flash filters the first picture it shows, and the first after it went back, as the
    // frame says, whatever the stream does.
    const played = framesPlayed();
    if (frame < this.frame || this.frame < 0) {
      this.startedAt = played;
    }

    this.frameDeblocking = this.startedAt === played ? 0 : stream.deblocking;
    this.frame = frame;
    this.blank = false;
    this.pixelsChanged(false);
    embeddedVideo(stream).follow(this);
  }

  override pixelsChanged(disposed: boolean): void {
    let hidden: DisplayObject | null = null;
    for (let object: DisplayObject | null = this; object; object = object.parent) {
      if (object.maskOf || object.clipDepth > 0 || disposed) {
        super.pixelsChanged(disposed);
        return;
      }
      if (!object.visible && !hidden) {
        hidden = object;
      }
    }

    if (!hidden) {
      super.pixelsChanged(disposed);
      return;
    }

    // Keep cached layers fresh if shown before another render, without waking the stage.
    this.dirty |= PIXELS;
    for (let object: DisplayObject = this; object !== hidden && object.parent; ) {
      object.parent.descendantsDirty = true;
      object = object.parent;
    }
  }

  /**
   * Adobe documents clear as clearing the image, not stopping the stream.
   * AS3's leaves a stream's frame as it is; AVM1's, `frames` too, takes it
   * away until the next one.
   */
  clear(frames = false): void {
    if (this.camera) {
      this.clearedVersion = this.camera.version;
    } else {
      this.blank = frames && this.stream !== null;
    }

    this.invalidate(CONTENT);
  }
}
