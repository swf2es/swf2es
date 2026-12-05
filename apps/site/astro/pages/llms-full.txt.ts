// /llms-full.txt, the whole guide as Markdown for language models (../llms.ts).
import { full, text } from "../llms.ts";

export const GET = () => text(full());
