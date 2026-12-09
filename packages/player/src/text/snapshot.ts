// TextSnapshot captures the glyphs for indexing and resolves live text for selection.
import { avm2 } from "@swf2es/runtime";
import { Container, StaticTextObject } from "../display/display.js";
import { CONTENT } from "../display/displayobject.js";

interface SnapshotSpan {
  start: number;
  end: number;
  firstBreak: number;
  target: string | number;
}

/** Flash subtracts one from an exclusive end as a signed 32-bit integer. */
export function snapshotRangeEnd(end: number): number {
  return end === -0x80000000 ? 0x80000000 : end;
}

export class StaticTextSnapshot {
  readonly valid: boolean = true;
  readonly text: string;
  readonly spans: SnapshotSpan[] = [];
  private lower?: string;
  private readonly path: (string | number)[] | null;
  private indices?: Map<string | number, number>;

  constructor(
    root: Container | null,
    container: Container,
    private readonly byDepth = false,
  ) {
    let top: Container | null = container;
    while (top && top !== root) {
      top = top.parent;
    }

    const attached = top !== null;
    let text = "";

    for (const child of container.children) {
      if (!(child instanceof StaticTextObject)) {
        continue;
      }

      const placed = child.glyphs;
      if (byDepth && placed.text === null) {
        // AS2 stops at the first unreadable text, after clearing earlier selections.
        this.valid = false;
        break;
      }

      const start = text.length;
      let firstBreak = -1;
      if (placed.text?.length === placed.glyphs.length) {
        text += placed.text;
      } else {
        // StaticText.text inserts line feeds at pen moves. Search indices only count glyphs.
        const firstY = placed.glyphs[0]?.y;
        for (const { glyph, y } of placed.glyphs) {
          if (firstBreak < 0 && y !== firstY) {
            firstBreak = text.length;
          }

          text += String.fromCharCode(glyph.code);
        }
      }

      // Even an off-stage snapshot clears the selection seen by earlier snapshots.
      if (placed.selected) {
        placed.selected = undefined;
        placed.selectedCount = 0;
        child.invalidate(CONTENT);
      }

      placed.selectColor = undefined;
      if (attached && text.length > start && (!byDepth || child.depth !== null)) {
        this.spans.push({
          start,
          end: text.length,
          firstBreak,
          target: byDepth && child.depth !== null ? child.depth : child.name,
        });
      }
    }

    let path: (string | number)[] | null = null;
    if (this.spans.length) {
      path = [];
      for (let o: Container | null = container; o && o !== root; o = o.parent) {
        if (byDepth && o.depth === null) {
          path = null;
          break;
        }

        path.push(byDepth && o.depth !== null ? o.depth : o.name);
      }
    }

    this.path = path;
    this.text = text;
  }

  owner(root: Container | null): Container | null {
    const path = this.path;
    if (!path) {
      return null;
    }

    let owner = root;
    for (let i = path.length - 1; owner && i >= 0; i--) {
      const key = path[i];
      if (typeof key === "number") {
        const child = owner.depths.get(key);
        owner = child instanceof Container ? child : null;
        continue;
      }

      let child: Container | null = null;
      for (const candidate of owner.children) {
        if (candidate.name === key) {
          child = candidate instanceof Container ? candidate : null;
          break;
        }
      }

      owner = child;
    }

    return owner;
  }

  /** AS2 follows depths. AS3 resolves the first child of each captured name in one walk. */
  liveOwner(root: Container | null): Container | null {
    const owner = this.owner(root);
    if (!owner || this.byDepth) {
      return owner;
    }

    this.indices ??= new Map();
    const indices = this.indices;
    for (const span of this.spans) {
      indices.set(span.target, -1);
    }

    for (let i = 0; i < owner.children.length; i++) {
      const name = owner.children[i].name;
      if (indices.get(name) === -1) {
        indices.set(name, i);
      }
    }

    return owner;
  }

  textAt(owner: Container, span: SnapshotSpan): StaticTextObject | null {
    const object =
      typeof span.target === "number"
        ? owner.depths.get(span.target)
        : owner.children[this.indices?.get(span.target) ?? -1];
    return object instanceof StaticTextObject ? object : null;
  }

  findText(from: number, needle: string, caseSensitive: boolean): number {
    if (!needle || from < 0 || from >= this.text.length) {
      return -1;
    }

    if (caseSensitive) {
      return this.text.indexOf(needle, from);
    }

    // Flash maps one UTF-16 unit to one unit, preserving the captured glyph indices.
    this.lower ??= avm2.lowerCase(this.text);
    return this.lower.indexOf(avm2.lowerCase(needle), from);
  }

  read(begin: number, end: number, includeLineEndings: boolean): string {
    const text = this.text;
    if (!includeLineEndings) {
      return text.slice(begin, end);
    }

    let result = "";
    for (const span of this.spans) {
      const from = Math.max(begin, span.start);
      const to = Math.min(end, span.end);
      if (from >= to) {
        continue;
      }

      // At the first pen move to another baseline, adl appends a newline
      // if the range stops there. A range crossing it omits that text.
      if (from < span.firstBreak && to > span.firstBreak) {
        continue;
      }

      if (result) {
        result += "\n";
      }

      result += text.slice(from, to);
      if (to === span.firstBreak) {
        result += "\n";
      }
    }

    return result;
  }

  getSelected(root: Container | null, beginIndex: number, endIndex: number): boolean {
    const owner = this.liveOwner(root);
    if (!owner) {
      return false;
    }

    const begin = Math.max(0, Math.min(this.text.length - 1, beginIndex));
    const end = Math.max(begin + 1, snapshotRangeEnd(endIndex));
    for (const span of this.spans) {
      const bits = this.textAt(owner, span)?.glyphs.selected;
      if (bits && begin < span.end && span.start < end) {
        const to = Math.min(end, span.end) - span.start;
        for (let i = Math.max(0, begin - span.start); i < to; i++) {
          if (bits[i]) {
            return true;
          }
        }
      }
    }

    return false;
  }

  setSelected(root: Container | null, beginIndex: number, endIndex: number, select: boolean): void {
    const owner = this.liveOwner(root);
    if (!owner) {
      return;
    }

    const begin = Math.max(0, Math.min(this.text.length - 1, beginIndex));
    const end = Math.max(begin + 1, snapshotRangeEnd(endIndex));
    for (const span of this.spans) {
      const from = Math.max(begin, span.start) - span.start;
      const to = Math.min(end, span.end) - span.start;
      const object = this.textAt(owner, span);
      if (!object || from >= to) {
        continue;
      }

      const placed = object.glyphs;
      const length = span.end - span.start;
      // A writer with a different captured length starts a new selection.
      if (placed.selected && placed.selected.length !== length) {
        placed.selected = undefined;
        placed.selectedCount = 0;
        object.invalidate(CONTENT);
      }

      if (!select && !placed.selected) {
        continue;
      }

      placed.selected ??= new Uint8Array(length);
      const bits = placed.selected;
      const value = select ? 1 : 0;
      let changed = 0;
      for (let i = from; i < to; i++) {
        if (bits[i] !== value) {
          bits[i] = value;
          changed++;
        }
      }

      if (changed) {
        placed.selectedCount = (placed.selectedCount ?? 0) + (select ? changed : -changed);
        if (!placed.selectedCount) {
          placed.selected = undefined;
        }

        object.invalidate(CONTENT);
      }
    }
  }

  getSelectedText(root: Container | null, includeLineEndings = false): string {
    const owner = this.liveOwner(root);
    if (!owner) {
      return "";
    }

    let result = "";
    for (const span of this.spans) {
      const layout = this.textAt(owner, span)?.glyphs;
      const bits = layout?.selected;
      const first = bits?.indexOf(1) ?? -1;
      if (!layout || !bits || first < 0 || first >= span.end - span.start) {
        continue;
      }

      if (includeLineEndings && result) {
        result += "\n";
      }

      for (let i = first; i >= 0 && i < span.end - span.start; i = bits.indexOf(1, i + 1)) {
        if (!includeLineEndings) {
          result += this.text[span.start + i];
          continue;
        }

        // With line endings Flash reads the current glyph, even when a
        // different static text now has the captured instance name.
        const index = Math.min(i, layout.glyphs.length - 1);
        const glyph = layout.glyphs[index];
        if (glyph) {
          result += String.fromCharCode(glyph.glyph.code);
          if (layout.glyphs[index + 1] && glyph.y !== layout.glyphs[index + 1].y) {
            result += "\n";
          }
        }
      }
    }

    return result;
  }

  setSelectColor(root: Container | null, hexColor = 0xffff00): void {
    const owner = this.liveOwner(root);
    if (!owner) {
      return;
    }

    const color = (0xff000000 | hexColor) >>> 0;
    for (const span of this.spans) {
      const object = this.textAt(owner, span);
      if (!object) {
        continue;
      }

      const placed = object.glyphs;
      if (placed.selectColor !== color) {
        placed.selectColor = color;
        if (placed.selected) {
          object.invalidate(CONTENT);
        }
      }
    }
  }
}
