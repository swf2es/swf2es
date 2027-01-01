// What a host gives an AVM1 movie as it makes one: where its output, its
// requests, its sounds and its files go, what the player that loaded it
// shares with it, and how it plays.
import type { ImageDecode, ImageDecoding } from "../bitmap/images.js";
import type { HostClock } from "../clock.js";
import type { DisplayObject } from "../display/display.js";
import type { FileHost } from "../files.js";
import type {
  AllowNetworking,
  CaptureHost,
  ClipboardHost,
  Drawer,
  ExternalInterfaceHost,
  FetchHost,
  FullScreenHost,
  JpegXrDecode,
  ModuleCache,
  OpenPage,
  PlatformCapabilities,
  ScreenCapabilities,
  SharedObjectStorage,
  SocketHost,
} from "../hosts.js";
import type { LocalConnections } from "../localconnection.js";
import type { AudioHost } from "../media/audio.js";
import type { CaptureSession } from "../media/capture-session.js";
import type { MediaCodecs } from "../media/codecs.js";
import type { SharedMixer } from "../media/sounds.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import type { ShownOn } from "./clip-native.js";
import type { Avm1Navigate } from "./host.js";
import type { RepeatOptions } from "./repeat.js";

/** A player's renderer, and the redraws its AVM1 movies ask between frames. */
export interface Drawing {
  /** The host's renderer for BitmapData.draw and printing. */
  drawer: Drawer | null;
  /** How often updateAfterEvent, or a key a button took, has asked for one. */
  redraws: number;
}

export interface Avm1Options extends RepeatOptions {
  /** The LocalConnection registry shared with other VMs of this player. */
  localConnections?: LocalConnections;
  /**
   * Where its LocalConnection deliveries wait: an AS3 host's queue for a
   * movie its Loader holds (HostEvents.deferLocal); its network's, for the next
   * frame, by default.
   */
  deferLocal?: (deliver: () => void) => void;
  /**
   * Where trace's text goes, as it is, the console's log by default: a
   * "\r" in it breaks Flash's log's line as a "\n" does.
   */
  print?: (line: string) => void;
  /**
   * Where the player's warnings go, as Scripting's: a load that brought
   * nothing, a SWF stopped at actions no player can read. The console's
   * warn by default.
   */
  warn?: (message: string) => void;
  /** An error a block threw that nothing caught: the console's by default. The SWF plays on. */
  onUncaught?: (error: unknown) => void;
  /** The SWF's URL, which `_url` gives. */
  url?: string;
  /**
   * The SWF's flashvars, as a page's FlashVars give them: variables of its
   * root before its first frame, after its URL's query, whose names they
   * override, as AS3's loaderInfo.parameters.
   */
  parameters?: Readonly<Record<string, string>>;
  /**
   * The real clock, in ms, getTimer's and the timers' time: performance's
   * by default. With null they go by the frames, each a frame's duration
   * on, as the tests have them.
   */
  realTime?: (() => number) | null;
  /** With a real clock, the time an AS3 player's timers go by, for a movie it loads (clock.ts). */
  hostClock?: HostClock;
  /** The script timeout in seconds where the SWF sets none: Flash's 15 by default. */
  scriptTimeout?: number;
  /** Where SharedObject keeps its .sol files: the browser's localStorage by default, AS3's own. */
  storage?: SharedObjectStorage;
  /** What plays the timeline's sounds and Sound's: the browser's Web Audio by default; null for none. */
  audio?: AudioHost | null;
  /** What decodes a NetStream's H.264 and AAC: the browser's WebCodecs by default, null for nothing. */
  codecs?: MediaCodecs | null;
  /** Device text measurement and rendering. The browser uses its canvas by default. */
  deviceFonts?: DeviceFontProvider;
  /**
   * Where System.setClipboard's text and a field's copies go: the browser's
   * clipboard by default, null for none but the movie's own.
   */
  clipboard?: ClipboardHost | null;
  /** The host's full screen, which Stage.displayState asks for; none by default, and it stays "normal". */
  fullScreen?: FullScreenHost | null;
  /** Without a host, Camera.get() and Microphone.get() return null. */
  capture?: CaptureHost | null;
  /** A movie loaded by AS3 shares its player's device list. */
  captureSession?: CaptureSession;
  /** The mixer of the AS3 player that loaded the movie, which its sounds play under; its own without one. */
  mixer?: SharedMixer;
  /** What keeps the quality of the AS3 player that loaded the movie, which _quality reads and sets; its own without one. */
  quality?: { quality: string };
  /** The stage of the AS3 player that loaded the movie, and its main SWF's root; its own without one. */
  shownOn?: ShownOn;
  /** What a loaded movie draws and prints with, the AS3 player's; its own without one. */
  drawing?: Drawing;
  /** The objects the AS3 player that loaded the movie scrolls as it next renders; its own without one. */
  scrolled?: Set<DisplayObject>;
  /**
   * fscommand's commands, as a plug-in passed them to its page. Without
   * one, "quit" stops the SWF after its frame, as a projector quits and
   * as Ruffle's test harness ends a test, and the rest are dropped.
   * `callers` is the calling SWF's URL, or every URL of a SWF that has had
   * code where the caller cannot be told, as Scripting's: a host that
   * checks them lets the command through only if all pass.
   */
  fsCommand?: (command: string, args: string, callers: string[]) => void;
  /**
   * Opens getURL's pages: the browser's navigation by default (hosts.ts's
   * browserNavigate), null for none.
   */
  navigate?: Avm1Navigate | null;
  /** Opens that default's pages, in place of window.open. */
  openPage?: OpenPage;
  fileHost?: FileHost | null;
  /**
   * What XML, LoadVars and loadVariables load by, the same fetch AS3's
   * URLLoader goes through; without one, every load fails as a missing
   * file does.
   */
  fetch?: FetchHost;
  /** XMLSocket's TCP, AS3's Socket's host; without one, every connect fails with onConnect(false). */
  socket?: SocketHost;
  /** Where relative URLs resolve, as a page's `base` parameter has it: the SWF's URL by default. */
  base?: string;
  /** System.capabilities' and `$version`'s platform, AS3's Capabilities' where AS3 loaded the SWF. */
  platform?: Partial<PlatformCapabilities>;
  /** System.capabilities' screen, AS3's where AS3 loaded the SWF. */
  screenCapabilities?: Partial<ScreenCapabilities>;
  /** System.capabilities.isDebugger: AS3's runtime's where AS3 loaded the SWF, else false. */
  debugger?: boolean;
  /**
   * Whether `print` also writes the warnings Flash Player's debug
   * projector writes to its log among the traces: "Warning: Uncaught
   * exception, " and the value's text for a throw nothing caught, which
   * ends the block or call silently in the release player and in adl
   * (measured in Flash Player 32). False by default.
   */
  warnings?: boolean;
  /**
   * System.security.sandboxType, as the host placed the SWF: "remote" by
   * default, a web page's; a local SWF's "localWithFile" or
   * "localWithNetwork" by its FileAttributes, as AS3's Scripting has it.
   */
  sandboxType?: string;
  /** Takes the URLs System.security.loadPolicyFile names, as AS3's Scripting does its own. */
  loadPolicyFile?: (url: string) => void;
  /** Whether XML.send, which sends without a window, sends: true by default. */
  sendToUrl?: boolean;
  /**
   * What the SWF may reach: "all" by default. Under "internal" its getURL,
   * sends and fscommand do nothing; under "none" neither do its loads, and
   * its connections, sockets and SharedObjects are refused, false or null,
   * with no error, as Flash's AVM1 has them.
   */
  allowNetworking?: AllowNetworking;
  /**
   * What decodes the images loadMovie brings, and those in the SWFs it
   * loads: the browser's by default, or Wuffs' where there is none
   * (images.ts' decodeImage).
   */
  decodeImage?: ImageDecode | null;
  /** When its SWFs' images are decoded, as Scripting's `imageDecoding`: "load" by default. */
  imageDecoding?: ImageDecoding;
  /** Decodes the large JPEG XR files loadMovie brings on threads of the host's, as Scripting's. */
  decodeJpegXr?: JpegXrDecode | null;
  /**
   * The page's ExternalInterface, as AS3's Scripting takes it; without
   * one, ExternalInterface is unavailable. AVM1's callbacks answer the
   * page's XML invocations whatever arguments come with them.
   */
  externalInterface?: ExternalInterfaceHost;
  /**
   * Where the SWF's module may be, and those of the SWFs it loads and
   * imports, as the swf2es command compiles them ahead of time
   * (player-hosts' precompiledModules): each asked for by its key before
   * the SWF's first frame's actions, and imported or evaluated in place of
   * compiling its blocks as they run. Without one, or for a SWF it does not
   * hold, they compile as they run. Nothing is stored in it.
   */
  moduleCache?: ModuleCache | null;
}
