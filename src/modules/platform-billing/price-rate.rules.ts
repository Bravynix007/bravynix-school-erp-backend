import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception.js';

/** Why a rate cannot be edited or deleted (API design 10.22), both 409. */
export const PriceRateErrorCode = {
  RATE_STARTED: 'RATE_STARTED',
  RATE_IN_USE: 'RATE_IN_USE',
} as const;

/** A rate and the first day it applies, as stored. */
export interface DatedRate {
  id: string;
  effective_from_date: string;
}

/**
 * The rate in force on a day: the latest one that took effect on or before it
 * (PRD 9.2). `YYYY-MM-DD` dates order correctly as plain strings. `undefined`
 * when the first rate starts later.
 */
export function rateInForce<R extends DatedRate>(rates: readonly R[], day: string): R | undefined {
  let found: R | undefined;
  for (const rate of rates) {
    if (
      rate.effective_from_date <= day &&
      (!found || rate.effective_from_date > found.effective_from_date)
    ) {
      found = rate;
    }
  }
  return found;
}

/** The rates that start after `day`, the soonest first: what is scheduled but not yet charged. */
export function upcomingRates<R extends DatedRate>(rates: readonly R[], day: string): R[] {
  return rates
    .filter((rate) => rate.effective_from_date > day)
    .toSorted((a, b) => a.effective_from_date.localeCompare(b.effective_from_date));
}

/**
 * Only a rate that starts after `today` can be edited or deleted (PRD 9.2): the Institution may already have been
 * charged by the others. 409 `RATE_STARTED` otherwise.
 */
export function requireNotStarted(rate: DatedRate, today: string): void {
  if (rate.effective_from_date <= today) {
    throw new AppException(HttpStatus.CONFLICT, PriceRateErrorCode.RATE_STARTED);
  }
}
