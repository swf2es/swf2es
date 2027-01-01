/**
 * Browser SWF player: display list, timeline and playerglobal (flash.*),
 * drawn by RenderView (@swf2es/player/scene). It compiles a SWF's ABCs
 * with @swf2es/codegen as the SWF loads (its JIT), or takes their modules from a
 * module cache, those the swf2es command compiled ahead of time included.
 */

export { fileAttributes } from "@swf2es/format";
export { nativeMemory } from "@swf2es/native/memory";
export { AIR_DEFINITIONS } from "./air-definitions.js";
export { Avm1 } from "./avm1/avm1.js";
export type { Avm1Type } from "./avm1/describe.js";
export type { Avm1Options } from "./avm1/options.js";
export {
  type Avm1Call,
  type Avm1Clip,
  type Avm1Global,
  type Avm1Movie,
  type Avm1Object,
  avm1Controls,
} from "./avm1/page.js";
export type { ImageDecoding } from "./bitmap/images.js";
export { type Certificate, type CertificateName, MAX_CERTIFICATE_BYTES } from "./certificates.js";
export {
  Container,
  DisplayObject,
  displayFor,
  instantiate,
  MovieClip,
  ShapeObject,
  VideoObject,
} from "./display/display.js";
export { type Path, type ShapeLayer, shapeLayers } from "./display/shapes.js";
export { type Character, type Library, readLibrary, type Timeline } from "./display/timeline.js";
export {
  browserFileHost,
  type FileFilter,
  type FileHost,
  filtersGreyOutFiles,
  type SaveFile,
  type SelectedFile,
} from "./files.js";
export type {
  AirApplication,
  AirScreen,
  AirWindow,
  AllowNetworking,
  CachedModule,
  CameraCapture,
  CameraEvents,
  CameraMode,
  CameraPicture,
  CaptureDevice,
  CaptureHost,
  CaptureKind,
  CapturePermission,
  CertificateStatus,
  ClipboardHost,
  ClipboardText,
  Drawer,
  EncryptedStoreHost,
  ExternalInterfaceHost,
  FetchHost,
  FetchProgress,
  FetchPurpose,
  FetchRequest,
  FetchResult,
  FileStat,
  FileSystemHost,
  FullScreenHost,
  JpegXrDecode,
  MemoryUsage,
  MicrophoneCapture,
  MicrophoneEvents,
  MicrophoneMode,
  ModuleCache,
  Navigate,
  OpenedPage,
  OpenPage,
  PlatformCapabilities,
  ScreenCapabilities,
  SecureSocketEvents,
  SecureSocketHost,
  SecureSocketOptions,
  SharedObjectStorage,
  SocketCertificate,
  SocketEndpoints,
  SocketEvents,
  SocketHost,
  SocketOptions,
  SocketTransport,
  WebSocketEvents,
  WebSocketFailure,
  WebSocketHost,
  WebSocketTransport,
  WindowBounds,
  WorkerHost,
  WorkerThread,
} from "./hosts.js";
export {
  AMF3_KEY,
  browserClipboard,
  browserMemory,
  defaultStorage,
  globalWebSocketHost,
} from "./hosts.js";
export { bindActivation } from "./input/activation.js";
export type { MenuItem } from "./input/context-menu.js";
export type { FocusHighlight } from "./input/focus-highlight.js";
export { bindKeyboard, type Keyboard, type KeyState } from "./input/keyboard.js";
export type { Pointer, PointerState } from "./input/pointer.js";
export { bindTextInput, type TextInput } from "./input/text-input.js";
export { LocalConnections } from "./localconnection.js";
export type { AudioHost } from "./media/audio.js";
export type { MediaCodecs } from "./media/codecs.js";
export { type VideoPicture, VideoSource } from "./media/video.js";
export { Player } from "./player.js";
export { responseBytes } from "./responses.js";
export type { FillTessellator } from "./scene/fills.js";
/**
 * Internal to swf2es and no part of its API: it may change or go in any
 * version. @swf2es/web scripts ActionScript 3 movies with it, and takes it
 * from here, as a page's import map names it. Not marked for the compiler to
 * strip, as that package is compiled against it.
 */
export * as scriptHandles from "./script-handles.js";
export type { ApiVersionOption } from "./scripting/api-version.js";
export {
  airLibrary,
  builtinLibrary,
  playerglobalLibrary,
  Scripting,
} from "./scripting.js";
export type { StageLayout, StageScaleMode } from "./stage.js";
export {
  canvasFonts,
  type DeviceFontBox,
  type DeviceFontCanvas,
  type DeviceFontMetrics,
  type DeviceFontProvider,
} from "./text/device-fonts.js";
export type { FromWorker, ToWorker, WorkerInit } from "./workers/protocol.js";
