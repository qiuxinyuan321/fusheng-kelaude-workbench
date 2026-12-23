import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store, newSession } from '../lib/state.mjs';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-store-'));
  const store = new Store(dir);
  t.after(async () => {
    await store.flush();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { store, dir, s: newSession() };
}

test('explicit saves consume a scheduled snapshot without dropping later stream events', async t => {
  const { store, dir, s } = await fixture(t);
  await store.save(s);
  s.title = 'first';
  store.schedule(s);
  const first = store.save(s);
  assert.equal(store.timers.size, 0);
  s.title = 'second';
  store.schedule(s);
  await first;
  assert.equal(store.timers.size, 1);
  await store.flush();
  const record = JSON.parse(await fs.readFile(path.join(dir, s.id + '.json'), 'utf8'));
  assert.equal(record.title, 'second');
  assert.equal(store.pending.size, 0);
  assert.equal(store.timers.size, 0);
});

test('a failed atomic rename leaves no partial file and later saves still work', async t => {
  const { store, dir, s } = await fixture(t);
  const target = path.join(dir, s.id + '.json');
  await fs.mkdir(target);
  store.schedule(s);
  await assert.rejects(store.save(s));
  assert.equal(store.timers.size, 1);
  assert.deepEqual(await fs.readdir(dir), [s.id + '.json']);
  await fs.rmdir(target);
  await store.save(s);
  assert.equal(JSON.parse(await fs.readFile(target, 'utf8')).id, s.id);
});

test('history export reads multi-chunk UTF-8 records and keeps the latest live copy in order', async t => {
  const { store, s } = await fixture(t);
  const earlier = { id: 'early', text: '多段历史记录'.repeat(15000) };
  s.messages.push({ id: 'recent', text: 'edited' });
  assert.deepEqual(await store.fullHistory(s), { messages: s.messages, tools: [] });
  const archive = [
    { kind: 'message', ...earlier },
    { kind: 'message', id: 'recent', text: 'old' },
    { kind: 'tool', id: 'shell', name: 'Shell' },
  ];
  await fs.writeFile(store.historyFile(s.id), archive.map(x => JSON.stringify(x)).join('\r\n'));
  const merged = await store.fullHistory(s);
  assert.deepEqual(merged.messages, [earlier, ...s.messages]);
  assert.deepEqual(merged.tools, [{ id: 'shell', name: 'Shell' }]);
});
