const path = require('path');

const TEXT_SIZE = 1450;
const TEXT_OVERLAP = 240;
const CODE_SIZE = 1500;
const CODE_OVERLAP = 180;
const SHEET_MAX_CHARS = 1600;
const SHEET_MAX_ROWS = 28;

const CODE_EXTENSIONS = new Set([
  '.json', '.xml', '.yaml', '.yml', '.toml', '.ini', '.sql', '.ts', '.tsx', '.js', '.jsx',
  '.mjs', '.cjs', '.py', '.java', '.c', '.cpp', '.h', '.hpp', '.go', '.rs', '.rb', '.php',
  '.html', '.css', '.scss', '.sh', '.bash', '.dockerfile'
]);

// Separadores com lookahead/lookbehind: dividem sem descartar nenhum caractere do texto.
const TEXT_SEPARATORS = [/(?=\n## )/, /(?=\n### )/, /(?<=\n\n)/, /(?<=\n)/, /(?<=\. )/, /(?<= )/];
const CODE_SEPARATORS = [
  /(?=\nfunction )/, /(?=\nclass )/, /(?=\nexport )/, /(?=\ndef )/,
  /(?<=\n\n)/, /(?<=\n)/, /(?<= )/
];

class ChunkingService {
  estimateTokens(text) {
    return Math.ceil((text || '').length / 3.5) + 6;
  }

  resolveChunkType(fileName, fileType) {
    const ext = path.extname(fileName || '').toLowerCase();
    if ((fileType === 'text' || fileType === 'code') && CODE_EXTENSIONS.has(ext)) return 'code';
    return fileType || 'text';
  }

  sanitizeLabel(value) {
    return path.basename(String(value || 'documento')).replace(/[\[\]\r\n"]/g, ' ').trim();
  }

  splitRecursive(text, separators, maxLen) {
    if (text.length <= maxLen) return [text];

    const [separator, ...rest] = separators;
    if (separator === undefined) {
      const pieces = [];
      for (let i = 0; i < text.length; i += maxLen) pieces.push(text.slice(i, i + maxLen));
      return pieces;
    }

    const parts = text.split(separator).filter((part) => part.length > 0);
    if (parts.length <= 1) return this.splitRecursive(text, rest, maxLen);

    return parts.flatMap((part) =>
      part.length <= maxLen ? [part] : this.splitRecursive(part, rest, maxLen)
    );
  }

  overlapTail(text, overlap) {
    if (overlap <= 0 || text.length <= overlap) return overlap > 0 ? text : '';
    const tail = text.slice(-overlap);
    const firstSpace = tail.search(/\s/);
    return firstSpace >= 0 ? tail.slice(firstSpace + 1) : tail;
  }

  pack(pieces, maxLen, overlap) {
    const chunks = [];
    let current = '';

    for (const piece of pieces) {
      if (current && current.length + piece.length > maxLen) {
        chunks.push(current);
        current = this.overlapTail(current, overlap) + piece;
      } else {
        current += piece;
      }
    }

    if (current.trim()) chunks.push(current);
    return chunks;
  }

  chunkGeneric({ fileName, rawText, size, overlap, separators }) {
    const normalized = String(rawText || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    const pieces = this.splitRecursive(normalized, separators, size);
    const bodies = this.pack(pieces, size, overlap).map((body) => body.trim()).filter(Boolean);
    const label = this.sanitizeLabel(fileName);

    let currentSection = null;
    return bodies.map((body, index) => {
      const heading = body.match(/^#{1,4}\s+(.+)$/m);
      if (heading) currentSection = heading[1].trim().slice(0, 120);

      const header = `[Documento: ${label} | Parte ${index + 1}/${bodies.length}${
        currentSection ? ` | Seção: ${currentSection}` : ''
      }]`;
      const content = `${header}\n${body}`;

      return {
        chunkIndex: index,
        content,
        tokenCount: this.estimateTokens(content),
        metadata: { part: index + 1, totalParts: bodies.length, section: currentSection }
      };
    });
  }

  /**
   * Planilhas: cada chunk repete aba + linha de colunas, para o modelo nunca ver valores sem cabeçalho.
   * Espera o formato gerado por DocumentService.extractSpreadsheet ("### Aba: X (N linhas)" + linhas "a | b").
   */
  chunkSpreadsheet({ fileName, rawText }) {
    const normalized = String(rawText || '').replace(/\r\n/g, '\n').trim();
    const sections = normalized.split(/^(?=### Aba: )/m).filter((s) => s.trim());
    const hasSheets = sections.some((s) => s.startsWith('### Aba: '));

    if (!hasSheets) {
      return this.chunkGeneric({
        fileName, rawText: normalized, size: TEXT_SIZE, overlap: 0, separators: TEXT_SEPARATORS
      });
    }

    const label = this.sanitizeLabel(fileName);
    const chunks = [];

    for (const section of sections) {
      const lines = section.split('\n');
      const titleMatch = lines[0].match(/^### Aba: (.*?)(?: \(\d+ linhas\))?$/);
      if (!titleMatch) continue;

      const sheet = titleMatch[1].trim();
      const columns = (lines[1] || '').trim();
      const rows = lines.slice(2).map((r) => r.trim()).filter(Boolean);
      const prefix = `[Planilha: ${label} | Aba: ${sheet} | Colunas: ${columns}]`;
      const budget = Math.max(200, SHEET_MAX_CHARS - prefix.length);

      let start = 0;
      while (start < rows.length) {
        let end = start;
        let used = 0;
        while (end < rows.length && end - start < SHEET_MAX_ROWS) {
          const rowLen = rows[end].length + 1;
          if (end > start && used + rowLen > budget) break;
          used += rowLen;
          end++;
        }

        const body = rows
          .slice(start, end)
          .map((r) => (r.length > budget ? r.slice(0, budget) : r))
          .join('\n');
        const content = `${prefix}\n${body}`;

        chunks.push({
          chunkIndex: chunks.length,
          content,
          tokenCount: this.estimateTokens(content),
          // linha 1 da planilha é o cabeçalho; dados começam na linha 2
          metadata: { sheet, rowRange: `${start + 2}-${end + 1}` }
        });
        start = end;
      }
    }

    return chunks;
  }

  /**
   * @param {{fileName: string, fileType: string, rawText: string}} doc
   * @returns {{chunkIndex:number, content:string, tokenCount:number, metadata:object}[]}
   */
  chunkDocument({ fileName, fileType, rawText }) {
    const type = this.resolveChunkType(fileName, fileType);

    if (type === 'spreadsheet') return this.chunkSpreadsheet({ fileName, rawText });

    if (type === 'code') {
      return this.chunkGeneric({
        fileName, rawText, size: CODE_SIZE, overlap: CODE_OVERLAP, separators: CODE_SEPARATORS
      });
    }

    return this.chunkGeneric({
      fileName, rawText, size: TEXT_SIZE, overlap: TEXT_OVERLAP, separators: TEXT_SEPARATORS
    });
  }
}

module.exports = new ChunkingService();
