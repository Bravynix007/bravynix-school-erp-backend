import { AnswerStream, markupOf, type AiAnswerPart } from './ai-answer.js';

/** The answer read in pieces of `size` characters, with what was sent on in the order it was sent. */
function read(answer: string, size = 7) {
  const sent: (string | AiAnswerPart)[] = [];
  const stream = new AnswerStream(
    (text) => sent.push(text),
    (part) => sent.push(part),
  );
  for (let at = 0; at < answer.length; at += size) stream.push(answer.slice(at, at + size));
  stream.end();
  const deltas = sent.filter((item) => typeof item === 'string');
  return { stream, sent, deltas, joined: deltas.join('') };
}

const LESSON = [
  '@example',
  'Cut one roti into 4 equal pieces and eat 1.',
  '@picture fraction',
  'shape: circle',
  'parts: 4',
  'shaded: 1',
  'alt: A roti in 4 pieces with 1 eaten',
  '@formula',
  '\\frac{1}{4} || ¼ || one by four',
  '1 piece out of 4',
  '@steps',
  '1. Count all the pieces.',
  '2) 1 + 3 = 4 || 1 + 3 = 4 || one plus three is four',
  '- Write 1 over 4.',
  '@explain',
  'The bottom number counts all the pieces.',
  '@turn',
  'If you eat one more, what fraction is eaten?',
].join('\n');

const PARTS: AiAnswerPart[] = [
  { type: 'example', text: 'Cut one roti into 4 equal pieces and eat 1.' },
  {
    type: 'picture',
    picture: { kind: 'fraction', shape: 'circle', parts: 4, shaded: 1 },
    alt: 'A roti in 4 pieces with 1 eaten',
  },
  {
    type: 'formula',
    tex: '\\frac{1}{4}',
    plain: '¼',
    spoken: 'one by four',
    caption: '1 piece out of 4',
  },
  {
    type: 'steps',
    steps: [
      { text: 'Count all the pieces.' },
      { tex: '1 + 3 = 4', plain: '1 + 3 = 4', spoken: 'one plus three is four' },
      { text: 'Write 1 over 4.' },
    ],
  },
  { type: 'text', text: 'The bottom number counts all the pieces.' },
  { type: 'turn', text: 'If you eat one more, what fraction is eaten?' },
];

describe('reading the assistant’s answer as it arrives', () => {
  it('passes plain text on word by word, unchanged', () => {
    const text = 'Your attendance is 92 percent.\n\nYou were away on 2 days.';
    const { deltas, joined, stream } = read(text);
    expect(joined).toBe(text);
    expect(deltas.length).toBeGreaterThan(5);
    expect(stream.parts).toBeNull();
    expect(stream.content).toBe(text);
  });

  it('keeps the line breaks inside an answer and none at either end', () => {
    expect(read('\n\nHello there.\n\n\n').joined).toBe('Hello there.');
    expect(read('One\n@two\n  \nthree@four\n@').joined).toBe('One\n@two\n\nthree@four\n@');
  });

  it.each([1, 7, 2000])('reads a lesson into its parts, in pieces of %i', (size) => {
    const { stream } = read(LESSON, size);
    expect(stream.parts).toEqual(PARTS);
  });

  it('sends each part before its words, which read as a lesson without the app’s drawings', () => {
    const { sent, joined, stream } = read(LESSON);
    expect(sent[0]).toEqual(PARTS[0]);
    expect(sent[1]).toBe('Cut one roti into 4 equal pieces and eat 1.');
    // The fraction picture has no words of its own, so nothing follows it but the next part.
    expect(sent[2]).toEqual(PARTS[1]);
    expect(sent[3]).toEqual(PARTS[2]);
    expect(joined).toBe(
      [
        'Cut one roti into 4 equal pieces and eat 1.',
        '¼\n1 piece out of 4',
        'Count all the pieces.\n1 + 3 = 4\nWrite 1 over 4.',
        'The bottom number counts all the pieces.',
        'If you eat one more, what fraction is eaten?',
      ].join('\n\n'),
    );
    expect(stream.content).toBe(joined);
  });

  it('writes parts back in the form they were read from', () => {
    expect(read(markupOf(PARTS)).stream.parts).toEqual(PARTS);
    expect(markupOf(PARTS)).toContain('@picture fraction\nshape: circle');
    const bare: AiAnswerPart[] = [
      { type: 'formula', tex: 'x^2', plain: 'x²', spoken: 'x squared' },
      { type: 'picture', picture: { kind: 'circle', radiusLabel: 'r' } },
    ];
    expect(read(markupOf(bare)).stream.parts).toEqual(bare);
  });

  it('makes words that came before the first marker the first part', () => {
    const { sent, joined, stream } = read('Good question!\n@turn\nCan you try one?');
    expect(stream.parts).toEqual([
      { type: 'text', text: 'Good question!' },
      { type: 'turn', text: 'Can you try one?' },
    ]);
    expect(joined).toBe('Good question!\n\nCan you try one?');
    // They were already on the screen, so the part is not followed by them again.
    expect(sent.filter((item) => item === 'Good question!')).toHaveLength(0);
  });

  it('takes a marker however it is cased, with words on its own line', () => {
    const { stream } = read('@Example: Think of a ladder.\n@TURN What is next?');
    expect(stream.parts).toEqual([
      { type: 'example', text: 'Think of a ladder.' },
      { type: 'turn', text: 'What is next?' },
    ]);
  });

  it('leaves out a picture that cannot be drawn and keeps the words', () => {
    const { stream, joined } = read(
      '@example\nA ramp.\n@picture triangle\na: 1\nb: 2\nc: 9\n@turn\nWhy?',
    );
    expect(stream.parts!.map((part) => part.type)).toEqual(['example', 'turn']);
    expect(joined).toBe('A ramp.\n\nWhy?');
  });

  it('gives the words of a cycle to an app that cannot draw it', () => {
    const { joined } = read(
      '@picture cycle\nitem: Evaporation | Sun heats water\nitem: Clouds\nitem: Rain',
    );
    expect(joined).toBe('1. Evaporation - Sun heats water\n2. Clouds\n3. Rain');
  });

  it('shows a formula or a step that is not written in three forms as words', () => {
    const { stream } = read(
      '@formula\n\\sqrt{25} || √25\nfive\n@formula\nE = mc²\n@steps\n\\frac{1}{2} || ½ ||\n@turn\nOk?',
    );
    expect(stream.parts).toEqual([
      { type: 'text', text: '√25\nfive' },
      { type: 'text', text: 'E = mc²' },
      { type: 'steps', steps: [{ text: '½' }] },
      { type: 'turn', text: 'Ok?' },
    ]);
  });

  it('does not count TEX too long to draw as maths', () => {
    const { stream } = read(`@formula\n${'x'.repeat(301)} || x || ex`);
    expect(stream.parts).toEqual([{ type: 'text', text: 'x' }]);
  });

  it('drops empty parts and code fences', () => {
    const { stream } = read(
      '```\n@example\n\n@steps\n\n@formula\n@explain\nWater boils.\n```\n@turn\n',
    );
    expect(stream.parts).toEqual([{ type: 'text', text: 'Water boils.' }]);
  });

  it('holds no more parts, steps or letters than a lesson needs', () => {
    expect(read('@explain\nx\n'.repeat(20)).stream.parts).toHaveLength(12);
    const [steps] = read(`@steps\n${'Go on.\n'.repeat(15)}`).stream.parts!;
    expect(steps).toMatchObject({ type: 'steps' });
    expect((steps as { steps: unknown[] }).steps).toHaveLength(10);
    const long = read('word '.repeat(1000), 100).stream;
    expect(long.content).toHaveLength(4000);
    expect(long.content.endsWith('…')).toBe(true);
    expect(
      (read(`@explain\n${'y'.repeat(2000)}`).stream.parts![0] as { text: string }).text,
    ).toHaveLength(1500);
  });

  it('has nothing to say for an empty answer, or one that is only markers', () => {
    expect(read('  \n ').stream.text).toBe('');
    const markers = read('@example\n@turn').stream;
    expect([markers.text, markers.parts, markers.content]).toEqual(['', null, '']);
  });
});
