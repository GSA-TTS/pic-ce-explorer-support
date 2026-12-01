const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

class FileStore {
  constructor(directory) { this.directory = directory; this.file = path.join(directory, 'review.json'); }
  async read() { return fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : null; }
  async initialize(initial) { const current = await this.read(); if (current) return current; await this.save(initial); return initial; }
  async save(next) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temp = path.join(this.directory, `review-${randomUUID()}.tmp`);
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }
  async close() {}
}

class PostgresStore {
  constructor(pool, id = 'doe-pilot-v1') { this.pool = pool; this.id = id; }
  async initialize(initial) {
    // Additive only: never migrate, truncate or update the explorer's tables.
    await this.pool.query(`CREATE TABLE IF NOT EXISTS public.doe_content_reviews (
      review_id text PRIMARY KEY, revision bigint NOT NULL,
      state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await this.pool.query('INSERT INTO public.doe_content_reviews (review_id, revision, state) VALUES ($1, $2, $3::jsonb) ON CONFLICT (review_id) DO NOTHING', [this.id, initial.revision, JSON.stringify(initial)]);
    return this.read();
  }
  async read() {
    const result = await this.pool.query('SELECT state FROM public.doe_content_reviews WHERE review_id = $1', [this.id]);
    if (!result.rows[0]) throw new Error('Review state is unavailable');
    return result.rows[0].state;
  }
  async save(next, expectedRevision) {
    const result = await this.pool.query('UPDATE public.doe_content_reviews SET revision=$2, state=$3::jsonb, updated_at=now() WHERE review_id=$1 AND revision=$4', [this.id, next.revision, JSON.stringify(next), expectedRevision]);
    if (result.rowCount !== 1) throw Object.assign(new Error('A newer review was saved. Refresh before trying again.'), { status: 409 });
  }
  async close() { await this.pool.end(); }
}

module.exports = { FileStore, PostgresStore };
