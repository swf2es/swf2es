// The pages kept pictures lie in: cells taken and let go of in any order never overlap, no more pages
// are made than the budget has room for, and a page goes with the last cell in it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Cell, PicturePages } from "../../../../packages/player/dist/scene/picture-pages.js";
import type { RenderView } from "../../../../packages/player/dist/scene/view.js";

const PAGE_BYTES = 2048 * 2048 * 4;

/** A view of textures alone, and those it holds. */
function view() {
  const live = new Set<number>();
  let made = 0;
  const textures = {
    addFilled() {
      live.add(++made);
      return { id: made };
    },
    remove(id: number) {
      assert.ok(live.delete(id));
    },
  };
  return { live, view: { textures } as unknown as RenderView };
}

function overlap(a: Cell, b: Cell): boolean {
  return (
    a.page === b.page &&
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

test("cells taken and let go of at random never overlap, nor pass the budget", () => {
  const { live, view: v } = view();
  const pages = new PicturePages(v, 3 * PAGE_BYTES);
  const held: Cell[] = [];
  let seed = 7;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  let refused = 0;
  for (let i = 0; i < 6000; i++) {
    // Filled for long, then emptied, and so on.
    if (random(10) < (Math.floor(i / 1500) % 2 ? 3 : 8)) {
      const width = 1 + random(random(4) ? 90 : 512);
      const height = 1 + random(random(4) ? 90 : 512);
      const cell = pages.take(width, height);
      if (!cell) {
        refused++;
        continue;
      }

      assert.ok(cell.width >= width && cell.height >= height);
      assert.ok(cell.x + cell.width <= 2048 && cell.y + cell.height <= 2048);
      assert.ok(!held.some((other) => overlap(cell, other)));
      held.push(cell);
    } else if (held.length > 0) {
      pages.release(held.splice(random(held.length), 1)[0]);
    }

    assert.ok(live.size <= 3 && pages.bytes === live.size * PAGE_BYTES);
  }

  assert.ok(refused > 0);
  for (const cell of held) {
    pages.release(cell);
  }

  assert.equal(live.size, 0);
  assert.equal(pages.bytes, 0);
});

test("room let go of is taken again by cells of another size", () => {
  const { live, view: v } = view();
  const pages = new PicturePages(v, PAGE_BYTES);
  const small: Cell[] = [];
  for (let cell = pages.take(256, 256); cell; cell = pages.take(256, 256)) {
    small.push(cell);
  }

  assert.equal(small.length, 64);
  assert.equal(pages.take(8, 8), null);
  // One shelf emptied, but for its last cell, then with it.
  const shelf = small.filter((cell) => cell.y === 512);
  for (const cell of shelf.slice(1)) {
    pages.release(cell);
  }

  assert.equal(pages.take(100, 100), null);
  pages.release(shelf[0]);
  assert.ok(pages.take(100, 100));
  pages.clear();
  assert.equal(live.size, 0);
});
