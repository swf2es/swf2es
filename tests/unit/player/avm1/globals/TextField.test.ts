// TextField's AS2 face in node: fields a SWF places and createTextField
// makes, and their properties.
import assert from "node:assert/strict";
import { test } from "node:test";
import { traces } from "../text-fields.ts";

test("a placed field is a TextField, a broadcaster that hears itself first", async () => {
  assert.deepEqual(
    await traces([
      `trace((t.__proto__ == TextField.prototype) + " " + typeof t + " " + t);
trace(t.text + " " + t.length + " " + t.type + " " + t.getDepth() + " " + t._listeners[0]._name);`,
    ]),
    ["true object _level0.t", "Hello 5 input -16383 t"],
  );
});

test("createTextField places a field in whole pixels, which only a SWF 8 gets back", async () => {
  assert.deepEqual(
    await traces([
      `var f = createTextField("f", 5, 2.7, 3.2, 50.9, 20);
trace(f + " " + f._x + " " + f._y + " " + f._width + " " + f._height);
f._height = 3.94; trace(f._height);
trace(this.createTextField("g", 6, 0, 0, 10, 10) + " " + g.getDepth() + " " + g.text.length);`,
    ]),
    ["_level0.f 2 3 50 20", "3.9", "_level0.g 6 0"],
  );
  assert.deepEqual(await traces([`trace(createTextField("f", 5, 0, 0, 10, 10) + " " + f);`], 7), [
    "undefined _level0.f",
  ]);
});

test("text, htmlText and the field's flags read and write the field, which a script removes only at its depths", async () => {
  assert.deepEqual(
    await traces([
      `t.text = "a\\nb"; trace(escape(t.text));
t.html = true; t.multiline = true; t.htmlText = "<b>x</b>";
trace(t.text + " " + t.getTextFormat(0).bold + " " + t.html);
t.autoSize = true; trace(t.autoSize); t.autoSize = "CENTER"; trace(t.autoSize); t.autoSize = "x"; trace(t.autoSize);
t.type = "DYNAMIC"; trace(t.type); t.type = "other"; trace(t.type);
trace(t.maxChars + " " + t.restrict + " " + t.variable + " " + t.tabIndex);
t.maxChars = 4; t.restrict = ""; t.tabIndex = -4; trace(t.maxChars + " " + t.restrict + " " + t.tabIndex);
t.textColor = 0x1ff0000; trace(t.textColor + " " + t.getTextFormat().color);
t.removeTextField(); createTextField("r", 9, 0, 0, 1, 1); r.removeTextField(); trace(t + " " + r);`,
    ]),
    [
      "a%0Db",
      "x true true",
      "left",
      "center",
      "none",
      "dynamic",
      "dynamic",
      "null null null undefined",
      "4 null 4294967292",
      "16711680 16711680",
      "_level0.t undefined",
    ],
  );
});

test("plain text and htmlText assignments replace invisible carriage returns", async () => {
  assert.deepEqual(
    await traces([
      `var f = createTextField("f", 5, 0, 0, 100, 100);
f.multiline = true;
f.replaceText(0, 0, "a\\r\\nb");
trace(f.length + "/" + f.text.length);
f.htmlText = f.text;
trace(f.length + "/" + f.text.length);
f.html = true;
f.htmlText = "a\\r\\nb";
f.text = f.text;
trace(f.length + "/" + f.text.length);`,
    ]),
    ["4/3", "3/3", "3/3"],
  );
});

test("HTML assignment in SWF 7 and 8 uses the tag and scripted defaults", async () => {
  for (const version of [7, 8]) {
    const script = `
      createTextField("other", 5, 0, 0, 50, 20);
      for (var i = 0; i < 2; i++) {
        var field = i == 0 ? t : other;
        field.html = true;
        var fmt = new TextFormat();
        fmt.align = "right";
        fmt.size = 18;
        field.setNewTextFormat(fmt);
        field.htmlText = "<b>x</b>";
        trace(field.getNewTextFormat().align + " " + field.getTextFormat(0, 1).size);
      }`;
    assert.deepEqual(
      await traces([script], version),
      version === 7 ? ["left 12", "left 12"] : ["right 12", "right 18"],
    );
  }
});

test("equal plain text keeps a style sheet's original markup", async () => {
  for (const version of [7, 8]) {
    const script = `
      t.html = true;
      t.styleSheet = new TextField.StyleSheet();
      t.htmlText = "<b>x</b>";
      t.text = t.text;
      trace(t.htmlText + " " + t.getTextFormat(0, 1).bold);`;
    assert.deepEqual(await traces([script], version), ["<b>x</b> true"]);
  }
});

test("a standalone AVM1 field caps its HTML font sizes through SWF 11", async () => {
  const script = `t.html = true;
t.htmlText = "<font size='127'>a</font><font size='128'>b</font><font size='256'>c</font>";
trace(t.getTextFormat(0, 1).size + " " + t.getTextFormat(1, 2).size + " " + t.getTextFormat(2, 3).size);`;
  for (const version of [8, 11, 12]) {
    assert.deepEqual(await traces([script], version), [
      version < 12 ? "127 127 127" : "127 128 256",
    ]);
  }
});

/** Fields of "ABCD", its characters of 20 to 23 pixels, and what `show` tells of one. */
const FORMATS = `var n = 0;
function size(n) { var f = new TextFormat(); f.size = n; return f; }
function four() {
  field = createTextField("four" + n, 100 + n, 0, 0, 100, 20); n++;
  field.text = "ABCD";
  for (var i = 0; i < 4; i++) { field.setTextFormat(i, i + 1, size(20 + i)); }
}
function show(label) {
  var sizes = [];
  for (var i = 0; i < field.length; i++) { sizes.push(field.getTextFormat(i).size); }
  trace(label + ": " + field.text + " " + sizes + " " + field.getNewTextFormat().size);
}
function same() { field.setTextFormat(size(40)); field.text = field.text; show("same text"); }
`;

test("replaceText, replaceSel and a selection take and leave the default format as Flash's do", async () => {
  // Flash Player 32's.
  const edits: [number, number, string, string][] = [
    [0, 0, "x", "xABCD 12,20,21,22,23 12"],
    [0, 0, "", "ABCD 20,21,22,23 12"],
    [0, 1, "x", "xBCD 21,21,22,23 21"],
    [1, 1, "x", "AxBCD 20,21,21,22,23 20"],
    [1, 2, "x", "AxCD 20,22,22,23 20"],
    [1, 2, "", "ACD 20,22,23 20"],
    [2, 4, "xy", "ABxy 20,21,12,12 20"],
    [4, 4, "x", "ABCDx 20,21,22,23,12 20"],
    [0, 4, "xy", "xy 12,12 12"],
  ];
  assert.deepEqual(
    await traces([
      `${FORMATS}${edits
        .map(
          ([begin, end, text]) =>
            `four(); field.replaceText(${begin}, ${end}, "${text}"); show("");`,
        )
        .join("\n")}`,
    ]),
    edits.map(([, , , expected]) => `: ${expected}`),
  );

  // The selection's default, the text it has set again, and replaceSel's.
  const selections: [number, number, string, string, string][] = [
    [1, 1, "ABCD 20,21,22,23 21", "ABCD 21,21,21,21 21", "AxBCD 21,21,21,21,21 21"],
    [1, 2, "ABCD 20,21,22,23 22", "ABCD 22,22,22,22 22", "AxCD 22,22,22,22 22"],
    [4, 4, "ABCD 20,21,22,23 12", "ABCD 12,12,12,12 12", "ABCDx 12,12,12,12,12 12"],
  ];
  assert.deepEqual(
    await traces([
      `${FORMATS}${selections
        .map(
          ([begin, end]) =>
            `four(); Selection.setFocus(field); Selection.setSelection(${begin}, ${end}); show(""); same(); field.replaceSel("x"); show("");`,
        )
        .join("\n")}`,
    ]),
    selections.flatMap(([, , selected, same, replaced]) => [
      `: ${selected}`,
      `same text: ${same}`,
      `: ${replaced}`,
    ]),
  );

  // Without a selection at the start, in the default, which is the next character's from then on.
  assert.deepEqual(
    await traces([
      `${FORMATS}four(); field.replaceSel(""); show(""); field.replaceSel("x"); show(""); field.replaceSel("y"); show(""); same();
four(); field.setNewTextFormat(size(15)); same(); same();
four(); Selection.setFocus(field); Selection.setSelection(0, 0); field.replaceSel("x"); show("at 0");`,
    ]),
    [
      ": ABCD 20,21,22,23 12",
      ": xABCD 12,20,21,22,23 20",
      ": xyABCD 12,20,20,21,22,23 20",
      "same text: xyABCD 20,20,20,20,20,20 20",
      "same text: ABCD 15,15,15,15 15",
      "same text: ABCD 40,40,40,40 15",
      "at 0: xABCD 20,20,21,22,23 20",
    ],
  );
});

test("an AVM1 field's default keeps its paragraph, whatever character format an edit gives it", async () => {
  assert.deepEqual(
    await traces([
      `var f = new TextFormat(); f.align = "center"; f.leftMargin = 5; f.bullet = true; f.size = 30;
function tell(f) { trace(f.size + " " + f.align + " " + f.leftMargin + " " + f.bullet); }
t.setTextFormat(f); t.replaceText(1, 2, "x");
tell(t.getTextFormat(0)); tell(t.getTextFormat(1)); tell(t.getNewTextFormat());`,
    ]),
    ["30 center 5 true", "30 left 0 false", "30 left 0 false"],
  );
});

test("getTextFormat and setTextFormat take signed indices, and the text as their valueOf left it", async () => {
  assert.deepEqual(
    await traces([
      `${FORMATS}four();
function tell(f) { trace(f.size); }
tell(field.getTextFormat(-1)); tell(field.getTextFormat(-2, 1)); tell(field.getTextFormat(0, -1)); tell(field.getTextFormat(4294967297));
field.setTextFormat(-1, 2, size(9)); show("-1,2"); field.setTextFormat(1, -1, size(8)); show("1,-1");
field.setTextFormat({ valueOf: function () { field.text = "ABCDEFGH"; return 6; } }, size(7)); show("longer");
field.setTextFormat({ valueOf: function () { field.text = "AB"; return 3; } }, size(7)); show("shorter");
field.setTextFormat({ valueOf: function () { __op("Throw", "refused"); } }, size(6)); trace("not reached");`,
      `field = _root.four0; show("thrown");`,
    ]),
    [
      ...["null", "20", "null", "21"],
      "-1,2: ABCD 9,9,22,23 12",
      "1,-1: ABCD 9,9,22,23 12",
      "longer: ABCDEFGH 12,12,12,12,12,12,7,12 12",
      "shorter: AB 12,12 12",
      "thrown: AB 6,12 12",
    ],
  );
});

test("tags an HTML leaves open tell the text after it, and from SWF 8 a script's field's HTML too", async () => {
  const open = (version: number) =>
    traces(
      [
        `mc.createTextField("made", 1, 0, 0, 100, 100); var made = mc.made; made.html = true; t.html = true;
function tell(field) { var f = field.getTextFormat(0); var d = field.getNewTextFormat(); trace(field.text + " " + f.bold + f.size + f.align + f.url + " " + d.bold + d.size + d.align + d.url); }
function leave(field) {
  field.htmlText = "<p align='right'><b><font size='30'><a href='u'>a"; tell(field);
  field.htmlText = field.htmlText; tell(field);
  field.text = "b"; tell(field);
  field.htmlText = "c"; tell(field);
  field.htmlText = "<b>d</b>"; tell(field);
}
leave(made); leave(t);`,
      ],
      version,
    );
  // The placed field's font, size and colour are its tag's again for each HTML.
  const placed = [
    "a true30rightu true30rightu",
    // The same HTML changes nothing but the link.
    "a true30rightu true30right",
    "b true30right true30right",
  ];
  assert.deepEqual(await open(8), [
    ...placed,
    "c true30right true30right",
    "d true30right true30right",
    ...placed,
    "c false12right false12right",
    "d true12right false12right",
  ]);
  assert.deepEqual(await open(6), [
    ...placed,
    "c false12left false12left",
    "d true12left false12left",
    ...placed,
    "c false12left false12left",
    "d true12left false12left",
  ]);
});
