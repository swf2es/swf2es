// In Chrome since 140, in TypeScript's libraries not yet.
interface Uint8Array {
  toBase64(): string;
}

interface Uint8ArrayConstructor {
  fromBase64(text: string): Uint8Array<ArrayBuffer>;
}

// The browser build, from where the player's frame has it beside itself (prepare.ts).
declare module "*/swf2es/swf2es.js" {
  export { configure, type Swf2esPlayerElement } from "@swf2es/web";
}
