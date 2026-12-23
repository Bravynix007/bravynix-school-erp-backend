/**
 * ops/monitoring/setup.sh, which the owner runs once against production (docs/OPERATIONS.md), run here against a
 * stand-in for `gcloud` that keeps what it is asked to create.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { SWEEP_DONE_MESSAGE } from './sweeps.rules.js';

const SCRIPT = resolve('ops/monitoring/setup.sh');

// Every `list` answers with nothing and succeeds when nothing is there, as gcloud does.
const FAKE_GCLOUD = `#!/usr/bin/env bash
echo "$*" >>"$FAKE/calls"
named=""
for arg in "$@"; do
  [[ $arg == --filter=displayName=* ]] && named=\${arg#*=\\"} && named=\${named%\\"}
  [[ $arg == --policy-from-file=* ]] && cp "\${arg#*=}" "$FAKE/policy-$(ls "$FAKE" | grep -c policy-).json"
  [[ $arg == --log-filter=* ]] && echo "\${arg#*=}" >"$FAKE/metric"
done
case "$*" in
  *"services describe"*) echo https://api-123.asia-south1.run.app ;;
  *"channels list"*) cat "$FAKE/channel" 2>/dev/null ;;
  *"channels create"*) echo projects/p/notificationChannels/7 | tee "$FAKE/channel" ;;
  *"metrics describe"*) [[ -f $FAKE/metric ]]; exit ;;
  *"list-configs"*) cat "$FAKE/uptime" 2>/dev/null ;;
  *"uptime create"*) echo projects/p/uptimeCheckConfigs/check-9 >"$FAKE/uptime" ;;
  *"policies list"*) grep -lF "\\"displayName\\": \\"$named\\"," "$FAKE"/policy-*.json 2>/dev/null ;;
esac
exit 0
`;

interface Policy {
  displayName: string;
  conditions: Record<string, unknown>[];
}

describe.skipIf(process.platform === 'win32')('The production alert setup script', () => {
  let fake: string;

  beforeAll(() => {
    fake = mkdtempSync(join(tmpdir(), 'erp-alerts-'));
    writeFileSync(join(fake, 'gcloud'), FAKE_GCLOUD);
    chmodSync(join(fake, 'gcloud'), 0o755);
  });
  afterAll(() => rmSync(fake, { recursive: true, force: true }));

  const run = (...args: string[]) =>
    execFileSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
      env: { PATH: `${fake}${delimiter}${process.env['PATH']}`, FAKE: fake },
    });
  const calls = () => readFileSync(join(fake, 'calls'), 'utf8');
  const policies = () =>
    readdirSync(fake)
      .filter((file) => file.startsWith('policy-'))
      .map((file) => JSON.parse(readFileSync(join(fake, file), 'utf8')) as Policy);

  it('asks for an email address before it touches anything', () => {
    expect(() => run()).toThrow(/usage: bash ops\/monitoring\/setup\.sh/);
    expect(readdirSync(fake)).toEqual(['gcloud']);
  });

  it('creates the channel, the check of /health/ready and every alert, all valid JSON', () => {
    run('ops@example.test');

    expect(calls()).toContain('--channel-labels=email_address=ops@example.test');
    expect(calls()).toContain('host=api-123.asia-south1.run.app,project_id=bravynix-school-erp');
    expect(calls()).toContain('--path=/health/ready');
    expect(policies().map((policy) => policy.displayName)).toEqual([
      'ERP API is down (api-123.asia-south1.run.app)',
      'ERP API errors',
      'ERP worker has not swept for 2 hours',
      'ERP worker logged an error',
      'ERP database CPU (school-erp-db)',
      'ERP database storage (school-erp-db)',
      'ERP database connections (school-erp-db)',
    ]);
    expect(JSON.stringify(policies()[0]?.conditions)).toContain('check-9');
    expect(
      calls().match(/--notification-channels=projects\/p\/notificationChannels\/7/g),
    ).toHaveLength(7);
  });

  it('counts exactly the line the worker writes when a sweep has finished', () => {
    expect(readFileSync(join(fake, 'metric'), 'utf8')).toContain(
      `jsonPayload.msg="${SWEEP_DONE_MESSAGE}"`,
    );
  });

  it('adds nothing when it is run again', () => {
    const before = calls().split('\n').length;

    const output = run('ops@example.test');

    expect(output.match(/Already there:/g)).toHaveLength(7);
    expect(policies()).toHaveLength(7);
    expect(
      calls()
        .split('\n')
        .slice(before - 1)
        .join('\n'),
    ).not.toMatch(/ create /);
  });
});
