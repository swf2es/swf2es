// The saves of a player's movie, as the worker keeps them: among its site's, or in a box of the
// movie's own, once another site's SWF was let in that may read what the movie does.
//
// Which of the two is settled for good, as the SWF comes before the movie looks for its saves on
// one visit and after it on the next: a movie that has a box is given that from the start; one
// that was given a save its site had, or saved among those and was left, keeps to them, and such
// SWFs are kept from it.
import { askWorker, DELETED, type GivenMovie, type Movie, type Saved } from "../shared/messages.ts";
import type { Given, ToPlayer } from "./messages.ts";

const givenBy = ({ saves, others }: Saved): Given => ({
  saves: saves.map(([key, bytes]) => [key, Uint8Array.fromBase64(bytes)]),
  others,
});

export class MovieSaves {
  readonly #movie: GivenMovie;
  readonly #tell: (message: ToPlayer) => void;
  /** Whether what the movie saves outlives the player. */
  isKept = true;
  #isBox = false;
  /** Whether the movie has what its site had saved before this visit. */
  #hasSites = false;
  /** What it saved among its site's on this visit. */
  readonly #own = new Set<string>();
  #parted = Promise.withResolvers<void>();
  #parting: Promise<boolean> | null = null;

  constructor(movie: Movie, tell: (message: ToPlayer) => void) {
    this.#movie = { ...movie, deletions: 0 };
    this.#tell = tell;
  }

  /** Those that the player is to have; none are kept where they cannot be read, to write over none. */
  async read(): Promise<Given | undefined> {
    try {
      const saved = await askWorker({ kind: "saves", movie: this.#movie });
      this.#movie.deletions = saved.deletions;
      this.#isBox = saved.place === "box";
      this.#hasSites = saved.place === "site";
      return givenBy(saved);
    } catch (error) {
      console.warn("swf2es: saves could not be read, so new ones are not kept:", error);
      this.isKept = false;
    }
  }

  save(key: string, bytes: Uint8Array | null): void {
    if (!this.isKept) {
      return;
    }

    if (!this.#isBox) {
      this.#own.add(key);
    }

    const movie = this.#movie;
    askWorker({ kind: "save", movie, isBox: this.#isBox, key, bytes: bytes?.toBase64() ?? null })
      .catch(String)
      .then((why) => {
        if (why && this.isKept) {
          console.warn("swf2es: a save could not be kept:", why);
          // Nor will another be, which the player goes on to send.
          this.isKept = why !== DELETED;
        }
      });
  }

  /** The movie is about to be given a save that its site had. */
  readsSites(): void {
    // A player that has let go of them has none to give.
    if (!this.#isBox && !this.#hasSites) {
      this.#hasSites = true;
      askWorker({ kind: "keeps-site", movie: this.#movie }).catch(() => {});
    }
  }

  /** The player has let go of its site's, or said that it was given some. */
  parted(): void {
    this.#parted.resolve();
  }

  /** Has the movie's saves in its box from here on. False where it has its site's. */
  keepApart(): Promise<boolean> {
    this.#parting ??= this.#part();
    return this.#parting;
  }

  async #part(): Promise<boolean> {
    if (this.#isBox || !this.isKept || this.#hasSites) {
      return !this.#hasSites;
    }

    this.#tell({ kind: "part" });
    await this.#parted.promise;
    // It was given one as it was asked.
    if (this.#hasSites) {
      return false;
    }

    // At once, for what it saves meanwhile.
    this.#isBox = true;
    try {
      const saved = await askWorker({ kind: "box", movie: this.#movie, keys: [...this.#own] });
      this.#tell({ kind: "box", given: givenBy(saved) });
    } catch (error) {
      console.warn("swf2es: the movie's saves could not be kept apart:", error);
      this.isKept = false;
    }

    return true;
  }
}
