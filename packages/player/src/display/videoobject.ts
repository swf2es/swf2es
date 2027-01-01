import { embeddedVideo, framesPlayed } from "../media/embedded-video.js";
import type { VideoSource } from "../media/video.js";
import { CONTENT, DisplayObject, PIXELS } from "./displayobject.js";
import type { Places } from "./places.js";
import type { VideoCharacter } from "./timeline.js";

const NO_SIZE = { width: 0, height: 0 };

/** Video's display box is independent of the attached frame's dimensions. */
export class VideoObject extends DisplayObject {
  boxWidth = 320;
  boxHeight = 240;
  private smooth = false;
  private camera: VideoSource | null = null;
  /** The last picture of what was attached before, which shows until there is another, where that is kept. */
  private still: VideoSource | null = null;
  /** The size of the last picture of a stream's it showed, which scripts see until another is attached. */
  private lastSize: { readonly width: number; readonly height: number } | null = null;
  /** What scripts have of the stream attached, which lives as long as this shows it; null for none. */
  playedBy: object | null = null;
  /** The attached source's picture that clear() took away, or a frame of its stream came over. */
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
  /** Whether its stream's frame is not shown, until the next one: an AVM1 script cleared it, or a NetStream was taken off. */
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

  /** What a script attached, live or the last picture kept of it; null for none. */
  get attached(): VideoSource | null {
    return this.camera;
  }

  /** Whether the picture of what is attached is the one to show. */
  private get live(): boolean {
    const { camera } = this;
    return !!camera?.picture && camera.version !== this.clearedVersion;
  }

  /**
   * What it shows: the picture of what is attached, or, until that has one,
   * the last one kept or its stream's frame, decoded as it is asked for.
   */
  get source(): VideoSource | null {
    if (this.live || !(this.still || this.stream)) {
      return this.camera;
    }

    return this.still ?? (this.stream && embeddedVideo(this.stream).sourceOf(this));
  }

  set source(source: VideoSource | null) {
    this.camera?.views.delete(this.ref);
    this.camera = source;
    this.still = null;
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

  /**
   * The pictures of the NetStream's `source` shown from now on, null for
   * none. Of what was attached the last picture stays until the first one
   * of `source` where it `keeps` it (keepsPicture); else nothing is shown
   * till then, but for a frame of its own stream that no picture was shown
   * over.
   */
  play(source: VideoSource | null, keeps: boolean): void {
    const { camera, live } = this;
    if (camera?.picture) {
      const { width, height } = camera.picture;
      this.lastSize = { width, height };
    }

    let still: VideoSource | null = null;
    // A source that has a picture already, the same one again too, shows that.
    if (keeps && !source?.picture) {
      still = live ? (camera as VideoSource).snapshot() : this.still;
    }

    this.source = source;
    this.still = still;
    this.blank ||= live && !keeps && this.stream !== null;
  }

  get picture(): VideoSource["picture"] {
    if (this.live) {
      return (this.camera as VideoSource).picture;
    }

    return (
      this.still?.picture ?? (this.blank || !this.stream ? null : (this.source?.picture ?? null))
    );
  }

  /**
   * Its picture's size as scripts see it: that of what is attached, though
   * it has no picture yet, else of the last one it showed, shown still or not.
   */
  get pictureSize(): { readonly width: number; readonly height: number } {
    return this.camera ?? this.lastSize ?? this.source ?? NO_SIZE;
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
    this.lastSize = null;
    // What is attached shows again with its next picture.
    this.still = null;
    this.clearedVersion = this.camera?.version ?? -1;
    this.pixelsChanged(false);
    embeddedVideo(stream).follow(this);
  }

  override pixelsChanged(disposed: boolean): void {
    if (this.live) {
      // What is attached has its first picture: the last one before it is done with.
      this.still = null;
    }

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
    this.blank = this.stream !== null && (frames || this.camera !== null);
    this.clearedVersion = this.camera?.version ?? -1;
    this.still = null;
    this.invalidate(CONTENT);
  }
}
