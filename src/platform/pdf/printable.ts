import { ValidateBy } from 'class-validator';
import { printsWhole } from './pdf-fonts.js';

/** A number as it is printed: 6 to 20 characters of digits, spaces, brackets and hyphens, begun by `+` or `(` or a digit. */
export const PRINTED_PHONE = /^[+(]?\d[\d ()-]{4,17}\d$/;

/** Text a PDF can print: an emoji or a letter of a script it has no font for would come out as `?`. */
export const Printable = () =>
  ValidateBy({
    name: 'printsWhole',
    validator: { validate: (value: unknown) => typeof value === 'string' && printsWhole(value) },
  });
