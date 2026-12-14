import { AppException } from '../../common/http/app-exception.js';
import {
  monthOf,
  monthRange,
  requireSetting,
  sameSettings,
  settingsAfter,
} from './ai-usage.rules.js';

describe('monthRange', () => {
  it.each([
    ['2026-12', '2026-12-01', '2026-12-31'],
    ['2026-11', '2026-11-01', '2026-11-30'],
    ['2027-02', '2027-02-01', '2027-02-28'],
    ['2028-02', '2028-02-01', '2028-02-29'],
  ])('%s runs from %s to %s', (month, from, to) => {
    expect(monthRange(month)).toEqual({ from, to });
  });

  it('names the month of an India date', () => {
    expect(monthOf('2026-12-14')).toBe('2026-12');
  });
});

describe('the settings change', () => {
  const current = { aiEnabled: true, monthlyQuestionCap: null };

  it('needs at least one setting', () => {
    expect(() => requireSetting({})).toThrow(AppException);
    expect(() => requireSetting({ aiEnabled: false })).not.toThrow();
    // null is a setting: it puts the cap back to the platform default.
    expect(() => requireSetting({ monthlyQuestionCap: null })).not.toThrow();
  });

  it('keeps what the change leaves out, and takes null as the default cap', () => {
    expect(settingsAfter(current, { monthlyQuestionCap: 40 })).toEqual({
      aiEnabled: true,
      monthlyQuestionCap: 40,
    });
    expect(
      settingsAfter({ aiEnabled: false, monthlyQuestionCap: 40 }, { monthlyQuestionCap: null }),
    ).toEqual({
      aiEnabled: false,
      monthlyQuestionCap: null,
    });
    expect(settingsAfter(current, { aiEnabled: false })).toEqual({
      aiEnabled: false,
      monthlyQuestionCap: null,
    });
  });

  it('knows a change that changes nothing', () => {
    expect(sameSettings(current, settingsAfter(current, { aiEnabled: true }))).toBe(true);
    expect(sameSettings(current, settingsAfter(current, { monthlyQuestionCap: 0 }))).toBe(false);
  });
});
