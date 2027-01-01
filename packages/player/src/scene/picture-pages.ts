// The textures kept pictures lie in (pictures.ts): pages of cells, in shelves as high as their
// tallest cell. A page is taken as pictures need it, up to the budget, and let go of with the last
// in it; a cell let go of leaves its room to its shelf, and a shelf's last its room to the page,
// for cells of any size.
import type { TextureHandle } from "@swf2es/render";
import type { RenderView } from "./view.js";

/** The texels a side of a page. */
const PAGE = 2048;
const PAGE_BYTES = PAGE * PAGE * 4;

interface Shelf {
  y: number;
  height: number;
  /** Where along it nothing lies, from and to in turn. */
  free: number[];
  held: number;
}

interface Page {
  handle: TextureHandle;
  /** From the top down, and the cells in them. */
  shelves: Shelf[];
  held: number;
}

export interface Cell {
  readonly page: Page;
  readonly shelf: Shelf;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A cell's side rounded up, that shelves fit many: to an eighth or so. */
function rounded(n: number): number {
  const step = n <= 64 ? 8 : n <= 128 ? 16 : n <= 256 ? 32 : 64;
  return Math.ceil(n / step) * step;
}

export class PicturePages {
  private readonly pages: Page[] = [];

  constructor(
    private readonly view: RenderView,
    private readonly budget: number,
  ) {}

  /** The bytes of texture the pages take. */
  get bytes(): number {
    return this.pages.length * PAGE_BYTES;
  }

  /** A cell for `width` by `height` texels, whatever was in it before; null for no room. */
  take(width: number, height: number): Cell | null {
    const w = rounded(width);
    const h = rounded(height);
    const pages = this.pages;
    for (let i = 0; i < pages.length; i++) {
      const cell = cellIn(pages[i], w, h);
      if (cell) {
        return cell;
      }
    }

    if (this.bytes + PAGE_BYTES > this.budget) {
      return null;
    }

    const handle = this.view.textures.addFilled(PAGE, PAGE, 0, Number.POSITIVE_INFINITY);
    const page = { handle, shelves: [], held: 0 };
    pages.push(page);
    return cellIn(page, w, h);
  }

  release(cell: Cell): void {
    const { page, shelf, x } = cell;
    page.held--;
    shelf.held--;
    if (page.held === 0) {
      this.pages.splice(this.pages.indexOf(page), 1);
      this.view.textures.remove(page.handle.id);
      return;
    }

    if (shelf.held === 0) {
      page.shelves.splice(page.shelves.indexOf(shelf), 1);
      return;
    }

    // Into the room beside it, where it meets any.
    const free = shelf.free;
    const end = x + cell.width;
    let i = 0;
    while (i < free.length && free[i] < x) {
      i += 2;
    }

    const before = i > 0 && free[i - 1] === x;
    const after = i < free.length && free[i] === end;
    if (before && after) {
      free.splice(i - 1, 2);
    } else if (before) {
      free[i - 1] = end;
    } else if (after) {
      free[i] = x;
    } else {
      free.splice(i, 0, x, end);
    }
  }

  /** Every page let go of, with what lay in it. */
  clear(): void {
    for (let i = 0; i < this.pages.length; i++) {
      this.view.textures.remove(this.pages[i].handle.id);
    }

    this.pages.length = 0;
  }
}

function cellIn(page: Page, w: number, h: number): Cell | null {
  // A shelf of its height, or the first room for one between those there are.
  const shelves = page.shelves;
  let y = 0;
  let at = -1;
  let top = 0;
  for (let i = 0; i < shelves.length; i++) {
    const shelf = shelves[i];
    if (at < 0 && shelf.y - y >= h) {
      at = i;
      top = y;
    }

    y = shelf.y + shelf.height;
    if (shelf.height !== h) {
      continue;
    }

    const free = shelf.free;
    for (let k = 0; k < free.length; k += 2) {
      if (free[k + 1] - free[k] >= w) {
        return cellOn(page, shelf, k, w);
      }
    }
  }

  if (at < 0) {
    if (PAGE - y < h) {
      return null;
    }

    at = shelves.length;
    top = y;
  }

  const shelf = { y: top, height: h, free: [0, PAGE], held: 0 };
  shelves.splice(at, 0, shelf);
  return cellOn(page, shelf, 0, w);
}

/** A cell `w` wide at the start of `shelf`'s room `k`. */
function cellOn(page: Page, shelf: Shelf, k: number, w: number): Cell {
  const { free, y, height } = shelf;
  const x = free[k];
  if (free[k + 1] - x === w) {
    free.splice(k, 2);
  } else {
    free[k] = x + w;
  }

  page.held++;
  shelf.held++;
  return { page, shelf, x, y, width: w, height };
}
