#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const usage = 'Usage: node audit.mjs TRACE.json';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.length > 0;
const cursor = value => value === null || nonempty(value);
const cmp = (a, b) => a === b ? 0 : a < b ? -1 : 1;

function validate(trace) {
  if (!record(trace) || !Array.isArray(trace.pages) || !trace.pages.length) {
    throw new Error('pages must be a nonempty array');
  }
  if (trace.order !== undefined && !['asc', 'desc'].includes(trace.order)) {
    throw new Error('order must be asc or desc');
  }
  if (Object.hasOwn(trace, 'expectedIds')) {
    if (!Array.isArray(trace.expectedIds) || !trace.expectedIds.every(nonempty) ||
        trace.expectedIds.length !== new Set(trace.expectedIds).size) {
      throw new Error('expectedIds must be an array of unique nonempty strings');
    }
  }
  for (const [index, page] of trace.pages.entries()) {
    const where = 'pages[' + index + ']';
    if (!record(page) || !cursor(page.requestCursor) || !cursor(page.nextCursor) ||
        !Array.isArray(page.items)) {
      throw new Error(where + ' requires requestCursor, nextCursor, and items');
    }
    for (const item of page.items) {
      if (!record(item) || !nonempty(item.id) ||
          (trace.order && typeof item.sortKey !== 'string')) {
        throw new Error(where + ' items require nonempty string id' +
          (trace.order ? ' and string sortKey' : ''));
      }
    }
  }
}

function audit(trace) {
  const findings = [];
  const note = (code, details) => findings.push({ code, ...details });
  const requests = new Map();
  const responses = new Map();
  const ids = new Map();
  let itemCount = 0;
  let previousItem;
  let priorPage;
  for (const [index, page] of trace.pages.entries()) {
    const pageNumber = index + 1;
    const { requestCursor, nextCursor, items } = page;

    if (!priorPage && requestCursor !== null) {
      note('non_initial_cursor', { page: pageNumber, actual: requestCursor });
    }
    if (priorPage?.nextCursor === null) {
      note('page_after_end', { page: pageNumber });
    } else if (priorPage && priorPage.nextCursor !== requestCursor) {
      note('cursor_handoff_mismatch', { page: pageNumber, expected: priorPage.nextCursor, actual: requestCursor });
    }
    if (requests.has(requestCursor)) {
      note('request_cursor_reused', { page: pageNumber, cursor: requestCursor, firstPage: requests.get(requestCursor) });
    } else {
      requests.set(requestCursor, pageNumber);
    }
    if (nextCursor !== null && requests.has(nextCursor)) {
      note('cursor_cycle', { page: pageNumber, cursor: nextCursor, firstPage: requests.get(nextCursor) });
    }
    if (items.length > 0) {
      const signature = JSON.stringify(items.map(item => item.id));
      if (responses.has(signature)) {
        note('page_items_replayed', { page: pageNumber, firstPage: responses.get(signature) });
      } else {
        responses.set(signature, pageNumber);
      }
    }

    for (const [offset, item] of items.entries()) {
      const location = { page: pageNumber, item: offset + 1 };
      const id = item.id;
      itemCount += 1;
      if (ids.has(id)) {
        note('duplicate_id', { id, ...location, firstLocation: ids.get(id) });
      } else {
        ids.set(id, location);
      }
      if (trace.order && previousItem) {
        const order = cmp(previousItem.sortKey, item.sortKey) || cmp(previousItem.id, id);
        if (trace.order === 'asc' ? order > 0 : order < 0) {
          note('sort_inversion', {
            id, ...location, previousId: previousItem.id,
            previousLocation: previousItem.location,
            acrossPages: previousItem.location.page !== pageNumber
          });
        }
      }
      previousItem = { ...item, location };
    }
    priorPage = page;
  }
  if (priorPage.nextCursor !== null) {
    note('missing_final_page', { page: trace.pages.length, nextCursor: priorPage.nextCursor });
  }
  if (trace.expectedIds !== undefined) {
    const expected = new Set(trace.expectedIds);
    for (const id of expected) {
      if (!ids.has(id)) note('missing_expected_id', { id });
    }
    for (const [id, location] of ids) {
      if (!expected.has(id)) note('unexpected_id', { id, ...location });
    }
  }
  return {
    status: findings.length > 0 ? 'findings' : 'ok',
    pages: trace.pages.length,
    itemCount,
    uniqueIds: ids.size,
    expectedIdCount: trace.expectedIds?.length ?? null,
    findings,
  };
}

function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return 0;
  }
  if (args.length !== 1) {
    console.error(usage);
    return 2;
  }
  try {
    let trace;
    try {
      trace = JSON.parse(readFileSync(args[0], 'utf8'));
    } catch {
      throw new Error('could not read trace as JSON');
    }
    validate(trace);
    const report = audit(trace);
    console.log(JSON.stringify(report, null, 2));
    return report.findings.length > 0 ? 1 : 0;
  } catch (error) {
    console.error('feed-cursor-audit: ' + error.message);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
