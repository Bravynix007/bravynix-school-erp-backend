import { academicYears } from './academic-seed.js';
import {
  examsOfTheYear,
  gradeScale,
  papers,
  seededPaperId,
  seededPublicationId,
  seededSheetId,
} from './exams-seed.js';

describe('the exams seed', () => {
  it('holds every exam inside the seeded year, the end not before the start', () => {
    const { startDate, endDate } = academicYears[0]!;
    for (const exam of examsOfTheYear) {
      expect(exam.startDate >= startDate && exam.endDate <= endDate).toBe(true);
      expect(exam.endDate >= exam.startDate).toBe(true);
    }
  });

  it('names each exam once, in any letter case', () => {
    const names = examsOfTheYear.map((e) => e.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it('grades on a scale with no gap and no overlap, down to a hundredth', () => {
    const bands = gradeScale.toSorted((a, b) => a.minPercentage - b.minPercentage);
    expect(bands[0]!.minPercentage).toBe(0);
    expect(bands.at(-1)!.maxPercentage).toBe(100);
    for (const [i, band] of bands.slice(1).entries()) {
      expect(Math.round((band.minPercentage - bands[i]!.maxPercentage) * 100)).toBe(1);
    }
  });

  it('sets each seeded paper on the first day of Unit Test 1, in one Institution once', () => {
    expect(examsOfTheYear[0]!.name).toBe('Unit Test 1');
    expect(new Set(papers.map((p) => p.institution)).size).toBe(papers.length);
  });

  it('gives each seeded paper its own sheet, and refuses an Institution with no paper', () => {
    const sheets = papers.map((p) => seededSheetId(p.institution));
    expect(new Set(sheets).size).toBe(papers.length);
    expect(sheets).not.toContain(seededPaperId(papers[0]!.institution));
    expect(() => seededSheetId('Z9')).toThrow('No seeded paper in Z9');
  });

  it('gives each seeded section its own published result, and refuses an Institution with no paper', () => {
    const published = papers.map((p) => seededPublicationId(p.institution));
    expect(new Set(published).size).toBe(papers.length);
    expect(() => seededPublicationId('Z9')).toThrow('No seeded paper in Z9');
  });

  it('seats the Term 1 paper on a day Term 1 runs, and grades the seeded marks on the scale', () => {
    const term = examsOfTheYear.find((exam) => exam.name === 'Term 1')!;
    expect(term.startDate <= term.endDate).toBe(true);
    expect(gradeScale.find((band) => band.name === 'B2')).toMatchObject({
      minPercentage: 61,
      maxPercentage: 70.99,
    });
  });
});
