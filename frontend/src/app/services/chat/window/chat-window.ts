import { Injectable, inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, catchError, switchMap, throwError } from 'rxjs';
import { API_URL } from '../../../app.config';

export type MessageSender = 'user' | 'assistant';

export interface RagSourceRef {
  documentId: string;
  fileName: string;
  chunkIndex: number;
  section?: string | null;
  locationLabel?: string;
  excerpt?: string;
  score: number;
}

export interface Message {
  id?: number;
  chatId: string;
  sender: MessageSender;
  content: string;
  createdAt?: string;
  ragSources?: RagSourceRef[];
}

export interface SendMessagePayload {
  chatId: string;
  content: string;
  model?: string;
  systemPrompt?: string;
}

export interface ContextTelemetry {
  promptTokens: number;
  completionTokens: number;
  numCtx: number;
  numPredict: number;
  maxHistoryTokens: number;
  totalMessages: number;
  activeMessages: number;
  evictedMessagesCount: number;
  memoryAnchorActive: boolean;
  userMemoriesUsed?: number;
  ragChunksUsed?: number;
  ragSources?: RagSourceRef[];
  tokPerSec: number;
  loadMs?: number;
}

export interface Chat {
  id: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  contextStats?: ContextTelemetry;
}

export interface OllamaModel {
  name: string;
  size: string;
}

export interface ExtractedDocument {
  documentId?: string | null;
  scope?: 'global' | 'chat';
  chunkCount?: number;
  indexed?: boolean;
  deduplicated?: boolean;
  fileName: string;
  fileType: 'word' | 'spreadsheet' | 'pdf' | 'markdown' | 'text' | 'code';
  summaryMeta: string;
  charCount: number;
  originalCharCount: number;
  estimatedTokens: number;
  truncated: boolean;
  extractedText: string;
}

export interface ContextMetaPayload {
  memoriesUsed: number;
  ragChunksUsed: number;
  ragSources: RagSourceRef[];
}

export interface StreamDonePayload {
  stoppedByUser: boolean;
  message: Message | null;
  telemetry: ContextTelemetry | null;
  updatedTitle: string | null;
}

export interface StreamCallbacks {
  signal: AbortSignal;
  onContextMeta?: (meta: ContextMetaPayload) => void;
  onToken: (token: string) => void;
  onDone: (payload: StreamDonePayload) => void;
  onError: (error: Error & { status?: number }) => void;
}

export interface PendingHomeMessage {
  rawQuestion: string;
  attachments: ExtractedDocument[];
  model: string;
}

@Injectable({
  providedIn: 'root'
})
export class ChatWindowService {
  private http = inject(HttpClient);
  private apiUrl = inject(API_URL);
  private platformId = inject(PLATFORM_ID);
  private router = inject(Router);

  private pendingHomeMessage: PendingHomeMessage | null = null;

  setPendingHomeMessage(payload: PendingHomeMessage): void {
    this.pendingHomeMessage = payload;
  }

  consumePendingHomeMessage(): PendingHomeMessage | null {
    const data = this.pendingHomeMessage;
    this.pendingHomeMessage = null;
    return data;
  }

  private buildApiError(
    error: HttpErrorResponse,
    fallbackMessage: string
  ): Error & { status?: number } {
    const serverMessage = error?.error?.message || error?.error?.error;
    const err = new Error(serverMessage || fallbackMessage) as Error & { status?: number };
    err.status = error?.status;
    return err;
  }

  private readFileAsBase64(file: File): Observable<string> {
    return new Observable<string>((observer) => {
      const reader = new FileReader();
      reader.onload = () => {
        observer.next(String(reader.result || ''));
        observer.complete();
      };
      reader.onerror = () => {
        observer.error(new Error('Failed to read selected file from disk.'));
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * Extrai o texto estruturado e indexa no RAG local (global ou por chat).
   */
  extractDocument(
    file: File,
    chatId?: string | null,
    scope?: 'global' | 'chat'
  ): Observable<ExtractedDocument> {
    return this.readFileAsBase64(file).pipe(
      switchMap((contentBase64) =>
        this.http.post<ExtractedDocument>(`${this.apiUrl}/chats/documents/extract`, {
          fileName: file.name,
          contentBase64,
          chatId: chatId || null,
          scope
        })
      ),
      catchError((error: HttpErrorResponse) => {
        console.error(`Failed to extract document ${file.name}:`, error);
        return throwError(() =>
          this.buildApiError(error, `Could not read document "${file.name}".`)
        );
      })
    );
  }

  /**
   * Busca a lista de modelos instalados no Ollama através do backend.
   */
  getAvailableModels(): Observable<OllamaModel[]> {
    return this.http.get<OllamaModel[]>(`${this.apiUrl}/chats/models`).pipe(
      catchError((error: HttpErrorResponse) => {
        console.error('Failed to load Ollama models:', error);
        return throwError(() => this.buildApiError(error, 'Could not retrieve available models.'));
      })
    );
  }

  /**
   * Busca os metadados e estatísticas de contexto de um chat específico.
   */
  getChatDetails(chatId: string): Observable<Chat> {
    return this.http.get<Chat>(`${this.apiUrl}/chats/${chatId}`).pipe(
      catchError((error: HttpErrorResponse) => {
        console.error(`Failed to load chat details for ${chatId}:`, error);
        return throwError(() => this.buildApiError(error, 'Could not retrieve chat details.'));
      })
    );
  }

  /**
   * Busca todas as mensagens de um chat específico.
   */
  getChatMessages(chatId: string): Observable<Message[]> {
    return this.http.get<Message[]>(`${this.apiUrl}/chats/${chatId}/messages`).pipe(
      catchError((error: HttpErrorResponse) => {
        console.error(`Failed to load messages for chat ${chatId}:`, error);
        return throwError(() => this.buildApiError(error, 'Could not retrieve chat messages.'));
      })
    );
  }

  /**
   * Envia uma mensagem via Server-Sent Events (SSE) recebendo tokens em tempo real.
   */
  async streamMessage(payload: SendMessagePayload, callbacks: StreamCallbacks): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (isPlatformBrowser(this.platformId)) {
      const token = localStorage.getItem('auth_token');
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    try {
      const response = await fetch(`${this.apiUrl}/chats/${payload.chatId}/messages/stream`, {
        method: 'POST',
        headers,
        signal: callbacks.signal,
        body: JSON.stringify({
          content: payload.content,
          model: payload.model,
          systemPrompt: payload.systemPrompt
        })
      });

      if (response.status === 401 && isPlatformBrowser(this.platformId)) {
        localStorage.removeItem('auth_token');
        localStorage.removeItem('chats_cache');
        this.router.navigate(['/login']);
        const err = new Error('Session expired. Please sign in again.') as Error & {
          status?: number;
        };
        err.status = 401;
        callbacks.onError(err);
        return;
      }

      if (!response.ok || !response.body) {
        const errJson = await response.json().catch(() => ({}));
        const err = new Error(
          errJson.message || 'Could not start message stream.'
        ) as Error & { status?: number };
        err.status = response.status;
        callbacks.onError(err);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let doneDispatched = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';

        for (const rawEvent of events) {
          const dataLine = rawEvent
            .split('\n')
            .find((line) => line.startsWith('data: '));
          if (!dataLine) continue;

          const parsed = JSON.parse(dataLine.slice(6));

          if (parsed.type === 'context_meta') {
            callbacks.onContextMeta?.({
              memoriesUsed: Number(parsed.memoriesUsed) || 0,
              ragChunksUsed: Number(parsed.ragChunksUsed) || 0,
              ragSources: Array.isArray(parsed.ragSources) ? parsed.ragSources : []
            });
          } else if (parsed.type === 'token' && parsed.token) {
            callbacks.onToken(parsed.token);
          } else if (parsed.type === 'done') {
            doneDispatched = true;
            callbacks.onDone({
              stoppedByUser: Boolean(parsed.stoppedByUser),
              message: parsed.message || null,
              telemetry: parsed.telemetry || null,
              updatedTitle: parsed.updatedTitle || null
            });
          } else if (parsed.type === 'error') {
            doneDispatched = true;
            const err = new Error(parsed.message || 'Error during response generation.') as Error & {
              status?: number;
            };
            err.status = parsed.status || 500;
            callbacks.onError(err);
          }
        }
      }

      if (!doneDispatched && !callbacks.signal.aborted) {
        callbacks.onDone({
          stoppedByUser: false,
          message: null,
          telemetry: null,
          updatedTitle: null
        });
      }
    } catch (error: any) {
      if (callbacks.signal.aborted || error?.name === 'AbortError') {
        callbacks.onDone({
          stoppedByUser: true,
          message: null,
          telemetry: null,
          updatedTitle: null
        });
        return;
      }

      const err = new Error(
        error?.message || 'Network error while streaming response.'
      ) as Error & { status?: number };
      callbacks.onError(err);
    }
  }

  /**
   * Pede ao backend para parar a geração do chat (grava o texto parcial e o devolve no evento `done`).
   */
  stopStream(chatId: string): Observable<{ stopped: boolean }> {
    return this.http.post<{ stopped: boolean }>(`${this.apiUrl}/chats/${chatId}/messages/stop`, {});
  }

  /**
   * Envia uma mensagem síncrona (mantido por compatibilidade).
   */
  sendMessage(payload: SendMessagePayload): Observable<Message> {
    return this.http
      .post<Message>(`${this.apiUrl}/chats/${payload.chatId}/messages`, {
        content: payload.content,
        model: payload.model
      })
      .pipe(
        catchError((error: HttpErrorResponse) => {
          console.error(`Failed to send message for chat ${payload.chatId}:`, error);
          return throwError(() =>
            this.buildApiError(error, 'Could not send message. Please try again.')
          );
        })
      );
  }

  /**
   * Atualiza o título de uma sessão de chat.
   */
  updateChatTitle(chatId: string, title: string): Observable<Chat> {
    return this.http.patch<Chat>(`${this.apiUrl}/chats/${chatId}`, { title }).pipe(
      catchError((error: HttpErrorResponse) => {
        console.error(`Failed to update title for chat ${chatId}:`, error);
        return throwError(() =>
          this.buildApiError(error, 'Could not update chat title. Please try again.')
        );
      })
    );
  }
}
