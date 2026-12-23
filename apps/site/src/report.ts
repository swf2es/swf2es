// "Report a problem": a link to the repository's form for one
// (.github/ISSUE_TEMPLATE/bug.yml), with what helps to reproduce it filled in,
// each field by its id: the build, the browser, the SWF's header and the last
// errors, and never the SWF itself, nor a local file's name.

const NEW_ISSUE = "https://github.com/swf2es/swf2es/issues/new";
const FORM = "bug.yml";
/**
 * The longest link, escaped once more, as GitHub's sign-in carries it for a
 * visitor who is not signed in. Past about 7,000 characters it answers with an
 * error or, once they have signed in, has forgotten the report (measured
 * 2026-12-23). The errors give way first.
 */
const MAX_URL = 6800;

/** What the page knows of the SWF that played last. */
export interface SwfFacts {
  /** "a local file", "the demo bounce.swf" or the URL it came from. */
  origin: string;
  version: number;
  compression: string;
  avm: "AVM1" | "AVM2";
  bytes: number;
  width: number;
  height: number;
  frameRate: number;
  frameCount: number;
}

export interface ReportFacts {
  /** swf2es's version, and its commit where the site knows one. */
  build: string;
  userAgent: string;
  renderer: string;
  quality: string;
  scale: string;
  stage3D?: boolean;
  sharpBitmaps: boolean;
  interpolate: boolean;
  swf: SwfFacts | null;
  /** The last errors, oldest first. */
  errors: string[];
}

/** A URL as the report gives it: no query or fragment, which may hold a token, and not too long. */
function shortOrigin(origin: string): string {
  let text = origin;
  try {
    const url = new URL(origin);
    text = `${url.origin}${url.pathname}`;
  } catch {
    // Not a URL: "a local file" or a demo's name.
  }

  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** An error as the report gives it: its URLs without queries, and not too long. */
function shortError(error: string): string {
  const text = error.replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, "$1");
  const short = text.length > 500 ? `${text.slice(0, 500)}…` : text;
  // The form shows the errors as a code block: a line of backticks, which would end it, is
  // indented to stay in it.
  return short.replace(/^ {0,3}(?=`{3,}[ \t]*$)/gm, "    ");
}

/** The fields the page can fill in, by their ids in the form. */
function fields(facts: ReportFacts): Record<string, string> {
  const swf = facts.swf;
  const known: Record<string, string> = {
    where: "swf2es.dev",
    version: facts.build,
    environment: [
      `- Browser: ${facts.userAgent}`,
      `- Renderer: ${facts.renderer}`,
      `- Quality: ${facts.quality}, scale: ${facts.scale}`,
      `- Sharp Bitmaps: ${facts.sharpBitmaps ? "enabled" : "disabled"}`,
      `- Smooth Animation: ${facts.interpolate ? "enabled" : "disabled"}`,
      `- Stage3D: ${facts.stage3D ? "enabled" : "disabled"}`,
    ].join("\n"),
  };
  if (swf) {
    known.swf = [
      `- From: ${shortOrigin(swf.origin)}`,
      `- ActionScript: ${swf.avm === "AVM2" ? "3 (AVM2)" : "1 or 2 (AVM1)"}`,
      `- SWF version: ${swf.version}, compression: ${swf.compression}`,
      `- File size: ${swf.bytes} bytes`,
      `- Stage: ${swf.width} x ${swf.height}, ${swf.frameRate} fps, ${swf.frameCount} frames`,
    ].join("\n");
  }

  return known;
}

/** The new issue's URL: the errors cut, the oldest first, until it fits. */
export function reportUrl(facts: ReportFacts): string {
  const title = facts.swf
    ? `Site: an ${facts.swf.avm} SWF (version ${facts.swf.version}) `
    : "Site: ";
  const known = fields(facts);
  // Where GitHub finds no such form, before the form is on the default branch or once it has
  // another name, it opens a blank issue and takes the title and the body alone. With the form
  // it ignores the body.
  const body = [`swf2es ${known.version} on ${known.where}`, known.environment, known.swf ?? ""]
    .join("\n\n")
    .trim();
  let errors = facts.errors.map(shortError);
  for (;;) {
    const url = `${NEW_ISSUE}?${new URLSearchParams({
      template: FORM,
      title,
      ...known,
      ...(errors.length > 0 ? { errors: errors.join("\n") } : {}),
      body,
    })}`;
    if (encodeURIComponent(url).length <= MAX_URL || errors.length === 0) {
      return url;
    }

    errors = errors.slice(1);
  }
}
