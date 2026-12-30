import { clipped, pictureLines, pictureOf, pictureWords, type AiPicture } from './ai-picture.js';
import { WordChunker } from './word-chunker.js';

/**
 * A learning answer comes in parts (API design 10.24): the model writes each under a marker line, the server checks each
 * one, and the app draws them. The same words go out as plain text, which is what a records answer is, what an older app
 * shows, and what is stored as the message's content.
 */

export interface AiMaths {
  /** LaTeX, without dollar signs. */
  tex: string;
  /** The same in ordinary characters, such as `a² + b² = c²`. */
  plain: string;
  /** How it is said aloud, in the language of the answer. */
  spoken: string;
}

export type AiStep = { text: string } | AiMaths;

export type AiAnswerPart =
  | { type: 'text' | 'example' | 'turn'; text: string }
  | ({ type: 'formula'; caption?: string } & AiMaths)
  | { type: 'steps'; steps: AiStep[] }
  | { type: 'picture'; picture: AiPicture; alt?: string };

/** The most the content of one chat message holds (`ck_ai_chat_messages_content`). */
const CONTENT_LIMIT = 4000;
const PART_LIMIT = 12;
const STEP_LIMIT = 10;
const TEXT_LIMIT = 1500;
const MATHS_LIMIT = 300;

/** The marker of each kind of part, as the model writes it (`ai-prompt.ts`). */
const MARKER = /^\s*@(example|explain|picture|formula|steps|turn)\b:?\s*(.*)$/i;

interface Block {
  marker: string;
  /** What followed the marker on its line: the kind of a picture, or the first words of the part. */
  rest: string;
  lines: string[];
}

/** A code fence a model may wrap its answer in, against the rules. */
const isFence = (line: string): boolean => line.trim().startsWith('```');

/** The three forms of `TEX || PLAIN || SPOKEN`; nothing when the line is not written that way. */
function mathsOf(line: string): AiMaths | undefined {
  const forms = line.split('||').map((form) => form.trim());
  if (forms.length !== 3 || forms.some((form) => form === '' || form.length > MATHS_LIMIT)) {
    return undefined;
  }
  const [tex, plain, spoken] = forms as [string, string, string];
  return { tex, plain, spoken };
}

/** The words of a line that was meant as maths and is not well formed: its plain form if it has one. */
function wordsOf(line: string): string {
  const forms = line.split('||').map((form) => form.trim());
  return (forms.length > 1 ? forms[1] || forms[0]! : forms[0]!).trim();
}

/** A step as the model numbered it: the app numbers the steps itself. */
const unnumbered = (line: string): string =>
  line.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s+/, '').trim();

function partOf({ marker, rest, lines }: Block): AiAnswerPart | undefined {
  const written = (marker === 'picture' ? lines : [rest, ...lines])
    .map((line) => line.trim())
    .filter((line) => line !== '' && !isFence(line));
  if (marker === 'picture') {
    const found = pictureOf(rest, written);
    return found && { type: 'picture', ...found };
  }
  if (marker === 'steps') {
    const steps = written
      .slice(0, STEP_LIMIT)
      .map(unnumbered)
      .flatMap((line): AiStep[] => {
        const maths = mathsOf(line);
        if (maths) return [maths];
        const text = clipped(wordsOf(line), TEXT_LIMIT);
        return text === undefined ? [] : [{ text }];
      });
    return steps.length === 0 ? undefined : { type: 'steps', steps };
  }
  if (marker === 'formula') {
    const [first, ...others] = written;
    if (first === undefined) return undefined;
    const maths = mathsOf(first);
    if (!maths) {
      const text = clipped([wordsOf(first), ...others].join('\n'), TEXT_LIMIT);
      return text === undefined ? undefined : { type: 'text', text };
    }
    const caption = clipped(others.join(' '), MATHS_LIMIT);
    return { type: 'formula', ...maths, ...(caption === undefined ? {} : { caption }) };
  }
  const text = clipped(written.join('\n'), TEXT_LIMIT);
  if (text === undefined) return undefined;
  return { type: marker === 'explain' ? 'text' : (marker as 'example' | 'turn'), text };
}

/** A part as plain words. */
function plainOf(part: AiAnswerPart): string {
  switch (part.type) {
    case 'formula':
      return part.caption === undefined ? part.plain : `${part.plain}\n${part.caption}`;
    case 'steps':
      return part.steps.map((step) => ('text' in step ? step.text : step.plain)).join('\n');
    case 'picture':
      return pictureWords(part.picture);
    default:
      return part.text;
  }
}

const mathsLine = (maths: AiMaths): string => `${maths.tex} || ${maths.plain} || ${maths.spoken}`;

/** Parts written back with their markers, for the history the model is shown. */
export function markupOf(parts: readonly AiAnswerPart[]): string {
  return parts
    .map((part) => {
      switch (part.type) {
        case 'formula':
          return ['@formula', mathsLine(part), ...(part.caption ? [part.caption] : [])].join('\n');
        case 'steps':
          return [
            '@steps',
            ...part.steps.map((step) => ('text' in step ? step.text : mathsLine(step))),
          ].join('\n');
        case 'picture':
          return [
            `@picture ${part.picture.kind}`,
            ...pictureLines(part.picture),
            ...(part.alt ? [`alt: ${part.alt}`] : []),
          ].join('\n');
        default:
          return `@${part.type === 'text' ? 'explain' : part.type}\n${part.text}`;
      }
    })
    .join('\n');
}

/**
 * Reads the model's answer as it arrives. Ordinary text goes on word by word; from the first marker on, each part goes on
 * whole, once it is complete and checked: `onPart` with the part, then `onDelta` with its plain words. Text before the
 * first marker is also the first part, so an app that draws parts loses nothing.
 */
export class AnswerStream {
  /** The line being read, while it is not yet known to be ordinary text. */
  private line = '';
  /** Set while the line being read is ordinary text outside any part. */
  private words: WordChunker | null = null;
  private block: Block | null = null;
  /** The line breaks owed before the next words, so the text never begins or ends with one. */
  private gap = '';
  private written = '';
  private readonly found: AiAnswerPart[] = [];

  constructor(
    private readonly onDelta: (text: string) => void,
    private readonly onPart: (part: AiAnswerPart) => void,
  ) {}

  /** The plain words of the answer, which the deltas join to. */
  get text(): string {
    return this.written;
  }

  /** The plain words as the chat stores them. */
  get content(): string {
    return clipped(this.written, CONTENT_LIMIT) ?? '';
  }

  /** The checked parts; `null` for an answer in plain text. */
  get parts(): AiAnswerPart[] | null {
    return this.found.length === 0 ? null : this.found;
  }

  push(chunk: string): void {
    chunk.split('\n').forEach((piece, at) => {
      if (at > 0) this.endLine();
      this.take(piece);
    });
  }

  /** The model has finished. */
  end(): void {
    this.endLine();
    this.endBlock();
    this.block = null;
  }

  private take(piece: string): void {
    if (this.words) {
      this.say(this.words.push(piece));
      return;
    }
    this.line += piece;
    const start = this.line.trimStart();
    // A line that begins with "@" may be a marker, and one with a backtick a code fence, which is only known when the
    // line is whole.
    if (this.block === null && start !== '' && !/^[@`]/.test(start)) {
      this.words = new WordChunker();
      this.say(this.words.push(this.line));
      this.line = '';
    }
  }

  private endLine(): void {
    if (this.words) {
      this.say(this.words.flush());
      this.words = null;
      this.gap += '\n';
      return;
    }
    const line = this.line;
    this.line = '';
    const marker = MARKER.exec(line);
    if (marker) {
      this.startBlock(marker[1]!.toLowerCase(), marker[2]!);
    } else if (this.block) {
      this.block.lines.push(line);
    } else {
      if (line.trim() !== '' && !isFence(line)) this.say(line);
      this.gap += '\n';
    }
  }

  private startBlock(marker: string, rest: string): void {
    if (this.block) {
      this.endBlock();
    } else if (this.written.trim() !== '') {
      this.add({ type: 'text', text: this.written.trim() });
    }
    this.block = { marker, rest, lines: [] };
  }

  private endBlock(): void {
    const part = this.block && partOf(this.block);
    if (!part || this.found.length >= PART_LIMIT) return;
    this.add(part);
    this.gap = '\n\n';
    this.say(plainOf(part));
  }

  private add(part: AiAnswerPart): void {
    this.found.push(part);
    this.onPart(part);
  }

  private say(text: string): void {
    if (text === '') return;
    const next = this.written === '' ? text : this.gap + text;
    this.gap = '';
    this.written += next;
    this.onDelta(next);
  }
}
