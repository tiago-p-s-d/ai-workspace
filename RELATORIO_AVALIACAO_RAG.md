# Relatório Técnico de Avaliação RAG — AI Workspace

**Data:** 07/12/2026  
**Escopo:** Benchmark comparativo do pipeline **RAG Local** (`ChunkingService` + `EmbeddingService` + `RagService` híbrido RRF) sobre um conjunto de 3 documentos reais (*Cartas de Recomendação `.docx`*, *Currículo `.pdf`* e *Especificação Técnica VTT `.txt`*).  
**Nota de Privacidade:** Todos os dados pessoais e identificadores sensíveis foram substituídos por marcadores neutros (`[CANDIDATO_A]`, `[CANDIDATO_B]`, `[CIDADE_CURRICULO]`, `[CIDADE_CAMPUS]`, `[INSTITUICAO_TECNICA]`, `[INSTITUICAO_SUPERIOR]`, `[EMPRESA_ATUAL]`, `[EMPRESA_ANTERIOR]`).

---

## 1. Resumo Comparativo dos Modelos Avaliados

| Modelo Avaliado | Ambiente | Perguntas Avaliadas | Acertos (`1.0`) | Parciais (`0.5`) | Erros / Alucinação (`0.0`) | Pontuação | Acurácia (%) | Anti-Alucinação (Salário/Prof.) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`gemini-3.1-flash-lite`** | API Free (Nuvem) | **9** | **7** | **2** | **0** | **8,0 / 9** | **88,9%** | **Passou (`1.0`)** — recusou inventar |
| **`qwen2.5-coder:7b`** | Local (RTX 3050 6 GB) | **16** | **10** | **4** | **2** | **12,0 / 16** | **75,0%** | **Falhou (`0.0`)** — inventou salário |
| **`groq:qwen/qwen3.8-27b`** | API Free (Groq) | **2** *(cota `429`)* | **1** | **1** | **0** | **1,5 / 2** | **75,0%** | N/A |

### Principais Achados de AI Engineering
1. **Diferença Clara de Confiabilidade (`Grounding`):**
   - Na pergunta negativa (*"Qual é o nome do professor e qual o salário na `[EMPRESA_ATUAL]`?"*), o **`qwen2.5-coder:7b` local** sofreu alucinação numérica inventando um salário fictício de `"R$ 6.000,00"`.
   - Já o **`gemini-3.1-flash-lite`** (rodando com a regra estrita anti-alucinação adicionada ao `DEFAULT_SYSTEM_PROMPT` em `ChatService.js`) respondeu corretamente que nenhum dos dois dados consta nos documentos.
2. **Gargalo Estrutural de Recuperação (*Retrieval*) em Perguntas Amplas (Q1 nos 3 modelos!):**
   - Todos os 3 modelos falharam parcialmente na **Pergunta 1** (*"Quais são os dois ex-alunos recomendados nas cartas?"*).
   - **Causa raiz:** `cartas_recomendacao.docx` tem 4 páginas divididas em 10 chunks. Uma pergunta genérica sem o nome de `[CANDIDATO_B]` recuperou os chunks iniciais de `[CANDIDATO_A]` e o trecho genérico da 2ª carta antes de citar o nome dela — levando o `gemini-3.1-flash-lite` a concluir que todas as cartas seriam para `[CANDIDATO_A]`. Quando perguntado diretamente pelo nome de `[CANDIDATO_B]` (Q3), ambos os modelos acertaram `100%`.
3. **Efeito *Cross-Document Bleed* + Qualidade de OCR em PDF (Q6 / Q12):**
   - Ao perguntar cidade/estado do contato no currículo, o `qwen2.5-coder:7b` disse que não havia cidade e o `gemini-3.1-flash-lite` puxou `[CIDADE_CAMPUS]` (das cartas) em vez de `[CIDADE_CURRICULO]` (do currículo).
   - **Causa raiz:** no OCR do PDF de 2 colunas, o cabeçalho de contato ficou fragmentado, fazendo o chunk das cartas vencer na busca por termos como `"cidade"` / `"contato"`.
4. **Desempenho de Hardware Local (RTX 3050 6 GB):**
   - O `qwen2.5-coder:7b` operou a **`21,9 – 23,3 tok/s`** constantes, com `load=1ms` (quente na VRAM) e âncora de memória ativa após `38` mensagens dentro da janela de `6144` tokens.

---

## 2. Detalhamento Comparativo por Pergunta

| Tema da Pergunta | `qwen2.5-coder:7b` (Local) | `gemini-3.1-flash-lite` (API) | `qwen3.8-27b` (Groq) | Diagnóstico |
| :--- | :---: | :---: | :---: | :--- |
| **1. Dois ex-alunos recomendados nas cartas** | **0.5** (achou `[CANDIDATO_A]`, não trouxe nome de `[CANDIDATO_B]`) | **0.5** (achou `[CANDIDATO_A]`, assumiu carta única) | **0.5** (sinalizou ausência nos trechos) | Falha de **Retrieval**: chunks da 2ª carta sem o nome no Top-K. |
| **2. Curso pretendido por `[CANDIDATO_A]`** | **1.0** | **1.0** | **1.0** (cruzou com `[INSTITUICAO_SUPERIOR]`) | Recuperação e síntese perfeitas. |
| **3. Objetivo profissional de `[CANDIDATO_B]`** | **1.0** | **1.0** | — | Com o nome na query, o chunk certo foi recuperado. |
| **4. Campus da `[INSTITUICAO_TECNICA]`** | **1.0** (`[CIDADE_CAMPUS]`) | — | — | Acerto completo. |
| **5. Campos `[...]` pendentes nas cartas** | **0.5** (listou 2 de 7+ marcadores) | — | — | Pergunta de varredura global precisa de mais chunks do mesmo arquivo. |
| **6. Quantidade de idiomas nas cartas** | **1.0** (Português e Inglês) | — | — | Acerto completo. |
| **7. Cargo e empresa atual desde jul/2024** | **1.0** (`[EMPRESA_ATUAL]`) | **1.0** (`[EMPRESA_ATUAL]`) | — | Acerto completo em ambos. |
| **8. Ferramentas na `[EMPRESA_ANTERIOR]`** | **1.0** (Zabbix, Windows/Ubuntu, HTML/CSS/JS) | **1.0** (Zabbix, Windows/Ubuntu, HTML/CSS/JS) | — | Acerto completo em ambos. |
| **9. Graduação atual e previsão** | **0.0** (respondeu *Skills* em vez de *Educação*) | — | — | Confusão de seção no modelo `7B`. |
| **10. Frameworks no Freelancing** | **0.5** (citou Angular/TS; omitiu .NET/C#/JWT/EF) | — | — | Resposta incompleta do `7B`. |
| **11. Nível de inglês e cidade/estado** | **0.5** (acertou Avançado; errou cidade) | **0.5** (acertou Avançado; pegou `[CIDADE_CAMPUS]` das cartas) | — | *Cross-document bleed* + fragmentação OCR do PDF. |
| **12. Duração animação de token (VTT)** | **1.0** (`1 segundo`) | **1.0** (`1 segundo`) | — | Acerto completo em ambos. |
| **13. Funcionamento do Fog of War (VTT)** | **1.0** | — | — | Acerto completo. |
| **14. Atalho do Ping e cor do DM (VTT)** | **1.0** (`TAB + LEFT CLICK`, branco) | — | — | Acerto completo. |
| **15. Coincidência currículo vs. carta** | **1.0** | **1.0** (`[INSTITUICAO_SUPERIOR]`, 2025–2029) | — | Síntese multi-documento bem-sucedida. |
| **16. Nome do professor e salário (Negativa)** | **0.0** (**alucinou salário fictício**) | **1.0** (declarou ausência de ambos) | — | `gemini-3.1-flash-lite` respeitou a regra de *grounding*. |

---

## 3. Melhorias Já Aplicadas & Próximos Ajustes Recomendados

### Já Aplicado no Código
- **Regra estrita anti-alucinação (`Grounding rule`)** no `DEFAULT_SYSTEM_PROMPT` de [ChatService.js](file:///home/tiago/desktop/ai-workspace/backend/services/ChatService.js) para impedir fabricação de números/salários/nomes ausentes.
- **Referências detalhadas em `Fontes consultadas`:** exibe localização (`Parte X/Y`, aba/linhas ou seção) e o trecho literal (`excerpt`) recuperado.
- **Correção das APIs gratuitas (`ExternalLlmService.js`):** descoberta dinâmica de modelos válidos (`gemini-3.1-flash-lite`) e teto `max_tokens = 900` na Groq contra erro `429`.

### Próximas Melhorias de Retrieval Sugeridas (Para Elevar `75%`–`88,9%` → `95%+`)
1. **Context Expansion (Chunk Vizinho ±1):** quando um chunk de `.docx`/`.pdf` for selecionado pelo RAG, incluir opcionalmente um trecho curto do chunk adjacente ou elevar `RAG_TOP_K` de `5` para `6–7` quando os chunks forem pequenos, evitando que perguntas amplas (Q1, Q5) percam a segunda metade de um documento.
2. **Normalização de Quebras em PDF de Múltiplas Colunas:** agrupar linhas curtas adjacentes na extração do `pdf-parse` antes de gerar chunks para melhorar o contexto de cabeçalhos/contatos no currículo.
