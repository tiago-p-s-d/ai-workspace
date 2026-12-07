/**
 * RAG local + memória global por usuário.
 * Todas as tabelas carregam user_id (FK com CASCADE) para isolamento estrito por tenant.
 *
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function (knex) {
  await knex.schema.createTable('documents', (table) => {
    table.uuid('id').primary();
    table.integer('user_id').unsigned().notNullable();
    table.uuid('chat_id').nullable();
    table.enu('scope', ['global', 'chat']).notNullable().defaultTo('global');
    table.string('file_name', 255).notNullable();
    table.string('file_type', 32).notNullable();
    table.string('sha256_hash', 64).notNullable();
    table.integer('original_char_count').unsigned().notNullable().defaultTo(0);
    table.integer('chunk_count').unsigned().notNullable().defaultTo(0);
    table.string('summary_meta', 255).notNullable().defaultTo('');
    table.enu('status', ['processing', 'ready', 'failed']).notNullable().defaultTo('ready');
    table.timestamps(true, true);

    table.foreign('user_id').references('id').inTable('users').onDelete('CASCADE');
    table.foreign('chat_id').references('id').inTable('chats').onDelete('SET NULL');
    table.index(['user_id', 'scope'], 'idx_docs_user_scope');
    table.index(['user_id', 'sha256_hash'], 'idx_docs_user_hash');
  });

  await knex.schema.createTable('document_chunks', (table) => {
    table.bigIncrements('id');
    table.uuid('document_id').notNullable();
    table.integer('user_id').unsigned().notNullable();
    table.integer('chunk_index').unsigned().notNullable();
    table.text('content').notNullable();
    table.integer('token_count').unsigned().notNullable().defaultTo(0);
    table.json('metadata_json').nullable();
    table.specificType('embedding', 'BLOB').nullable();
    table.integer('embedding_dim').unsigned().nullable();
    table.timestamp('created_at').defaultTo(knex.fn.now());

    table.foreign('document_id').references('id').inTable('documents').onDelete('CASCADE');
    table.foreign('user_id').references('id').inTable('users').onDelete('CASCADE');
    table.index(['user_id', 'document_id'], 'idx_chunks_user_doc');
  });

  const client = String(knex.client.config.client || '');
  if (client.startsWith('mysql')) {
    await knex.raw('ALTER TABLE document_chunks ADD FULLTEXT INDEX ft_chunks_content (content)');
  }

  await knex.schema.createTable('user_memories', (table) => {
    table.increments('id');
    table.integer('user_id').unsigned().notNullable();
    table
      .enu('category', ['identity', 'career', 'goal', 'tech_stack', 'preference', 'project', 'constraint'])
      .notNullable()
      .defaultTo('preference');
    table.string('memory_key', 100).notNullable();
    table.string('memory_value', 600).notNullable();
    table.decimal('confidence', 3, 2).notNullable().defaultTo(0.9);
    table.enu('source_type', ['chat_auto', 'document_auto', 'manual']).notNullable().defaultTo('chat_auto');
    table.uuid('source_chat_id').nullable();
    table.uuid('source_document_id').nullable();
    table.specificType('embedding', 'BLOB').nullable();
    table.boolean('is_pinned').notNullable().defaultTo(false);
    table.boolean('is_active').notNullable().defaultTo(true);
    table.timestamp('last_confirmed_at').defaultTo(knex.fn.now());
    table.timestamps(true, true);

    table.foreign('user_id').references('id').inTable('users').onDelete('CASCADE');
    table.foreign('source_chat_id').references('id').inTable('chats').onDelete('SET NULL');
    table.foreign('source_document_id').references('id').inTable('documents').onDelete('SET NULL');
    table.unique(['user_id', 'category', 'memory_key'], { indexName: 'uq_user_memory_key' });
    table.index(['user_id', 'is_active', 'is_pinned'], 'idx_memories_user_active');
  });
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function (knex) {
  await knex.schema.dropTableIfExists('user_memories');
  await knex.schema.dropTableIfExists('document_chunks');
  await knex.schema.dropTableIfExists('documents');
};
