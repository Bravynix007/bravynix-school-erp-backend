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

const nothing = () => undefined;

/** The caption of the first part of an answer. */
const captionOf = (answer: string): unknown =>
  (read(answer).stream.parts![0] as { caption?: string }).caption;

/** The kinds of the parts of an answer that stopped at the model's token limit. */
function cut(answer: string) {
  const stream = new AnswerStream(nothing, nothing);
  stream.push(answer);
  stream.end(true);
  return stream.parts?.map((part) => part.type);
}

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
    expect(read('One\n@two and a half\n  \nthree@four\n@').joined).toBe(
      'One\n@two and a half\n\nthree@four\n@',
    );
  });

  it.each([1, 7, 2000])('reads a lesson into its parts, in pieces of %i', (size) => {
    const { stream } = read(LESSON, size);
    expect(stream.parts).toEqual(PARTS);
  });

  it('sends each part before its words, which read as a lesson without the app’s drawings', () => {
    const { sent, joined, stream } = read(LESSON);
    expect(sent[0]).toEqual(PARTS[0]);
    expect(sent[1]).toBe('Cut one roti into 4 equal pieces and eat 1.');
    expect(sent[2]).toEqual(PARTS[1]);
    // A fraction has no words of its own, so what it shows is said.
    expect(sent[3]).toBe('\n\nA roti in 4 pieces with 1 eaten');
    expect(sent[4]).toEqual(PARTS[2]);
    expect(joined).toBe(
      [
        'Cut one roti into 4 equal pieces and eat 1.',
        'A roti in 4 pieces with 1 eaten',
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

  it('keeps every part and step, so the last step with the answer and the question to try are there', () => {
    const many = read(`${'@explain\nx\n'.repeat(20)}@turn\nYour go?`).stream.parts!;
    expect(many).toHaveLength(21);
    expect(many.at(-1)).toEqual({ type: 'turn', text: 'Your go?' });
    const [steps] = read(`@steps\n${'Go on.\n'.repeat(15)}So x = 4.`).stream.parts!;
    expect((steps as { steps: unknown[] }).steps).toHaveLength(16);
    expect((steps as { steps: unknown[] }).steps.at(-1)).toEqual({ text: 'So x = 4.' });
    const long = read(`@explain\n${'word '.repeat(1000)}`, 100).stream;
    expect((long.parts![0] as { text: string }).text).toHaveLength(4000);
    expect(long.content).toHaveLength(4000);
    expect(long.content.endsWith('…')).toBe(true);
  });

  it.each([
    ['**@example**', 'example'],
    ['## @Example:', 'example'],
    ['__@example__', 'example'],
    ['@ example', 'example'],
    ['@examples', 'example'],
    ['> @explanation', 'text'],
    ['@your_turn', 'turn'],
    ['**@Turn:**', 'turn'],
  ])('takes %s for a marker, never showing it', (marker, type) => {
    const { stream, joined } = read(`${marker}\nA roti.`);
    expect(stream.parts).toEqual([{ type, text: 'A roti.' }]);
    expect(joined).toBe('A roti.');
  });

  it.each(['@step', '@formulas', '**@picture** fraction'])('takes %s for its marker', (marker) => {
    const lines = marker.includes('picture')
      ? 'parts: 2\nshaded: 1'
      : '1 + 1 = 2 || 1 + 1 = 2 || two';
    const [part] = read(`${marker}\n${lines}`).stream.parts!;
    expect(part!.type).toBe(
      marker === '@step' ? 'steps' : marker === '@formulas' ? 'formula' : 'picture',
    );
  });

  it('shows no marker of the model’s own making or in another language: its words explain', () => {
    for (const marker of ['@note', '@उदाहरण', '@सूत्र यह रोटी है']) {
      const { stream, joined } = read(`@turn\nOk?\n${marker}\nA roti.`);
      expect(stream.parts![1]).toMatchObject({ type: 'text' });
      expect(joined).not.toContain('@');
    }
  });

  it('leaves a line of code that begins with @ as it is', () => {
    const [part] = read('@explain\nWrite this:\n@Override public void run()').stream.parts!;
    expect(part).toEqual({ type: 'text', text: 'Write this:\n@Override public void run()' });
    expect(read('@gmail.com is an address').joined).toBe('@gmail.com is an address');
  });

  it('makes a formula of each line of maths, with the words after it as its caption', () => {
    const { stream, joined } = read(
      '@formula\nThe two rules:\nP = 2(l + b) || P = 2(l + b) || P is twice l plus b\nthe way round\nA = l \\times b || A = l × b || A is l times b\nthe space inside',
    );
    expect(stream.parts).toEqual([
      { type: 'text', text: 'The two rules:' },
      {
        type: 'formula',
        tex: 'P = 2(l + b)',
        plain: 'P = 2(l + b)',
        spoken: 'P is twice l plus b',
        caption: 'the way round',
      },
      {
        type: 'formula',
        tex: 'A = l \\times b',
        plain: 'A = l × b',
        spoken: 'A is l times b',
        caption: 'the space inside',
      },
    ]);
    expect(joined).not.toContain('||');
  });

  it('never shows TEX: maths in a sentence’s place is written in its plain form', () => {
    const maths = '\\frac{1}{2} || ½ || one half';
    for (const marker of ['@example', '@explain', '@turn']) {
      const { stream, joined } = read(`${marker}\nThink:\n${maths}`);
      expect(stream.parts![0]).toMatchObject({ text: 'Think:\n½' });
      expect(joined).toBe('Think:\n½');
    }
    // Before any marker too, and in a formula's caption.
    expect(read(maths).joined).toBe('½');
    expect(read('$x^{2}$ || x²').joined).toBe('x²');
    expect(captionOf(`@formula\na || a || ay\n\\sqrt{4} || √4`)).toBe('√4');
  });

  it('takes the dollar signs and brackets off TEX', () => {
    for (const written of ['$x^2$', '$$x^2$$', '\\(x^2\\)', '\\[x^2\\]']) {
      expect(read(`@formula\n${written} || x² || x squared`).stream.parts![0]).toMatchObject({
        tex: 'x^2',
      });
    }
  });

  it('keeps a percent sign drawn, where TeX would take the rest of the line for a comment', () => {
    const [bare, escaped] = read(
      '@formula\n50% of 20 = 10 || 50% of 20 = 10 || half\n5\\% || 5% || five percent',
    ).stream.parts!;
    expect(bare).toMatchObject({ tex: '50\\% of 20 = 10', plain: '50% of 20 = 10' });
    expect(escaped).toMatchObject({ tex: '5\\%', plain: '5%' });
  });

  it.each([
    'Write if (a || b) in the program.',
    '|| means or',
    'Use a || b, never a | b.',
    'if (a || b || c) stops at the first true one',
  ])('keeps every word of "%s"', (line) => {
    const [steps] = read(`@steps\n${line}`).stream.parts!;
    expect(steps).toEqual({ type: 'steps', steps: [{ text: line }] });
    expect(read(`@explain\n${line}`).stream.parts![0]).toMatchObject({ text: line });
  });

  it('leaves out a picture cut off by the token limit, and keeps words cut off', () => {
    expect(cut('@example\nA line.\n@picture number_line\nfrom: 0\nto: 10\nstep: 1')).toEqual([
      'example',
    ]);
    expect(cut('@example\nA line.\n@turn\nWhat is')).toEqual(['example', 'turn']);
  });

  it('says whether anything has gone to the phone', () => {
    const stream = new AnswerStream(nothing, nothing);
    stream.push('@example\nA rot');
    expect(stream.started).toBe(false);
    stream.push('i.\n@turn\n');
    expect(stream.started).toBe(true);
    const drawnOnly = new AnswerStream(nothing, nothing);
    drawnOnly.push('@picture fraction\nparts: 2\nshaded: 1\n@turn\n');
    expect([drawnOnly.started, drawnOnly.text]).toEqual([true, '']);
  });

  it('has nothing to say for an empty answer, or one that is only markers', () => {
    expect(read('  \n ').stream.text).toBe('');
    const markers = read('@example\n@turn').stream;
    expect([markers.text, markers.parts, markers.content]).toEqual(['', null, '']);
  });
});
