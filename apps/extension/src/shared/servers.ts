// Which servers the user lets movies reach, each answered once, kept as saves are. An answer is for
// all on a site whose SWFs came from the same places, and for every port: neither a SWF's address,
// which changes with each version, nor its ports, of which many use several, are part of it. One may
// be for every public server, as some apps use many, or addresses that change.
import { database, done, written } from "./database.ts";

/** Who asks for a server. */
export interface Asked {
  /** The site they are on. */
  page: string;
  /** Where the SWFs came from, in order. */
  movies: string[];
  host: string;
}

/** What the user said, of one server or, where they allowed that, of every public one: null. */
export interface Answer extends Omit<Asked, "host"> {
  host: string | null;
  isAllowed: boolean;
}

type Key = Omit<Answer, "isAllowed">;

const ANSWERS = "answers";
/** Where the worker hears that there is one: any page of the extension's may say so. */
export const ANSWERED = "answered";
const open = database("servers", [ANSWERS]);
const keyOf = ({ page, movies, host }: Key) =>
  host === null ? [page, movies] : [page, movies, host];
const change = async (use: (answers: IDBObjectStore) => void) => {
  const transaction = (await open()).transaction(ANSWERS, "readwrite");
  use(transaction.objectStore(ANSWERS));
  await written(transaction);
};

export const readAnswers = async (): Promise<Answer[]> =>
  done((await open()).transaction(ANSWERS).objectStore(ANSWERS).getAll());

const readAnswer = async (key: Key): Promise<Answer | undefined> =>
  done((await open()).transaction(ANSWERS).objectStore(ANSWERS).get(keyOf(key)));

/**
 * What the user said of a server, or undefined. What they said of it by name comes first, a no above
 * all; and one that is not `isPublic` is only ever allowed so.
 */
export async function isAllowed(asked: Asked, isPublic: boolean): Promise<boolean | undefined> {
  const named = await readAnswer(asked);
  return (named ?? (isPublic ? await readAnswer({ ...asked, host: null }) : undefined))?.isAllowed;
}

export async function writeAnswer(answer: Answer): Promise<void> {
  await change((answers) => answers.put(answer, keyOf(answer)));
  const channel = new BroadcastChannel(ANSWERED);
  channel.postMessage(null);
  channel.close();
}

export const forgetAnswer = (key: Key) => change((answers) => answers.delete(keyOf(key)));
