const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const documentService = require('../services/DocumentService');

test('extractDocument extrai texto plano, normaliza CRLF e sanitiza path traversal', async () => {
  const b64 = Buffer.from('linha 1\r\nlinha 2\r\nlinha 3', 'utf8').toString('base64');
  const res = await documentService.extractDocument({
    fileName: '../../segredo/notas.txt',
    contentBase64: `data:text/plain;base64,${b64}`
  });

  assert.equal(res.fileName, 'notas.txt');
  assert.equal(res.fileType, 'text');
  assert.equal(res.extractedText, 'linha 1\nlinha 2\nlinha 3');
  assert.ok(res.estimatedTokens > 0);
});

test('extractDocument extrai planilhas .xlsx com nome da aba e colunas', async () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Produto', 'Valor'],
    ['Notebook', 4500],
    ['Mouse', 120]
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Vendas');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const res = await documentService.extractDocument({
    fileName: 'planilha.xlsx',
    contentBase64: buf.toString('base64')
  });

  assert.equal(res.fileType, 'spreadsheet');
  assert.ok(res.summaryMeta.includes('1 sheet(s)'));
  assert.ok(res.extractedText.includes('### Aba: Vendas'));
  assert.ok(res.extractedText.includes('Produto | Valor'));
  assert.ok(res.extractedText.includes('Notebook | 4500'));
});

test('extractDocument rejeita arquivo vazio, maior que 15 MB e formato binário não suportado', async () => {
  await assert.rejects(
    () => documentService.extractDocument({ fileName: 'vazio.txt', contentBase64: '' }),
    { message: 'EMPTY_DOCUMENT_CONTENT' }
  );

  const hugeBase64 = Buffer.alloc(15 * 1024 * 1024 + 10, 65).toString('base64');
  await assert.rejects(
    () => documentService.extractDocument({ fileName: 'grande.txt', contentBase64: hugeBase64 }),
    { message: 'DOCUMENT_TOO_LARGE' }
  );

  const binaryWithNullByte = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]).toString('base64');
  await assert.rejects(
    () => documentService.extractDocument({ fileName: 'imagem.png', contentBase64: binaryWithNullByte }),
    { message: 'UNSUPPORTED_DOCUMENT_TYPE' }
  );
});

test('extractDocument trunca preview inline quando excede MAX_DOC_CHARS mas preserva rawText para RAG', async () => {
  const prev = process.env.MAX_DOC_CHARS;
  process.env.MAX_DOC_CHARS = '100';

  try {
    const longText = 'A'.repeat(250);
    const res = await documentService.extractDocument({
      fileName: 'longo.md',
      contentBase64: Buffer.from(longText, 'utf8').toString('base64')
    });

    assert.equal(res.fileType, 'markdown');
    assert.equal(res.truncated, true);
    assert.equal(res.rawText.length, 250);
    assert.ok(res.extractedText.includes('Content truncated at 100 characters'));
  } finally {
    if (prev === undefined) delete process.env.MAX_DOC_CHARS;
    else process.env.MAX_DOC_CHARS = prev;
  }
});
