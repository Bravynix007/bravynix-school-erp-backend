import { ValidateIf } from 'class-validator';

/** `null` clears the value; a field left out is still checked, so nothing is changed by forgetting it. */
export const UnlessNull = () => ValidateIf((_dto, value: unknown) => value !== null);
