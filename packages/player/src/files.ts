// FileReference's host boundary. Paths stay with the host; scripts see metadata and bytes only.
import type { FetchRequest, FetchResult } from "./hosts.js";
import { linkedSignal } from "./signals.js";

const textDecoder = new TextDecoder();

export interface FileFilter {
  description: string;
  extension: string;
}

export interface SelectedFile {
  name: string;
  size: number;
  modificationDate: number;
  creationDate?: number;
  read(signal: AbortSignal): Promise<Uint8Array>;
}

export interface SaveFile {
  name: string;
  write(bytes: Uint8Array, signal: AbortSignal): Promise<void>;
}

/**
 * A host answers at once, not with a promise, where it shows no dialog: the
 * player then cancels in the next frame, as Flash does, where a promise's
 * answer comes only after that frame has begun.
 */
export interface FileHost {
  browse(
    filters: FileFilter[],
    multiple: boolean,
    signal: AbortSignal,
  ): SelectedFile[] | Promise<SelectedFile[]>;
  save(name: string, signal: AbortSignal): SaveFile | null | Promise<SaveFile | null>;
}

/** What of the browser's `navigator` tells a platform's picker apart. */
type Browser = Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">;

/**
 * Whether the browser's file picker greys out every file of a type it does not know when an
 * input names any, as iOS's and iPadOS's do (an iPad asks as a Mac with touch; so does a Mac
 * emulating touch in its developer tools): there an input takes no filter, and every file can
 * be picked.
 */
export function filtersGreyOutFiles(navigator: Browser | undefined): boolean {
  if (!navigator) {
    return false;
  }

  return (
    /\b(iPhone|iPad|iPod)\b/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** The extensions FileReference's filters name, ".xml" for "*.xml"; none for a filter of any file. */
function extensionsOf(filters: FileFilter[]): string[] {
  return filters
    .flatMap((filter) => filter.extension.split(";"))
    .map((ext) => ext.trim().replace(/^\*\./, "."))
    .filter((ext) => /^\.[\w-]+$/.test(ext));
}

/** A file input's `accept` for FileReference's filters, none where the picker would grey files out. */
export function acceptOf(filters: FileFilter[], navigator: Browser | undefined): string {
  return filtersGreyOutFiles(navigator) ? "" : extensionsOf(filters).join(",");
}

/**
 * Whether a file picked with no filter is one the filters take: where the picker could not
 * filter, the files it gives are held to them here, as Flash's dialog never offers others.
 */
export function filtersTake(filters: FileFilter[], name: string): boolean {
  const extensions = extensionsOf(filters);
  const lower = name.toLowerCase();
  return extensions.length === 0 || extensions.some((ext) => lower.endsWith(ext.toLowerCase()));
}

/** Browser dialogs are asked synchronously, while transient user activation is still present. */
export function browserFileHost(): FileHost | null {
  if (typeof document === "undefined") {
    return null;
  }

  const active = () => globalThis.navigator?.userActivation?.isActive === true;
  return {
    browse(filters, multiple, signal) {
      if (!active() || signal.aborted) {
        return [];
      }

      return new Promise((resolve, reject) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = multiple;
        input.accept = acceptOf(filters, globalThis.navigator);
        const unfiltered = input.accept === "";
        input.hidden = true;
        const finish = (files: SelectedFile[]) => {
          signal.removeEventListener("abort", abort);
          input.remove();
          resolve(files);
        };
        const abort = () => finish([]);
        input.addEventListener("cancel", () => finish([]), { once: true });
        input.addEventListener(
          "change",
          () =>
            finish(
              // None that the filters take is a cancel, as a dialog closed with none chosen.
              Array.from(input.files ?? [])
                .filter((file) => !unfiltered || filtersTake(filters, file.name))
                .map((file) => ({
                  name: file.name,
                  size: file.size,
                  modificationDate: file.lastModified,
                  read: async () => new Uint8Array(await file.arrayBuffer()),
                })),
            ),
          { once: true },
        );
        signal.addEventListener("abort", abort, { once: true });
        document.body.append(input);
        try {
          if (typeof input.showPicker === "function") {
            input.showPicker();
          } else {
            input.click();
          }
        } catch (error) {
          signal.removeEventListener("abort", abort);
          input.remove();
          reject(error);
        }
      });
    },
    save(name, signal) {
      if (!active() || signal.aborted) {
        return null;
      }

      return pickSaveFile(name);
    },
  };
}

/** Where `save` writes: a file the user picks, or a download where the browser has no picker. */
async function pickSaveFile(name: string): Promise<SaveFile | null> {
  const picker = (
    globalThis as typeof globalThis & {
      showSaveFilePicker?: (options: { suggestedName: string }) => Promise<{
        name: string;
        createWritable(): Promise<{
          write(bytes: Uint8Array): Promise<void>;
          close(): Promise<void>;
          abort(): Promise<void>;
        }>;
      }>;
    }
  ).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(globalThis, { suggestedName: name });
      return {
        name: handle.name,
        async write(bytes, signal) {
          signal.throwIfAborted();
          const stream = await handle.createWritable();
          try {
            await stream.write(bytes);
            signal.throwIfAborted();
            await stream.close();
          } catch (error) {
            await stream.abort();
            throw error;
          }
        },
      };
    } catch (error) {
      if ((error as { name?: string }).name === "AbortError") {
        return null;
      }

      throw error;
    }
  }

  return {
    name,
    async write(bytes, signal) {
      signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob([bytes.slice().buffer]));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      // The browser may consume the URL after click returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  };
}

export interface FileServices {
  host: FileHost | null;
  signal: AbortSignal;
  defer(deliver: () => void): void;
  track(task: Promise<void>): void;
  fetch(request: FetchRequest, signal: AbortSignal): Promise<FetchResult>;
  error(id: number): never;
  /** Whether a transfer's response is told as it comes, as AIR's httpResponseStatus. */
  responseStatus?: boolean;
}

type Operation = { generation: number; signal: AbortSignal; abort(): void; release(): void };

/** An "httpResponseStatus" has its request's URL as `text`, and the `response`. */
export type FileEvent = (
  type: string,
  loaded?: number,
  total?: number,
  text?: string,
  response?: FetchResult,
) => void;

/** One reference's operation, with stale host callbacks suppressed after cancel or destruction. */
export class FileReference {
  file: SelectedFile | null = null;
  data: Uint8Array | null = null;
  private operation: Operation | null = null;
  private generation = 0;

  constructor(
    private readonly services: FileServices,
    private readonly event: FileEvent,
  ) {}

  cancel(): void {
    this.generation++;
    this.operation?.abort();
    this.operation = null;
  }

  /** The operation done: none in progress, and its signal no longer the player's to abort. */
  private finish(operation: Operation): void {
    this.operation = null;
    operation.release();
  }

  private begin(): Operation {
    if (this.operation) {
      this.services.error(2174);
    }

    const linked = linkedSignal(this.services.signal);
    const operation = {
      generation: ++this.generation,
      signal: linked.signal,
      abort: linked.abort,
      release: linked.release,
    };
    this.operation = operation;
    return operation;
  }

  private emit(
    operation: Operation,
    type: string,
    loaded = 0,
    total = 0,
    text = "",
    response?: FetchResult,
  ): boolean {
    if (operation.signal.aborted || operation.generation !== this.generation) {
      return false;
    }

    this.event(type, loaded, total, text, response);
    return !operation.signal.aborted && operation.generation === this.generation;
  }

  private fail(operation: Operation): void {
    this.operation = null;
    try {
      this.emit(operation, "ioError", 0, 0, "Error #2038: File I/O Error.");
    } finally {
      // Hosts may hold a save destination even when the transfer never reached write().
      operation.abort();
    }
  }

  /**
   * Deliver what `task` gives in the next frame; a value already known goes without a promise's
   * delay. Any thenable is a promise here: a host built in another window has that realm's.
   */
  private after<T>(
    operation: Operation,
    task: T | PromiseLike<T>,
    deliver: (value: T) => void,
  ): void {
    if (typeof (task as PromiseLike<T> | null)?.then !== "function") {
      this.services.defer(() => {
        if (!operation.signal.aborted && operation.generation === this.generation) {
          deliver(task as T);
        }
      });
      return;
    }

    this.services.track(
      Promise.resolve(task as PromiseLike<T>).then(
        (value) =>
          this.services.defer(() => {
            if (!operation.signal.aborted && operation.generation === this.generation) {
              deliver(value);
            }
          }),
        () =>
          this.services.defer(() => {
            if (!operation.signal.aborted && operation.generation === this.generation) {
              this.fail(operation);
            }
          }),
      ),
    );
  }

  browse(
    filters: FileFilter[],
    multiple = false,
    selected?: (files: SelectedFile[]) => void,
  ): void {
    const operation = this.begin();
    const task = this.services.host?.browse(filters, multiple, operation.signal) ?? [];
    this.after(operation, task, (files) => {
      this.finish(operation);
      if (files.length) {
        this.file = files[0];
        this.data = null;
        selected?.(files);
      }

      this.emit(operation, files.length ? "select" : "cancel");
    });
  }

  load(): void {
    const file = this.file ?? this.services.error(2037);
    const operation = this.begin();
    this.after(operation, file.read(operation.signal), (bytes) => {
      this.data = bytes;
      if (
        this.emit(operation, "open") &&
        this.emit(operation, "progress", bytes.length, bytes.length)
      ) {
        this.finish(operation);
        this.emit(operation, "complete");
      }
    });
  }

  save(name: string, bytes: Uint8Array | FetchRequest): void {
    const operation = this.begin();
    const task = this.services.host?.save(name, operation.signal) ?? null;
    this.after(operation, task, (destination) => {
      if (!destination) {
        this.finish(operation);
        this.emit(operation, "cancel");
        return;
      }

      this.file = {
        name: destination.name,
        size: 0,
        modificationDate: 0,
        read: async () => this.services.error(2037),
      };
      this.data = null;
      if (
        !this.emit(operation, "select") ||
        (bytes instanceof Uint8Array && !this.emit(operation, "open"))
      ) {
        return;
      }

      const transfer = async () => {
        if (bytes instanceof Uint8Array) {
          await destination.write(bytes, operation.signal);
          return bytes;
        }

        const answer = await this.services.fetch(bytes, operation.signal);
        operation.signal.throwIfAborted();
        if (answer.bytes === null && !answer.status) {
          throw new Error("download failed");
        }

        // It opens as its answer comes, whatever becomes of that then (Flash Player 32).
        this.services.defer(() => this.emit(operation, "open"));
        // An HTTP error and an empty file are written nowhere.
        if (!answer.bytes?.length) {
          throw new Error("download failed");
        }

        await destination.write(answer.bytes, operation.signal);
        return answer.bytes;
      };
      this.after(operation, transfer(), (saved) => {
        if (this.file) {
          this.file.size = saved.length;
          this.file.modificationDate = Date.now();
          this.file.read = async () => saved.slice();
        }

        if (this.emit(operation, "progress", saved.length, saved.length)) {
          this.finish(operation);
          this.emit(operation, "complete");
        }
      });
    });
  }

  upload(request: FetchRequest, field: string | null, test = false): void {
    const file = this.file ?? this.services.error(2037);
    const operation = this.begin();
    const transfer = async () => {
      const bytes = await file.read(operation.signal);
      operation.signal.throwIfAborted();
      const outgoing =
        field === null
          ? { ...request, body: bytes }
          : await multipart(request, file.name, field, bytes);
      if (test && bytes.length > 10 * 1024) {
        const probe = await this.services.fetch(
          { ...outgoing, body: new Uint8Array() },
          operation.signal,
        );
        if (probe.bytes === null) {
          throw new Error("test upload failed");
        }
      }

      const answer = this.services.fetch(outgoing, operation.signal);
      this.services.defer(() => this.emit(operation, "open"));
      return { result: await answer, size: bytes.length };
    };
    this.after(operation, transfer(), ({ result, size }) => {
      if (result.bytes === null && !result.status) {
        this.fail(operation);
        return;
      }

      if (!this.emit(operation, "progress", size, size)) {
        return;
      }

      if (
        this.services.responseStatus &&
        result.status &&
        !this.emit(operation, "httpResponseStatus", result.status, 0, request.url, result)
      ) {
        return;
      }

      if (result.bytes === null || result.status >= 400) {
        if (result.status && !this.emit(operation, "httpStatus", result.status)) {
          return;
        }

        this.fail(operation);
        return;
      }

      this.finish(operation);
      if (this.emit(operation, "complete")) {
        this.emit(
          operation,
          "uploadCompleteData",
          0,
          0,
          textDecoder.decode(result.bytes as Uint8Array),
        );
      }
    });
  }
}

/** Let the platform encode multipart quoting and the boundary, then send through the host's fetch. */
async function multipart(
  request: FetchRequest,
  name: string,
  field: string,
  bytes: Uint8Array,
): Promise<FetchRequest> {
  const form = new FormData();
  // In Flash's order: the file's name, the request's variables, the file.
  form.append("Filename", name);
  if (request.body) {
    for (const [key, value] of new URLSearchParams(textDecoder.decode(request.body))) {
      form.append(key, value);
    }
  }

  form.append(field, new Blob([bytes.slice().buffer], { type: "application/octet-stream" }), name);
  form.append("Upload", "Submit Query");
  const encoded = new Response(form);
  return {
    ...request,
    method: "POST",
    headers: [["Content-Type", encoded.headers.get("content-type") as string]],
    body: new Uint8Array(await encoded.arrayBuffer()),
  };
}
