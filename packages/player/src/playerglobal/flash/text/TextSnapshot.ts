// A snapshot's search indices count authored glyphs across the container's
// direct static texts, including those on another line or in another text.
import { avm2 } from "@swf2es/runtime";
import type { Container } from "../../../display/display.js";
import type { Scripting } from "../../../scripting.js";
import { StaticTextSnapshot } from "../../../text/snapshot.js";
import { hitSnapshot, type SnapshotRecord, snapshotRuns } from "../../../text/snapshot-geometry.js";

export function textSnapshotOf(s: Scripting, container: Container): avm2.AsObject {
  const snapshot = s.rt.constructNative(s.rt.classNamed("flash.text::TextSnapshot"));
  snapshot.$snapshot = new StaticTextSnapshot(s.stage, container);
  return snapshot;
}

export function textSnapshotNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  const record: SnapshotRecord<avm2.AsObject> = (indexInRun, selected, g, m, box) =>
    s.rt.newObject([
      "indexInRun",
      indexInRun,
      "selected",
      selected,
      "font",
      g.font.name,
      "color",
      g.color >>> 0,
      "height",
      g.height / 20,
      "matrix_a",
      m.a,
      "matrix_b",
      m.b,
      "matrix_c",
      m.c,
      "matrix_d",
      m.d,
      "matrix_tx",
      box.x,
      "matrix_ty",
      box.y,
      "corner0x",
      box.x0,
      "corner0y",
      box.y0,
      "corner1x",
      box.x1,
      "corner1y",
      box.y1,
      "corner2x",
      box.x2,
      "corner2y",
      box.y2,
      "corner3x",
      box.x3,
      "corner3y",
      box.y3,
    ]);

  class TextSnapshotNatives {
    declare $snapshot: StaticTextSnapshot;

    get charCount(): number {
      return this.$snapshot.text.length;
    }

    getText(beginIndex: number, endIndex: number, includeLineEndings = false): string {
      const text = this.$snapshot.text;
      if (!this.$snapshot.owner(s.stage)) {
        return "";
      }

      // Flash includes the end character and clamps either end to an existing glyph.
      const begin = Math.max(0, Math.min(beginIndex, text.length - 1));
      const end = Math.max(begin, Math.min(endIndex, text.length - 1)) + 1;
      return this.$snapshot.read(begin, end, includeLineEndings);
    }

    getSelected(beginIndex: number, endIndex: number): boolean {
      return this.$snapshot.getSelected(s.stage, beginIndex, endIndex);
    }

    setSelected(beginIndex: number, endIndex: number, select: boolean): void {
      this.$snapshot.setSelected(s.stage, beginIndex, endIndex, select);
    }

    getSelectedText(includeLineEndings = false): string {
      return this.$snapshot.getSelectedText(s.stage, includeLineEndings);
    }

    setSelectColor(hexColor = 0xffff00): void {
      this.$snapshot.setSelectColor(s.stage, hexColor);
    }

    getTextRunInfo(beginIndex: number, endIndex: number): avm2.AsObject {
      const runs = snapshotRuns(this.$snapshot, s.stage, beginIndex, endIndex, record);
      return s.rt.array(runs);
    }

    hitTestTextNearPos(x: number, y: number, maxDistance = 0): number {
      return hitSnapshot(this.$snapshot, s.stage, x, y, maxDistance);
    }

    findText(beginIndex: number, textToFind: string | null, caseSensitive: boolean): number {
      if (textToFind == null) {
        throw s.rt.error("TypeError", 2007, "textToFind");
      }

      // Flash reads the search argument up to its first NUL.
      const nul = textToFind.indexOf("\0");
      const needle = nul < 0 ? textToFind : textToFind.slice(0, nul);
      return this.$snapshot.findText(beginIndex, needle, caseSensitive);
    }
  }

  avm2.registerNativeClass(natives, "flash.text::TextSnapshot", TextSnapshotNatives);
  return natives;
}
