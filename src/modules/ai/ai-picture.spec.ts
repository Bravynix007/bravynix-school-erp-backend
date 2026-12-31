import { clipped, pictureLines, pictureOf, pictureWords, type AiPicture } from './ai-picture.js';

const drawn = (kind: string, ...lines: string[]) => pictureOf(kind, lines)?.picture;

describe('the picture of a learning answer', () => {
  it('reads a fraction, with a circle when no shape is named', () => {
    expect(
      pictureOf('fraction', [
        'shape: bar',
        'parts: 4',
        'shaded: 1',
        'shaded_label: eaten',
        'rest_label: 3 pieces left',
        'alt: A bar in 4 pieces with 1 shaded',
      ]),
    ).toEqual({
      picture: {
        kind: 'fraction',
        shape: 'bar',
        parts: 4,
        shaded: 1,
        shadedLabel: 'eaten',
        restLabel: '3 pieces left',
      },
      alt: 'A bar in 4 pieces with 1 shaded',
    });
    expect(pictureOf('Fraction', ['parts: 2', 'shaded: 0'])).toEqual({
      picture: { kind: 'fraction', shape: 'circle', parts: 2, shaded: 0 },
    });
  });

  it.each([
    ['more shaded than there are parts', ['parts: 3', 'shaded: 4']],
    ['more parts than a phone can show', ['parts: 13', 'shaded: 1']],
    ['no parts', ['shaded: 1']],
    ['half a part', ['parts: 2.5', 'shaded: 1']],
    ['a word for a number', ['parts: four', 'shaded: 1']],
  ])('draws no fraction with %s', (_, lines) => {
    expect(drawn('fraction', ...lines)).toBeUndefined();
  });

  it('reads a number line, with fractions for points', () => {
    expect(
      drawn('number line', 'from: 0', 'to: 1', 'step: 0.25', 'point: 3/4 | three quarters'),
    ).toEqual({
      kind: 'number_line',
      from: 0,
      to: 1,
      step: 0.25,
      points: [{ value: 0.75, label: 'three quarters' }],
    });
    expect(drawn('number_line', 'from: -5', 'to: 5', 'step: 1', 'point: -2')).toMatchObject({
      points: [{ value: -2 }],
    });
  });

  it.each([
    ['runs backwards', ['from: 5', 'to: 1', 'step: 1']],
    ['has no step', ['from: 0', 'to: 1', 'step: 0']],
    ['has too many steps', ['from: 0', 'to: 100', 'step: 1']],
    ['marks a point outside it', ['from: 0', 'to: 1', 'step: 1', 'point: 2']],
    ['marks too many points', ['from: 0', 'to: 9', 'step: 1', ...Array(9).fill('point: 1')]],
    ['divides by zero', ['from: 0', 'to: 1/0', 'step: 1']],
  ])('draws no number line that %s', (_, lines) => {
    expect(drawn('number_line', ...lines)).toBeUndefined();
  });

  it('reads a right triangle whose sides agree with the mark', () => {
    expect(
      drawn(
        'triangle',
        'a: 3',
        'b: 4',
        'c: 5',
        'label_a: a = 3 cm',
        'label_b: b = 4 cm',
        'label_c: c = ?',
        'right_angle: yes',
      ),
    ).toEqual({
      kind: 'triangle',
      sides: [3, 4, 5],
      labels: ['a = 3 cm', 'b = 4 cm', 'c = ?'],
      rightAngle: true,
    });
    expect(drawn('triangle', 'a: 5', 'b: 5', 'c: 5')).toEqual({
      kind: 'triangle',
      sides: [5, 5, 5],
      labels: ['', '', ''],
      rightAngle: false,
    });
  });

  it.each([
    ['sides that cannot meet', ['a: 1', 'b: 2', 'c: 5']],
    ['sides that only make a line', ['a: 2', 'b: 3', 'c: 5']],
    ['a sliver', ['a: 1', 'b: 10', 'c: 10']],
    ['a right angle its sides do not make', ['a: 3', 'b: 4', 'c: 6', 'right_angle: yes']],
    ['a side left out', ['a: 3', 'b: 4']],
    ['a side that is not above zero', ['a: -3', 'b: 4', 'c: 5']],
  ])('draws no triangle with %s', (_, lines) => {
    expect(drawn('triangle', ...lines)).toBeUndefined();
  });

  it('reads a rectangle and a circle', () => {
    expect(drawn('rectangle', 'width: 6', 'height: 4', 'width_label: 6 cm')).toEqual({
      kind: 'rectangle',
      width: 6,
      height: 4,
      widthLabel: '6 cm',
    });
    expect(drawn('circle', 'radius_label: r = 7 cm')).toEqual({
      kind: 'circle',
      radiusLabel: 'r = 7 cm',
    });
    expect(drawn('circle', 'diameter_label: 14 cm')).toEqual({
      kind: 'circle',
      diameterLabel: '14 cm',
    });
    expect(drawn('rectangle', 'width: 100', 'height: 1')).toBeUndefined();
    expect(drawn('rectangle', 'width: 6')).toBeUndefined();
    expect(drawn('circle', 'alt: a circle')).toBeUndefined();
  });

  it('reads a line graph whose points run left to right', () => {
    expect(drawn('line_graph', 'x_label: hours', 'point: 0, 0', 'point: 1, 2')).toEqual({
      kind: 'line_graph',
      xLabel: 'hours',
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 2 },
      ],
    });
    expect(drawn('line_graph', 'point: 0, 0')).toBeUndefined();
    expect(drawn('line_graph', 'point: 1, 0', 'point: 1, 2')).toBeUndefined();
    expect(drawn('line_graph', 'point: 0, 0', 'point: one, 2')).toBeUndefined();
    const eleven = Array.from({ length: 11 }, (_, x) => `point: ${x}, 1`);
    expect(drawn('line_graph', ...eleven)).toBeUndefined();
  });

  it('reads a bar chart', () => {
    expect(drawn('bar chart', 'y_label: pupils', 'bar: Red | 4', 'bar: Blue | 0')).toEqual({
      kind: 'bar_chart',
      yLabel: 'pupils',
      bars: [
        { label: 'Red', value: 4 },
        { label: 'Blue', value: 0 },
      ],
    });
    expect(drawn('bar_chart', 'bar: Red | -1')).toBeUndefined();
    expect(drawn('bar_chart', 'bar: Red')).toBeUndefined();
    expect(drawn('bar_chart', 'bar: Red | 0')).toBeUndefined();
    expect(drawn('bar_chart', 'y_label: pupils')).toBeUndefined();
    const nine = Array.from({ length: 9 }, (_, at) => `bar: b${at} | 1`);
    expect(drawn('bar_chart', ...nine)).toBeUndefined();
  });

  it('reads a cycle and a flow, and draws neither cut short', () => {
    expect(
      drawn('cycle', 'item: Evaporation | Sun heats water', 'item: Clouds', 'item: Rain'),
    ).toEqual({
      kind: 'cycle',
      items: [
        { title: 'Evaporation', note: 'Sun heats water' },
        { title: 'Clouds' },
        { title: 'Rain' },
      ],
    });
    expect(drawn('flow', 'item: Grass', 'item: Deer')).toMatchObject({ kind: 'flow' });
    expect(drawn('cycle', 'item: One', 'item: Two')).toBeUndefined();
    expect(drawn('flow', 'item: One')).toBeUndefined();
    expect(drawn('flow', ...Array(7).fill('item: One'))).toBeUndefined();
    expect(drawn('flow', 'item: One', 'item: | no title')).toBeUndefined();
  });

  it('reads a number written with the minus sign of print or a dash', () => {
    for (const minus of ['−', '–']) {
      expect(
        drawn('number_line', `from: ${minus}5`, 'to: 5', 'step: 1', `point: ${minus}2`),
      ).toMatchObject({ from: -5, points: [{ value: -2 }] });
    }
  });

  it('takes no number too large to read on a picture', () => {
    expect(drawn('rectangle', 'width: 1000000', 'height: 1000000')).toBeDefined();
    expect(drawn('rectangle', 'width: 1000001', 'height: 1000001')).toBeUndefined();
    expect(drawn('number_line', 'from: -1000001', 'to: 0', 'step: 1000001')).toBeUndefined();
  });

  it('draws no number line that marks a point before it, and no fraction of no parts', () => {
    expect(drawn('number_line', 'from: 1', 'to: 3', 'step: 1', 'point: 0')).toBeUndefined();
    expect(drawn('fraction', 'parts: 0', 'shaded: 0')).toBeUndefined();
  });

  it('counts 20 steps of a tenth as 20, whatever the arithmetic makes of them', () => {
    // (2.3 - 0.3) / 0.1 comes to a hair over 20.
    expect(drawn('number_line', 'from: 0.3', 'to: 2.3', 'step: 0.1')).toBeDefined();
  });

  it('writes a triangle with no right angle back as such', () => {
    const picture = drawn('triangle', 'a: 4', 'b: 5', 'c: 6')!;
    expect(pictureLines(picture)).toContain('right_angle: no');
  });

  it('draws nothing for a kind it does not know', () => {
    expect(pictureOf('photo', ['alt: a cat'])).toBeUndefined();
    expect(pictureOf('constructor', [])).toBeUndefined();
    expect(pictureOf('toString', [])).toBeUndefined();
    expect(pictureOf('', [])).toBeUndefined();
  });

  it('cuts a label that is too long, and keeps none that is blank', () => {
    expect(clipped('  ', 40)).toBeUndefined();
    expect(clipped(undefined, 40)).toBeUndefined();
    expect(clipped('abcdef', 4)).toBe('abc…');
    // A letter outside the first plane is one letter, never half.
    expect(clipped('𝑥𝑥𝑥𝑥𝑥', 3)).toBe('𝑥𝑥…');
  });

  it('gives words only for a picture that carries part of the lesson', () => {
    expect(pictureWords(drawn('flow', 'item: Grass | makes food', 'item: Deer') as AiPicture)).toBe(
      '1. Grass - makes food\n2. Deer',
    );
    expect(pictureWords(drawn('bar_chart', 'bar: Red | 4') as AiPicture)).toBe('Red: 4');
    expect(pictureWords(drawn('fraction', 'parts: 2', 'shaded: 1') as AiPicture)).toBe('');
  });

  it.each([
    ['fraction', 'shape: bar', 'parts: 4', 'shaded: 1', 'shaded_label: eaten', 'rest_label: left'],
    ['number_line', 'from: 0', 'to: 2', 'step: 1', 'point: 1 | one', 'point: 2'],
    ['triangle', 'a: 3', 'b: 4', 'c: 5', 'label_a: 3', 'label_c: ?', 'right_angle: yes'],
    ['rectangle', 'width: 6', 'height: 4', 'width_label: 6 cm', 'height_label: 4 cm'],
    ['circle', 'radius_label: 7 cm', 'diameter_label: 14 cm'],
    ['line_graph', 'x_label: hours', 'y_label: km', 'point: 0, 0', 'point: 1, 2.5'],
    ['bar_chart', 'y_label: pupils', 'bar: Red | 4'],
    ['cycle', 'item: One | first', 'item: Two', 'item: Three'],
    ['flow', 'item: One', 'item: Two | second'],
  ])('writes a %s back as lines that read the same', (kind, ...lines) => {
    const picture = drawn(kind, ...lines)!;
    expect(drawn(kind, ...pictureLines(picture))).toEqual(picture);
  });
});
