import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const cli = fileURLToPath(new URL('../audit.mjs', import.meta.url));
const fixture = filename => fileURLToPath(new URL('../examples/' + filename, import.meta.url));
const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const item = (id, sortKey = '2026-09-01') => ({ id, sortKey });
const page = (requestCursor, nextCursor, ...items) => ({ requestCursor, nextCursor, items });
const codes = result => JSON.parse(result.stdout).findings.map(f => f.code);

function trace(value) {
  const dir = mkdtempSync(join(tmpdir(), 'feed-audit-'));
  try {
    const path = join(dir, 'input.json');
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return invoke(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('healthy example is complete and checks all three IDs', () => {
  const r = invoke(fixture('healthy.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), {
    status: 'ok', pages: 2, itemCount: 3, uniqueIds: 3, expectedIdCount: 3, findings: [],
  });
});

test('broken example has deterministic, separately actionable findings', () => {
  const r = invoke(fixture('flawed.json'));
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, invoke(fixture('flawed.json')).stdout);
  assert.deepEqual(codes(r), [
    'cursor_handoff_mismatch', 'cursor_cycle', 'page_items_replayed', 'duplicate_id',
    'sort_inversion', 'duplicate_id', 'missing_final_page', 'missing_expected_id',
  ]);
  const inversion = JSON.parse(r.stdout).findings.find(f => f.code === 'sort_inversion');
  assert.equal(inversion.acrossPages, true);
  assert.deepEqual(inversion.previousLocation, { page: 1, item: 2 });
});

test('empty intermediate pages are legal and are not replay findings', () => {
  const r = trace({ pages: [page(null, 'a'), page('a', 'b'), page('b', null)], expectedIds: [] });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(codes(r), []);
});

test('catches reuse of a prior request independently of a correct handoff', () => {
  const r = trace({ pages: [page(null, 'a'), page('a', 'a'), page('a', null)] });
  assert.equal(r.status, 1);
  assert.deepEqual(codes(r), ['cursor_cycle', 'request_cursor_reused']);
});

test('flags traversals that begin midstream or continue after termination', () => {
  const r = trace({ pages: [page('midstream', null), page(null, null)] });
  assert.deepEqual(codes(r), ['non_initial_cursor', 'page_after_end']);
});

test('exact expected IDs report both missing and unexpected identifiers', () => {
  const r = trace({ pages: [page(null, null, item('actual'))], expectedIds: ['expected'] });
  const report = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.deepEqual(report.findings, [
    { code: 'missing_expected_id', id: 'expected' },
    { code: 'unexpected_id', id: 'actual', page: 1, item: 1 },
  ]);
});

test('descending order uses the ID to break ties', () => {
  const ok = trace({ order: 'desc', pages: [page(null, 'more', item('b')), page('more', null, item('a'))] });
  const bad = trace({ order: 'desc', pages: [page(null, null, item('a'), item('b'))] });
  assert.equal(ok.status, 0);
  assert.equal(bad.status, 1);
  assert.equal(JSON.parse(bad.stdout).findings[0].acrossPages, false);
});

test('duplicate IDs within a page are detected without requiring an expected list', () => {
  const r = trace({ pages: [page(null, null, item('a'), item('a'))] });
  const report = JSON.parse(r.stdout);
  assert.equal(report.expectedIdCount, null);
  assert.deepEqual(codes(r), ['duplicate_id']);
  assert.deepEqual(report.findings[0].firstLocation, { page: 1, item: 1 });
});

test('rejects unsupported directions, missing keys, bad cursors and invalid expected sets', () => {
  for (const value of [
    { pages: [] },
    { pages: [page('', null)] },
    { pages: [page(null, undefined)] },
    { pages: [page(null, null, { id: 'a' })], order: 'asc' },
    { pages: [page(null, null)], order: 'ascending' },
    { pages: [page(null, null)], expectedIds: ['x', 'x'] },
    '{broken',
  ]) {
    const r = trace(value);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /feed-cursor-audit:/);
    assert.equal(r.stdout, '');
  }
});

test('help and usage failure use correct exit statuses', () => {
  assert.equal(invoke('--help').status, 0);
  assert.equal(invoke().status, 2);
});
