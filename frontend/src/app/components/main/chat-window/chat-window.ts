import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  signal,
  ViewChild,
  ElementRef,
  AfterViewChecked,
  PLATFORM_ID
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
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
  private chatWindowService = inject(ChatWindowService);
  private chatLayoutService = inject(ChatLayoutService);
  private routeSubscription!: Subscription;

  // Sinais de Estado
  activeChatId = signal<string | null>(null);
  messages = signal<Message[]>([]);
  isLoadingMessages = signal<boolean>(false);
  isSending = signal<boolean>(false);

  // Sinais de Seleção de Modelo
  availableModels = signal<OllamaModel[]>([]);
  selectedModel = signal<string>('qwen2.5-coder:14b-instruct-q4_K_M');

  // Sinais de Título
  chatTitle = signal<string>('New Chat');
  isEditingTitle = signal<boolean>(false);

  // Binding do Input
  userPrompt = '';
  private shouldScrollToBottom = false;

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      this.fetchInstalledModels();
    }

    this.routeSubscription = this.route.paramMap.subscribe((params) => {
      const id = params.get('id');
      this.activeChatId.set(id);

      if (id && isPlatformBrowser(this.platformId)) {
        this.loadMessages(id);
      } else {
        this.messages.set([]);
        this.chatTitle.set('New Chat');
      }
    });
  }

  fetchInstalledModels(): void {
    this.chatWindowService.getAvailableModels().subscribe({
      next: (models) => {
        this.availableModels.set(models);
        if (models.length > 0 && !models.some((m) => m.name === this.selectedModel())) {
          this.selectedModel.set(models[0].name);
        }
      },
      error: (err) => console.error('Failed to load Ollama models:', err)
    });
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
        this.messages.set(data);
        this.isLoadingMessages.set(false);
        this.shouldScrollToBottom = true;
      },
      error: () => {
        this.isLoadingMessages.set(false);
      }
    });
  }

  handleSendMessage(): void {
    const content = this.userPrompt.trim();
    const chatId = this.activeChatId();

    if (!content || !chatId || this.isSending()) {
      return;
    }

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
          this.messages.update((list) => [...list, assistantMessage]);
          this.isSending.set(false);
          this.shouldScrollToBottom = true;
        },
        error: () => {
          this.isSending.set(false);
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