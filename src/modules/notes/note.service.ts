import { Injectable } from '@nestjs/common';
import type { Principal } from '../../common/auth/access-token-verifier.js';
import { ApiResult } from '../../common/http/api-result.js';
import { AppException } from '../../common/http/app-exception.js';
import { newId } from '../../common/ids/ids.js';
import { Clock } from '../../common/time/clock.js';
import { DatabaseService, type TenantContext } from '../../platform/database/index.js';
import type { CreateNoteDto, UpdateNoteDto } from './note.dto.js';
import { NoteRepository, type NotePatch } from './notes.repository.js';
import { noteResource, type NoteResource } from './notes.resource.js';

/** A person's notes and checklists are theirs alone: the database shows a row only to the person it belongs to. */
export const asPerson = (principal: Principal): TenantContext => ({
  personId: principal.personId,
  roleCode: principal.roleCode,
});

/**
 * NOTE-01 to NOTE-04 (API design 9.10): the caller's own notes. They follow the person across roles, and nobody else,
 * an Owner or a Super Admin included, can read or change them (PRD 7.10).
 */
@Injectable()
export class NoteService {
  constructor(
    private readonly database: DatabaseService,
    private readonly notes: NoteRepository,
    private readonly clock: Clock,
  ) {}

  /** NOTE-01: pinned first, then the one changed last. */
  async list(principal: Principal): Promise<ApiResult<NoteResource[]>> {
    const rows = await this.database.transaction(asPerson(principal), (tx) => this.notes.list(tx));
    return ApiResult.list(rows.map(noteResource), null);
  }

  /** NOTE-02. */
  async create(principal: Principal, body: CreateNoteDto): Promise<ApiResult<NoteResource>> {
    const row = await this.database.transaction(asPerson(principal), (tx) =>
      this.notes.insert(
        tx,
        {
          id: newId(),
          userId: principal.personId,
          title: body.title ?? null,
          content: body.content,
          isPinned: body.isPinned ?? false,
        },
        this.clock.now(),
      ),
    );
    return ApiResult.created(noteResource(row));
  }

  /** NOTE-03: what is sent changes, and a request that changes nothing writes nothing. A note that is not the caller's is 404. */
  async update(principal: Principal, id: string, body: UpdateNoteDto): Promise<NoteResource> {
    const patch: NotePatch = {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.content === undefined ? {} : { content: body.content }),
      ...(body.isPinned === undefined ? {} : { is_pinned: body.isPinned }),
    };
    const row = await this.database.transaction(asPerson(principal), async (tx) => {
      const current = await this.notes.find(tx, id);
      if (!current) return undefined;
      const changed =
        ('title' in patch && patch.title !== current.title) ||
        ('content' in patch && patch.content !== current.content) ||
        ('is_pinned' in patch && patch.is_pinned !== current.is_pinned);
      return changed ? this.notes.update(tx, id, patch, this.clock.now()) : current;
    });
    if (!row) throw AppException.notFound();
    return noteResource(row);
  }

  /** NOTE-04: deletes the note for good (DDD D-05). */
  async delete(principal: Principal, id: string): Promise<{ id: string }> {
    const deleted = await this.database.transaction(asPerson(principal), (tx) =>
      this.notes.delete(tx, id),
    );
    if (!deleted) throw AppException.notFound();
    return { id };
  }
}
