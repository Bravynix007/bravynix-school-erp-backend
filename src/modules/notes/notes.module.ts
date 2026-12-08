import { Module } from '@nestjs/common';
import { ChecklistService } from './checklist.service.js';
import { ChecklistsController } from './checklists.controller.js';
import { NoteService } from './note.service.js';
import { NotesController } from './notes.controller.js';
import { ChecklistRepository, NoteRepository } from './notes.repository.js';

/** Personal notes and checklists (PRD 7.10): private to the person who wrote them. */
@Module({
  controllers: [NotesController, ChecklistsController],
  providers: [NoteRepository, ChecklistRepository, NoteService, ChecklistService],
})
export class NotesModule {}
