import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { containsPattern } from '../../common/pagination/pagination.js';
import type { Tx } from '../../platform/database/index.js';
import type { AiUsageSortField } from './ai-usage.dto.js';

export interface AiUsageFilter {
  /** First and last India date of the month, `YYYY-MM-DD`. */
  from: string;
  to: string;
  today: string;
  /** The first India date whose use counts towards the average cost of a question. */
  averageFrom: string;
  defaultCap: number;
  q?: string;
  societyId?: string;
  institutionId?: string;
}

export interface AiUsageRow {
  institution_id: string;
  institution_name: string;
  society_id: string;
  society_name: string;
  ai_enabled: boolean;
  monthly_question_cap: number | null;
  effective_cap: number;
  questions_today: number;
  questions_month: number;
  input_tokens_month: string;
  output_tokens_month: string;
  estimated_cost_inr: string;
  /** The answered questions and their cost since `averageFrom`. */
  recent_questions: number;
  recent_cost_inr: string;
  version: number;
}

/** The answered questions of every Institution and their cost, for the platform's average. */
export interface AiRecentUse {
  questions: number;
  costInr: string;
}

/** The per-Institution use of the month for PLT-46, from `ai_usage_daily` and the settings; never chat text. */
@Injectable()
export class AiUsageRepository {
  /** One page of the active Institutions, the largest first by the sort asked; a cap of 0 counts as used up (100%). */
  async page(
    tx: Tx,
    filter: AiUsageFilter,
    order: AiUsageSortField,
    offset: number,
    limit: number,
  ): Promise<AiUsageRow[]> {
    const primary =
      order === 'capUsedPercent'
        ? sql`(case when effective_cap <= 0 then 100 else questions_month * 100.0 / effective_cap end) desc`
        : sql`questions_month desc`;
    const { rows } = await sql<AiUsageRow>`
      ${this.base(filter)}
      select * from base
      order by ${primary}, institution_name asc, institution_id asc
      limit ${limit} offset ${offset}
    `.execute(tx);
    return rows;
  }

  async count(tx: Tx, filter: AiUsageFilter): Promise<number> {
    const { rows } = await sql<{ total: string }>`
      ${this.base(filter)}
      select count(*)::text as total from base
    `.execute(tx);
    return Number(rows[0]?.total ?? 0);
  }

  /** What every Institution asked from `from` to `to`, whether or not it is still listed. */
  async platformUse(tx: Tx, from: string, to: string): Promise<AiRecentUse> {
    const { rows } = await sql<AiRecentUse>`
      select coalesce(sum(question_count), 0)::int as questions,
        coalesce(sum(estimated_cost_inr), 0)::text as "costInr"
      from ai_usage_daily
      where usage_date between ${from}::date and ${to}::date
    `.execute(tx);
    return rows[0]!;
  }

  /** One Institution's row, whatever the other filters; `undefined` for an unknown or deactivated one. */
  async one(tx: Tx, filter: AiUsageFilter): Promise<AiUsageRow | undefined> {
    const { rows } = await sql<AiUsageRow>`
      ${this.base(filter)}
      select * from base
    `.execute(tx);
    return rows[0];
  }

  private base(filter: AiUsageFilter) {
    const search = filter.q === undefined ? undefined : containsPattern(filter.q);
    return sql`
      with base as (
        select i.id as institution_id, i.name as institution_name,
          s.id as society_id, s.name as society_name,
          coalesce(st.ai_enabled, true) as ai_enabled,
          st.monthly_question_cap,
          coalesce(st.monthly_question_cap, ${filter.defaultCap}::int) as effective_cap,
          coalesce(today.questions, 0)::int as questions_today,
          coalesce(month.questions, 0)::int as questions_month,
          coalesce(month.input_tokens, 0)::text as input_tokens_month,
          coalesce(month.output_tokens, 0)::text as output_tokens_month,
          round(coalesce(month.cost, 0), 4)::text as estimated_cost_inr,
          coalesce(recent.questions, 0)::int as recent_questions,
          coalesce(recent.cost, 0)::text as recent_cost_inr,
          coalesce(st.version, 1) as version
        from institutions i
        join societies s on s.id = i.society_id
        left join ai_institution_settings st on st.institution_id = i.id
        left join lateral (
          select sum(question_count) as questions, sum(input_tokens) as input_tokens,
            sum(output_tokens) as output_tokens, sum(estimated_cost_inr) as cost
          from ai_usage_daily u
          where u.institution_id = i.id and u.usage_date between ${filter.from}::date and ${filter.to}::date
        ) month on true
        left join lateral (
          select sum(question_count) as questions from ai_usage_daily u
          where u.institution_id = i.id and u.usage_date = ${filter.today}::date
        ) today on true
        left join lateral (
          select sum(question_count) as questions, sum(estimated_cost_inr) as cost from ai_usage_daily u
          where u.institution_id = i.id
            and u.usage_date between ${filter.averageFrom}::date and ${filter.today}::date
        ) recent on true
        where i.status = 1 and s.status = 1
          ${filter.societyId === undefined ? sql`` : sql`and s.id = ${filter.societyId}::uuid`}
          ${filter.institutionId === undefined ? sql`` : sql`and i.id = ${filter.institutionId}::uuid`}
          ${search === undefined ? sql`` : sql`and (i.name ilike ${search} or s.name ilike ${search})`}
      )
    `;
  }
}
