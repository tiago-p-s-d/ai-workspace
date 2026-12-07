import {
  Component,
  OnInit,
  OnDestroy,
  inject,
  signal,
  computed,
  effect,
  HostListener,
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
  ContextTelemetry,
  ExtractedDocument,
  Message,
  OllamaModel,
  RagSourceRef
} from '../../../services/chat/window/chat-window';
import { ChatLayoutService } from '../../../services/chat/layout/chat-layout';
import { MarkdownPipe } from '../../../pipes/markdown.pipe';

export interface MessageAttachmentView {
  name: string;
  type: string;
  meta: string;
  body: string;
}

@Component({
  selector: 'app-chat-window',
  standalone: true,
  imports: [FormsModule, MarkdownPipe],
  templateUrl: './chat-window.html',
  styleUrl: './chat-window.css'
})
export class ChatWindow implements OnInit, OnDestroy, AfterViewChecked {
  @ViewChild('scrollContainer') private scrollContainer!: ElementRef<HTMLDivElement>;
  @ViewChild('messageInput') private messageInput!: ElementRef<HTMLTextAreaElement>;
  @ViewChild('titleInput') private titleInput!: ElementRef<HTMLInputElement>;
  @ViewChild('filePicker') private filePicker!: ElementRef<HTMLInputElement>;

  private platformId = inject(PLATFORM_ID);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private chatWindowService = inject(ChatWindowService);
  private chatLayoutService = inject(ChatLayoutService);
  private routeSubscription!: Subscription;
  private streamAbortController: AbortController | null = null;

  // Sinais de Estado
  activeChatId = signal<string | null>(null);
  messages = signal<Message[]>([]);
  isLoadingMessages = signal<boolean>(false);
  isSending = signal<boolean>(false);
  isStopping = signal<boolean>(false);
  errorBanner = signal<string | null>(null);

  // Sinais de Seleção de Modelo
  availableModels = signal<OllamaModel[]>([]);
  selectedModel = signal<string>('qwen2.5-coder:7b');
  ollamaOnline = signal<boolean>(true);

  // Sinais de Contexto / Memória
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
  showContextPopover = signal<boolean>(false);

  // Sinais do Menu '+' e Anexos de Documentos
  isPlusMenuOpen = signal<boolean>(false);
  fileAcceptFilter = signal<string>('.docx,.pdf,.txt,.md,.xlsx,.xls,.csv,.tsv,.ods,.json');
  pendingAttachments = signal<ExtractedDocument[]>([]);
  isExtractingDoc = signal<boolean>(false);

  // Sinais de Título
  chatTitle = signal<string>('New Chat');
  isEditingTitle = signal<boolean>(false);

  // Binding do Input
  userPrompt = '';
  private shouldScrollToBottom = false;

  // Cálculo em tempo real somando os documentos anexados na fila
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

      if (!currentId || this.isEditingTitle()) {
        return;
      }

      const matched = sidebarChats.find((c) => c.id === currentId);
      if (matched) {
        this.chatTitle.set(matched.title || 'New Chat');
      }
    });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    if (!target.closest('.plus-menu-wrapper')) {
      this.isPlusMenuOpen.set(false);
    }
    if (!target.closest('.context-meter-wrapper')) {
      this.showContextPopover.set(false);
    }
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
      this.isEditingTitle.set(false);
      this.pendingAttachments.set([]);
      this.isPlusMenuOpen.set(false);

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
      error: () => {
        this.ollamaOnline.set(false);
      }
    });
  }

  dismissError(): void {
    this.errorBanner.set(null);
  }

  toggleContextPopover(event: MouseEvent): void {
    event.stopPropagation();
    this.showContextPopover.update((v) => !v);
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

  onFilesSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;

    const files = Array.from(input.files);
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
          remaining--;
          if (remaining === 0) {
            this.isExtractingDoc.set(false);
          }
        },
        error: (err: Error) => {
          this.errorBanner.set(err.message || `Falha ao ler o arquivo "${file.name}".`);
          remaining--;
          if (remaining === 0) {
            this.isExtractingDoc.set(false);
          }
        }
      });
    }
  }

  removePendingAttachment(fileName: string): void {
    this.pendingAttachments.update((list) => list.filter((d) => d.fileName !== fileName));
  }

  /**
   * Extrai blocos <think> fechados OU ainda abertos durante streaming em tempo real.
   */
  extractThinking(content: string): string | null {
    const closedMatch = content.match(/<think>([\s\S]*?)<\/think>/i);
    if (closedMatch) {
      return closedMatch[1].trim() || null;
    }

    const openMatch = content.match(/<think>([\s\S]*)$/i);
    if (openMatch) {
      return openMatch[1].trim() || 'Raciocinando...';
    }

    return null;
  }

  isThinkingInProgress(content: string): boolean {
    return /<think>/i.test(content) && !/<\/think>/i.test(content);
  }

  cleanContent(content: string): string {
    const withoutClosed = content.replace(/<think>[\s\S]*?<\/think>/gi, '');
    // Se ainda está dentro de um <think> aberto durante o stream, aguarda fechar para exibir a resposta final
    return withoutClosed.replace(/<think>[\s\S]*$/gi, '').trim();
  }

  extractAttachments(content: string): MessageAttachmentView[] {
    const results: MessageAttachmentView[] = [];
    const regex = /<attachment\s+([^>]*)>([\s\S]*?)<\/attachment>/gi;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(content)) !== null) {
      const attrs = match[1] || '';
      const body = (match[2] || '').trim();
      const name = attrs.match(/name="([^"]+)"/i)?.[1] || 'documento';
      const type = attrs.match(/type="([^"]+)"/i)?.[1] || 'text';
      const meta = attrs.match(/meta="([^"]+)"/i)?.[1] || '';
      results.push({ name, type, meta, body });
    }

    return results;
  }

  stripAttachments(content: string): string {
    return content.replace(/<attachment\s+[^>]*>[\s\S]*?<\/attachment>/gi, '').trim();
  }

  onMessagesClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const copyBtn = target.closest('.md-copy-btn') as HTMLButtonElement | null;
    if (!copyBtn) return;

    const encoded = copyBtn.getAttribute('data-code') || '';
    try {
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const decoded = new TextDecoder('utf-8').decode(bytes);
      navigator.clipboard.writeText(decoded);
      const originalLabel = copyBtn.textContent;
      copyBtn.textContent = 'Copiado!';
      setTimeout(() => {
        copyBtn.textContent = originalLabel || 'Copiar';
      }, 1500);
    } catch (err) {
      console.error('Copy code failed:', err);
    }
  }

  ngAfterViewChecked(): void {
    if (this.shouldScrollToBottom) {
      this.scrollToBottom();
      this.shouldScrollToBottom = false;
    }
  }

  ngOnDestroy(): void {
    this.cancelActiveStream();
    if (this.routeSubscription) {
      this.routeSubscription.unsubscribe();
    }
  }

  private cancelActiveStream(): void {
    if (this.streamAbortController) {
      this.streamAbortController.abort();
      this.streamAbortController = null;
    }
  }

  stopGeneration(): void {
    const chatId = this.activeChatId();
    const controller = this.streamAbortController;
    if (!chatId || !controller || this.isStopping()) return;

    // Parada explícita: o backend interrompe a GPU, grava o parcial e o devolve pelo stream ainda aberto
    this.isStopping.set(true);
    this.chatWindowService.stopStream(chatId).subscribe({
      next: ({ stopped }) => {
        if (!stopped) {
          // Sem stream registrado no servidor: se nada chegar, encerra a conexão localmente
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

  canSend(): boolean {
    return (
      !this.isSending() &&
      !this.isExtractingDoc() &&
      (Boolean(this.userPrompt.trim()) || this.pendingAttachments().length > 0)
    );
  }

  private buildPayloadWithAttachments(
    rawQuestion: string,
    attachments: ExtractedDocument[]
  ): string {
    if (attachments.length === 0) {
      return rawQuestion;
    }

    const escapeAttr = (val: string) => val.replace(/"/g, "'");
    const blocks = attachments.map(
      (doc) =>
        `<attachment name="${escapeAttr(doc.fileName)}" type="${escapeAttr(doc.fileType)}" meta="${escapeAttr(doc.summaryMeta)}">\n${doc.extractedText}\n</attachment>`
    );

    const question =
      rawQuestion || 'Analise o(s) documento(s) anexado(s) acima e destaque os pontos principais.';

    return `${blocks.join('\n\n')}\n\n${question}`;
  }

  applyHomeSuggestion(promptTemplate: string): void {
    this.userPrompt = promptTemplate;
    setTimeout(() => {
      if (this.messageInput?.nativeElement) {
        this.messageInput.nativeElement.focus();
        this.adjustTextareaHeight();
      }
    });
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

  handleSendMessage(): void {
    const rawQuestion = this.userPrompt.trim();
    const attachmentsSnapshot = [...this.pendingAttachments()];
    const chatId = this.activeChatId();

    if ((!rawQuestion && attachmentsSnapshot.length === 0) || this.isSending()) {
      return;
    }

    // Na tela Home (/chat sem ID), cria o chat primeiro e despacha a primeira mensagem logo após navegar
    if (!chatId) {
      this.errorBanner.set(null);
      this.isPlusMenuOpen.set(false);
      this.isSending.set(true);
      this.chatWindowService.setPendingHomeMessage({
        rawQuestion,
        attachments: attachmentsSnapshot,
        model: this.selectedModel()
      });

      this.chatLayoutService.createNewChat().subscribe({
        next: () => {
          this.isSending.set(false);
        },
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

  private dispatchMessageToChat(chatId: string): void {
    const rawQuestion = this.userPrompt.trim();
    const attachmentsSnapshot = [...this.pendingAttachments()];

    if ((!rawQuestion && attachmentsSnapshot.length === 0) || this.isSending()) {
      return;
    }

    this.errorBanner.set(null);
    this.isPlusMenuOpen.set(false);

    const composedContent = this.buildPayloadWithAttachments(rawQuestion, attachmentsSnapshot);

    const userMessage: Message = {
      chatId,
      sender: 'user',
      content: composedContent
    };

    let currentAssistantMsg: Message = {
      chatId,
      sender: 'assistant',
      content: ''
    };

    this.messages.update((list) => [...list, userMessage, currentAssistantMsg]);
    this.userPrompt = '';
    this.pendingAttachments.set([]);
    this.isSending.set(true);
    this.shouldScrollToBottom = true;

    if (this.messageInput) {
      this.messageInput.nativeElement.style.height = 'auto';
    }

    const abortController = new AbortController();
    this.streamAbortController = abortController;

    let activeRagSources: RagSourceRef[] = [];

    this.chatWindowService.streamMessage(
      {
        chatId,
        content: composedContent,
        model: this.selectedModel()
      },
      {
        signal: abortController.signal,
        onContextMeta: (meta) => {
          activeRagSources = meta.ragSources || [];
          this.contextTelemetry.update((curr) => ({
            ...curr,
            ragChunksUsed: meta.ragChunksUsed
          }));
        },
        onToken: (tokenChunk) => {
          this.ollamaOnline.set(true);
          this.messages.update((list) => {
            const idx = list.indexOf(currentAssistantMsg);
            if (idx === -1) return list;

            const updatedMsg: Message = {
              ...list[idx],
              content: list[idx].content + tokenChunk
            };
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

          // Usuário já trocou de chat: não mexe no estado do chat atual
          if (this.activeChatId() !== chatId) {
            return;
          }

          // Nada foi persistido (parou antes do 1º token ou a conexão caiu): desfaz o turno e devolve o prompt
          if (stoppedByUser && !message) {
            this.messages.update((list) =>
              list.filter((m) => m !== userMessage && m !== currentAssistantMsg)
            );
            this.userPrompt = rawQuestion;
            this.pendingAttachments.set(attachmentsSnapshot);
            return;
          }

          if (message) {
            const enrichedMessage: Message = activeRagSources.length > 0
              ? { ...message, ragSources: activeRagSources }
              : message;
            this.messages.update((list) =>
              list.map((m) => (m === currentAssistantMsg ? enrichedMessage : m))
            );
          }

          if (telemetry) {
            this.contextTelemetry.set(telemetry);
          }

          if (updatedTitle) {
            this.chatTitle.set(updatedTitle);
            this.chatLayoutService.updateChatTitleInState(chatId, updatedTitle);
          }

          this.chatLayoutService.touchChatInState(chatId);
          this.shouldScrollToBottom = true;
        },
        onError: (err) => {
          this.streamAbortController = null;
          this.isSending.set(false);
          this.isStopping.set(false);

          if (this.activeChatId() !== chatId) {
            return;
          }

          // Rollback das bolhas não persistidas e restauração integral de prompt + anexos
          this.messages.update((list) =>
            list.filter((m) => m !== userMessage && m !== currentAssistantMsg)
          );

          if (!this.userPrompt.trim()) {
            this.userPrompt = rawQuestion;
            setTimeout(() => this.adjustTextareaHeight());
          }
          if (this.pendingAttachments().length === 0 && attachmentsSnapshot.length > 0) {
            this.pendingAttachments.set(attachmentsSnapshot);
          }

          if (err.status === 503) {
            this.ollamaOnline.set(false);
          }

          this.errorBanner.set(err.message || 'Could not send message. Please try again.');
        }
      }
    );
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
