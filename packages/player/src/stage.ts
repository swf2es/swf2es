// Stage settings shared by Flash natives and the host that places its view.
import type { StageFullScreen } from "./full-screen.js";

export type StageScaleMode = "showAll" | "noScale" | "noBorder" | "exactFit";

/** A stage as the host that shows it lays it out: an AS3 movie's, or an AVM1 movie's own. */
export interface StageLayout {
  readonly stageScaleMode: StageScaleMode;
  readonly stageAlign: string;
  /** A host updates placement synchronously before the script that asks for it goes on. */
  onStageLayout: (() => void) | null;
  readonly fullScreen: StageFullScreen;
  /** Embedding defaults apply until ActionScript sets the corresponding property. */
  setStageDefaults(scaleMode: StageScaleMode, align: string): void;
  /** The host's visible size in noScale, the authored size in other modes. */
  resizeStage(width: number, height: number): void;
}

export function stageAlignment(value: string): string {
  const input = value.toUpperCase();
  return `${input.includes("T") ? "T" : ""}${input.includes("B") ? "B" : ""}${input.includes("L") ? "L" : ""}${input.includes("R") ? "R" : ""}`;
}
