import { Pipe, PipeTransform, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

@Pipe({
  name: 'markdown',
  standalone: true
})
export class MarkdownPipe implements PipeTransform {
  private sanitizer = inject(DomSanitizer);

  transform(raw: string | null | undefined): SafeHtml {
    if (!raw) {
      return this.sanitizer.bypassSecurityTrustHtml('');
    }

    const html = this.renderMarkdown(raw);
    return this.sanitizer.bypassSecurityTrustHtml(html);
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private encodeBase64Utf8(text: string): string {
    try {
      const bytes = new TextEncoder().encode(text);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return btoa(binary);
    } catch {
      return '';
    }
  }

  private highlightCode(escapedCode: string, lang: string): string {
    if (!lang || lang === 'text' || lang === 'plaintext') {
      return escapedCode;
    }

    const tokens: string[] = [];
    const stash = (html: string): string => {
      const idx = tokens.push(html) - 1;
      return `\u0000TK${idx}\u0000`;
    };

    let out = escapedCode;

    // Comments (//... and /*...*/ and # for python/bash/yaml)
    out = out.replace(/(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/g, (m) =>
      stash(`<span class="hl-comment">${m}</span>`)
    );
    if (/^(py|python|sh|bash|yaml|yml|dockerfile|rb|ruby)$/i.test(lang)) {
      out = out.replace(/(#[^\n]*)/g, (m) => stash(`<span class="hl-comment">${m}</span>`));
    }

    // Strings
    out = out.replace(/(&quot;(?:\\.|[^&])*?&quot;|'(?:\\.|[^'\n])*'|`(?:\\.|[^`])*`)/g, (m) =>
      stash(`<span class="hl-string">${m}</span>`)
    );

    // Keywords
    const keywordRegex =
      /\b(import|export|from|type|interface|class|extends|implements|function|async|await|return|const|let|var|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|typeof|instanceof|in|of|true|false|null|undefined|void|Promise|number|string|boolean|any|SELECT|FROM|WHERE|INSERT|INTO|UPDATE|DELETE|JOIN|LEFT|RIGHT|INNER|ORDER|BY|GROUP|LIMIT|AS|AND|OR|NOT|CREATE|ALTER|TABLE|def|elif|None|True|False)\b/g;
    out = out.replace(keywordRegex, '<span class="hl-keyword">$1</span>');

    // Numbers
    out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="hl-number">$1</span>');

    // Restore stashed strings & comments
    out = out.replace(/\u0000TK(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');

    return out;
  }

  private formatInline(escapedLine: string): string {
    const inlineCodeSlots: string[] = [];
    let out = escapedLine.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = inlineCodeSlots.push(`<code class="md-inline-code">${code}</code>`) - 1;
      return `\u0000IC${idx}\u0000`;
    });

    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');

    out = out.replace(/\u0000IC(\d+)\u0000/g, (_, idx) => inlineCodeSlots[Number(idx)] || '');
    return out;
  }

  private renderMarkdown(source: string): string {
    const normalized = source.replace(/\r\n/g, '\n');
    const codeBlocks: string[] = [];

    // Extract closed fenced code blocks + trailing unclosed code block (live SSE stream support)
    let withoutCode = normalized.replace(
      /```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)(?:```|$)/g,
      (_, rawLang: string, rawCode: string) => {
        const lang = (rawLang || 'code').trim().toLowerCase();
        const cleanCode = rawCode.replace(/\n$/, '');
        const escapedCode = this.escapeHtml(cleanCode);
        const highlighted = this.highlightCode(escapedCode, lang);
        const encoded = this.encodeBase64Utf8(cleanCode);

        const blockHtml =
          `<div class="md-code-block">` +
          `<div class="md-code-header">` +
          `<span class="md-code-lang">${this.escapeHtml(lang)}</span>` +
          `<button type="button" class="md-copy-btn" data-code="${encoded}">Copiar</button>` +
          `</div>` +
          `<pre><code>${highlighted}</code></pre>` +
          `</div>`;

        const idx = codeBlocks.push(blockHtml) - 1;
        return `\n@@CODE_BLOCK_${idx}@@\n`;
      }
    );

    const lines = withoutCode.split('\n');
    const htmlParts: string[] = [];
    let inUl = false;
    let inOl = false;
    let tableRows: string[][] = [];

    const closeLists = () => {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
    };

    const flushTable = () => {
      if (tableRows.length === 0) return;
      let tableHtml = '<div class="md-table-wrap"><table class="md-table">';
      const header = tableRows[0];
      tableHtml +=
        '<thead><tr>' +
        header.map((c) => `<th>${this.formatInline(this.escapeHtml(c))}</th>`).join('') +
        '</tr></thead>';

      const startIdx =
        tableRows.length > 1 && tableRows[1].every((c) => /^[-:\s]+$/.test(c)) ? 2 : 1;

      if (tableRows.length > startIdx) {
        tableHtml += '<tbody>';
        for (let r = startIdx; r < tableRows.length; r++) {
          tableHtml +=
            '<tr>' +
            tableRows[r].map((c) => `<td>${this.formatInline(this.escapeHtml(c))}</td>`).join('') +
            '</tr>';
        }
        tableHtml += '</tbody>';
      }
      tableHtml += '</table></div>';
      htmlParts.push(tableHtml);
      tableRows = [];
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();

      const codeMatch = trimmed.match(/^@@CODE_BLOCK_(\d+)@@$/);
      if (codeMatch) {
        closeLists();
        flushTable();
        htmlParts.push(codeBlocks[Number(codeMatch[1])] || '');
        continue;
      }

      if (/^\|(.+)\|$/.test(trimmed)) {
        closeLists();
        const cells = trimmed
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim());
        tableRows.push(cells);
        continue;
      } else {
        flushTable();
      }

      if (!trimmed) {
        closeLists();
        continue;
      }

      if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
        closeLists();
        htmlParts.push('<hr class="md-hr" />');
        continue;
      }

      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        closeLists();
        const level = headingMatch[1].length;
        htmlParts.push(
          `<h${level} class="md-h${level}">${this.formatInline(this.escapeHtml(headingMatch[2]))}</h${level}>`
        );
        continue;
      }

      const quoteMatch = trimmed.match(/^>\s?(.*)$/);
      if (quoteMatch) {
        closeLists();
        htmlParts.push(
          `<blockquote class="md-quote">${this.formatInline(this.escapeHtml(quoteMatch[1]))}</blockquote>`
        );
        continue;
      }

      const ulMatch = rawLine.match(/^\s*[-*]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) {
          htmlParts.push('</ol>');
          inOl = false;
        }
        if (!inUl) {
          htmlParts.push('<ul class="md-list">');
          inUl = true;
        }
        htmlParts.push(`<li>${this.formatInline(this.escapeHtml(ulMatch[1]))}</li>`);
        continue;
      }

      const olMatch = rawLine.match(/^\s*\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) {
          htmlParts.push('</ul>');
          inUl = false;
        }
        if (!inOl) {
          htmlParts.push('<ol class="md-list">');
          inOl = true;
        }
        htmlParts.push(`<li>${this.formatInline(this.escapeHtml(olMatch[1]))}</li>`);
        continue;
      }

      closeLists();
      htmlParts.push(`<p class="md-p">${this.formatInline(this.escapeHtml(rawLine))}</p>`);
    }

    closeLists();
    flushTable();

    return htmlParts.join('');
  }
}
