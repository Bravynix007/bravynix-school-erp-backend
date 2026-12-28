import { RequestContext } from '../request-context/request-context.js';
import { fieldError, overLimit } from './field-error.js';

const inLanguage = (language: 'kn' | 'ta') =>
  RequestContext.run({ requestId: 'r1', language }, () => fieldError('societyId', 'REQUIRED'));

describe('fieldError', () => {
  it('gives the field, the code and its message', () => {
    expect(fieldError('societyId', 'REQUIRED')).toEqual({
      field: 'societyId',
      code: 'REQUIRED',
      message: 'This field is required',
    });
  });

  it('speaks the caller’s language, falling back to English', () => {
    expect(inLanguage('kn').message).toBe('ಇದನ್ನು ತುಂಬುವುದು ಕಡ್ಡಾಯ');
    expect(inLanguage('ta').message).toBe('This field is required');
  });
});

describe('overLimit', () => {
  it('names the limit in the message and carries it, in the caller’s language', () => {
    expect(overLimit('amount', 'AMOUNT_EXCEEDS_BALANCE', '250.00')).toEqual({
      field: 'amount',
      code: 'AMOUNT_EXCEEDS_BALANCE',
      message: 'At most 250.00',
      params: { max: '250.00' },
    });
    const kannada = RequestContext.run({ requestId: 'r1', language: 'kn' }, () =>
      overLimit('amount', 'AMOUNT_EXCEEDS_BALANCE', '250.00'),
    );
    expect(kannada.message).toBe('ಗರಿಷ್ಠ 250.00');
  });
});
