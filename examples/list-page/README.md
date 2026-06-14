# Redux Requests — List Page Example

A complete, runnable example demonstrating how to build a real-world
list page with `redux-requests`.

## Features

- **Filtered, paginated queries** — text search + category dropdown + page navigation
- **Auto-cancellation** — rapid filter changes auto-abort stale requests via `takeLatest`
- **Inline editing** — per-row edit/save with `requestKey` for isolated loading/error state
- **Mutation → query sync** — `meta.mutations` updates the list on save without refetching
- **Error handling** — query-level error banner with retry, row-level save errors

## Running

```bash
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000).

The example uses [JSONPlaceholder](https://jsonplaceholder.typicode.com)
as a mock API — no backend setup required.
