# Plan: add a CSV export

## Goal

Let people download the rows they see as a CSV file.

## Steps

1. Add `exportRows` to `src/index.js` (it exists; the new code goes there).
2. Quote every field in `src/format.js` so commas inside names are safe.
3. Add a test for a name that contains a comma.

## Risks

- A very large table: stream the rows instead of building one string.
- Names with line breaks need quoting too.

```js
export function exportRows(rows) {
  return rows.map(formatRow).join('\n');
}
```

| File | Change |
| --- | --- |
| `src/index.js` | new export |
| `src/format.js` | quoting |

The finished page should look like `assets/shot.png`.
