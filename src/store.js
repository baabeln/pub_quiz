import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * JSON persistence under DATA_DIR. When no directory is configured, or it is not
 * writable, everything lives in memory instead so the game still runs — it just
 * forgets on restart.
 */
export class Store {
  constructor(dir, { log = console } = {}) {
    this.dir = dir || null;
    this.log = log;
    this.memory = new Map();
    this.persistent = false;
    this.pending = new Map();
  }

  async init() {
    if (!this.dir) {
      this.log.warn?.('DATA_DIR is not set: questions, settings and scores are kept in memory only');
      return this;
    }
    try {
      await mkdir(path.join(this.dir, 'packs'), { recursive: true });
      const probe = path.join(this.dir, `.probe-${process.pid}`);
      await writeFile(probe, 'ok');
      await rm(probe);
      this.persistent = true;
    } catch (e) {
      this.log.warn?.(`DATA_DIR ${this.dir} is not writable (${e.code || e.message}); using memory only`);
    }
    return this;
  }

  file(name) {
    if (!/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/i.test(name) || name.includes('..')) {
      throw new Error(`bad store key ${name}`);
    }
    return path.join(this.dir, name);
  }

  async read(name, fallback = null) {
    if (!this.persistent) return this.memory.has(name) ? structuredClone(this.memory.get(name)) : fallback;
    try {
      return JSON.parse(await readFile(this.file(name), 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') this.log.error?.(`could not read ${name}: ${e.message}`);
      return fallback;
    }
  }

  async write(name, value) {
    if (!this.persistent) {
      this.memory.set(name, structuredClone(value));
      return;
    }
    const target = this.file(name);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
    await rename(tmp, target);
  }

  async remove(name) {
    if (!this.persistent) {
      this.memory.delete(name);
      return;
    }
    await rm(this.file(name), { force: true });
  }

  /** Keys of the JSON files in one sub-directory, e.g. list('packs') → ['packs/x.json']. */
  async list(subdir) {
    if (!this.persistent) return [...this.memory.keys()].filter((k) => k.startsWith(`${subdir}/`));
    try {
      const names = await readdir(path.join(this.dir, subdir));
      return names.filter((n) => /^[a-z0-9][a-z0-9._-]*\.json$/i.test(n)).map((n) => `${subdir}/${n}`);
    } catch {
      return [];
    }
  }

  /** Coalesces bursts of writes (every answer changes the game) into one per delay. */
  writeSoon(name, producer, delay = 400) {
    if (this.pending.has(name)) {
      this.pending.get(name).producer = producer;
      return;
    }
    const entry = { producer, timer: null };
    entry.timer = setTimeout(() => {
      this.pending.delete(name);
      this.write(name, entry.producer()).catch((e) => this.log.error?.(`could not save ${name}: ${e.message}`));
    }, delay);
    entry.timer.unref?.();
    this.pending.set(name, entry);
  }

  async flush() {
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [name, entry] of entries) {
      clearTimeout(entry.timer);
      await this.write(name, entry.producer());
    }
  }
}
