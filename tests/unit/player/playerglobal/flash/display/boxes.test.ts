// Sizes and bounds of turned objects within turned ones: AIR's traces of
// Boxes.as as the application's content, which Flash Player 32's are but
// for the last bits of three concatenatedMatrix and of nothing's bounds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../../../../as3-traces.ts";

test("a turned object is as wide as what it holds, and its bounds elsewhere are its own box's", {
  skip,
}, async () => {
  assert.deepEqual(await as3Traces(import.meta.url, "Boxes"), [
    "square size 28 28 own -10 -10 20 20",
    "square parent -8.85 -6.3 28 28 far 23.95 -12.05 23.000000000000004 27.75",
    "square pixels 21 8 28 28 matrix 0.8000000715255737 0.6000000834465027 -0.6000000834465027 0.8000000715255737 35.25 22.75",
    "back size 24.8 24.8 own -8.85 -6.3 28 28",
    "back parent -9.35 -16.9 39.2 39.2 far 20.95 -17.3 29.05 38.3",
    "back pixels 21 8 28 28 matrix 1.0000001192092896 0 0 1.0000001192092896 30 15",
    "above size 28 28 own -2.1 -9.7 24.8 24.799999999999997",
    "above parent 18 5.15 34.75 34.7 far 20.25 -17 30.450000000000003 37.65",
    "above pixels 18 5 35 35 matrix 0.6000000238418579 0.8000000715255737 -0.8000000715255737 0.6000000238418579 31.25 12.75",
    "two size 30.7 39.4 own -8.85 -20.6 42.25 42.3",
    "two parent -20.8 -36.85 59.2 59.150000000000006 far 18.25 -36.85 43.85 57.85",
    "two pixels 21 -5 43 43 matrix 1.0000001192092896 0 0 1.0000001192092896 30 15",
    "width set size 43.85 73 own -8.85 -20.6 42.25 42.3",
    "width set parent -26.05 -63.4 84.35 92.75 far 10.75 -47.85 79.5 71.75",
    "width set pixels 12 -5 85 43 matrix 1.9935975074768066 -0.0007903575897216797 0.0003906339406967163 0.9996917843818665 30 15",
    "height set size 81.1 41.15 own -2.55 -50.85 43.849999999999994 73",
    "height set parent 13.05 -18.25 81.55 76.5 far 16.65 -51.35 68.05000000000001 88.95",
    "height set pixels 13 -18 82 77 matrix 0.5994415283203125 0.7999267578125 -0.75732421875 0.5675201416015625 31.25 12.75",
    "nothing size 0 0 own 0 0 0 0",
    "nothing parent -1342173.75 9395244.95 0 0 far -265230 10259248.55 0 0",
    "nothing pixels 36 18 0 0 matrix 1.175330638885498 0.8146924376487732 -1.524560570716858 0.547345757484436 36.25 18.75",
    "with nothing size 43.85 73 own -8.85 -20.6 42.25 42.3",
    "with nothing parent -26 -63.4 84.3 92.75 far 10.9 -44.8 78.19999999999999 67.3",
    "with nothing pixels 12 -6 83 44 matrix 1.924846887588501 0.05093887448310852 0.02552807331085205 0.9801614284515381 30.25 14.75",
    "bitmap size 20 22 own 0 0 20 10",
    "bitmap parent -4.7 -40.4 20 22 far 44.9 -38.95 9.149999999999999 21.050000000000004",
    "bitmap pixels 63 -7 0 0 matrix -0.2461944818496704 0.9339722394943237 -0.9339478015899658 -0.2994292974472046 63.75 -7.5",
    "off the list size 43.85 73 own -8.85 -20.6 42.25 42.3",
    "off the list parent null far -20.15 -83.8 63.699999999999996 101.8",
    "off the list pixels -130 -317 422 464 matrix 5.977630615234375 -7.9767608642578125 3.99993896484375 2.9975128173828125 5.25 11",
    "a third 0.33333333333333326 0.3333282470703125",
  ]);
});
