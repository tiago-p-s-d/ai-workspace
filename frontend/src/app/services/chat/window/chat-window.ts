import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, throwError } from 'rxjs';
import { API_URL } from '../../../app.config';

export type MessageSender = 'user' | 'assistant';

export interface Message {
  id?: number;
  chatId: string;
  sender: MessageSender;
  content: string;
  createdAt?: string;
}

export interface SendMessagePayload {
  chatId: string;
  content: string;
  model?: string;
}

export interface Chat {
  id: string;
  title: string;
  createdAt?: string;
}

export interface OllamaModel {
  name: string;
  size: string;
}

@Injectable({
  providedIn: 'root'
})
export class ChatWindowService {
  private http = inject(HttpClient);
  private apiUrl = inject(API_URL);

  private buildApiError(error: HttpErrorResponse, fallbackMessage: string): Error & { status?: number } {
    const serverMessage = error?.error?.message || error?.error?.error;
    const err = new Error(serverMessage || fallbackMessage) as Error & { status?: number };
    err.status = error?.status;
    return err;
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
   * Busca os metadados de um chat específico do usuário autenticado.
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
   * Envia uma mensagem e retorna a resposta do assistente.
   */
  sendMessage(payload: SendMessagePayload): Observable<Message> {
    return this.http.post<Message>(
      `${this.apiUrl}/chats/${payload.chatId}/messages`,
      {
        content: payload.content,
        model: payload.model
      }
    ).pipe(
      catchError((error: HttpErrorResponse) => {
        console.error(`Failed to send message for chat ${payload.chatId}:`, error);
        return throwError(() => this.buildApiError(error, 'Could not send message. Please try again.'));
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
        return throwError(() => this.buildApiError(error, 'Could not update chat title. Please try again.'));
      })
    );
  }
}