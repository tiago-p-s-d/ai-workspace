import { NgTemplateOutlet } from '@angular/common';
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
import { ExtractedDocument, OllamaModel } from '../../../../services/chat/window/chat-window';

@Component({
  selector: 'app-chat-composer',
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet],
  templateUrl: './chat-composer.html',
  styleUrl: './chat-composer.css'
})
export class ChatComposer {
  @ViewChild('messageInput') private messageInput!: ElementRef<HTMLTextAreaElement>;
  @ViewChild('filePicker') private filePicker!: ElementRef<HTMLInputElement>;

  mode = input<'home' | 'chat'>('chat');
  prompt = input.required<string>();
  pendingAttachments = input.required<ExtractedDocument[]>();
  isExtractingDoc = input.required<boolean>();
  isSending = input.required<boolean>();
  isStopping = input<boolean>(false);
  canSend = input.required<boolean>();
  availableModels = input<OllamaModel[]>([]);
  selectedModel = input<string>('');
  ollamaOnline = input<boolean>(true);

  promptChange = output<string>();
  send = output<void>();
  stop = output<void>();
  filesSelected = output<File[]>();
  removeAttachment = output<string>();
  toggleScope = output<ExtractedDocument>();
  selectedModelChange = output<string>();

  isPlusMenuOpen = signal<boolean>(false);
  fileAcceptFilter = signal<string>('.docx,.pdf,.txt,.md,.xlsx,.xls,.csv,.tsv,.ods,.json');

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target && !target.closest('.plus-menu-wrapper')) {
      this.isPlusMenuOpen.set(false);
    }
  }

  togglePlusMenu(event: MouseEvent): void {
    event.stopPropagation();
    if (this.isSending()) return;
    this.isPlusMenuOpen.update((v) => !v);
  }

  triggerFileSelect(category: 'docs' | 'sheets' | 'code'): void {
    this.isPlusMenuOpen.set(false);

    if (category === 'docs') {
      this.fileAcceptFilter.set('.docx,.pdf,.txt,.md,.markdown');
    } else if (category === 'sheets') {
      this.fileAcceptFilter.set('.xlsx,.xls,.csv,.tsv,.ods,.json');
    } else {
      this.fileAcceptFilter.set(
        '.ts,.tsx,.js,.jsx,.py,.sql,.java,.c,.cpp,.go,.rs,.html,.css,.yaml,.yml,.xml,.sh,.log,.txt'
      );
    }

    setTimeout(() => {
      if (this.filePicker?.nativeElement) {
        this.filePicker.nativeElement.value = '';
        this.filePicker.nativeElement.click();
      }
    });
  }

  onFileInputChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    this.filesSelected.emit(Array.from(input.files));
  }

  onPromptInput(value: string): void {
    this.promptChange.emit(value);
    this.adjustTextareaHeight();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.send.emit();
    }
  }

  focusAndResize(): void {
    setTimeout(() => {
      if (this.messageInput?.nativeElement) {
        this.messageInput.nativeElement.focus();
        this.adjustTextareaHeight();
      }
    });
  }

  resetHeight(): void {
    if (this.messageInput?.nativeElement) {
      this.messageInput.nativeElement.style.height = 'auto';
    }
  }

  adjustTextareaHeight(): void {
    if (this.messageInput?.nativeElement) {
      const el = this.messageInput.nativeElement;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
    }
  }
}
