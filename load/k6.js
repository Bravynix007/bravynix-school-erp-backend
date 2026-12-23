// The load test of the busiest hour (load/README.md): k6 runs the morning's work against a copy of the stack filled by
// `npm run load:seed`, at 8 requests a second (the busiest hour), 25 (its bursts, SDD NFR-02) and 100 (headroom).
// Never point it at production: it records payments, attendance and marks.
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:3000';
// Anything but this machine needs saying that it is a copy, so a production address cannot slip in by habit.
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(BASE) && __ENV.THIS_IS_A_COPY !== '1') {
  throw new Error(`Set THIS_IS_A_COPY=1 to run against ${BASE}: only ever a short-lived copy`);
}
const data = JSON.parse(open('./data.json'));

/** Requests a second, and how long each level is held. */
const LEVELS = (__ENV.LEVELS || '8:3m,25:4m,100:2m').split(',').map((part) => {
  const [rps, duration] = part.split(':');
  return { rps: Number(rps), duration };
});

/** The mix of the busiest hour: each flow's share of all requests, and the requests one run of it makes. */
const FLOWS = {
  parent: { share: 0.76, calls: 5 },
  teacher: { share: 0.07, calls: 2 },
  attendance: { share: 0.04, calls: 2 },
  marks: { share: 0.04, calls: 2 },
  fees: { share: 0.03, calls: 2 },
  chat: { share: 0.02, calls: 1 },
  signIn: { share: 0.02, calls: 1 },
  office: { share: 0.02, calls: 2 },
};

const seconds = (duration) =>
  Number(duration.slice(0, -1)) * { s: 1, m: 60, h: 3600 }[duration.slice(-1)];

function scenario(name) {
  const { share, calls } = FLOWS[name];
  const perMinute = (rps) => Math.max(1, Math.round((rps * 60 * share) / calls));
  return {
    executor: 'ramping-arrival-rate',
    exec: name,
    startRate: perMinute(LEVELS[0].rps),
    timeUnit: '1m',
    preAllocatedVUs: name === 'parent' ? 50 : 5,
    maxVUs: name === 'parent' ? 400 : 60,
    // Each level starts at its rate at once, then holds it.
    stages: LEVELS.flatMap(({ rps, duration }) => [
      { target: perMinute(rps), duration: '1s' },
      { target: perMinute(rps), duration },
    ]),
  };
}

const NAMES = [
  'home',
  'unread count',
  'child attendance',
  'diary',
  'fee account',
  'teacher home',
  'attendance sections',
  'roster',
  'submit attendance',
  'marks sheet',
  'save marks',
  'record payment',
  'fee summary',
  'ask Chat Buddy',
  'refresh sign-in',
  'request code',
  'student list',
  'student search',
];

// A threshold is what makes k6 keep a figure for one level or one call. NFR-05 asks 95% of calls under 500 ms, and a
// model's answer may take longer. Each call is judged as well as each level: a slow call that is a small share of the
// requests disappears in its level's figure.
const thresholds = { checks: ['rate>0.99'] };
for (const { rps } of LEVELS) {
  const judged = rps <= 25;
  thresholds[`http_req_duration{level:${rps}}`] = [judged ? 'p(95)<500' : 'max>=0'];
  thresholds[`http_req_failed{level:${rps}}`] = [judged ? 'rate<0.01' : 'rate>=0'];
  thresholds[`http_reqs{level:${rps}}`] = ['count>=0'];
  for (const name of judged ? NAMES : []) {
    thresholds[`http_req_duration{name:${name},level:${rps}}`] = [
      name === 'ask Chat Buddy' ? 'p(95)<15000' : 'p(95)<500',
    ];
    thresholds[`http_req_failed{name:${name},level:${rps}}`] = ['rate<0.01'];
  }
}
for (const name of NAMES) {
  thresholds[`http_req_duration{name:${name}}`] = ['max>=0'];
  thresholds[`http_req_failed{name:${name}}`] = ['rate>=0'];
}

export const options = {
  setupTimeout: '10m',
  summaryTrendStats: ['count', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds,
  scenarios: {
    ...Object.fromEntries(Object.keys(FLOWS).map((name) => [name, scenario(name)])),
    // Sign-in codes: the API takes 20 a minute from one address, and this test is one address.
    codes: {
      executor: 'constant-arrival-rate',
      exec: 'requestCode',
      rate: 15,
      timeUnit: '1m',
      duration: `${LEVELS.reduce((total, level) => total + seconds(level.duration) + 1, 0)}s`,
      preAllocatedVUs: 2,
    },
  },
};

/** The level being run, from the time since the test's flows started. */
function level() {
  let elapsed = (Date.now() - exec.scenario.startTime) / 1000;
  for (const { rps, duration } of LEVELS) {
    elapsed -= seconds(duration) + 1;
    if (elapsed < 0) return String(rps);
  }
  return String(LEVELS[LEVELS.length - 1].rps);
}

function params(name, token, headers = {}) {
  return {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    tags: { name, level: level() },
  };
}

function ok(response, name) {
  const passed = check(response, { 'status is 2xx': (r) => r.status >= 200 && r.status < 300 });
  if (!passed && exec.vu.iterationInScenario < 3) {
    console.warn(`${name}: ${response.status} ${String(response.body).slice(0, 300)}`);
  }
  return passed;
}

const get = (name, path, token) => {
  const response = http.get(`${BASE}${path}`, params(name, token));
  return ok(response, name) ? response.json('data') : null;
};
const send = (method, name, path, body, token, headers) => {
  const response = http.request(
    method,
    `${BASE}${path}`,
    JSON.stringify(body),
    params(name, token, headers),
  );
  return ok(response, name) ? response.json('data') : null;
};

/** Today in India, the day the school works in. */
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const pick = (list, i) => list[i % list.length];
/** A key for one write, as the app makes for each (API design 14). */
const key = () => ({
  'Idempotency-Key': 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  ),
});
const next = () => exec.scenario.iterationInTest;

/**
 * Signs everyone in once, at most 270 a minute (the API takes 300 from one address). The access tokens last 15 minutes,
 * which the default levels stay inside.
 */
export function setup() {
  const access = (refreshToken) => {
    const response = http.post(`${BASE}/v1/auth/refresh`, JSON.stringify({ refreshToken }), {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'setup' },
    });
    if (response.status === 0) {
      throw new Error(`No answer from ${BASE}: wait until GET /health/ready answers`);
    }
    if (response.status !== 200) {
      throw new Error(
        `Sign-in failed (${response.status} ${response.body}): seed again before each run`,
      );
    }
    sleep(0.22);
    return response.json('data.accessToken');
  };
  return {
    parents: data.parents.map(({ refreshToken, studentId }) => ({
      token: access(refreshToken),
      studentId,
    })),
    institutions: data.institutions.map((institution) => ({
      id: institution.id,
      owner: access(institution.owner),
      admin: access(institution.admin),
      teachers: institution.teachers.map(({ refreshToken, paperId }) => ({
        token: access(refreshToken),
        paperId,
      })),
      classIds: institution.classIds,
      sectionIds: institution.sectionIds,
      feeAccountIds: institution.feeAccountIds,
    })),
  };
}

/** A parent opens the app. */
export function parent({ parents }) {
  const { token, studentId } = pick(parents, next());
  get('home', `/v1/home?studentId=${studentId}`, token);
  get('unread count', '/v1/notifications/unread-count', token);
  const month = today().slice(0, 7);
  get('child attendance', `/v1/students/${studentId}/attendance?month=${month}`, token);
  get('diary', `/v1/diary-entries?studentId=${studentId}&date=${today()}`, token);
  get('fee account', `/v1/students/${studentId}/fee-account`, token);
}

export function teacher({ institutions }) {
  const i = next();
  const institution = pick(institutions, i);
  const { token } = pick(institution.teachers, i);
  get('teacher home', `/v1/home?institutionId=${institution.id}`, token);
  get('attendance sections', `/v1/attendance/sections?institutionId=${institution.id}`, token);
}

/** A section's attendance for today, one section after another over the Institutions; each section once. */
export function attendance({ institutions }) {
  const i = next();
  const institution = pick(institutions, i);
  const place = Math.floor(i / institutions.length);
  if (place >= institution.sectionIds.length) return;
  const sectionId = institution.sectionIds[place];
  const { token } = pick(institution.teachers, i);
  const roster = get(
    'roster',
    `/v1/attendance/roster?sectionId=${sectionId}&date=${today()}`,
    token,
  );
  if (!roster) return;
  send(
    'POST',
    'submit attendance',
    '/v1/attendance/sessions',
    {
      sectionId,
      attendanceDate: today(),
      rosterCount: roster.students.length,
      exceptions: [
        { studentEnrolmentId: roster.students[0].studentEnrolmentId, attendanceStatus: 2 },
      ],
    },
    token,
    key(),
  );
}

/** A teacher enters their section's marks. */
export function marks({ institutions }) {
  const i = next();
  const institution = pick(institutions, i);
  const { token, paperId } = pick(institution.teachers, Math.floor(i / institutions.length));
  const shown = get('marks sheet', `/v1/exam-papers/${paperId}/marks-sheet`, token);
  if (!shown) return;
  send(
    'PUT',
    'save marks',
    `/v1/exam-papers/${paperId}/marks-sheet`,
    {
      // A paper that has been saved once is saved again on the version that was read.
      ...(shown.sheet ? { version: shown.sheet.version } : {}),
      lines: shown.roster.map((student, k) => ({
        studentEnrolmentId: student.studentEnrolmentId,
        isAbsent: false,
        obtainedMarks: 40 + ((i + k) % 60),
      })),
    },
    token,
  );
}

/** An admin takes a payment at the counter and looks at the fee summary. */
export function fees({ institutions }) {
  const i = next();
  const institution = pick(institutions, i);
  const account = pick(institution.feeAccountIds, Math.floor(i / institutions.length));
  send(
    'POST',
    'record payment',
    `/v1/fee-accounts/${account}/payments`,
    { amount: '100.00', paidDate: today(), paymentMode: 1 },
    institution.admin,
    key(),
  );
  const classId = pick(institution.classIds, i);
  get(
    'fee summary',
    `/v1/fees/summary?institutionId=${institution.id}&classId=${classId}`,
    institution.admin,
  );
}

/** The office opens a school's student list and looks a student up, as the Owner or as the Institution's admin. */
export function office({ institutions }) {
  const i = next();
  const institution = pick(institutions, i);
  const round = Math.floor(i / institutions.length);
  const token = round % 2 === 0 ? institution.owner : institution.admin;
  get('student list', `/v1/students?institutionId=${institution.id}`, token);
  get(
    'student search',
    `/v1/students?institutionId=${institution.id}&q=student%20${(round % 100) + 1}`,
    token,
  );
}

/** A question to Chat Buddy. The copy runs with AI_DRIVER=fake, so this measures our server, not the model. */
export function chat({ parents }) {
  const { token, studentId } = pick(parents, next());
  send(
    'POST',
    'ask Chat Buddy',
    '/v1/ai/messages',
    { studentId, message: 'How do I revise fractions?' },
    token,
  );
}

/** The app opening after its access token has run out; each device once. */
export function signIn() {
  const i = next();
  if (i >= data.signIns.length) return;
  send('POST', 'refresh sign-in', '/v1/auth/refresh', { refreshToken: data.signIns[i] });
}

export function requestCode() {
  send('POST', 'request code', '/v1/auth/otp', {
    email: pick(data.emails, next() * 7),
    clientType: 1,
  });
}

export function handleSummary(summary) {
  const figure = (metric, key) => summary.metrics[metric]?.values[key];
  const ms = (value) => (value === undefined ? '' : `${Math.round(value)} ms`);
  const percent = (value) => (value === undefined ? '' : `${(value * 100).toFixed(2)}%`);
  const row = (label, tag) =>
    `| ${label} | ${figure(`http_req_duration{${tag}}`, 'count') ?? 0} | ${ms(figure(`http_req_duration{${tag}}`, 'med'))} | ${ms(figure(`http_req_duration{${tag}}`, 'p(95)'))} | ${ms(figure(`http_req_duration{${tag}}`, 'p(99)'))} | ${percent(figure(`http_req_failed{${tag}}`, 'rate'))} |`;
  const head = (first) =>
    `| ${first} | Requests | Median | p95 | p99 | Failed |\n| --- | --- | --- | --- | --- | --- |`;
  const report = [
    head('Requests a second'),
    ...LEVELS.map(({ rps }) => row(String(rps), `level:${rps}`)),
    '',
    head('Call'),
    ...NAMES.map((name) => row(name, `name:${name}`)),
    '',
    `Dropped runs (the test could not keep the rate): ${figure('dropped_iterations', 'count') ?? 0}`,
    '',
  ].join('\n');
  return {
    stdout: `\n${report}`,
    [__ENV.REPORT || 'load/results/summary.md']: report,
  };
}
