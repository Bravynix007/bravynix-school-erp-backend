import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SendAnnouncementDto } from './announcement.dto.js';

const id = '0198f0a0-0000-7000-8000-000000000001';
const check = async (value: object) =>
  (await validate(plainToInstance(SendAnnouncementDto, value))).map((e) => e.property).toSorted();
const good = { audienceType: 1, title: 'Holiday', body: 'School is shut' };

describe('SendAnnouncementDto', () => {
  it('takes an audience, a title and a body', async () => {
    expect(await check(good)).toEqual([]);
    expect(await check({ ...good, institutionId: null })).toEqual([]);
    expect(await check({ ...good, audienceType: 4, targetSectionId: id })).toEqual([]);
  });

  it('refuses an audience that does not exist and one that is not a number', async () => {
    expect(await check({ ...good, audienceType: 0 })).toEqual(['audienceType']);
    expect(await check({ ...good, audienceType: 7 })).toEqual(['audienceType']);
    expect(await check({ ...good, audienceType: '1' })).toEqual(['audienceType']);
  });

  it('keeps the title to 100 characters and the body to 1,000, and refuses blank text', async () => {
    expect(await check({ ...good, title: 'x'.repeat(100), body: 'y'.repeat(1000) })).toEqual([]);
    expect(await check({ ...good, title: 'x'.repeat(101) })).toEqual(['title']);
    expect(await check({ ...good, body: 'y'.repeat(1001) })).toEqual(['body']);
    expect(await check({ ...good, title: '   ', body: '' })).toEqual(['body', 'title']);
  });

  it('wants IDs where it names a target or an Institution', async () => {
    expect(await check({ ...good, institutionId: 'x', targetStudentId: 'y' })).toEqual([
      'institutionId',
      'targetStudentId',
    ]);
  });
});
