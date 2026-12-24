// Counts of work held to those a JSON file keeps, which may only go down.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

export type Counts = Record<string, number>;

export class Baseline {
  private readonly test: string;
  private readonly path: string;
  private readonly update: boolean;
  private readonly held: Record<string, Counts>;
  private readonly measured: Record<string, Counts>;
  private readonly failures: string[] = [];
  private readonly lower: string[] = [];

  /** `test` names itself in what it prints; with `update` its counts are written, not compared. */
  constructor(test: string, path: string, update: boolean) {
    this.test = test;
    this.path = path;
    this.update = update;
    // None yet before --update has counted: every case is then missing from it.
    this.held = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
    this.measured = { ...this.held };
  }

  fail(message: string): void {
    this.failures.push(message);
  }

  /**
   * The `counts` of the case `name`, taken `over` so many frames. One in
   * `headroom` may be up to so many times its baseline. Whether all are in it.
   */
  hold(name: string, counts: Counts, over: string, headroom: Counts = {}): boolean {
    this.measured[name] = counts;
    if (this.update) {
      return true;
    }

    const was = this.held[name];
    if (!was) {
      this.fail(`${name}: not in ${basename(this.path)}; run with --update to add it`);
      return false;
    }

    let within = true;
    for (const [key, count] of Object.entries(counts)) {
      const before = was[key] ?? 0;
      const times = headroom[key] ?? 1;
      if (count > before * times) {
        const most = times === 1 ? "" : ` and the ${Math.floor(before * times)} allowed`;
        this.fail(`${name}: ${key} ${count} ${over}, above the baseline's ${before}${most}`);
        within = false;
      } else if (count * times < before) {
        this.lower.push(`${name}: ${key} ${count}, ${before} in the baseline`);
      }
    }

    return within;
  }

  /** Write or judge what was held; `message` says what failing means. */
  finish(message: string): void {
    if (this.update) {
      writeFileSync(this.path, `${JSON.stringify(this.measured, null, 2)}\n`);
      console.log(`${this.test}: wrote ${this.path}`);
    }

    if (this.lower.length > 0) {
      console.log(
        `${this.test}: below the baseline, which --update lowers to them:\n  ${this.lower.join("\n  ")}`,
      );
    }

    assert.deepEqual(this.failures, [], message);
    console.log(`${this.test}: ok`);
  }
}
