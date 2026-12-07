# AI Workspace

Aplicação de chatbot fullstack inspirada no ChatGPT/Claude, projetada para rodar **modelos de linguagem localmente com aceleração por GPU (Ollama)**, com suporte opcional a **APIs gratuitas** (Google Gemini, Groq e OpenRouter), **streaming SSE em tempo real**, **leitura e RAG local de documentos** (`.pdf`, `.docx`, `.xlsx`, `.csv`, `.txt`, código) e **isolamento multi-usuário** via JWT.

---

## Stack Tecnológica

| Camada | Tecnologias |
| :--- | :--- |
| **Frontend** | Angular 20 (*Standalone Components*, *Signals*, *Zoneless*), TypeScript, Bootstrap Icons |
| **Backend** | Node.js 22, Express 4 (CommonJS), Knex 3, JWT + `bcryptjs`, `mammoth`, `xlsx`, `pdf-parse` |
| **Banco de Dados** | MySQL 8.0 (armazenamento de usuários, chats, mensagens, documentos e vetores `Float32` + `FULLTEXT`) |
| **IA Local & RAG** | Ollama (`qwen2.5-coder:7b` + `granite-embedding:278m`) rodando em Docker com GPU NVIDIA |
| **Infraestrutura** | Docker & Docker Compose (volumes nomeados para `db_data`, `ollama_data` e `node_modules`) |

---

## Arquitetura Resumida

```text
Navegador (Angular :4200)
   │  Proxy /api + SSE Stream
   ▼
Backend (Node.js/Express :3000) ──► MySQL 8.0 (:3306)
   │
   ├──► Ollama Local (:11434)  [Modelos locais na GPU + Embeddings RAG]
   └──► APIs Gratuitas (opcional via .env: Gemini / Groq / OpenRouter)
```

- **Tela Home (`/chat`):** página inicial limpa (*"Send your first message"*) com botão `+` para anexar documentos antes mesmo de iniciar a conversa.
- **Streaming SSE com Parada:** respostas chegam token por token; o botão **Parar** interrompe a GPU imediatamente preservando o texto já gerado.
- **RAG Local Híbrido:** documentos anexados são fatiados (`ChunkingService`), vetorizados localmente (`/api/embed`) e consultados com busca semântica + lexical (`FULLTEXT` + RRF), exibindo **Fontes consultadas** com trecho e localização abaixo da resposta.

---

## Pré-requisitos (Linux)

- **Docker** e **Docker Compose**
- Para aceleração por GPU NVIDIA no container `ollama`: **Driver NVIDIA** instalado no host + **`nvidia-container-toolkit`** configurado:
  ```bash
  sudo pacman -S nvidia-container-toolkit   # (Arch Linux)
  sudo nvidia-ctk runtime configure --runtime=docker
  sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
  sudo systemctl restart docker
  ```

---

## Como Subir o Projeto

1. **Configure as variáveis de ambiente:**
   ```bash
   cp .env.example .env
   ```
   Preencha `DB_ROOT_PASSWORD`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` e `JWT_SECRET`.  
   *(Opcional)* Preencha `GEMINI_API_KEY` ou `GROQ_API_KEY` se quiser usar também modelos gratuitos na nuvem.

2. **Suba os containers:**
   ```bash
   docker compose up -d --build
   ```

3. **Aplique as migrations do banco de dados:**
   ```bash
   docker exec ai-back npx knex migrate:latest
   ```

4. **Baixe os modelos locais no Ollama (salvos no volume persistente `ollama_data`):**
   ```bash
   docker exec -it ai-ollama ollama pull qwen2.5-coder:7b
   docker exec -it ai-ollama ollama pull granite-embedding:278m
   ```

5. Acesse **`http://localhost:4200`**.

---

## Testes Automatizados

O backend utiliza o runner nativo **`node:test`** do Node.js 22 (mesma sintaxe simples estilo Jest, sem dependências externas e com mocks em memória — roda em menos de 1 segundo sem precisar de MySQL ou Ollama ligados).

- **Rodar testes do backend (via Docker):**
  ```bash
  docker exec ai-back npm test
  ```
- **Rodar testes do backend (direto no terminal se tiver Node 22+):**
  ```bash
  npm --prefix backend test
  ```
- **Validar compilação e build de produção do frontend (Angular):**
  ```bash
  docker exec ai-front npm run build
  ```
