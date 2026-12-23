import { strToU8, zipSync, type Zippable } from 'fflate';

/** One file of the ZIP. */
export interface ArchiveEntry {
  name: string;
  text: string;
}

/** A ZIP of text files (deflated), each dated `at`. */
export function zipOf(entries: readonly ArchiveEntry[], at: Date): Buffer {
  const files: Zippable = {};
  for (const entry of entries) {
    if (entry.name in files) throw new Error(`The ZIP already has a file named ${entry.name}`);
    files[entry.name] = [strToU8(entry.text), { mtime: at }];
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}
