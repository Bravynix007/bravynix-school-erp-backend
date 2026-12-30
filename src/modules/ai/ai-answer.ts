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
/** A formula longer than this is not drawn as maths: it would not be legible on a phone. */
const MATHS_LIMIT = 300;

type Marker = 'example' | 'explain' | 'picture' | 'formula' | 'steps' | 'turn';

/** The marker of each kind of part (`ai-prompt.ts`), with the near ways a model writes it. */
const MARKERS: Readonly<Record<string, Marker>> = {
  example: 'example',
  examples: 'example',
  explain: 'explain',
  explanation: 'explain',
  picture: 'picture',
  formula: 'formula',
  formulas: 'formula',
  step: 'steps',
  steps: 'steps',
  turn: 'turn',
  yourturn: 'turn',
};

/** A line that may be a marker: `@name`, also bold or as a heading, then a colon, a space or nothing. */
const MARKER_LINE = /^[\s*_#>]*@\s*([\p{L}\p{M}_]+)(?:[*_]*\s*:[*_]*|[*_]*(?=\s|$))\s*(.*)$/u;

/**
 * How a line begins that cannot be shown before it is whole: a marker (also in bold or as a heading), a code fence or
 * TEX.
 */
const HELD_BACK = /^[@`*_#>\\$]/;

interface Block {
  marker: Marker;
  /** What followed the marker on its line: the kind of a picture, or the first words of the part. */
  rest: string;
  lines: string[];
}

/** The marker a line is, with what follows it; nothing for a line of the answer. */
function markerOf(line: string): { marker: Marker; rest: string } | undefined {
  const found = MARKER_LINE.exec(line);
  if (!found) return undefined;
  const name = found[1]!.toLowerCase().replaceAll('_', '');
  const rest = found[2]!.replace(/\s*(?:\*\*|__)\s*$/, '');
  if (Object.hasOwn(MARKERS, name)) return { marker: MARKERS[name]!, rest };
  // A marker of the model's own making, or a translated one, is never shown: its words are an explanation. A line of
  // code such as `@Override public` is left as it is.
  return rest === '' || /[^a-z]/.test(name) ? { marker: 'explain', rest } : undefined;
}

/** A code fence a model may wrap its answer in, against the rules. */
const isFence = (line: string): boolean => line.trim().startsWith('```');

const formsOf = (line: string): string[] => line.split('||').map((form) => form.trim());

/** As many brackets close as open: a `||` inside brackets, as in `if (a || b)`, does not part the forms of a formula. */
const balanced = (form: string): boolean =>
  (form.match(/[([{]/g)?.length ?? 0) === (form.match(/[)\]}]/g)?.length ?? 0);

/** Maths without the dollar signs or brackets that open and close it in a document. */
const bare = (maths: string): string =>
  maths.replaceAll(/^(?:\$+|\\\(|\\\[)|(?:\$+|\\\)|\\\])$/g, '').trim();

const drawable = (form: string): boolean => form !== '' && form.length <= MATHS_LIMIT;

/** TeX reads a bare % as the start of a comment and draws nothing after it. */
const percentKept = (tex: string): string => tex.replaceAll(/(?<!\\)%/g, '\\%');

/** The three forms of `TEX || PLAIN || SPOKEN`; nothing when the line is not written that way. */
function mathsOf(line: string): AiMaths | undefined {
  const forms = formsOf(line);
  if (forms.length !== 3 || !forms.every(balanced)) return undefined;
  const [tex, plain, spoken] = [percentKept(bare(forms[0]!)), bare(forms[1]!), forms[2]!];
  return [tex, plain, spoken].every(drawable) ? { tex, plain, spoken } : undefined;
}

/**
 * A line as the child may read it. Maths written for the app, well formed or not, becomes its plain form; any other line
 * with `||` in it keeps all its words.
 */
function readable(line: string): string {
  const maths = mathsOf(line);
  if (maths) return maths.plain;
  const forms = formsOf(line);
  const meantAsMaths =
    forms.length > 1 &&
    (/^\$|\\[a-zA-Z]|[\^_]\{/.test(forms[0]!) || (forms.length === 3 && !forms.every(drawable)));
  return meantAsMaths ? bare(forms[1] || forms[0]!) : line;
}

/** A step as the model numbered it: the app numbers the steps itself. */
const unnumbered = (line: string): string =>
  line.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s+/, '').trim();

/** Words as a part of one kind; no part when there are none. */
function textParts(type: 'text' | 'example' | 'turn', lines: readonly string[]): AiAnswerPart[] {
  const text = clipped(lines.map(readable).join('\n'), CONTENT_LIMIT);
  return text === undefined ? [] : [{ type, text }];
}

/** Every line of maths is a formula of its own, and the lines after it say what it means. */
function formulaParts(lines: readonly string[]): AiAnswerPart[] {
  const before: string[] = [];
  const formulas: { maths: AiMaths; about: string[] }[] = [];
  for (const line of lines) {
    const maths = mathsOf(line);
    if (maths) formulas.push({ maths, about: [] });
    else (formulas.at(-1)?.about ?? before).push(line);
  }
  return [
    ...textParts('text', before),
    ...formulas.map(({ maths, about }): AiAnswerPart => {
      const caption = clipped(about.map(readable).join(' '), CONTENT_LIMIT);
      return { type: 'formula', ...maths, ...(caption === undefined ? {} : { caption }) };
    }),
  ];
}

function stepsParts(lines: readonly string[]): AiAnswerPart[] {
  const steps = lines.map(unnumbered).flatMap((line): AiStep[] => {
    const maths = mathsOf(line);
    if (maths) return [maths];
    const text = clipped(readable(line), CONTENT_LIMIT);
    return text === undefined ? [] : [{ text }];
  });
  return steps.length === 0 ? [] : [{ type: 'steps', steps }];
}

/** The parts one marker's lines make; `cut` when the model's answer stopped at its token limit inside them. */
function partsOf({ marker, rest, lines }: Block, cut: boolean): AiAnswerPart[] {
  const written = (marker === 'picture' ? lines : [rest, ...lines])
    .map((line) => line.trim())
    .filter((line) => line !== '' && !isFence(line));
  switch (marker) {
    case 'picture': {
      // A picture cut short could be drawn with a number cut short, which would teach the wrong thing.
      const found = cut ? undefined : pictureOf(rest, written);
      return found ? [{ type: 'picture', ...found }] : [];
    }
    case 'formula':
      return formulaParts(written);
    case 'steps':
      return stepsParts(written);
    case 'explain':
      return textParts('text', written);
    default:
      return textParts(marker, written);
  }
}

/** A part as plain words. */
function plainOf(part: AiAnswerPart): string {
  switch (part.type) {
    case 'formula':
      return part.caption === undefined ? part.plain : `${part.plain}\n${part.caption}`;
    case 'steps':
      return part.steps.map((step) => ('text' in step ? step.text : step.plain)).join('\n');
    case 'picture':
      // A picture with no words of its own is described, so that an app that cannot draw it, and whoever reads a
      // report of the answer, still know what was shown.
      return pictureWords(part.picture) || (part.alt ?? '');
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

  /** Whether any of the answer has gone to the phone. */
  get started(): boolean {
    return this.written !== '' || this.found.length > 0;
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

  /** The model has finished; `cut` when it stopped at its token limit, in the middle of the last part. */
  end(cut = false): void {
    this.endLine();
    this.endBlock(cut);
    this.block = null;
  }

  private take(piece: string): void {
    if (this.words) {
      this.say(this.words.push(piece));
      return;
    }
    this.line += piece;
    const start = this.line.trimStart();
    if (this.block === null && start !== '' && !HELD_BACK.test(start)) {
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
    const found = markerOf(line);
    if (found) {
      this.startBlock(found.marker, found.rest);
    } else if (this.block) {
      this.block.lines.push(line);
    } else {
      if (line.trim() !== '' && !isFence(line)) this.say(readable(line));
      this.gap += '\n';
    }
  }

  private startBlock(marker: Marker, rest: string): void {
    if (this.block) {
      this.endBlock();
    } else if (this.written.trim() !== '') {
      this.add({ type: 'text', text: this.written.trim() });
    }
    this.block = { marker, rest, lines: [] };
  }

  private endBlock(cut = false): void {
    if (!this.block) return;
    for (const part of partsOf(this.block, cut)) {
      this.add(part);
      this.gap = '\n\n';
      this.say(plainOf(part));
    }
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
