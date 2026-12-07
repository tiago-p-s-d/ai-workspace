const test = require('node:test');
const assert = require('node:assert/strict');

const chunking = require('../services/ChunkingService');

test('texto longo é dividido com overlap e sem perder conteúdo', () => {
  const paragraphs = Array.from({ length: 40 }, (_, i) => `Parágrafo ${i} sobre experiência profissional em desenvolvimento. `.repeat(3));
  const rawText = paragraphs.join('\n\n');

  const chunks = chunking.chunkDocument({ fileName: 'curriculo.pdf', fileType: 'pdf', rawText });

  assert.ok(chunks.length > 1, 'deveria gerar múltiplos chunks');
  chunks.forEach((chunk, i) => {
    assert.equal(chunk.chunkIndex, i);
    assert.ok(chunk.content.startsWith('[Documento: curriculo.pdf'));
    assert.ok(chunk.content.length <= 1450 + 400, `chunk ${i} grande demais: ${chunk.content.length}`);
    assert.ok(chunk.tokenCount > 0);
  });

  // overlap: o final de um chunk reaparece no início do seguinte
  const body0 = chunks[0].content.split('\n').slice(1).join('\n');
  const body1 = chunks[1].content.split('\n').slice(1).join('\n');
  const tailWords = body0.trim().split(/\s+/).slice(-3).join(' ');
  assert.ok(body1.includes(tailWords), 'esperava overlap entre chunks consecutivos');

  // nenhum parágrafo se perde
  const joined = chunks.map((c) => c.content).join('\n');
  assert.ok(joined.includes('Parágrafo 0 '));
  assert.ok(joined.includes('Parágrafo 39 '));
});

test('planilha repete aba e cabeçalho de colunas em TODOS os chunks', () => {
  const rows = Array.from({ length: 120 }, (_, i) => `Cliente ${i} | ${i * 10} | Ativo`);
  const rawText = ['### Aba: Vendas (121 linhas)', 'Nome | Valor | Status', ...rows].join('\n');

  const chunks = chunking.chunkDocument({ fileName: 'vendas.xlsx', fileType: 'spreadsheet', rawText });

  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(
      chunk.content.startsWith('[Planilha: vendas.xlsx | Aba: Vendas | Colunas: Nome | Valor | Status]'),
      'todo chunk precisa carregar o cabeçalho'
    );
  }

  const allRows = chunks.map((c) => c.content).join('\n');
  assert.ok(allRows.includes('Cliente 0 |'));
  assert.ok(allRows.includes('Cliente 119 |'));
  assert.equal(chunks[0].metadata.sheet, 'Vendas');
  assert.equal(chunks[0].metadata.rowRange.split('-')[0], '2');
});

test('planilha com várias abas mantém cabeçalho próprio de cada aba', () => {
  const rawText = [
    '### Aba: A (2 linhas)', 'col1 | col2', 'x | 1',
    '',
    '### Aba: B (2 linhas)', 'nome | idade', 'ana | 30'
  ].join('\n');

  const chunks = chunking.chunkDocument({ fileName: 'multi.xlsx', fileType: 'spreadsheet', rawText });

  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].content.includes('Aba: A | Colunas: col1 | col2'));
  assert.ok(chunks[1].content.includes('Aba: B | Colunas: nome | idade'));
});

test('código usa chunking de código e nome de arquivo é sanitizado', () => {
  const fn = (n) => `function f${n}() {\n  return ${n};\n}\n`;
  const rawText = Array.from({ length: 200 }, (_, i) => fn(i)).join('\n');

  const chunks = chunking.chunkDocument({ fileName: '../../etc/app.js', fileType: 'text', rawText });

  assert.ok(chunks.length > 1);
  assert.ok(chunks[0].content.startsWith('[Documento: app.js'), 'path traversal deve ser removido');
  assert.ok(!chunks[0].content.includes('../'));
});

test('texto vazio não gera chunks', () => {
  assert.deepEqual(chunking.chunkDocument({ fileName: 'a.txt', fileType: 'text', rawText: '   ' }), []);
});
