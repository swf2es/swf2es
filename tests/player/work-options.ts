// How work-counts.ts has page.ts play a scene.

/** What a scene's draws and waits take, in ms, as the drawer is told by the page's clock. */
export interface WorkCosts {
  /** A wait for the GPU, and each of a scene's first, as while its clock is low. */
  wait: number;
  firstWaits?: number[];
  /** A draw on the CPU: for a million samples, and for a thousand entries of its scene list. */
  samples: number;
  entries: number;
}

export interface WorkOptions {
  costs: WorkCosts;
  /** In the web element, as a page has it, and its performance meter shown. */
  element?: boolean;
  meter?: boolean;
  /** The pointer moved over the stage on every frame. */
  pointer?: boolean;
}
