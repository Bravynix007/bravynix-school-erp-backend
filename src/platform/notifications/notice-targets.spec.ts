import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Phase 8 decision 9: every notice opens a screen ("Every notification opens its screen", BUILD_PLAN phase 8). The
 * modules write their notices as object literals with a `sourceKey`, so this reads the source and fails for a literal
 * that sets no `target`, whoever sends it. A notice that opens nothing must be an account notice (category 0, "opens
 * no screen", API design 10.2x) and be listed here with its reason.
 */
const OPENS_NOTHING: Record<string, string> = {
  'src/modules/people/admin-access.notice.ts':
    'Admin access given or removed is an account notice (PRD 10); the mail and the inbox line say all there is',
};

const ROOT = join(import.meta.dirname, '..', '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'migrations' ? [] : sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });
}

interface Literal {
  file: string;
  line: number;
  hasTarget: boolean;
  isAccount: boolean;
}

/** The notice literals of a file: from each `sourceKey:` property to the brace that closes its object. */
function literalsOf(path: string): Literal[] {
  const lines = readFileSync(path, 'utf8').split('\n');
  const found: Literal[] = [];
  lines.forEach((text, index) => {
    const key = /^(\s+)sourceKey:(?!\s*string;)/.exec(text);
    if (!key) return;
    const indent = key[1]!.length;
    let end = index + 1;
    while (end < lines.length) {
      const next = lines[end]!;
      if (next.trim().startsWith('}') && next.length - next.trimStart().length < indent) break;
      end += 1;
    }
    const block = lines.slice(index, end);
    found.push({
      file: relative(ROOT, path),
      line: index + 1,
      hasTarget: block.some((row) => new RegExp(`^\\s{${indent.toString()}}target:`).test(row)),
      isAccount: block.some((row) => /category:\s*ACCOUNT_CATEGORY/.test(row)),
    });
  });
  return found;
}

const literals = sources(join(ROOT, 'src')).flatMap(literalsOf);

describe('what every notice opens', () => {
  it('finds the notices of every sender, so that it cannot pass by reading nothing', () => {
    // Attendance, fees (3), platform dues, events, exams (3), marks sheets, announcements, diary, admissions, admin access.
    expect(literals.length).toBeGreaterThanOrEqual(15);
    expect(new Set(literals.map((item) => item.file)).size).toBeGreaterThanOrEqual(12);
  });

  it('gives every notice a target, except the account notices listed with their reason', () => {
    const without = literals
      .filter((item) => !item.hasTarget && !(item.file in OPENS_NOTHING))
      .map((item) => `${item.file}:${item.line.toString()}`);
    expect(without).toEqual([]);
  });

  it('lets only an account notice open nothing, and keeps the list honest', () => {
    for (const file of Object.keys(OPENS_NOTHING)) {
      const own = literals.filter((item) => item.file === file);
      expect(own.length, `${file} no longer writes a notice`).toBeGreaterThan(0);
      for (const item of own) {
        expect(item.hasTarget, `${file} now has a target: take it off the list`).toBe(false);
        expect(item.isAccount, `${file} opens nothing but is not an account notice`).toBe(true);
      }
    }
  });
});
