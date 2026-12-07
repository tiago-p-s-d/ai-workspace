import { Injectable, inject, signal, computed } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Observable, catchError, tap, throwError } from 'rxjs';
import { API_URL } from '../../app.config';

export type MemoryCategory =
  | 'identity'
  | 'career'
  | 'goal'
  | 'tech_stack'
  | 'preference'
  | 'project'
  | 'constraint';

export interface UserMemory {
  id: number;
  category: MemoryCategory;
  memoryKey: string;
  memoryValue: string;
  confidence: number;
  sourceType: 'chat_auto' | 'document_auto' | 'manual';
  isPinned: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface IndexedDocument {
  id: string;
  chatId: string | null;
  scope: 'global' | 'chat';
  fileName: string;
  fileType: string;
  chunkCount: number;
  originalCharCount: number;
  summaryMeta: string;
  status: string;
  createdAt: string;
}

@Injectable({
  providedIn: 'root'
})
export class MemoryService {
  private http = inject(HttpClient);
  private apiUrl = inject(API_URL);

  readonly memories = signal<UserMemory[]>([]);
  readonly documents = signal<IndexedDocument[]>([]);
  readonly isDrawerOpen = signal<boolean>(false);
  readonly activeTab = signal<'memories' | 'documents'>('memories');
  readonly isLoading = signal<boolean>(false);
  readonly errorBanner = signal<string | null>(null);

  readonly activeMemoriesCount = computed(
    () => this.memories().filter((m) => m.isActive).length
  );

  private buildError(err: HttpErrorResponse, fallback: string): Error {
    const msg = err?.error?.message || err?.error?.error || fallback;
    return new Error(msg);
  }

  openDrawer(tab: 'memories' | 'documents' = 'memories'): void {
    this.activeTab.set(tab);
    this.isDrawerOpen.set(true);
    this.errorBanner.set(null);
    this.loadAll();
  }

  closeDrawer(): void {
    this.isDrawerOpen.set(false);
  }

  clearState(): void {
    this.memories.set([]);
    this.documents.set([]);
    this.isDrawerOpen.set(false);
    this.isLoading.set(false);
    this.errorBanner.set(null);
  }

  loadAll(): void {
    this.isLoading.set(true);
    this.loadMemories().subscribe({
      next: () => {
        this.loadDocuments().subscribe({
          next: () => this.isLoading.set(false),
          error: () => this.isLoading.set(false)
        });
      },
      error: () => this.isLoading.set(false)
    });
  }

  loadMemories(): Observable<UserMemory[]> {
    return this.http.get<UserMemory[]>(`${this.apiUrl}/memories`).pipe(
      tap((list) => this.memories.set(list)),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not load user memories.');
        return throwError(() => this.buildError(err, 'Could not load user memories.'));
      })
    );
  }

  createMemory(payload: {
    category: MemoryCategory;
    memoryValue: string;
    isPinned?: boolean;
  }): Observable<UserMemory> {
    return this.http.post<UserMemory>(`${this.apiUrl}/memories`, payload).pipe(
      tap((created) => {
        this.memories.update((list) => [created, ...list.filter((m) => m.id !== created.id)]);
      }),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not save memory.');
        return throwError(() => this.buildError(err, 'Could not save memory.'));
      })
    );
  }

  updateMemory(
    memoryId: number,
    patch: Partial<Pick<UserMemory, 'memoryValue' | 'category' | 'isActive' | 'isPinned'>>
  ): Observable<UserMemory> {
    return this.http.patch<UserMemory>(`${this.apiUrl}/memories/${memoryId}`, patch).pipe(
      tap((updated) => {
        this.memories.update((list) => list.map((m) => (m.id === memoryId ? updated : m)));
      }),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not update memory.');
        return throwError(() => this.buildError(err, 'Could not update memory.'));
      })
    );
  }

  deleteMemory(memoryId: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/memories/${memoryId}`).pipe(
      tap(() => {
        this.memories.update((list) => list.filter((m) => m.id !== memoryId));
      }),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not delete memory.');
        return throwError(() => this.buildError(err, 'Could not delete memory.'));
      })
    );
  }

  loadDocuments(): Observable<IndexedDocument[]> {
    return this.http.get<IndexedDocument[]>(`${this.apiUrl}/memories/documents`).pipe(
      tap((list) => this.documents.set(list)),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not load indexed documents.');
        return throwError(() => this.buildError(err, 'Could not load indexed documents.'));
      })
    );
  }

  updateDocumentScope(
    documentId: string,
    scope: 'global' | 'chat',
    chatId?: string | null
  ): Observable<IndexedDocument> {
    return this.http
      .patch<IndexedDocument>(`${this.apiUrl}/memories/documents/${documentId}`, {
        scope,
        chatId: chatId || null
      })
      .pipe(
        tap((updated) => {
          this.documents.update((list) =>
            list.map((d) => (d.id === documentId ? updated : d))
          );
        }),
        catchError((err: HttpErrorResponse) => {
          this.errorBanner.set(err?.error?.message || 'Could not update document scope.');
          return throwError(() => this.buildError(err, 'Could not update document scope.'));
        })
      );
  }

  deleteDocument(documentId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/memories/documents/${documentId}`).pipe(
      tap(() => {
        this.documents.update((list) => list.filter((d) => d.id !== documentId));
      }),
      catchError((err: HttpErrorResponse) => {
        this.errorBanner.set(err?.error?.message || 'Could not delete document.');
        return throwError(() => this.buildError(err, 'Could not delete document.'));
      })
    );
  }
}
