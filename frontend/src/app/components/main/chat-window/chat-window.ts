import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  signal,
  effect,
  ViewChild,
  ElementRef,
  AfterViewChecked,
  PLATFORM_ID
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import {
  ChatWindowService,
  Message,
  OllamaModel
} from '../../../services/chat/window/chat-window';
import { ChatLayoutService } from '../../../services/chat/layout/chat-layout';

@Component({
  selector: 'app-chat-window',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './chat-window.html',
  styleUrl: './chat-window.css'
})
export class ChatWindow implements OnInit, OnDestroy, AfterViewChecked {
  @ViewChild('scrollContainer') private scrollContainer!: ElementRef<HTMLDivElement>;
  @ViewChild('messageInput') private messageInput!: ElementRef<HTMLTextAreaElement>;
  @ViewChild('titleInput') private titleInput!: ElementRef<HTMLInputElement>;

  private platformId = inject(PLATFORM_ID);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private chatWindowService = inject(ChatWindowService);
  private chatLayoutService = inject(ChatLayoutService);
  private routeSubscription!: Subscription;

  // Sinais de Estado
  activeChatId = signal<string | null>(null);
  messages = signal<Message[]>([]);
  isLoadingMessages = signal<boolean>(false);
  isSending = signal<boolean>(false);
  errorBanner = signal<string | null>(null);

  // Sinais de Seleção de Modelo
  availableModels = signal<OllamaModel[]>([]);
  selectedModel = signal<string>('qwen2.5-coder:7b');
  ollamaOnline = signal<boolean>(true);

  // Sinais de Título
  chatTitle = signal<string>('New Chat');
  isEditingTitle = signal<boolean>(false);

  // Binding do Input
  userPrompt = '';
  private shouldScrollToBottom = false;

  constructor() {
    effect(() => {
      const currentId = this.activeChatId();
      const sidebarChats = this.chatLayoutService.chats();

      if (!currentId || this.isEditingTitle()) {
        return;
      }

      const matched = sidebarChats.find((c) => c.id === currentId);
      if (matched) {
        this.chatTitle.set(matched.title || 'New Chat');
      }
    });
  }

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      this.fetchInstalledModels();
    }

    this.routeSubscription = this.route.paramMap.subscribe((params) => {
      const id = params.get('id');
      this.activeChatId.set(id);
      this.errorBanner.set(null);
      this.isEditingTitle.set(false);

      if (id && isPlatformBrowser(this.platformId)) {
        this.syncTitleIfMissing(id);
        this.loadMessages(id);
      } else {
        this.messages.set([]);
        this.chatTitle.set('New Chat');
      }
    });
  }

  private syncTitleIfMissing(chatId: string): void {
    const existing = this.chatLayoutService.chats().find((c) => c.id === chatId);
    if (existing) {
      this.chatTitle.set(existing.title || 'New Chat');
      return;
    }

    this.chatWindowService.getChatDetails(chatId).subscribe({
      next: (chat) => {
        if (this.activeChatId() === chatId) {
          this.chatTitle.set(chat.title || 'New Chat');
        }
      },
      error: (err: Error & { status?: number }) => {
        if (err.status === 404) {
          this.chatLayoutService.removeChatFromState(chatId);
          this.router.navigate(['/chat']);
        }
      }
    });
  }

  fetchInstalledModels(): void {
    this.chatWindowService.getAvailableModels().subscribe({
      next: (models) => {
        this.ollamaOnline.set(true);
        this.availableModels.set(models);
        if (models.length > 0 && !models.some((m) => m.name === this.selectedModel())) {
          this.selectedModel.set(models[0].name);
        }
      },
      error: () => {
        this.ollamaOnline.set(false);
      }
    });
  }

  dismissError(): void {
    this.errorBanner.set(null);
  }

  extractThinking(content: string): string | null {
    const match = content.match(/<think>([\s\S]*?)<\/think>/i);
    return match ? match[1].trim() : null;
  }

  cleanContent(content: string): string {
    return content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    if (this.routeSubscription) {
      this.routeSubscription.unsubscribe();
    }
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
    const trimmed = newTitle.trim();
    const chatId = this.activeChatId();

    if (!trimmed || trimmed === this.chatTitle() || !chatId) {
      this.cancelTitleEdit();
      return;
    }

    const previousTitle = this.chatTitle();
    this.chatTitle.set(trimmed);
    this.isEditingTitle.set(false);

    this.chatWindowService.updateChatTitle(chatId, trimmed).subscribe({
      next: () => {
        this.chatLayoutService.updateChatTitleInState(chatId, trimmed);
      },
      error: (err) => {
        console.error('Failed to update title:', err);
        this.chatTitle.set(previousTitle);
      }
    });
  }

  adjustTextareaHeight(): void {
    if (this.messageInput) {
      const el = this.messageInput.nativeElement;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
    }
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.handleSendMessage();
    }
  }

  loadMessages(chatId: string): void {
    this.isLoadingMessages.set(true);
    this.chatWindowService.getChatMessages(chatId).subscribe({
      next: (data) => {
        if (this.activeChatId() === chatId) {
          this.messages.set(data);
          this.isLoadingMessages.set(false);
          this.shouldScrollToBottom = true;
        }
      },
      error: (err: Error & { status?: number }) => {
        this.isLoadingMessages.set(false);
        if (err.status === 404) {
          this.chatLayoutService.removeChatFromState(chatId);
          this.router.navigate(['/chat']);
          return;
        }
        this.errorBanner.set(err.message || 'Failed to load conversation messages.');
      }
    });
  }

  handleSendMessage(): void {
    const content = this.userPrompt.trim();
    const chatId = this.activeChatId();

    if (!content || !chatId || this.isSending()) {
      return;
    }

    this.errorBanner.set(null);

    const userMessage: Message = {
      chatId,
      sender: 'user',
      content
    };

    this.messages.update((list) => [...list, userMessage]);
    this.userPrompt = '';
    this.isSending.set(true);
    this.shouldScrollToBottom = true;

    if (this.messageInput) {
      this.messageInput.nativeElement.style.height = 'auto';
    }

    this.chatWindowService
      .sendMessage({
        chatId,
        content,
        model: this.selectedModel()
      })
      .subscribe({
        next: (assistantMessage) => {
          this.ollamaOnline.set(true);
          this.messages.update((list) => [...list, assistantMessage]);
          this.chatLayoutService.touchChatInState(chatId);
          this.isSending.set(false);
          this.shouldScrollToBottom = true;
        },
        error: (err: Error & { status?: number }) => {
          this.isSending.set(false);

          // Rollback unsaved optimistic message and restore user prompt
          this.messages.update((list) => list.filter((m) => m !== userMessage));
          if (!this.userPrompt.trim()) {
            this.userPrompt = content;
            setTimeout(() => this.adjustTextareaHeight());
          }

          if (err.status === 503) {
            this.ollamaOnline.set(false);
          }

          this.errorBanner.set(err.message || 'Could not send message. Please try again.');
        }
      });
  }

  private scrollToBottom(): void {
    try {
      if (this.scrollContainer) {
        this.scrollContainer.nativeElement.scrollTop =
          this.scrollContainer.nativeElement.scrollHeight;
      }
    } catch (err) {
      console.error('Auto-scroll failed:', err);
    }
  }
}