import { ChecklistStatus, progressOf } from './notes.rules.js';

describe('progressOf', () => {
  it('is ticked items over all items, rounded', () => {
    expect(progressOf(1, 3)).toEqual({
      done: 1,
      total: 3,
      percent: 33,
      status: ChecklistStatus.InProgress,
    });
    expect(progressOf(2, 3).percent).toBe(67);
    expect(progressOf(0, 4).percent).toBe(0);
  });

  it('is Completed at 100% and not before', () => {
    expect(progressOf(4, 4)).toEqual({
      done: 4,
      total: 4,
      percent: 100,
      status: ChecklistStatus.Completed,
    });
    expect(progressOf(199, 200).status).toBe(ChecklistStatus.InProgress);
  });

  it('is 0% and In Progress for a checklist with no items', () => {
    expect(progressOf(0, 0)).toEqual({
      done: 0,
      total: 0,
      percent: 0,
      status: ChecklistStatus.InProgress,
    });
  });
});
