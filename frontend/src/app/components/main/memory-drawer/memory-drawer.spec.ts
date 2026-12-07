import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { API_URL } from '../../../app.config';
import { MemoryService } from '../../../services/memory/memory.service';
import { MemoryDrawer } from './memory-drawer';

describe('MemoryDrawer', () => {
  let fixture: ComponentFixture<MemoryDrawer>;
  let memoryService: MemoryService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MemoryDrawer],
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_URL, useValue: '/api' }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(MemoryDrawer);
    memoryService = TestBed.inject(MemoryService);
  });

  it('renderiza o painel quando isDrawerOpen é true e alterna entre abas', async () => {
    memoryService.isDrawerOpen.set(true);
    memoryService.memories.set([
      {
        id: 1,
        category: 'identity',
        memoryKey: 'user_name',
        memoryValue: 'Nome do usuário: Tiago',
        confidence: 0.95,
        sourceType: 'chat_auto',
        isPinned: true,
        isActive: true,
        updatedAt: '2026-12-07'
      }
    ]);
    await fixture.whenStable();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('Nome do usuário: Tiago');

    memoryService.activeTab.set('documents');
    await fixture.whenStable();
    expect(el.textContent).toContain('No documents indexed in RAG');
  });
});
