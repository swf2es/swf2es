// `@swf2es/player/text`: how the player lays out a text field, for a program
// that makes SWFs and has to know the size a text will take in it
// (docs/guide.md, "Measure text as the player does").
export type { DeviceFontProvider } from "./device-fonts.js";
export { cssFont, type DeviceMetrics, deviceMetrics, FontSet } from "./fonts.js";
export {
  GUTTER,
  type LaidChar,
  type LayoutField,
  type Line,
  layoutText,
  type TextLayout,
  TWIPS,
} from "./layout.js";
export { type CharFormat, DEFAULT_FORMAT } from "./text.js";
