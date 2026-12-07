import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { SecurityContext } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { MarkdownPipe } from './markdown.pipe';

describe('MarkdownPipe', () => {
  let pipe: MarkdownPipe;
  let sanitizer: DomSanitizer;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()]
    });
    sanitizer = TestBed.inject(DomSanitizer);
    pipe = TestBed.runInInjectionContext(() => new MarkdownPipe());
  });

  it('escapa tags HTML perigosas contra XSS antes de renderizar Markdown', () => {
    const safe = pipe.transform('<script>alert(1)</script> **seguro**');
    const html = sanitizer.sanitize(SecurityContext.NONE, safe) || '';
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<strong>seguro</strong>');
  });

  it('renderiza blocos de código com botão copiar mesmo durante stream aberto', () => {
    const safe = pipe.transform('```ts\nconst x = 10;');
    const html = sanitizer.sanitize(SecurityContext.NONE, safe) || '';
    expect(html).toContain('md-code-block');
    expect(html).toContain('md-copy-btn');
    expect(html).toContain('hl-keyword');
  });
});
