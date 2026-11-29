import {
  blockersOf,
  byRoll,
  classAverageOf,
  gradeOf,
  percentageOf,
  totalsOf,
  type GradeRange,
  type ResultPaper,
} from './result.rules.js';

const maths: ResultPaper = {
  id: 'maths',
  subjectId: 's1',
  maxMarks: 100,
  passingMarks: 35,
  sheetStatus: 3,
};
const science: ResultPaper = {
  id: 'science',
  subjectId: 's2',
  maxMarks: 50,
  passingMarks: 20,
  sheetStatus: 3,
};
const bands: GradeRange[] = [
  { name: 'A', minPercentage: 80, maxPercentage: 100 },
  { name: 'B', minPercentage: 60, maxPercentage: 79.99 },
];

describe('percentageOf', () => {
  it.each([
    [92.5, 100, 92.5],
    [1, 3, 33.33],
    [2, 3, 66.67],
    [0, 50, 0],
    [0.5, 200, 0.25],
    [1, 8, 12.5],
    [0.01, 3, 0.33],
  ])('%s out of %s is %s', (obtained, max, expected) => {
    expect(percentageOf(obtained, max)).toBe(expected);
  });

  it('rounds a half up, as a sum of two-decimal marks reaches it', () => {
    expect(percentageOf(0.01, 8)).toBe(0.13);
    expect(percentageOf(0.1 + 0.2, 100)).toBe(0.3);
  });

  it('says nothing when there was nothing to score out of', () => {
    expect(percentageOf(0, 0)).toBeNull();
  });
});

describe('gradeOf', () => {
  it('finds the band that holds the percentage, both ends included', () => {
    expect(gradeOf(80, bands)).toBe('A');
    expect(gradeOf(100, bands)).toBe('A');
    expect(gradeOf(79.99, bands)).toBe('B');
    expect(gradeOf(60, bands)).toBe('B');
  });

  it('is empty below every band, in a gap, without bands or without a percentage', () => {
    expect(gradeOf(59.99, bands)).toBeNull();
    expect(gradeOf(79.995, bands)).toBeNull();
    expect(gradeOf(90, [])).toBeNull();
    expect(gradeOf(null, bands)).toBeNull();
  });
});

describe('totalsOf', () => {
  const papers = [maths, science];

  it('adds the marks, takes the percentage and grade, and passes a student above every passing mark', () => {
    expect(
      totalsOf(
        papers,
        [
          { examPaperId: 'maths', isAbsent: false, obtainedMarks: 92.5 },
          { examPaperId: 'science', isAbsent: false, obtainedMarks: 40 },
        ],
        bands,
      ),
    ).toEqual({
      totalObtained: 132.5,
      totalMax: 150,
      percentage: 88.33,
      gradeName: 'A',
      isPassed: true,
    });
  });

  it('fails a student under the passing marks of any one paper, however high the total', () => {
    const totals = totalsOf(
      papers,
      [
        { examPaperId: 'maths', isAbsent: false, obtainedMarks: 100 },
        { examPaperId: 'science', isAbsent: false, obtainedMarks: 19.99 },
      ],
      bands,
    );
    expect(totals.isPassed).toBe(false);
    expect(totals.percentage).toBe(79.99);
    expect(totals.gradeName).toBe('B');
  });

  it('passes exactly at the passing marks', () => {
    expect(
      totalsOf([maths], [{ examPaperId: 'maths', isAbsent: false, obtainedMarks: 35 }], bands)
        .isPassed,
    ).toBe(true);
  });

  it('counts an Absent paper as a fail and its maximum as set, with nothing obtained', () => {
    expect(
      totalsOf(
        papers,
        [
          { examPaperId: 'maths', isAbsent: true, obtainedMarks: null },
          { examPaperId: 'science', isAbsent: false, obtainedMarks: 50 },
        ],
        bands,
      ),
    ).toEqual({
      totalObtained: 50,
      totalMax: 150,
      percentage: 33.33,
      gradeName: null,
      isPassed: false,
    });
  });

  it('fails a student who was Absent even on a paper that passes at 0 marks', () => {
    const open: ResultPaper = { ...maths, passingMarks: 0 };
    expect(
      totalsOf(
        [open, science],
        [
          { examPaperId: 'maths', isAbsent: true, obtainedMarks: null },
          { examPaperId: 'science', isAbsent: false, obtainedMarks: 50 },
        ],
        bands,
      ).isPassed,
    ).toBe(false);
    expect(
      totalsOf(
        [open, science],
        [
          { examPaperId: 'maths', isAbsent: false, obtainedMarks: 0 },
          { examPaperId: 'science', isAbsent: false, obtainedMarks: 50 },
        ],
        bands,
      ).isPassed,
    ).toBe(true);
  });

  it('counts only the papers the student has a mark on, and ignores a mark of another paper', () => {
    const totals = totalsOf(
      papers,
      [
        { examPaperId: 'maths', isAbsent: false, obtainedMarks: 50 },
        { examPaperId: 'elsewhere', isAbsent: false, obtainedMarks: 99 },
      ],
      bands,
    );
    expect(totals).toMatchObject({ totalObtained: 50, totalMax: 100, percentage: 50 });
  });

  it('has nothing to say of a student with no mark', () => {
    expect(totalsOf(papers, [], bands)).toEqual({
      totalObtained: 0,
      totalMax: 0,
      percentage: null,
      gradeName: null,
      isPassed: null,
    });
  });

  it('leaves out the grade when the Institution has no bands', () => {
    expect(
      totalsOf([maths], [{ examPaperId: 'maths', isAbsent: false, obtainedMarks: 90 }], [])
        .gradeName,
    ).toBeNull();
  });
});

describe('classAverageOf', () => {
  it('is the mean of the percentages, two decimals, half up, leaving out students with none', () => {
    expect(classAverageOf([90, 80, null, 70.5])).toBe(80.17);
    expect(classAverageOf([0.01, 0.02])).toBe(0.02);
  });

  it('is empty when nobody has a percentage', () => {
    expect(classAverageOf([])).toBeNull();
    expect(classAverageOf([null])).toBeNull();
  });
});

describe('blockersOf', () => {
  it('has none when every paper is Locked and there is a band', () => {
    expect(blockersOf([maths, science], 2)).toEqual([]);
  });

  it('names the papers still open: Draft, Submitted or without a sheet', () => {
    const open = [
      { ...maths, sheetStatus: 1 },
      { ...science, sheetStatus: null },
      { ...maths, id: 'other', sheetStatus: 2 },
    ];
    expect(blockersOf([...open, { ...maths, id: 'done' }], 1)).toEqual([
      { code: 'SHEETS_NOT_LOCKED', papers: open },
    ]);
  });

  it('names a section without a paper and an Institution without a band', () => {
    expect(blockersOf([], 0)).toEqual([{ code: 'NO_PAPERS' }, { code: 'NO_GRADE_BANDS' }]);
  });
});

describe('byRoll', () => {
  it('puts the shorter, numeric, roll numbers first', () => {
    const rolls = ['10', '2', '1', 'A1', '9'].map((rollNumber) => ({ rollNumber }));
    expect(rolls.toSorted(byRoll).map((student) => student.rollNumber)).toEqual([
      '1',
      '2',
      '9',
      '10',
      'A1',
    ]);
  });
});
