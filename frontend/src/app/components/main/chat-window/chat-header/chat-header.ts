import {
  Component,
  ElementRef,
  HostListener,
  ViewChild,
  input,
  output,
  signal
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ContextTelemetry, OllamaModel } from '../../../../services/chat/window/chat-window';

@Component({
  selector: 'app-chat-header',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './chat-header.html',
  styleUrl: './chat-header.css'
})
export class ChatHeader {
  @ViewChild('titleInput') private titleInput!: ElementRef<HTMLInputElement>;

  chatTitle = input.required<string>();
  contextTelemetry = input.required<ContextTelemetry>();
  effectiveContextPercent = input.required<number>();
  pendingAttachmentTokens = input.required<number>();
  activeMemoriesCount = input.required<number>();
  availableModels = input.required<OllamaModel[]>();
  selectedModel = input.required<string>();
  ollamaOnline = input.required<boolean>();
  isSending = input.required<boolean>();

  titleSave = output<string>();
  selectedModelChange = output<string>();
  deleteChat = output<void>();
  openMemoryManager = output<void>();

  isEditingTitle = signal<boolean>(false);
  showContextPopover = signal<boolean>(false);

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && !target.closest('.context-meter-wrapper')) {
      this.showContextPopover.set(false);
    }
  }

  toggleContextPopover(event: MouseEvent): void {
    event.stopPropagation();
    this.showContextPopover.update((v) => !v);
  }

  onManageMemories(event: MouseEvent): void {
    event.stopPropagation();
    this.showContextPopover.set(false);
    this.openMemoryManager.emit();
  }

  enableTitleEdit(): void {
    this.isEditingTitle.set(true);
    setTimeout(() => {
      this.titleInput?.nativeElement?.focus();
      this.titleInput?.nativeElement?.select();
    });
  }

  cancelTitleEdit(): void {
    this.isEditingTitle.set(false);
  }

  saveTitle(newTitle: string): void {
    this.isEditingTitle.set(false);
    this.titleSave.emit(newTitle);
  }
}
