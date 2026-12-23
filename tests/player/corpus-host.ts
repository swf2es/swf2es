// What Ruffle's test runner gives the player it plays a test in, for the
// corpus's jobs on the test page: file dialogs that answer by themselves
// and a log of the pages a test with log_fetch opens. Each stands in for
// what a person or a browser did as Flash recorded the test; what the
// player traces of it is its own.
//
// Full screen is not given: Flash recorded avm2/stage_properties where
// allowsFullScreen is false, and avm2/stage_display_state where it is true.
import type { FileHost, Navigate, SelectedFile } from "@swf2es/player";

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
