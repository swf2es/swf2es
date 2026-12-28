// Which servers the user lets movies reach, each answered once, kept as saves are. An answer is for
// all on a site whose SWFs came from the same places, and for every port: neither a SWF's address,
// which changes with each version, nor its ports, of which many use several, are part of it.
import { database, done, written } from "./database.ts";

/** Who asks for a server. */
export interface Asked {
  /** The site they are on. */
  page: string;
  /** Where the SWFs came from, in order. */
  movies: string[];
  host: string;
}

export interface Answer extends Asked {
  isAllowed: boolean;
}

const ANSWERS = "answers";
const open = database("servers", [ANSWERS]);
const keyOf = ({ page, movies, host }: Asked) => [page, movies, host];
const change = async (use: (answers: IDBObjectStore) => void) => {
  const transaction = (await open()).transaction(ANSWERS, "readwrite");
  use(transaction.objectStore(ANSWERS));
  await written(transaction);
};

export const readAnswers = async (): Promise<Answer[]> =>
  done((await open()).transaction(ANSWERS).objectStore(ANSWERS).getAll());

export const readAnswer = async (asked: Asked): Promise<Answer | undefined> =>
  done((await open()).transaction(ANSWERS).objectStore(ANSWERS).get(keyOf(asked)));

export const writeAnswer = (answer: Answer) =>
  change((answers) => answers.put(answer, keyOf(answer)));

export const forgetAnswer = (asked: Asked) => change((answers) => answers.delete(keyOf(asked)));
