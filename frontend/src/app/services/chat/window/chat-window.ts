import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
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

  /**
   * Busca a lista de modelos instalados no Ollama através do backend.
   */
  getAvailableModels(): Observable<OllamaModel[]> {
    return this.http.get<OllamaModel[]>(`${this.apiUrl}/chats/models`).pipe(
      catchError((error) => {
        console.error('Failed to load Ollama models:', error);
        return throwError(() => new Error('Could not retrieve available models.'));
      })
    );
  }

  /**
   * Busca todas as mensagens de um chat específico.
   */
  getChatMessages(chatId: string): Observable<Message[]> {
    return this.http.get<Message[]>(`${this.apiUrl}/chats/${chatId}/messages`).pipe(
      catchError((error) => {
        console.error(`Failed to load messages for chat ${chatId}:`, error);
        return throwError(() => new Error('Could not retrieve chat messages.'));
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
      catchError((error) => {
        console.error(`Failed to send message for chat ${payload.chatId}:`, error);
        return throwError(() => new Error('Could not send message. Please try again.'));
      })
    );
  }

  /**
   * Atualiza o título de uma sessão de chat.
   */
  updateChatTitle(chatId: string, title: string): Observable<Chat> {
    return this.http.patch<Chat>(`${this.apiUrl}/chats/${chatId}`, { title }).pipe(
      catchError((error) => {
        console.error(`Failed to update title for chat ${chatId}:`, error);
        return throwError(() => new Error('Could not update chat title. Please try again.'));
      })
    );
  }
}