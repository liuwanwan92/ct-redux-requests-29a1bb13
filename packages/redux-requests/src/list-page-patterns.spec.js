import { createStore, combineReducers, applyMiddleware } from 'redux';

import handleRequests from './handle-requests';
import { getQuery, getMutation } from './selectors';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FETCH_BOOKS = 'FETCH_BOOKS';
const UPDATE_BOOK = 'UPDATE_BOOK';
const SAVE_BOOK_OPTIMISTIC = 'SAVE_BOOK_OPTIMISTIC';

const books = [
  { id: '1', title: 'Book 1' },
  { id: '2', title: 'Book 2' },
  { id: '3', title: 'Book 3' },
];

// Plain query (no requestKey) — takeLatest auto-aborts previous requests
const fetchBooks = (filter, page) => ({
  type: FETCH_BOOKS,
  request: { url: '/books', params: { filter, page } },
});

const updateBook = (id, title) => ({
  type: UPDATE_BOOK,
  request: { url: `/books/${id}`, method: 'patch', data: { title } },
  meta: {
    requestKey: String(id),
    mutations: {
      [FETCH_BOOKS]: (data, mutationData) =>
        data.map(b => (b.id === id ? mutationData : b)),
    },
  },
});

const saveBookOptimistic = (id, title, originalTitle) => ({
  type: SAVE_BOOK_OPTIMISTIC,
  request: { url: `/books/${id}`, method: 'patch', data: { title } },
  meta: {
    requestKey: String(id),
    mutations: {
      [FETCH_BOOKS]: {
        updateDataOptimistic: data =>
          data.map(b => (b.id === id ? { ...b, title } : b)),
        revertData: data =>
          data.map(b =>
            b.id === id ? { ...b, title: originalTitle } : b,
          ),
      },
    },
  },
});

/**
 * A driver that records every request in order. Each entry keeps its
 * position in `all`, so index-based access stays stable even after
 * earlier requests are resolved or cancelled.
 */
const createControlledDriver = () => {
  const all = [];

  const driver = requestConfig => {
    const idx = all.length;
    let resolve, reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    promise.cancel = () => reject('REQUEST_ABORTED');
    all.push({ resolve, reject, requestConfig, promise });
    return promise;
  };

  driver.resolve = (idx, data) => all[idx].resolve({ data });
  driver.reject = (idx, error) => all[idx].reject(error);

  return driver;
};

const setupStore = driver => {
  const { requestsReducer, requestsMiddleware } = handleRequests({
    driver,
  });
  return createStore(
    combineReducers({ requests: requestsReducer }),
    applyMiddleware(...requestsMiddleware),
  );
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('real-world list page patterns', () => {
  describe('1. mutation updateData updates list query', () => {
    it('replaces the updated item in the query data', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      // --- Fetch the list (index 0) ---
      const p1 = store.dispatch(fetchBooks('react', 1));
      driver.resolve(0, books);
      await p1;

      const queryBefore = getQuery(store.getState(), {
        type: FETCH_BOOKS,
      });
      expect(queryBefore.data).toEqual(books);
      expect(queryBefore.loading).toBe(false);

      // --- Save an update (index 1) ---
      const updatedBook = { id: '2', title: 'Updated Book 2' };
      const p2 = store.dispatch(updateBook('2', 'Updated Book 2'));
      driver.resolve(1, updatedBook);
      await p2;

      // --- Verify the list was updated in place ---
      const queryAfter = getQuery(store.getState(), {
        type: FETCH_BOOKS,
      });
      expect(queryAfter.data[0]).toEqual({ id: '1', title: 'Book 1' });
      expect(queryAfter.data[1]).toEqual({
        id: '2',
        title: 'Updated Book 2',
      });
      expect(queryAfter.data[2]).toEqual({ id: '3', title: 'Book 3' });
    });
  });

  describe('2. takeLatest auto-cancels stale query on rapid filter change', () => {
    it('aborts the first request when a second request of the same type is dispatched', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      // Dispatch first query (index 0)
      const p1 = store.dispatch(fetchBooks('react', 1));
      // Dispatch second query (index 1) — same type, no requestKey,
      // so takeLatest cancels the first request
      const p2 = store.dispatch(fetchBooks('vue', 1));

      // The first request should have been cancelled
      const result1 = await p1;
      expect(result1.isAborted).toBe(true);

      // Resolve the second request (index 1)
      const vueBooks = [{ id: '10', title: 'Vue Book' }];
      driver.resolve(1, vueBooks);
      const result2 = await p2;
      expect(result2.data).toEqual(vueBooks);

      // Verify state: only the second query's data is stored
      const query = getQuery(store.getState(), {
        type: FETCH_BOOKS,
      });
      expect(query.data).toEqual(vueBooks);
      expect(query.loading).toBe(false);
    });
  });

  describe('3. optimistic update + revertData on error', () => {
    it('applies optimistic update immediately and reverts on error', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      // Fetch the list first (index 0)
      const p1 = store.dispatch(fetchBooks('react', 1));
      driver.resolve(0, books);
      await p1;

      // Dispatch optimistic save (index 1)
      const p2 = store.dispatch(
        saveBookOptimistic('1', 'Optimistic Title', 'Book 1'),
      );

      // Check optimistic update applied immediately (before server responds)
      const queryOptimistic = getQuery(store.getState(), {
        type: FETCH_BOOKS,
      });
      expect(queryOptimistic.data[0].title).toBe('Optimistic Title');

      // Server returns error (index 1)
      driver.reject(1, 'Server rejected');
      await p2;

      // Check revert applied
      const queryAfterError = getQuery(store.getState(), {
        type: FETCH_BOOKS,
      });
      expect(queryAfterError.data[0].title).toBe('Book 1');

      // Check mutation error is stored
      const mutation = getMutation(store.getState(), {
        type: SAVE_BOOK_OPTIMISTIC,
        requestKey: '1',
      });
      expect(mutation.error).toBeTruthy();
    });
  });

  describe('4. per-row mutation loading state with requestKey', () => {
    it('tracks loading independently per row', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      // Fetch the list first (index 0)
      const p1 = store.dispatch(fetchBooks('react', 1));
      driver.resolve(0, books);
      await p1;

      // Start two saves for different rows (indices 1 and 2)
      const p2 = store.dispatch(updateBook('1', 'New Title 1'));
      const p3 = store.dispatch(updateBook('2', 'New Title 2'));

      // Both mutations should be loading independently
      const m1 = getMutation(store.getState(), {
        type: UPDATE_BOOK,
        requestKey: '1',
      });
      const m2 = getMutation(store.getState(), {
        type: UPDATE_BOOK,
        requestKey: '2',
      });
      const m3 = getMutation(store.getState(), {
        type: UPDATE_BOOK,
        requestKey: '3',
      });

      expect(m1.loading).toBe(true);
      expect(m2.loading).toBe(true);
      expect(m3.loading).toBe(false); // row 3 is not being saved

      // Resolve save for row 1 (index 1)
      driver.resolve(1, { id: '1', title: 'New Title 1' });
      await p2;

      // Row 1 should be done, row 2 still loading
      const m1After = getMutation(store.getState(), {
        type: UPDATE_BOOK,
        requestKey: '1',
      });
      expect(m1After.loading).toBe(false);
      expect(m2.loading).toBe(true);

      // Resolve save for row 2 (index 2)
      driver.resolve(2, { id: '2', title: 'New Title 2' });
      await p3;

      const m2After = getMutation(store.getState(), {
        type: UPDATE_BOOK,
        requestKey: '2',
      });
      expect(m2After.loading).toBe(false);
    });
  });

  describe('5. dispatch promise shape matches documented contract', () => {
    it('resolves with { data, action } on success', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      const promise = store.dispatch(fetchBooks('react', 1));
      driver.resolve(0, books);
      const result = await promise;

      expect(result).toHaveProperty('data');
      expect(result).toHaveProperty('action');
      expect(result.isAborted).toBeUndefined();
      expect(result.error).toBeUndefined();
      expect(result.data).toEqual(books);
    });

    it('resolves with { error, action } on error', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      const promise = store.dispatch(fetchBooks('react', 1));
      driver.reject(0, new Error('Network error'));
      const result = await promise;

      expect(result).toHaveProperty('error');
      expect(result).toHaveProperty('action');
      expect(result.isAborted).toBeUndefined();
      expect(result.data).toBeUndefined();
    });

    it('resolves with { isAborted: true, action } on abort', async () => {
      const driver = createControlledDriver();
      const store = setupStore(driver);

      const p1 = store.dispatch(fetchBooks('react', 1)); // index 0
      const p2 = store.dispatch(fetchBooks('vue', 1)); // index 1, aborts p1

      const result1 = await p1;
      expect(result1.isAborted).toBe(true);
      expect(result1).toHaveProperty('action');
    });
  });
});
