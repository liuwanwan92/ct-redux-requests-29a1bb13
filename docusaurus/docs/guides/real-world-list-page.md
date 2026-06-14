---
title: Real-world list page
description: A practical guide to building list pages with filtering, pagination, inline editing, auto-cancellation and error handling in redux-requests
---

Most tutorials in this documentation teach one concept at a time. In practice,
a single list page exercises many features simultaneously: queries react to
filter changes, old requests must be cancelled to prevent race conditions,
inline edits dispatch mutations that need to sync back to the list, and
failures need graceful rollback. This guide puts all the pieces together.

## The scenario

We are building a paginated book list with:

- **text search** and **category dropdown** that trigger a refetch on every
  change
- **page navigation** that refetches with the current filters
- **inline title editing** with a save button per row
- **per-row loading and error** states during save
- **failure rollback** when the server rejects a save

We will use `useQuery` and `useMutation` from `@redux-requests/react`, but
everything applies equally to the `<Query>` / `<Mutation>` render-prop
components.

## 1. Store setup

No surprises here. One thing to note: `takeLatest` defaults to
`isRequestActionQuery`, which means **queries auto-cancel the previous
pending request of the same type**. This is the single most important
behaviour for a responsive list page.

```js
import { createStore, combineReducers, applyMiddleware } from 'redux';
import { handleRequests } from '@redux-requests/core';
import { createDriver } from '@redux-requests/axios';
import axios from 'axios';

const configureStore = () => {
  const { requestsReducer, requestsMiddleware } = handleRequests({
    driver: createDriver(
      axios.create({ baseURL: 'https://your-api.com' }),
    ),
  });

  const reducers = combineReducers({
    requests: requestsReducer,
    filters: filtersReducer,
  });

  return createStore(reducers, applyMiddleware(...requestsMiddleware));
};
```

## 2. Actions

Two actions are all we need. The query action is intentionally **simple** —
no `requestKey` — so that `takeLatest` (on by default for queries) cancels
the previous pending request every time a new one fires.

```js
const FETCH_BOOKS = 'FETCH_BOOKS';
const UPDATE_BOOK = 'UPDATE_BOOK';

const fetchBooks = (search, category, page) => ({
  type: FETCH_BOOKS,
  request: {
    url: '/books',
    params: { search, category, page },
  },
  // No meta.requestKey — the library stores one query slot for
  // FETCH_BOOKS and takeLatest aborts any previous pending request
  // of the same type. This is exactly what we want for a filterable
  // list: only the latest filter combination matters.
});

const updateBook = (id, title) => ({
  type: UPDATE_BOOK,
  request: {
    url: `/books/${id}`,
    method: 'patch',
    data: { title },
  },
  meta: {
    // Per-row loading / error state
    requestKey: String(id),
    mutations: {
      // Without requestKey on the query, the mutation key is just
      // the plain query type — no filter suffix needed.
      [FETCH_BOOKS]: (data, mutationData) =>
        data.map(book => (book.id === id ? mutationData : book)),
    },
  },
});
```

### When to use `requestKey` on a list query

Omitting `requestKey` is the right choice for most filterable lists:
you get free auto-cancellation, simpler mutation config, and only
the current page's data is kept. If you **do** need to cache multiple
filter combinations (e.g. the user toggles between two tabs and you
want instant switching), add `requestKey` — but then you must handle
cancellation yourself by dispatching `abortRequests([FETCH_BOOKS])`
before each new query, or by using `resetRequests` with
`abortPending: true` on filter change.

## 3. Auto-cancellation on rapid filter changes

This section explains why the library prevents the most common list-page
race condition **for free**.

Imagine the user types "react" quickly, one character at a time:

```js
dispatch(fetchBooks('r',    '', 1));
dispatch(fetchBooks('re',   '', 1));
dispatch(fetchBooks('rea',  '', 1));
dispatch(fetchBooks('reac', '', 1));
dispatch(fetchBooks('react','', 1));
```

Because `takeLatest` is `true` for queries by default, each new
dispatch **automatically aborts** the previous pending request of the
same type. The actual dispatch sequence becomes:

```
FETCH_BOOKS                    ← 'r'
FETCH_BOOKS                    ← 're'  (aborts 'r')
FETCH_BOOKS_ABORT              ← 'r' aborted
FETCH_BOOKS                    ← 'rea' (aborts 're')
FETCH_BOOKS_ABORT              ← 're' aborted
...
FETCH_BOOKS                    ← 'react' (final, survives)
FETCH_BOOKS_SUCCESS            ← 'react' data arrives
```

Only the last request's response reaches the reducer. You never see
stale "r" results overwriting "react" results.

> **Important:** this auto-cancellation only works when the requests
> share the **same** `requestKey` (or both have none). If you use
> `requestKey` to cache multiple filter combinations, each key is
> tracked independently and `takeLatest` won't cancel across keys.
> For most filterable lists, omitting `requestKey` is the right
> approach.
>
> **You do NOT need to call `abortRequests` manually for this.** The
> library handles it via `takeLatest`. Manual `abortRequests` is still
> useful for things like unmounting a component that has a long-running
> query, but for the typical filter-change case, `takeLatest` is
> sufficient.

### What about mutations?

Mutations default to `takeLatest: false`, which is usually correct —
you don't want to silently cancel a save just because the user clicked
the button twice. If you have a scenario where duplicate mutations
should cancel (e.g. a slider that dispatches on every tick), add
`meta: { takeLatest: true }` to the mutation action.

## 4. React component

Below is a complete component that ties everything together.
Inline comments highlight the non-obvious parts.

```jsx
import React, { useState, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useQuery, useMutation } from '@redux-requests/react';

import { fetchBooks, updateBook } from '../store/actions';
import { FETCH_BOOKS, UPDATE_BOOK } from '../store/constants';

/* ---------- Filter state (local Redux slice) ---------- */

const initialFilters = { search: '', category: '', page: 1 };

const filtersReducer = (state = initialFilters, action) => {
  switch (action.type) {
    case 'SET_SEARCH':
      return { ...state, search: action.value, page: 1 };
    case 'SET_CATEGORY':
      return { ...state, category: action.value, page: 1 };
    case 'SET_PAGE':
      return { ...state, page: action.value };
    default:
      return state;
  }
};

/* ---------- The list component ---------- */

const BookList = () => {
  const dispatch = useDispatch();
  const filters = useSelector(state => state.filters);

  // ---------- Query ----------
  // variables are spread as arguments to the action creator:
  //   fetchBooks(filters.search, filters.category, filters.page)
  // autoLoad re-fires whenever any value in variables changes.
  // No requestKey — takeLatest auto-aborts the previous query.
  const booksQuery = useQuery({
    type: FETCH_BOOKS,
    action: fetchBooks,
    variables: [filters.search, filters.category, filters.page],
    autoLoad: true,
    multiple: true, // data defaults to [] instead of null
  });

  // ---------- Inline editing state ----------
  const [editingId, setEditingId] = useState(null);
  const [pendingTitle, setPendingTitle] = useState('');

  // ---------- Save mutation (one per row via requestKey) ----------
  const saveMutation = useMutation({
    type: UPDATE_BOOK,
    action: updateBook,
    requestKey: editingId != null ? String(editingId) : undefined,
    variables:
      editingId != null ? [editingId, pendingTitle] : [],
  });

  // ---------- Handlers ----------
  const startEdit = useCallback(book => {
    setEditingId(book.id);
    setPendingTitle(book.title);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setPendingTitle('');
  }, []);

  const save = useCallback(async () => {
    const result = await saveMutation.mutate();

    if (result.error) {
      // The mutation reducer already stored the error; getMutation
      // will expose it as saveMutation.error for this row.
      return;
    }

    if (!result.isAborted) {
      // Success: meta.mutations already updated the list data.
      setEditingId(null);
      setPendingTitle('');
    }
  }, [saveMutation]);

  // ---------- Render ----------
  return (
    <div>
      {/* --- Filter controls --- */}
      <input
        value={filters.search}
        onChange={e =>
          dispatch({ type: 'SET_SEARCH', value: e.target.value })
        }
        placeholder="Search..."
      />
      <select
        value={filters.category}
        onChange={e =>
          dispatch({ type: 'SET_CATEGORY', value: e.target.value })
        }
      >
        <option value="">All categories</option>
        <option value="fiction">Fiction</option>
        <option value="tech">Tech</option>
      </select>

      {/* --- Loading indicator --- */}
      {booksQuery.loading && <div className="loading-bar" />}

      {/* --- Error display --- */}
      {booksQuery.error && (
        <div className="error-banner">
          Failed to load books: {String(booksQuery.error)}
          <button
            onClick={() =>
              dispatch(fetchBooks(
                filters.search,
                filters.category,
                filters.page,
              ))
            }
          >
            Retry
          </button>
        </div>
      )}

      {/* --- Table --- */}
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Title</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {booksQuery.data.map(book => (
            <BookRow
              key={book.id}
              book={book}
              isEditing={editingId === book.id}
              pendingTitle={pendingTitle}
              onStartEdit={startEdit}
              onCancelEdit={cancelEdit}
              onPendingTitleChange={setPendingTitle}
              onSave={save}
            />
          ))}
        </tbody>
      </table>

      {/* --- Pagination --- */}
      <div className="pagination">
        <button
          disabled={filters.page <= 1}
          onClick={() =>
            dispatch({ type: 'SET_PAGE', value: filters.page - 1 })
          }
        >
          Previous
        </button>
        <span>Page {filters.page}</span>
        <button
          onClick={() =>
            dispatch({ type: 'SET_PAGE', value: filters.page + 1 })
          }
        >
          Next
        </button>
      </div>
    </div>
  );
};

/* ---------- Individual row (reads its own mutation state) ---------- */

const BookRow = ({
  book,
  isEditing,
  pendingTitle,
  onStartEdit,
  onCancelEdit,
  onPendingTitleChange,
  onSave,
}) => {
  // Each row reads its own mutation state via requestKey = book.id
  const mutation = useMutation({
    type: UPDATE_BOOK,
    requestKey: String(book.id),
  });

  return (
    <tr>
      <td>{book.id}</td>
      <td>
        {isEditing ? (
          <input
            value={pendingTitle}
            onChange={e => onPendingTitleChange(e.target.value)}
          />
        ) : (
          book.title
        )}
      </td>
      <td>
        {isEditing ? (
          <>
            <button onClick={onSave} disabled={mutation.loading}>
              {mutation.loading ? 'Saving...' : 'Save'}
            </button>
            <button onClick={onCancelEdit} disabled={mutation.loading}>
              Cancel
            </button>
            {mutation.error && (
              <span className="row-error">
                Save failed: {String(mutation.error)}
              </span>
            )}
          </>
        ) : (
          <button onClick={() => onStartEdit(book)}>Edit</button>
        )}
      </td>
    </tr>
  );
};

export default BookList;
```

## 5. Adding optimistic updates (optional)

If you want the UI to update instantly before the server responds,
swap `updateData` for `updateDataOptimistic` + `revertData`:

```js
const updateBook = (id, title) => ({
  type: UPDATE_BOOK,
  request: {
    url: `/books/${id}`,
    method: 'patch',
    data: { title },
  },
  meta: {
    requestKey: String(id),
    mutations: {
      [FETCH_BOOKS]: {
        updateDataOptimistic: data =>
          data.map(book =>
            book.id === id ? { ...book, title } : book,
          ),
        revertData: data =>
          data.map(book =>
            book.id === id
              ? { ...book, title: book.title } // restored from cache
              : book,
          ),
        // Optional: also apply server response on success in case
        // the server returns extra fields (updatedAt, etc.)
        updateData: (data, mutationData) =>
          data.map(book =>
            book.id === id ? mutationData : book,
          ),
      },
    },
  },
});
```

The timeline with optimistic updates:

```
UPDATE_BOOK dispatched    → list shows new title immediately
UPDATE_BOOK_SUCCESS       → list updated with server response (if updateData provided)
UPDATE_BOOK_ERROR         → list reverted to old title
```

> **Watch out:** `revertData` receives the *current* data (which
> includes the optimistic change), not the original data. If you
> need the original value, capture it in the action creator's
> closure — the example above reads `book.title` from the data
> snapshot at revert time, which already has the optimistic title.
> For a safer revert, pass the original title explicitly:

```js
const updateBook = (id, originalTitle, newTitle) => ({
  // ...
  meta: {
    mutations: {
      [FETCH_BOOKS]: {
        updateDataOptimistic: data =>
          data.map(b =>
            b.id === id ? { ...b, title: newTitle } : b,
          ),
        revertData: data =>
          data.map(b =>
            b.id === id ? { ...b, title: originalTitle } : b,
          ),
      },
    },
  },
});
```

## 6. Re-fetching the list after save (alternative pattern)

Sometimes the server computes fields you can't predict locally
(timestamps, aggregated counts, etc.). In that case, re-fetching the
entire list after a successful save is simpler than patching locally:

```js
const saveAndRefresh = async (id, title) => {
  const result = await dispatch(updateBook(id, title));

  if (!result.error && !result.isAborted) {
    // Re-fetch current page; takeLatest aborts any in-flight query
    dispatch(fetchBooks(filters.search, filters.category, filters.page));
  }
};
```

The downside is an extra network round-trip and a brief loading
indicator. You can combine both approaches: apply a local update for
instant feedback, then re-fetch in the background for accuracy.

## 7. Common pitfalls

### Pitfall 1 — Using `requestKey` on the list query without manual cancellation

If you add `requestKey` to the list query (e.g. to cache per-filter
results), `takeLatest` no longer auto-cancels across different keys.
Rapidly changing filters will cause multiple requests to fly in
parallel, and responses may arrive out of order.

```js
// WRONG: requestKey prevents takeLatest from cancelling across filters
const fetchBooks = (search, page) => ({
  type: FETCH_BOOKS,
  request: { url: '/books', params: { search, page } },
  meta: { requestKey: `${search}_${page}` },
});

// RIGHT (simple): omit requestKey, let takeLatest handle it
const fetchBooks = (search, page) => ({
  type: FETCH_BOOKS,
  request: { url: '/books', params: { search, page } },
});

// RIGHT (with caching): dispatch abortRequests before each new query
dispatch(abortRequests([FETCH_BOOKS]));
dispatch(fetchBooks(search, page));
```

### Pitfall 2 — Forgetting `requestKey` on the mutation selector

If you use `requestKey` on the action but forget to pass it to
`getMutation` / `useMutation`, you will always read the default
(no-key) state, which shows `loading: false` and `error: null`
regardless of what is actually happening for that row.

```js
// WRONG: reads UPDATE_BOOK (no key) — always idle
useMutation({ type: UPDATE_BOOK });

// RIGHT: reads UPDATE_BOOK${book.id}
useMutation({ type: UPDATE_BOOK, requestKey: String(book.id) });
```

### Pitfall 3 — Assuming `dispatch` rejects on error

The promise returned by `dispatch(requestAction)` **always resolves**,
never rejects (except for programmer errors like a typo in
`getData`). Always check the resolved value:

```js
// WRONG: the .catch block never runs for server errors
dispatch(updateBook(id, title)).catch(err => {
  showError(err);
});

// RIGHT: inspect the resolved object
const result = await dispatch(updateBook(id, title));
if (result.error) {
  showError(result.error);
}
if (result.isAborted) {
  // request was cancelled — usually a no-op is fine
}
```

### Pitfall 4 — Forgetting `revertData` with optimistic updates

If you provide `updateDataOptimistic` but omit `revertData`, the
optimistic change **stays in place** even when the server returns an
error. The user sees the updated title, but the server never saved it.

Always pair `updateDataOptimistic` with `revertData`:

```js
mutations: {
  [FETCH_BOOKS]: {
    updateDataOptimistic: data => /* optimistic change */,
    revertData: data => /* restore previous state */,
  },
}
```

### Pitfall 5 — Loading-state flicker on rapid filter changes

When `takeLatest` aborts the old query and starts a new one, the
sequence is: `pending: 1` → abort → `pending: 0` → new request →
`pending: 1`. The brief `pending: 0` in the middle makes
`loading: false` for one frame, causing a flicker.

The fix is to **keep the old data visible** while loading:

```jsx
{booksQuery.loading && booksQuery.data.length > 0 ? (
  <div className="loading-overlay" />
) : booksQuery.loading ? (
  <Spinner />
) : null}

{/* Always render data, even while loading */}
<table>
  {booksQuery.data.map(book => <BookRow key={book.id} ... />)}
</table>
```

### Pitfall 6 — Stale `variables` reference in `useQuery`

`useQuery` recreates its dispatch callback when any element of
`variables` changes (it spreads the array into `useCallback` deps).
If you build `variables` inline, this works correctly:

```jsx
// CORRECT: spread values — callback recreates when search/page change
useQuery({
  type: FETCH_BOOKS,
  action: fetchBooks,
  variables: [filters.search, filters.category, filters.page],
  autoLoad: true,
});
```

Do **not** wrap `variables` in `useMemo` with an object dependency
that changes reference on every render — this can cause unnecessary
refetches or missed updates depending on the memoization strategy.

## 8. Putting it all together: data flow summary

```
User changes filter
  → Redux filter state updates
  → useQuery variables change
  → autoLoad fires fetchBooks(newFilter)
  → takeLatest aborts previous FETCH_BOOKS (if still pending)
  → new request dispatched → loading = true
  → response arrives → data updated, loading = false

User clicks Edit → local React state (editingId, pendingTitle)

User clicks Save
  → dispatch(updateBook(id, title))
  → mutation pending++ for UPDATE_BOOK${id} → row shows "Saving..."
  → (if optimistic) list data updated immediately
  → server responds:
      success → meta.mutations updates FETCH_BOOKS data
               → mutation pending-- → row returns to normal
      error   → (if optimistic) revertData restores old data
               → mutation error set → row shows error message
      abort   → (if optimistic) revertData restores old data
               → mutation pending-- → row returns to normal
```

## 9. Running the example

A complete, runnable example lives in `examples/list-page`. Clone
the repo and run:

```bash
cd examples/list-page
npm install
npm start
```

The example uses [JSONPlaceholder](https://jsonplaceholder.typicode.com)
as a mock API, so it works without any backend setup.

## Related documentation

- [Requests aborts](../tutorial/1-requests-aborts) — deep dive into `takeLatest` and `abortRequests`
- [Request keys](../tutorial/3-request-keys) — how `requestKey` isolates state per entity
- [Optimistic updates](../tutorial/8-optimistic-updates) — `updateDataOptimistic` and `revertData`
- [Actions guide](./actions) — response actions, promised dispatches, thunks
- [Selectors guide](./selectors) — `getQuery`, `getMutation`, memoization
