import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { FieldErrorCode } from '../../common/http/error-codes.js';
import { newId } from '../../common/ids/ids.js';
import { fieldError } from '../../common/validation/field-error.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService, type Tx } from '../../platform/database/index.js';
import type {
  AddChecklistItemDto,
  CreateChecklistDto,
  RenameChecklistDto,
  UpdateChecklistItemDto,
} from './checklist.dto.js';
import { ChecklistRepository } from './notes.repository.js';
import { checklistResource, type ChecklistResource } from './notes.resource.js';
import { MAX_CHECKLIST_ITEMS } from './notes.rules.js';
import { asPerson } from './note.service.js';

/**
 * CHK-01 to CHK-09 (API design 9.10): the caller's own checklists. Progress and Completed are worked out from the
 * items when read, so nothing has to keep them right. Every write to the items takes the checklist's row first, so two
 * at once follow each other and the count of items holds.
 */
@Injectable()
export class ChecklistService {
  constructor(
    private readonly database: DatabaseService,
    private readonly checklists: ChecklistRepository,
    private readonly clock: Clock,
  ) {}

  /** CHK-01: every checklist as a card with its progress, the one changed last first. */
  async list(principal: Principal): Promise<ApiResult<ChecklistResource[]>> {
    const rows = await this.database.transaction(asPerson(principal), (tx) =>
      this.checklists.list(tx),
    );
    return ApiResult.list(
      rows.map((row) => checklistResource(row, row)),
      null,
    );
  }

  /** CHK-02. */
  async create(
    principal: Principal,
    body: CreateChecklistDto,
  ): Promise<ApiResult<ChecklistResource>> {
    const id = newId();
    const created = await this.database.transaction(asPerson(principal), async (tx) => {
      await this.checklists.insert(
        tx,
        { id, userId: principal.personId, title: body.title },
        body.items.map((text) => ({ id: newId(), text })),
        this.clock.now(),
      );
      return this.viewOf(tx, id);
    });
    return ApiResult.created(created);
  }

  /** CHK-03: a checklist that is not the caller's is 404. */
  async get(principal: Principal, id: string): Promise<ChecklistResource> {
    const found = await this.database.transaction(asPerson(principal), (tx) => this.view(tx, id));
    if (!found) throw AppException.notFound();
    return found;
  }

  /** CHK-04. */
  rename(principal: Principal, id: string, body: RenameChecklistDto): Promise<ChecklistResource> {
    return this.change(principal, id, async (tx, current) => {
      if (body.title === current.title) return;
      await this.checklists.touch(tx, id, this.clock.now(), body.title);
    });
  }

  /** CHK-05: deletes the checklist and its items for good (DDD D-05). */
  async delete(principal: Principal, id: string): Promise<{ id: string }> {
    const deleted = await this.database.transaction(asPerson(principal), (tx) =>
      this.checklists.delete(tx, id),
    );
    if (!deleted) throw AppException.notFound();
    return { id };
  }

  /** CHK-06: one more item at the end; 400 `TOO_MANY` when the checklist is full. */
  async addItem(
    principal: Principal,
    id: string,
    body: AddChecklistItemDto,
  ): Promise<ApiResult<ChecklistResource>> {
    const added = await this.change(principal, id, async (tx) => {
      const tail = await this.checklists.tail(tx, id);
      if (tail.count >= MAX_CHECKLIST_ITEMS) {
        throw AppException.validation([
          { ...fieldError('text', FieldErrorCode.TOO_MANY), params: { max: MAX_CHECKLIST_ITEMS } },
        ]);
      }
      const now = this.clock.now();
      await this.checklists.insertItems(tx, id, [{ id: newId(), text: body.text }], tail.next, now);
      await this.checklists.touch(tx, id, now);
    });
    return ApiResult.created(added);
  }

  /** CHK-07: tick, untick or reword one item; an item of another checklist is 404. */
  updateItem(
    principal: Principal,
    id: string,
    itemId: string,
    body: UpdateChecklistItemDto,
  ): Promise<ChecklistResource> {
    return this.change(principal, id, async (tx) => {
      const items = await this.checklists.items(tx, id);
      const item = items.find((candidate) => candidate.id === itemId);
      if (!item) throw AppException.notFound();
      const patch = {
        ...(body.text !== undefined && body.text !== item.item_text ? { text: body.text } : {}),
        ...(body.isDone !== undefined && body.isDone !== item.is_done
          ? { isDone: body.isDone }
          : {}),
      };
      if (Object.keys(patch).length === 0) return;
      const now = this.clock.now();
      await this.checklists.updateItem(tx, id, itemId, patch, now);
      await this.checklists.touch(tx, id, now);
    });
  }

  /** CHK-08. */
  removeItem(principal: Principal, id: string, itemId: string): Promise<ChecklistResource> {
    return this.change(principal, id, async (tx) => {
      if (!(await this.checklists.deleteItem(tx, id, itemId))) throw AppException.notFound();
      await this.checklists.touch(tx, id, this.clock.now());
    });
  }

  /** CHK-09: "Mark All Done"; the items already done keep the time they were ticked. */
  markAllDone(principal: Principal, id: string): Promise<ChecklistResource> {
    return this.change(principal, id, async (tx) => {
      const now = this.clock.now();
      await this.checklists.markAllDone(tx, id, now);
      await this.checklists.touch(tx, id, now);
    });
  }

  /** Runs one write on a checklist the caller owns, under the checklist's lock, and answers the checklist after it. */
  private async change(
    principal: Principal,
    id: string,
    write: (tx: Tx, current: { title: string }) => Promise<void>,
  ): Promise<ChecklistResource> {
    const view = await this.database.transaction(asPerson(principal), async (tx) => {
      const current = await this.checklists.find(tx, id, true);
      if (!current) return undefined;
      await write(tx, current);
      return this.view(tx, id);
    });
    if (!view) throw AppException.notFound();
    return view;
  }

  private async viewOf(tx: Tx, id: string): Promise<ChecklistResource> {
    const found = await this.view(tx, id);
    if (!found) throw AppException.notFound();
    return found;
  }

  private async view(tx: Tx, id: string): Promise<ChecklistResource | undefined> {
    const row = await this.checklists.find(tx, id);
    if (!row) return undefined;
    const items = await this.checklists.items(tx, id);
    return checklistResource(
      row,
      { total: items.length, done: items.filter((item) => item.is_done).length },
      items,
    );
  }
}
