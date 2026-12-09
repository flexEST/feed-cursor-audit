# Feed Cursor Audit

Audit a complete, recorded traversal of an API that you operate or test. A green status code on every page doesn't prove the traversal was complete: the client may have reused a cursor, or the API may have repeated an ID across pages. Feed Cursor Audit checks a synthetic fixture or a deliberately prepared export locally. It never makes requests or changes the trace.

## Quick start

Requires Node.js 20 or newer. No dependencies to install.

```sh
node audit.mjs examples/healthy.json
node audit.mjs examples/flawed.json
npm test
```

The healthy inventory traversal contains three distinct items across two pages. The flawed fixture demonstrates a mismatched handoff, a cursor that points back to an already requested cursor, replayed IDs, an out-of-order boundary, and a missing final page and expected item.

## Trace format

Provide a JSON object with a nonempty array of `pages` in capture order. Include only a single traversal, beginning at its initial request. Each page has:

- `requestCursor`: a nonempty string, or `null` for the first request.
- `nextCursor`: a nonempty string, or `null` if the server signaled the end.
- `items`: an array of objects with a nonempty string `id`. Empty pages are allowed, including an empty terminal result.

Optional `expectedIds` is an exhaustive list of unique IDs, including an empty list if you expect no results. With no list, the audit cannot tell whether the server silently omitted an item. Provide data from the same snapshot when using this check.

Optional `order` (`asc` or `desc`) enables ordering checks both within and across pages; then each item must have a string `sortKey`. The comparison is lexicographic UTF-16 by `(sortKey, id)`, using the same direction for both fields. Encode keys accordingly, for example fixed-width UTC timestamps. Skip this option if your API uses a different ordering contract.

## CI output

The tool prints a deterministic JSON report with counts and separate findings, including 1-based page and item positions. Exit `0` means no findings, `1` means an audit finding, and `2` means an invalid or unreadable input. Feed only data you can store in your fixtures and logs: the report can include raw item IDs and cursors, so substitute stable synthetic labels for any live credentials, identifiable records, or sensitive cursor values before exporting. Expected ID checks and ordering checks are enabled only when explicitly configured.
