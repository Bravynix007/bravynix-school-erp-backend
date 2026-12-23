import { strToU8, Zip, ZipDeflate } from 'fflate';

/** One file of the archive, written in pieces. */
export interface ArchiveFile {
  write(text: string): void;
  end(): void;
}

/**
 * A ZIP of text files written as they are read (review of PR 162: a year of a large school is more than a worker's
 * memory). Each piece of text is deflated when it is written, so the archive holds only compressed bytes; files are
 * written one after another, each dated `at`.
 */
export class ExportArchive {
  private readonly chunks: Uint8Array[] = [];
  private readonly names = new Set<string>();
  private readonly zip: Zip;
  private failure: Error | null = null;

  constructor(private readonly at: Date) {
    this.zip = new Zip((error, chunk) => {
      if (error) this.failure = error;
      else this.chunks.push(chunk);
    });
  }

  file(name: string): ArchiveFile {
    if (this.names.has(name)) throw new Error(`The ZIP already has a file named ${name}`);
    this.names.add(name);
    const entry = new ZipDeflate(name, { level: 6 });
    entry.mtime = this.at;
    this.zip.add(entry);
    return {
      write: (text) => entry.push(strToU8(text)),
      end: () => entry.push(new Uint8Array(0), true),
    };
  }

  /** Closes the archive and gives its bytes. */
  finish(): Buffer {
    this.zip.end();
    if (this.failure) throw this.failure;
    return Buffer.concat(this.chunks);
  }
}
