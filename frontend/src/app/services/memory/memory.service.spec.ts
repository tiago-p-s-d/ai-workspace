import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_URL } from '../../app.config';
import { MemoryService, UserMemory } from './memory.service';

describe('MemoryService', () => {
  let service: MemoryService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_URL, useValue: '/api' }
      ]
    });
    service = TestBed.inject(MemoryService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('carrega memórias, calcula activeMemoriesCount e limpa estado no clearState', () => {
    const sample: UserMemory[] = [
      {
        id: 1,
        category: 'identity',
        memoryKey: 'user_name',
        memoryValue: 'Nome: Tiago',
        confidence: 0.95,
        sourceType: 'chat_auto',
        isPinned: true,
        isActive: true,
        updatedAt: '2026-12-07'
      },
      {
        id: 2,
        category: 'goal',
        memoryKey: 'old_goal',
        memoryValue: 'Pausado',
        confidence: 0.8,
        sourceType: 'manual',
        isPinned: false,
        isActive: false,
        updatedAt: '2026-12-07'
      }
    ];

    service.loadMemories().subscribe();
    const req = httpMock.expectOne('/api/memories');
    expect(req.request.method).toBe('GET');
    req.flush(sample);

    expect(service.memories().length).toBe(2);
    expect(service.activeMemoriesCount()).toBe(1);

    service.clearState();
    expect(service.memories().length).toBe(0);
    expect(service.isDrawerOpen()).toBeFalse();
  });
});
