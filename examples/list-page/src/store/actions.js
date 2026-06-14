import { FETCH_BOOKS, UPDATE_BOOK } from './constants';

/**
 * Fetch a paginated, filtered list of books.
 *
 * No requestKey — takeLatest (default for queries) auto-aborts the
 * previous request when a new one fires, which prevents race conditions
 * when the user changes filters rapidly.
 */
export const fetchBooks = (search = '', category = '', page = 1) => ({
  type: FETCH_BOOKS,
  request: {
    url: '/posts', // jsonplaceholder doesn't have /books, so we reuse /posts
    params: {
      _page: page,
      _limit: 10,
      ...(search ? { q: search } : {}),
      ...(category ? { category } : {}),
    },
  },
});

/**
 * Update a single book (post).
 *
 * requestKey on the mutation gives each row its own loading/error state.
 * meta.mutations updates the list query data on success so the UI stays
 * in sync without an extra round-trip.
 */
export const updateBook = (id, title) => ({
  type: UPDATE_BOOK,
  request: {
    url: `/posts/${id}`,
    method: 'patch',
    data: { title },
  },
  meta: {
    requestKey: String(id),
    mutations: {
      [FETCH_BOOKS]: {
        updateData: (data, mutationData) =>
          data.map(book =>
            book.id === id ? { ...book, ...mutationData } : book,
          ),
        // Optimistic variant — uncomment to see instant UI updates:
        // updateDataOptimistic: data =>
        //   data.map(book => (book.id === id ? { ...book, title } : book)),
        // revertData: data =>
        //   data.map(book =>
        //     book.id === id ? { ...book, title: book.title } : book,
        //   ),
      },
    },
  },
});
