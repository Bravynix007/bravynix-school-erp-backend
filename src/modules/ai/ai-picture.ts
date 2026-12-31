/**
 * The pictures of a learning answer (API design 10.24). The model only says what to draw, as `key: value` lines; the app
 * draws it. What cannot be drawn truthfully (a triangle whose sides do not meet, four shaded pieces of three) is no
 * picture at all, and the answer keeps its words.
 */

export type AiPicture =
  | {
      kind: 'fraction';
      shape: 'circle' | 'bar';
      parts: number;
      shaded: number;
      shadedLabel?: string;
      restLabel?: string;
    }
  | { kind: 'number_line'; from: number; to: number; step: number; points: AiPoint[] }
  | {
      kind: 'triangle';
      /** Side lengths, which only give the shape; `labels` are what is written beside them, in the same order. */
      sides: [number, number, number];
      labels: [string, string, string];
      /** The right angle is the one opposite the longest side. */
      rightAngle: boolean;
    }
  | {
      kind: 'rectangle';
      width: number;
      height: number;
      widthLabel?: string;
      heightLabel?: string;
    }
  | { kind: 'circle'; radiusLabel?: string; diameterLabel?: string }
  | { kind: 'line_graph'; points: { x: number; y: number }[]; xLabel?: string; yLabel?: string }
  | { kind: 'bar_chart'; bars: { label: string; value: number }[]; yLabel?: string }
  | { kind: 'cycle' | 'flow'; items: AiStage[] };

export interface AiPoint {
  value: number;
  label?: string;
}

export interface AiStage {
  title: string;
  note?: string;
}

export type AiPictureKind = AiPicture['kind'];

const LABEL_LIMIT = 40;
const NOTE_LIMIT = 80;
/** No school picture needs a larger number, and a larger one would not be legible. */
const NUMBER_LIMIT = 1_000_000;

/** The text of a label cut to what a picture can carry; nothing when it is blank. */
export function clipped(text: string | undefined, limit: number): string | undefined {
  const trimmed = text?.trim() ?? '';
  if (trimmed === '') return undefined;
  const letters = Array.from(trimmed);
  return letters.length > limit ? `${letters.slice(0, limit - 1).join('')}…` : trimmed;
}

/** `3`, `0.5` or `3/4`; nothing for anything else. */
function numberOf(text: string | undefined): number | undefined {
  // A model may write the minus sign of print, or a dash, for a hyphen.
  const written = (text?.trim() ?? '').replace(/^[−–]/, '-');
  const match = /^(-?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/.exec(written);
  if (!match) return undefined;
  const value = Number(match[1]) / (match[2] === undefined ? 1 : Number(match[2]));
  return Number.isFinite(value) && Math.abs(value) <= NUMBER_LIMIT ? value : undefined;
}

const positive = (text: string | undefined): number | undefined => {
  const value = numberOf(text);
  return value !== undefined && value > 0 ? value : undefined;
};

const wholeFrom = (text: string | undefined, min: number, max: number): number | undefined => {
  const value = numberOf(text);
  return value !== undefined && Number.isInteger(value) && value >= min && value <= max
    ? value
    : undefined;
};

/** The two halves of `first | second`. */
const halves = (line: string): [string, string] => {
  const at = line.indexOf('|');
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + 1)];
};

/** `value` in an object only when it is there, so an absent label is absent rather than `undefined`. */
const optional = <K extends string>(key: K, value: string | undefined) =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, string>>;

interface Fields {
  one(key: string): string | undefined;
  all(key: string): string[];
}

function fieldsOf(lines: readonly string[]): Fields {
  const found = new Map<string, string[]>();
  for (const line of lines) {
    const match = /^\s*([A-Za-z_ ]+?)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase().replaceAll(' ', '_');
    found.set(key, [...(found.get(key) ?? []), match[2]!.trim()]);
  }
  return { one: (key) => found.get(key)?.[0], all: (key) => found.get(key) ?? [] };
}

type Reader = (fields: Fields) => AiPicture | undefined;

const fraction: Reader = (fields) => {
  const parts = wholeFrom(fields.one('parts'), 1, 12);
  const shaded = parts === undefined ? undefined : wholeFrom(fields.one('shaded'), 0, parts);
  if (parts === undefined || shaded === undefined) return undefined;
  return {
    kind: 'fraction',
    shape: fields.one('shape')?.toLowerCase() === 'bar' ? 'bar' : 'circle',
    parts,
    shaded,
    ...optional('shadedLabel', clipped(fields.one('shaded_label'), LABEL_LIMIT)),
    ...optional('restLabel', clipped(fields.one('rest_label'), LABEL_LIMIT)),
  };
};

/** The most steps and marked points a number line carries on a phone. */
const LINE_STEPS = 20;
const LINE_POINTS = 8;

const numberLine: Reader = (fields) => {
  const from = numberOf(fields.one('from'));
  const to = numberOf(fields.one('to'));
  const step = positive(fields.one('step'));
  if (from === undefined || to === undefined || step === undefined) return undefined;
  if (from >= to || (to - from) / step > LINE_STEPS + 1e-9) return undefined;
  const points: AiPoint[] = [];
  for (const line of fields.all('point')) {
    const [at, label] = halves(line);
    const value = numberOf(at);
    if (value === undefined || value < from || value > to) return undefined;
    points.push({ value, ...optional('label', clipped(label, LABEL_LIMIT)) });
  }
  return points.length > LINE_POINTS ? undefined : { kind: 'number_line', from, to, step, points };
};

/** A triangle flatter than this cannot be told from a line on a phone. */
const FLATTEST_TRIANGLE = 0.15;

const triangle: Reader = (fields) => {
  const a = positive(fields.one('a'));
  const b = positive(fields.one('b'));
  const c = positive(fields.one('c'));
  if (a === undefined || b === undefined || c === undefined) return undefined;
  const [short, middle, long] = [a, b, c].toSorted((x, y) => x - y) as [number, number, number];
  if (short + middle <= long || short / long < FLATTEST_TRIANGLE) return undefined;
  const rightAngle = fields.one('right_angle')?.toLowerCase() === 'yes';
  // A mark that says "right angle" on sides that make none would teach the wrong thing.
  if (rightAngle && Math.abs(short ** 2 + middle ** 2 - long ** 2) > 0.01 * long ** 2) {
    return undefined;
  }
  return {
    kind: 'triangle',
    sides: [a, b, c],
    labels: [
      clipped(fields.one('label_a'), LABEL_LIMIT) ?? '',
      clipped(fields.one('label_b'), LABEL_LIMIT) ?? '',
      clipped(fields.one('label_c'), LABEL_LIMIT) ?? '',
    ],
    rightAngle,
  };
};

/** A rectangle thinner than this cannot be told from a line on a phone. */
const THINNEST_RECTANGLE = 0.1;

const rectangle: Reader = (fields) => {
  const width = positive(fields.one('width'));
  const height = positive(fields.one('height'));
  if (width === undefined || height === undefined) return undefined;
  if (Math.min(width, height) / Math.max(width, height) < THINNEST_RECTANGLE) return undefined;
  return {
    kind: 'rectangle',
    width,
    height,
    ...optional('widthLabel', clipped(fields.one('width_label'), LABEL_LIMIT)),
    ...optional('heightLabel', clipped(fields.one('height_label'), LABEL_LIMIT)),
  };
};

const circle: Reader = (fields) => {
  const radius = clipped(fields.one('radius_label'), LABEL_LIMIT);
  const diameter = clipped(fields.one('diameter_label'), LABEL_LIMIT);
  if (radius === undefined && diameter === undefined) return undefined;
  return {
    kind: 'circle',
    ...optional('radiusLabel', radius),
    ...optional('diameterLabel', diameter),
  };
};

const lineGraph: Reader = (fields) => {
  const points: { x: number; y: number }[] = [];
  for (const line of fields.all('point')) {
    const [first, second] = line.split(',');
    const x = numberOf(first);
    const y = numberOf(second);
    if (x === undefined || y === undefined) return undefined;
    if (points.length > 0 && x <= points.at(-1)!.x) return undefined;
    points.push({ x, y });
  }
  if (points.length < 2 || points.length > 10) return undefined;
  return {
    kind: 'line_graph',
    points,
    ...optional('xLabel', clipped(fields.one('x_label'), LABEL_LIMIT)),
    ...optional('yLabel', clipped(fields.one('y_label'), LABEL_LIMIT)),
  };
};

const barChart: Reader = (fields) => {
  const bars: { label: string; value: number }[] = [];
  for (const line of fields.all('bar')) {
    const [name, amount] = halves(line);
    const label = clipped(name, LABEL_LIMIT);
    const value = numberOf(amount);
    if (label === undefined || value === undefined || value < 0) return undefined;
    bars.push({ label, value });
  }
  if (bars.length === 0 || bars.length > 8 || bars.every((bar) => bar.value === 0))
    return undefined;
  return {
    kind: 'bar_chart',
    bars,
    ...optional('yLabel', clipped(fields.one('y_label'), LABEL_LIMIT)),
  };
};

/** A cycle or a flow; one stage too many would cut the process short, so then there is no picture. */
const stages =
  (kind: 'cycle' | 'flow', fewest: number): Reader =>
  (fields) => {
    const items: AiStage[] = [];
    for (const line of fields.all('item')) {
      const [name, about] = halves(line);
      const title = clipped(name, LABEL_LIMIT);
      if (title === undefined) return undefined;
      items.push({ title, ...optional('note', clipped(about, NOTE_LIMIT)) });
    }
    return items.length < fewest || items.length > 6 ? undefined : { kind, items };
  };

const READERS: Record<AiPictureKind, Reader> = {
  fraction,
  number_line: numberLine,
  triangle,
  rectangle,
  circle,
  line_graph: lineGraph,
  bar_chart: barChart,
  cycle: stages('cycle', 3),
  flow: stages('flow', 2),
};

/** The picture the lines after `@picture <kind>` describe, with its spoken description; nothing when it cannot be drawn. */
export function pictureOf(
  kind: string,
  lines: readonly string[],
): { picture: AiPicture; alt?: string } | undefined {
  const name = kind
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, '_');
  if (!Object.hasOwn(READERS, name)) return undefined;
  const fields = fieldsOf(lines);
  const picture = READERS[name as AiPictureKind](fields);
  if (!picture) return undefined;
  return { picture, ...optional('alt', clipped(fields.one('alt'), 200)) };
}

/** The words of a picture that carries some of the lesson itself, for a phone that cannot draw it. */
export function pictureWords(picture: AiPicture): string {
  switch (picture.kind) {
    case 'cycle':
    case 'flow':
      return picture.items
        .map((item, at) => `${at + 1}. ${item.title}${item.note ? ` - ${item.note}` : ''}`)
        .join('\n');
    case 'bar_chart':
      return picture.bars.map((bar) => `${bar.label}: ${bar.value}`).join('\n');
    default:
      return '';
  }
}

const field = (key: string, value: string | number | undefined): string[] =>
  value === undefined || value === '' ? [] : [`${key}: ${value}`];

/** The lines a picture was written as, so the model sees its own earlier answers in the form it is asked to keep. */
export function pictureLines(picture: AiPicture): string[] {
  switch (picture.kind) {
    case 'fraction':
      return [
        ...field('shape', picture.shape),
        ...field('parts', picture.parts),
        ...field('shaded', picture.shaded),
        ...field('shaded_label', picture.shadedLabel),
        ...field('rest_label', picture.restLabel),
      ];
    case 'number_line':
      return [
        ...field('from', picture.from),
        ...field('to', picture.to),
        ...field('step', picture.step),
        ...picture.points.map((p) => `point: ${p.value}${p.label ? ` | ${p.label}` : ''}`),
      ];
    case 'triangle':
      return [
        ...['a', 'b', 'c'].flatMap((side, at) => field(side, picture.sides[at])),
        ...['a', 'b', 'c'].flatMap((side, at) => field(`label_${side}`, picture.labels[at])),
        ...field('right_angle', picture.rightAngle ? 'yes' : 'no'),
      ];
    case 'rectangle':
      return [
        ...field('width', picture.width),
        ...field('height', picture.height),
        ...field('width_label', picture.widthLabel),
        ...field('height_label', picture.heightLabel),
      ];
    case 'circle':
      return [
        ...field('radius_label', picture.radiusLabel),
        ...field('diameter_label', picture.diameterLabel),
      ];
    case 'line_graph':
      return [
        ...field('x_label', picture.xLabel),
        ...field('y_label', picture.yLabel),
        ...picture.points.map((p) => `point: ${p.x}, ${p.y}`),
      ];
    case 'bar_chart':
      return [
        ...field('y_label', picture.yLabel),
        ...picture.bars.map((bar) => `bar: ${bar.label} | ${bar.value}`),
      ];
    case 'cycle':
    case 'flow':
      return picture.items.map(
        (item) => `item: ${item.title}${item.note ? ` | ${item.note}` : ''}`,
      );
  }
}
