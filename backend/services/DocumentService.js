const path = require('path');
const mammoth = require('mammoth');
const XLSX = require('xlsx');

const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
const DEFAULT_MAX_CHARS = 14000; // Fallback inline quando RAG não indexar
const DEFAULT_RAG_MAX_CHARS = 300000; // Até ~300k chars para indexação em chunks RAG

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.xml', '.yaml', '.yml', '.toml', '.ini',
  '.log', '.sql', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.java',
  '.c', '.cpp', '.h', '.hpp', '.go', '.rs', '.rb', '.php', '.html', '.css',
  '.scss', '.sh', '.bash', '.env', '.dockerfile'
]);

const SPREADSHEET_EXTENSIONS = new Set(['.xlsx', '.xls', '.ods', '.csv', '.tsv']);

class DocumentService {
  estimateTokens(text) {
    return Math.ceil((text || '').length / 3.5) + 6;
  }

  async extractRawDocument({ fileName, contentBase64 }) {
    if (!fileName || typeof fileName !== 'string') {
      throw new Error('INVALID_DOCUMENT_NAME');
    }

    if (!contentBase64 || typeof contentBase64 !== 'string') {
      throw new Error('EMPTY_DOCUMENT_CONTENT');
    }

    const cleanBase64 = contentBase64.includes(',')
      ? contentBase64.split(',').pop()
      : contentBase64;

    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.length === 0) {
      throw new Error('EMPTY_DOCUMENT_CONTENT');
    }

    if (buffer.length > MAX_FILE_BYTES) {
      throw new Error('DOCUMENT_TOO_LARGE');
    }

    const ext = path.extname(fileName).toLowerCase();
    const ragMaxChars = Number(process.env.RAG_MAX_DOC_CHARS) || DEFAULT_RAG_MAX_CHARS;

    let rawText = '';
    let fileType = 'text';
    let summaryMeta = '';

    if (ext === '.docx') {
      fileType = 'word';
      const result = await mammoth.extractRawText({ buffer });
      rawText = (result.value || '').trim();
      const paragraphs = rawText ? rawText.split(/\n+/).filter(Boolean).length : 0;
      summaryMeta = `Word • ${paragraphs} parágrafo(s)`;
    } else if (SPREADSHEET_EXTENSIONS.has(ext)) {
      fileType = 'spreadsheet';
      const parsed = this.extractSpreadsheet(buffer);
      rawText = parsed.text;
      summaryMeta = `Planilha • ${parsed.sheetCount} aba(s) • ${parsed.rowCount} linha(s)`;
    } else if (ext === '.pdf') {
      fileType = 'pdf';
      const parsed = await this.extractPdf(buffer);
      rawText = parsed.text;
      summaryMeta = `PDF • ${parsed.pageCount} página(s)`;
    } else if (TEXT_EXTENSIONS.has(ext) || this.looksLikePlainText(buffer)) {
      fileType = ext === '.md' || ext === '.markdown' ? 'markdown' : 'text';
      rawText = buffer.toString('utf8').replace(/\r\n/g, '\n').trim();
      const lines = rawText ? rawText.split('\n').length : 0;
      summaryMeta = `Texto • ${lines} linha(s)`;
    } else {
      throw new Error('UNSUPPORTED_DOCUMENT_TYPE');
    }

    if (!rawText) {
      throw new Error('DOCUMENT_NO_READABLE_TEXT');
    }

    let truncatedForRag = false;
    let boundedRawText = rawText;
    if (boundedRawText.length > ragMaxChars) {
      truncatedForRag = true;
      boundedRawText = boundedRawText.slice(0, ragMaxChars).trimEnd();
    }

    return {
      fileName: path.basename(fileName),
      fileType,
      baseSummaryMeta: summaryMeta,
      originalCharCount: rawText.length,
      truncatedForRag,
      rawText: boundedRawText
    };
  }

  async extractDocument({ fileName, contentBase64 }) {
    const raw = await this.extractRawDocument({ fileName, contentBase64 });
    const maxChars = Number(process.env.MAX_DOC_CHARS) || DEFAULT_MAX_CHARS;

    let truncated = false;
    let finalContent = raw.rawText;

    if (finalContent.length > maxChars) {
      truncated = true;
      finalContent =
        finalContent.slice(0, maxChars).trimEnd() +
        `\n\n[... Conteúdo truncado em ${maxChars} caracteres para caber na janela de contexto do modelo local ...]`;
    }

    const estimatedTokens = this.estimateTokens(finalContent);

    return {
      fileName: raw.fileName,
      fileType: raw.fileType,
      baseSummaryMeta: raw.baseSummaryMeta,
      summaryMeta: `${raw.baseSummaryMeta} • ~${estimatedTokens} tok${truncated ? ' (truncado)' : ''}`,
      charCount: finalContent.length,
      originalCharCount: raw.originalCharCount,
      estimatedTokens,
      truncated,
      rawText: raw.rawText,
      extractedText: finalContent
    };
  }

  extractSpreadsheet(buffer) {
    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    const sections = [];
    let totalRows = 0;
    let activeSheets = 0;

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;

      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
      if (!rows || rows.length === 0) continue;

      activeSheets++;
      totalRows += rows.length;

      const formattedRows = rows.map((row) =>
        row.map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim()).join(' | ')
      );

      sections.push(`### Aba: ${sheetName} (${rows.length} linhas)\n` + formattedRows.join('\n'));
    }

    return {
      text: sections.join('\n\n').trim(),
      sheetCount: activeSheets,
      rowCount: totalRows
    };
  }

  async extractPdf(buffer) {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return {
        text: (result?.text || '').replace(/\r\n/g, '\n').trim(),
        pageCount: result?.total || 1
      };
    } finally {
      await parser.destroy().catch(() => {});
    }
  }

  looksLikePlainText(buffer) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 1024));
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] === 0) {
        return false;
      }
    }
    return true;
  }
}

module.exports = new DocumentService();
