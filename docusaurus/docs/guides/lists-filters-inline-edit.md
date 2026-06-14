---
title: Lists with filters, pagination and inline edit
description: Building a real-world list page with redux-requests - filterable, paginated, with inline row editing, request aborts, optimistic updates and error handling tied together
---

Most "boring" CRUD screens are actually where the tricky race conditions live: a
filterable, paginated list whose rows can be edited in place. Users change filters
faster than the network responds, hit refresh, and save a row while a refetch is
still in flight. Done naively, the screen flickers back to stale data, or a spinner
spins forever.

The core library already gives you every piece you need to make this correct
([aborts](../tutorial/1-requests-aborts), [request keys](../tutorial/3-request-keys),
[mutations updating queries](../tutorial/7-local-updates),
[optimistic updates](../tutorial/8-optimistic-updates)). This guide wires them together
into one runnable example and, just as importantly, points out the spots that are easy
to get wrong.

## The moving parts

| What you want | How `redux-requests` does it |
| --- | --- |
| Fetch the list for the current filters | a query action + `useQuery` |
| Refetch when filters/page change | `useQuery({ variables, autoLoad: true })` |
| Make a slow, stale response harmless | queries are `takeLatest` by default — the previous request is aborted |
| Save a row and keep the list in sync | mutation with `meta.mutations[FETCH_USERS].updateData` |
| Update instantly, roll back on failure | `updateDataOptimistic` + `revertData` |
| Show list / row errors without getting stuck | `error` and `loading` from `useQuery` / `useMutation` |

## Store setup

```js
import axios from 'axios';
import { handleRequests } from '@redux-requests/core';
import { createDriver } from '@redux-requests/axios';
import { createStore, combineReducers, applyMiddleware } from 'redux';

export function configureStore() {
  const { requestsReducer, requestsMiddleware } = handleRequests({
    driver: createDriver(axios.create({ baseURL: '/api' })),
  });

  return createStore(
    combineReducers({ requests: requestsReducer }),
    applyMiddleware(...requestsMiddleware),
  );
}
```

Wrap your app in `Provider` (or `RequestsProvider`) from `@redux-requests/react` as usual.

## 1. The list query

Pass the filters as plain query params. Note there is **no** `requestKey` here — we will
come back to why that is exactly what you want.

```js
export const FETCH_USERS = 'FETCH_USERS';

// Keep filters as separate primitive arguments so they can be passed straight
// through `variables` without memoization (see the pitfall below).
export const fetchUsers = (page, status, search) => ({
  type: FETCH_USERS,
  request: {
    url: '/users',
    params: { page, status, search },
  },
});
```

```jsx
import { useQuery } from '@redux-requests/react';
import { FETCH_USERS, fetchUsers } from './store/users';

function useUsers({ page, status, search }) {
  return useQuery({
    type: FETCH_USERS,
    action: fetchUsers,
    variables: [page, status, search],
    autoLoad: true, // load on mount and again whenever a variable changes
    multiple: true, // `data` defaults to [] instead of null, so no null checks
  });
}
```

Because `fetchUsers` is a **query** (a `GET` request — `redux-requests` decides this from
the HTTP method, see [`isRequestActionQuery`](../api-reference/is-request-action-query)),
it is `takeLatest` by default. That single fact removes the most common list bug:

> If the user switches filters while a request is still pending, the previous request is
> **aborted** automatically. A slow response for the old filters can never land after, and
> overwrite, the data for the new filters.

The dispatch sequence for two quick filter changes is:

```
FETCH_USERS        // request for filters A
FETCH_USERS        // request for filters B
FETCH_USERS_ABORT  // A is aborted
FETCH_USERS_SUCCESS // only B survives
```

A manual "Refresh" button is just the `load` callback:

```jsx
const { data: users, loading, error, load } = useUsers(filters);
// <button onClick={load}>Refresh</button>
```

### Why you usually should NOT put filters in `requestKey`

It is tempting to write `requestKey: JSON.stringify(filters)` thinking it "caches per
filter". It does — but it also **stores every filter combination in its own slot**, and
[as the request keys tutorial explains](../tutorial/3-request-keys), requests with
*different* keys do **not** abort each other. So you lose the automatic abort above:

- a slow response for old filters is no longer cancelled — it still resolves into its own
  slot and burns resources, and
- the store grows by one entry per filter combination the user ever tried.

For volatile, high-cardinality values like search text or page number, **omit
`requestKey`** and let the default `takeLatest` do its job.

Reach for `requestKey` only when the value is a *stable identity* and you genuinely want
to keep several lists side by side (e.g. one list per open tab). In that case also cap the
growth with `requestsCapacity`:

```js
// Only when each key is a real, bounded identity — not raw filter values.
export const fetchTabUsers = (tabId, page) => ({
  type: FETCH_USERS,
  request: { url: '/users', params: { tabId, page } },
  meta: {
    requestKey: String(tabId),
    requestsCapacity: 5, // keep at most 5 tabs in the store (FIFO)
  },
});
```

## 2. Refetch on filter change

With `autoLoad: true`, the query is re-dispatched whenever `type`, `requestKey` or any
entry of `variables` changes. Passing primitives (`[page, status, search]`) means they are
compared by value, so this "just works".

**Pitfall — object variables.** If you instead group filters into a single object and pass
`variables={[filters]}`, that object is compared **by reference**. A fresh object literal on
every render will refetch on every render — an infinite loop. Memoize it:

```jsx
const filters = useMemo(() => ({ page, status, search }), [page, status, search]);
const query = useQuery({ type: FETCH_USERS, action: fetchUsers, variables: [filters], autoLoad: true });
```

## 3. Inline edit: save a row and keep the list in sync

The save is a **mutation**. The key idea is `meta.mutations`: it tells `redux-requests`
how to fold the mutation result back into the `FETCH_USERS` query data, so you never refetch
the whole list just to reflect one edited row.

```js
export const UPDATE_USER = 'UPDATE_USER';

export const updateUser = (id, changes) => ({
  type: UPDATE_USER,
  request: {
    url: `/users/${id}`,
    method: 'patch',
    data: changes,
  },
  meta: {
    // The mutation's OWN key — gives this row its own loading/error state.
    requestKey: String(id),
    mutations: {
      // The QUERY key. FETCH_USERS has no requestKey, so it is just its type.
      // If the list used a requestKey, you would write `[FETCH_USERS + key]`.
      [FETCH_USERS]: {
        // Runs on UPDATE_USER_SUCCESS — trust the server's canonical row.
        updateData: (users, updatedUser) =>
          users.map(u => (u.id === id ? updatedUser : u)),
      },
    },
  },
});
```

```jsx
import { useMutation, useDispatchRequest } from '@redux-requests/react';
import { UPDATE_USER, updateUser } from './store/users';

function RoleEditor({ user }) {
  const dispatch = useDispatchRequest();

  // requestKey must match the mutation's meta.requestKey to read this row's state.
  const { loading, error } = useMutation({
    type: UPDATE_USER,
    requestKey: String(user.id),
  });

  const save = async role => {
    // Dispatching a request action ALWAYS resolves (it never rejects):
    // on failure you get `{ error }`, on success `{ data }`. No try/catch needed.
    const { error } = await dispatch(updateUser(user.id, { role }));
    if (!error) {
      // Nothing else to do — the list row was already updated by `updateData`.
    }
  };

  return (
    <span>
      <select
        defaultValue={user.role}
        disabled={loading}
        onChange={e => save(e.target.value)}
      />
      {loading && <small> saving…</small>}
      {error && <small> couldn’t save</small>}
    </span>
  );
}
```

**Two different keys.** `updateUser` carries **two** keys and they mean different things:

- `meta.requestKey` identifies the **mutation itself** — that is what `useMutation`
  reads to show a per-row spinner/error.
- the key inside `meta.mutations` identifies the **query to update**. It must match the
  list query's `type` (+ its `requestKey`, if any). Mismatch it and the data update
  silently does nothing.

## 4. Optimistic update with rollback

To make the edit feel instant, update the list the moment the user saves and undo it if the
request fails. Add `updateDataOptimistic` and `revertData` alongside `updateData`:

```js
export const updateUserOptimistic = (id, changes, previousUser) => ({
  type: UPDATE_USER,
  request: { url: `/users/${id}`, method: 'patch', data: changes },
  meta: {
    requestKey: String(id),
    mutations: {
      [FETCH_USERS]: {
        // Called immediately when the action is dispatched.
        updateDataOptimistic: users =>
          users.map(u => (u.id === id ? { ...u, ...changes } : u)),
        // Called on UPDATE_USER_ERROR *and* UPDATE_USER_ABORT — restore the old row.
        revertData: users =>
          users.map(u => (u.id === id ? previousUser : u)),
        // Still called on success — reconcile with the server's authoritative row.
        updateData: (users, updatedUser) =>
          users.map(u => (u.id === id ? updatedUser : u)),
      },
    },
  },
});
```

The timing is the whole point:

1. **on dispatch** → `updateDataOptimistic` runs synchronously, the row updates instantly;
2. **on error or abort** → `revertData` runs, the row snaps back to `previousUser`;
3. **on success** → `updateData` runs, replacing the optimistic guess with the real row.

> **Always pair `updateDataOptimistic` with `revertData`.** Without it, a failed save leaves
> the optimistic value on screen — the list lies about what is on the server.

## 5. Errors, and not getting stuck on a spinner

Derive both loading and error straight from the hooks. The library flips `loading` back off
on success, error **and** abort, so a spinner can never get orphaned by a cancelled request:

```jsx
function UsersPage({ filters }) {
  const { data: users, loading, error } = useUsers(filters);

  if (error) return <ErrorBanner error={error} onRetry={/* load */ undefined} />;

  return (
    <div style={{ position: 'relative' }}>
      {/* Keep showing the current rows during a refetch; just dim them. */}
      {loading && users.length > 0 && <RefetchOverlay />}
      {loading && users.length === 0 ? (
        <FullPageSpinner />
      ) : (
        users.map(user => (
          <Row key={user.id} user={user}>
            <RoleEditor user={user} />
          </Row>
        ))
      )}
    </div>
  );
}
```

A spinner that never stops almost always means the component is reading a query/mutation
**slot that never receives a terminal action** — typically because a `requestKey` was
derived from a value that keeps changing, so each render watches a fresh, never-resolved
key. Keep the slot stable (don't key by volatile filters), and read `loading` from the same
hook that owns the request rather than juggling your own boolean.

If you navigate away mid-request, you can also abort explicitly:

```js
import { abortRequests } from '@redux-requests/core';

dispatch(abortRequests([FETCH_USERS]));
```

(`useQuery` already does this for you on unmount when `autoReset` is on.)

## Common pitfalls & recommended patterns

- **Don't** put volatile filters/pages in `requestKey` — it disables cross-filter aborts and
  leaks store entries. **Do** omit it and rely on the default `takeLatest`; use `requestKey`
  only for stable identities, paired with `requestsCapacity`.
- **Don't** pass a fresh object/array as a `variables` entry — it refetches every render.
  **Do** pass primitives, or `useMemo` the object.
- **Don't** disable `takeLatest` on a list query "to be safe" — that is exactly what
  reintroduces the stale-response race.
- **Don't** keep a separate `loading` boolean in component state — it gets out of sync on
  abort. **Do** read `loading`/`error` from `useQuery`/`useMutation`.
- **Don't** wrap `await dispatch(...)` in `try/catch` expecting a throw — the promise
  resolves with `{ data, error, isAborted }`. **Do** check `error`.
- **Don't** mix up the mutation's `meta.requestKey` (its own state) with the key inside
  `meta.mutations` (the query to update).
- **Don't** use `updateDataOptimistic` without `revertData`.

## Putting it together

```jsx
import React, { useState } from 'react';
import { useQuery, useMutation, useDispatchRequest } from '@redux-requests/react';

import {
  FETCH_USERS,
  UPDATE_USER,
  fetchUsers,
  updateUserOptimistic,
} from './store/users';

function RoleEditor({ user }) {
  const dispatch = useDispatchRequest();
  const { loading, error } = useMutation({
    type: UPDATE_USER,
    requestKey: String(user.id),
  });

  const save = async role => {
    await dispatch(updateUserOptimistic(user.id, { role }, user));
  };

  return (
    <span>
      <select
        defaultValue={user.role}
        disabled={loading}
        onChange={e => save(e.target.value)}
      >
        <option value="member">member</option>
        <option value="admin">admin</option>
      </select>
      {loading && <small> saving…</small>}
      {error && <small> couldn’t save</small>}
    </span>
  );
}

export default function UsersPage() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');

  const { data: users, loading, error, load } = useQuery({
    type: FETCH_USERS,
    action: fetchUsers,
    variables: [page, status, search],
    autoLoad: true,
    multiple: true,
  });

  return (
    <div>
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="search" />
      <select value={status} onChange={e => setStatus(e.target.value)}>
        <option value="all">all</option>
        <option value="active">active</option>
        <option value="blocked">blocked</option>
      </select>
      <button type="button" onClick={load}>Refresh</button>

      {error && <p>Failed to load users.</p>}

      <ul style={{ opacity: loading ? 0.5 : 1 }}>
        {users.map(user => (
          <li key={user.id}>
            {user.name} — <RoleEditor user={user} />
          </li>
        ))}
      </ul>

      <button type="button" disabled={page === 1} onClick={() => setPage(p => p - 1)}>
        Prev
      </button>
      <button type="button" onClick={() => setPage(p => p + 1)}>Next</button>
    </div>
  );
}
```

That is the whole flow: filters drive a `takeLatest` query so stale responses are aborted,
edits are written back into the list with `meta.mutations` (optimistically, with rollback),
and every loading/error state comes straight from the hooks — no manual bookkeeping to fall
out of sync.
