import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  signal,
  computed,
  effect,
  ViewChild,
  AfterViewChecked,
  PLATFORM_ID
} from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import {
  ChatWindowService,
  ContextTelemetry,
  ExtractedDocument,
  Message,
  OllamaModel,
  RagSourceRef
} from '../../../services/chat/window/chat-window';
import { ChatLayoutService } from '../../../services/chat/layout/chat-layout';
import { MemoryService } from '../../../services/memory/memory.service';
import { ChatHeader } from './chat-header/chat-header';
import { ChatComposer } from './chat-composer/chat-composer';
import { ChatMessageList } from './chat-message-list/chat-message-list';

@Component({
  selector: 'app-chat-window',
  standalone: true,
  imports: [ChatHeader, ChatComposer, ChatMessageList],
  templateUrl: './chat-window.html',
  styleUrl: './chat-window.css'
})
export class ChatWindow implements OnInit, OnDestroy, AfterViewChecked {
  @ViewChild('composer') private composer?: ChatComposer;
  @ViewChild('messageList') private messageList?: ChatMessageList;

  private platformId = inject(PLATFORM_ID);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private chatWindowService = inject(ChatWindowService);
  private chatLayoutService = inject(ChatLayoutService);
  protected memoryService = inject(MemoryService);
  private routeSubscription!: Subscription;
  private streamAbortController: AbortController | null = null;

  activeChatId = signal<string | null>(null);
  messages = signal<Message[]>([]);
  isLoadingMessages = signal<boolean>(false);
  isSending = signal<boolean>(false);
  isStopping = signal<boolean>(false);
  errorBanner = signal<string | null>(null);

  availableModels = signal<OllamaModel[]>([]);
  selectedModel = signal<string>('qwen2.5-coder:7b');
  ollamaOnline = signal<boolean>(true);

  contextTelemetry = signal<ContextTelemetry>({
    promptTokens: 0,
    completionTokens: 0,
    numCtx: 6144,
    numPredict: 2048,
    maxHistoryTokens: 3600,
    totalMessages: 0,
    activeMessages: 0,
    evictedMessagesCount: 0,
    memoryAnchorActive: false,
    tokPerSec: 0
  });

  pendingAttachments = signal<ExtractedDocument[]>([]);
  isExtractingDoc = signal<boolean>(false);
  chatTitle = signal<string>('New Chat');

  userPrompt = '';
  private shouldScrollToBottom = false;

  pendingAttachmentTokens = computed(() =>
    this.pendingAttachments().reduce((acc, doc) => acc + doc.estimatedTokens, 0)
  );

  effectiveContextPercent = computed(() => {
    const stats = this.contextTelemetry();
    const totalUsed = stats.promptTokens + stats.completionTokens + this.pendingAttachmentTokens();
    if (!stats.numCtx) return 0;
    return Math.min(100, Math.round((totalUsed / stats.numCtx) * 100));
  });

  constructor() {
    effect(() => {
      const currentId = this.activeChatId();
      const sidebarChats = this.chatLayoutService.chats();
      if (!currentId) return;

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
      this.cancelActiveStream();
      const id = params.get('id');
      this.activeChatId.set(id);
      this.errorBanner.set(null);
      this.pendingAttachments.set([]);

      if (id && isPlatformBrowser(this.platformId)) {
        const pending = this.chatWindowService.consumePendingHomeMessage();
        if (pending) {
          this.messages.set([]);
          this.chatTitle.set('New Chat');
          this.selectedModel.set(pending.model);
          this.userPrompt = pending.rawQuestion;
          this.pendingAttachments.set(pending.attachments);
          this.dispatchMessageToChat(id);
        } else {
          this.loadChatMetadata(id);
          this.loadMessages(id);
        }
      } else {
        this.messages.set([]);
        this.chatTitle.set('New Chat');
      }
    });
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.messageList?.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    this.cancelActiveStream();
    this.routeSubscription?.unsubscribe();
  }

  private loadChatMetadata(chatId: string): void {
    const existing = this.chatLayoutService.chats().find((c) => c.id === chatId);
    if (existing) {
      this.chatTitle.set(existing.title || 'New Chat');
    }

    this.chatWindowService.getChatDetails(chatId).subscribe({
      next: (chat) => {
        if (this.activeChatId() === chatId) {
          this.chatTitle.set(chat.title || 'New Chat');
          if (chat.contextStats) {
            this.contextTelemetry.set(chat.contextStats);
          }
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
      error: () => this.ollamaOnline.set(false)
    });
  }

  dismissError(): void {
    this.errorBanner.set(null);
  }

  onFilesSelected(files: File[]): void {
    if (files.length === 0) return;

    this.errorBanner.set(null);
    this.isExtractingDoc.set(true);

    let remaining = files.length;
    for (const file of files) {
      const defaultScope = file.name.toLowerCase().endsWith('.log') ? 'chat' : 'global';
      this.chatWindowService.extractDocument(file, this.activeChatId(), defaultScope).subscribe({
        next: (extracted) => {
          this.pendingAttachments.update((list) => [
            ...list.filter((d) => d.fileName !== extracted.fileName),
            extracted
          ]);
          if (--remaining === 0) this.isExtractingDoc.set(false);
        },
        error: (err: Error) => {
          this.errorBanner.set(err.message || `Failed to read file "${file.name}".`);
          if (--remaining === 0) this.isExtractingDoc.set(false);
        }
      });
    }
  }

  removePendingAttachment(fileName: string): void {
    this.pendingAttachments.update((list) => list.filter((d) => d.fileName !== fileName));
  }

  togglePendingScope(doc: ExtractedDocument): void {
    const nextScope: 'global' | 'chat' = doc.scope === 'chat' ? 'global' : 'chat';
    if (doc.documentId) {
      this.memoryService.updateDocumentScope(doc.documentId, nextScope, this.activeChatId()).subscribe({
        next: (updated) => {
          this.pendingAttachments.update((list) =>
            list.map((item) => (item.fileName === doc.fileName ? { ...item, scope: updated.scope } : item))
          );
        }
      });
      return;
    }

    this.pendingAttachments.update((list) =>
      list.map((item) => (item.fileName === doc.fileName ? { ...item, scope: nextScope } : item))
    );
  }

  openMemoryManager(): void {
    this.memoryService.openDrawer('memories');
  }

  saveTitle(newTitle: string): void {
    const trimmed = newTitle.trim();
    const chatId = this.activeChatId();
    if (!trimmed || trimmed === this.chatTitle() || !chatId) return;

    const previousTitle = this.chatTitle();
    this.chatTitle.set(trimmed);

    this.chatWindowService.updateChatTitle(chatId, trimmed).subscribe({
      next: () => this.chatLayoutService.updateChatTitleInState(chatId, trimmed),
      error: (err) => {
        console.error('Failed to update title:', err);
        this.chatTitle.set(previousTitle);
      }
    });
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

  canSend(): boolean {
    return (
      !this.isSending() &&
      !this.isExtractingDoc() &&
      (Boolean(this.userPrompt.trim()) || this.pendingAttachments().length > 0)
    );
  }

  applyHomeSuggestion(promptTemplate: string): void {
    this.userPrompt = promptTemplate;
    this.composer?.focusAndResize();
  }

  deleteActiveChat(): void {
    const chatId = this.activeChatId();
    if (!chatId || this.isSending()) return;

    if (confirm('Are you sure you want to delete this conversation?')) {
      this.chatLayoutService.deleteChat(chatId).subscribe({
        next: () => this.router.navigate(['/chat']),
        error: (err) => {
          console.error('Failed to delete chat:', err);
          this.errorBanner.set('Could not delete this conversation.');
        }
      });
    }
  }

  stopGeneration(): void {
    const chatId = this.activeChatId();
    const controller = this.streamAbortController;
    if (!chatId || !controller || this.isStopping()) return;

    this.isStopping.set(true);
    this.chatWindowService.stopStream(chatId).subscribe({
      next: ({ stopped }) => {
        if (!stopped) {
          setTimeout(() => {
            if (this.streamAbortController === controller) {
              this.cancelActiveStream();
            }
          }, 2000);
        }
      },
      error: () => this.cancelActiveStream()
    });
  }

  handleSendMessage(): void {
    const rawQuestion = this.userPrompt.trim();
    const attachmentsSnapshot = [...this.pendingAttachments()];
    const chatId = this.activeChatId();

    if ((!rawQuestion && attachmentsSnapshot.length === 0) || this.isSending()) return;

    if (!chatId) {
      this.errorBanner.set(null);
      this.isSending.set(true);
      this.chatWindowService.setPendingHomeMessage({
        rawQuestion,
        attachments: attachmentsSnapshot,
        model: this.selectedModel()
      });

      this.chatLayoutService.createNewChat().subscribe({
        next: () => this.isSending.set(false),
        error: () => {
          this.chatWindowService.consumePendingHomeMessage();
          this.isSending.set(false);
          this.errorBanner.set('Could not start a new conversation. Please try again.');
        }
      });
      return;
    }

    this.dispatchMessageToChat(chatId);
  }

  private cancelActiveStream(): void {
    if (this.streamAbortController) {
      this.streamAbortController.abort();
      this.streamAbortController = null;
    }
  }

  private buildPayloadWithAttachments(
    rawQuestion: string,
    attachments: ExtractedDocument[]
  ): string {
    if (attachments.length === 0) return rawQuestion;

    const escapeAttr = (val: string) => val.replace(/"/g, "'");
    const blocks = attachments.map(
      (doc) =>
        `<attachment name="${escapeAttr(doc.fileName)}" type="${escapeAttr(doc.fileType)}" meta="${escapeAttr(doc.summaryMeta)}">\n${doc.extractedText}\n</attachment>`
    );
    const question =
      rawQuestion || 'Analyze the attached document(s) above and highlight the key points.';

    return `${blocks.join('\n\n')}\n\n${question}`;
  }

  private dispatchMessageToChat(chatId: string): void {
    const rawQuestion = this.userPrompt.trim();
    const attachmentsSnapshot = [...this.pendingAttachments()];
    if ((!rawQuestion && attachmentsSnapshot.length === 0) || this.isSending()) return;

    this.errorBanner.set(null);
    const composedContent = this.buildPayloadWithAttachments(rawQuestion, attachmentsSnapshot);

    const userMessage: Message = { chatId, sender: 'user', content: composedContent };
    let currentAssistantMsg: Message = { chatId, sender: 'assistant', content: '' };

    this.messages.update((list) => [...list, userMessage, currentAssistantMsg]);
    this.userPrompt = '';
    this.pendingAttachments.set([]);
    this.isSending.set(true);
    this.shouldScrollToBottom = true;
    this.composer?.resetHeight();

    const abortController = new AbortController();
    this.streamAbortController = abortController;
    let activeRagSources: RagSourceRef[] = [];

    this.chatWindowService.streamMessage(
      { chatId, content: composedContent, model: this.selectedModel() },
      {
        signal: abortController.signal,
        onContextMeta: (meta) => {
          activeRagSources = meta.ragSources || [];
          this.contextTelemetry.update((curr) => ({
            ...curr,
            userMemoriesUsed: meta.memoriesUsed,
            ragChunksUsed: meta.ragChunksUsed
          }));
        },
        onToken: (tokenChunk) => {
          this.ollamaOnline.set(true);
          this.messages.update((list) => {
            const idx = list.indexOf(currentAssistantMsg);
            if (idx === -1) return list;

            const updatedMsg: Message = { ...list[idx], content: list[idx].content + tokenChunk };
            currentAssistantMsg = updatedMsg;
            const copy = [...list];
            copy[idx] = updatedMsg;
            return copy;
          });
          this.shouldScrollToBottom = true;
        },
        onDone: ({ stoppedByUser, message, telemetry, updatedTitle }) => {
          this.streamAbortController = null;
          this.isSending.set(false);
          this.isStopping.set(false);
          if (this.activeChatId() !== chatId) return;

          if (stoppedByUser && !message) {
            this.messages.update((list) =>
              list.filter((m) => m !== userMessage && m !== currentAssistantMsg)
            );
            this.userPrompt = rawQuestion;
            this.pendingAttachments.set(attachmentsSnapshot);
            return;
          }

          if (message) {
            const enrichedMessage: Message =
              activeRagSources.length > 0 ? { ...message, ragSources: activeRagSources } : message;
            this.messages.update((list) =>
              list.map((m) => (m === currentAssistantMsg ? enrichedMessage : m))
            );
          }

          if (telemetry) this.contextTelemetry.set(telemetry);
          if (updatedTitle) {
            this.chatTitle.set(updatedTitle);
            this.chatLayoutService.updateChatTitleInState(chatId, updatedTitle);
          }

          this.chatLayoutService.touchChatInState(chatId);
          this.shouldScrollToBottom = true;

          setTimeout(() => {
            this.memoryService.loadMemories().subscribe({ error: () => {} });
          }, 1800);
        },
        onError: (err) => {
          this.streamAbortController = null;
          this.isSending.set(false);
          this.isStopping.set(false);
          if (this.activeChatId() !== chatId) return;

          this.messages.update((list) =>
            list.filter((m) => m !== userMessage && m !== currentAssistantMsg)
          );
          if (!this.userPrompt.trim()) {
            this.userPrompt = rawQuestion;
            this.composer?.focusAndResize();
          }
          if (this.pendingAttachments().length === 0 && attachmentsSnapshot.length > 0) {
            this.pendingAttachments.set(attachmentsSnapshot);
          }
          if (err.status === 503) this.ollamaOnline.set(false);
          this.errorBanner.set(err.message || 'Could not send message. Please try again.');
        }
      }
    );
  }
}
