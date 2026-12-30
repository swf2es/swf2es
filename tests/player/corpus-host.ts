// What Ruffle's test runner gives the player it plays a test in, for the
// corpus's jobs on the test page: file dialogs that answer by themselves,
// the servers its URLs name in their queries and a log of the pages a test
// with log_fetch opens. Each stands in for
// what a person or a browser did as Flash recorded the test; what the
// player traces of it is its own.
//
// Full screen is given to AVM1 alone: Flash recorded avm2/stage_properties where
// allowsFullScreen is false, and avm2/stage_display_state where it is true.
import type { FetchResult, FileHost, FullScreenHost, Navigate, SelectedFile } from "@swf2es/player";

/** A screen any script may take at any time, as the projector's. */
export const corpusScreen: FullScreenHost = {
  allowed: () => true,
  request: () => true,
  exit: () => {},
};

/** What Ruffle's dialogs give for every file: 13 bytes. */
const CONTENTS = "Hello, World!";

/**
 * Ruffle's file dialogs (its TestUiBackend): one asked with a filter named
 * "debug-select-success" picks test.txt, one to save as debug-success.txt
 * takes the name, and any other is cancelled. The file has no dates there;
 * here it is as old as the epoch, as a file always has them.
 */
export function corpusFiles(): FileHost {
  return {
    browse: async (filters): Promise<SelectedFile[]> =>
      filters.some((filter) => filter.description === "debug-select-success")
        ? [
            {
              name: "test.txt",
              size: CONTENTS.length,
              modificationDate: 0,
              read: async () => new TextEncoder().encode(CONTENTS),
            },
          ]
        : [],
    save: async (name) =>
      name === "debug-success.txt" ? { name, write: () => Promise.resolve() } : null,
  };
}

/**
 * What Ruffle's test navigator answers for the server a URL's query names:
 * "debug-success" the file's 13 bytes, "debug-success-empty" none,
 * "debug-error-statuscode" an HTTP error, 404 where it gives no other, and
 * "debug-error-dns" no server at all; null for any other URL.
 */
export function corpusAnswer(url: URL): FetchResult | null {
  const query = url.searchParams;
  const answer = (bytes: Uint8Array | null, status: number) => ({ bytes, status, headers: [] });
  if (query.has("debug-success")) {
    return answer(new TextEncoder().encode(CONTENTS), 200);
  }

  if (query.has("debug-success-empty")) {
    return answer(new Uint8Array(), 200);
  }

  const status = query.get("debug-error-statuscode");
  if (status !== null) {
    return answer(null, Number(status) || 404);
  }

  return query.has("debug-error-dns") ? answer(null, 0) : null;
}

/**
 * The pages navigateToURL opens, none of them opened, traced as Ruffle's
 * test navigator logs them. A GET's data is in the URL's query by the time
 * a host is asked, where Ruffle logs a URLVariables' apart, as Param lines.
 */
export function corpusNavigate(trace: string[]): Navigate {
  return (request, window) => {
    trace.push(
      "Navigator::navigate_to_url:",
      `  URL: ${request.url}`,
      `  Target: ${window ?? ""}`,
      `  Method: ${request.method}`,
    );
    if (request.body) {
      for (const [name, value] of new URLSearchParams(new TextDecoder().decode(request.body))) {
        trace.push(`  Param: ${name}=${value}`);
      }
    }
  };
}
