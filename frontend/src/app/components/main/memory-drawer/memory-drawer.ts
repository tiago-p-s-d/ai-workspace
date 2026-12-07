import { Component, HostListener, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MemoryCategory, MemoryService, UserMemory } from '../../../services/memory/memory.service';

@Component({
  selector: 'app-memory-drawer',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './memory-drawer.html',
  styleUrl: './memory-drawer.css'
})
export class MemoryDrawer {
  protected memoryService = inject(MemoryService);

  newCategory = signal<MemoryCategory>('preference');
  newValue = signal<string>('');
  isSaving = signal<boolean>(false);

  editingId = signal<number | null>(null);
  editingValue = signal<string>('');

  readonly categoryLabels: Record<MemoryCategory, string> = {
    identity: 'Identity',
    goal: 'Goal',
    career: 'Career',
    tech_stack: 'Tech Stack',
    preference: 'Preference',
    project: 'Project',
    constraint: 'Constraint'
  };

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.memoryService.isDrawerOpen()) {
      this.memoryService.closeDrawer();
    }
  }

  onAddMemory(): void {
    const val = this.newValue().trim();
    if (!val || this.isSaving()) return;

    this.isSaving.set(true);
    this.memoryService
      .createMemory({
        category: this.newCategory(),
        memoryValue: val,
        isPinned: true
      })
      .subscribe({
        next: () => {
          this.newValue.set('');
          this.isSaving.set(false);
        },
        error: () => this.isSaving.set(false)
      });
  }

  startEdit(mem: UserMemory): void {
    this.editingId.set(mem.id);
    this.editingValue.set(mem.memoryValue);
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.editingValue.set('');
  }

  saveEdit(mem: UserMemory): void {
    const val = this.editingValue().trim();
    if (!val) {
      this.cancelEdit();
      return;
    }

    this.memoryService.updateMemory(mem.id, { memoryValue: val }).subscribe({
      next: () => this.cancelEdit()
    });
  }

  togglePin(mem: UserMemory): void {
    this.memoryService.updateMemory(mem.id, { isPinned: !mem.isPinned }).subscribe();
  }

  toggleActive(mem: UserMemory): void {
    this.memoryService.updateMemory(mem.id, { isActive: !mem.isActive }).subscribe();
  }

  deleteMemory(id: number): void {
    this.memoryService.deleteMemory(id).subscribe();
  }

  toggleDocScope(docId: string, currentScope: 'global' | 'chat'): void {
    const nextScope = currentScope === 'global' ? 'chat' : 'global';
    this.memoryService.updateDocumentScope(docId, nextScope).subscribe();
  }

  deleteDocument(docId: string): void {
    this.memoryService.deleteDocument(docId).subscribe();
  }

  sourceLabel(sourceType: UserMemory['sourceType']): string {
    if (sourceType === 'manual') return 'Manual';
    if (sourceType === 'document_auto') return 'Auto Doc';
    return 'Auto Chat';
  }
}
