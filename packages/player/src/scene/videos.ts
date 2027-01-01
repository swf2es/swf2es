import type { TextureHandle, Textures } from "@swf2es/render";
import type { VideoSource } from "../media/video.js";

/** A source's texture, and the picture it was last set from. */
interface Shown {
  handle: TextureHandle;
  version: number;
  picture: NonNullable<VideoSource["picture"]>;
}

/** Each source uploads once per changed frame, shared by its Videos in this view. */
export class Videos {
  private readonly known = new WeakMap<VideoSource, Shown>();

  constructor(private readonly textures: Textures) {}

  texture(source: VideoSource): TextureHandle | null {
    const picture = source.picture;
    if (!picture) {
      return null;
    }

    let entry = this.known.get(source);
    if (!entry || !this.textures.alive(entry.handle)) {
      entry = { handle: this.add(source, picture), version: source.version, picture };
      this.known.set(source, entry);
    } else if (entry.version !== source.version || entry.picture !== picture) {
      const { width, height } = picture;
      if ("pixels" in picture) {
        this.textures.set(entry.handle.id, width, height, picture.pixels);
      } else {
        this.textures.setSource(entry.handle.id, width, height, picture.image);
      }

      entry.version = source.version;
      entry.picture = picture;
    }

    this.textures.use(entry.handle.id);
    return entry.handle;
  }

  private add(source: VideoSource, picture: NonNullable<VideoSource["picture"]>): TextureHandle {
    const { width, height } = picture;
    if (!("pixels" in picture)) {
      return this.textures.addSource(width, height, picture.image);
    }

    // The CPU's drawer reads them too, which it cannot a host's image.
    const handle = this.textures.add(width, height, picture.pixels);
    this.textures.provide(handle.id, () => {
      const now = source.picture;
      return now && "pixels" in now ? now.pixels : null;
    });
    return handle;
  }
}
