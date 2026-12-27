import type { FieldError } from '../http/field-error.type.js';
import { translated } from '../i18n/translated.js';

/** One field error in the caller's language, for a rule only the service can check (API design 8). */
export function fieldError(field: string, code: string): FieldError {
  return { field, code, message: translated(code) };
}

/** A field over a limit only the service knows: the message names the limit, and `params.max` carries it. */
export function overLimit(field: string, code: string, max: string): FieldError {
  return { field, code, message: translated('AT_MOST', { max }), params: { max } };
}
