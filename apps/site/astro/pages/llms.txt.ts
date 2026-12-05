// /llms.txt, an index of the guide for language models (../llms.ts).
import { index, text } from "../llms.ts";

export const GET = () => text(index());
