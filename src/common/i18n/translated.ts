import { RequestContext } from '../request-context/request-context.js';
import { message } from './messages.js';

/** The message of a code in the language of the request or job at hand. */
export const translated = (code: string, values?: Record<string, string>): string =>
  message(code, RequestContext.current()?.language, values);
