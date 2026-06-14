import React, { useState, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useQuery, useMutation } from '@redux-requests/react';

import { fetchBooks, updateBook } from '../store/actions';
import { FETCH_BOOKS, UPDATE_BOOK } from '../store/constants';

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
    <tr style={{ opacity: mutation.loading ? 0.6 : 1 }}>
      <td>{book.id}</td>
      <td>
        {isEditing ? (
          <input
            type="text"
            value={pendingTitle}
            onChange={e => onPendingTitleChange(e.target.value)}
            style={{ width: '100%' }}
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

/* ---------- The list component ---------- */

const App = () => {
  const dispatch = useDispatch();
  const filters = useSelector(state => state.filters);

  // ---------- Query ----------
  // No requestKey — takeLatest auto-aborts the previous request when
  // a new one fires. variables are spread as arguments to fetchBooks.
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
      <h1>Redux Requests — List Page Example</h1>
      <p>
        Demonstrates filtering, pagination, inline editing, auto-cancellation
        of stale requests, and per-row error handling.
      </p>
      <p>
        <em>
          Tip: open DevTools Network tab, throttle to "Slow 3G", and change
          filters rapidly to see takeLatest abort previous requests.
        </em>
      </p>
      <hr />

      {/* --- Filter controls --- */}
      <div className="filters">
        <input
          type="text"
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
          <option value="sunt">sunt</option>
          <option value="qui">qui</option>
          <option value="ea">ea</option>
        </select>
      </div>

      {/* --- Loading indicator --- */}
      {booksQuery.loading && <div className="loading-bar" />}

      {/* --- Error display --- */}
      {booksQuery.error && (
        <div className="error-banner">
          Failed to load: {String(booksQuery.error)}{' '}
          <button
            onClick={() =>
              dispatch(
                fetchBooks(filters.search, filters.category, filters.page),
              )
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
            <th style={{ width: 60 }}>ID</th>
            <th>Title</th>
            <th style={{ width: 200 }}>Actions</th>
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
          {!booksQuery.loading && booksQuery.data.length === 0 && (
            <tr>
              <td colSpan={3} style={{ textAlign: 'center', color: '#999' }}>
                No results found.
              </td>
            </tr>
          )}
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
        <span>
          Page {filters.page}
          {booksQuery.loading && ' (loading...)'}
        </span>
        <button
          disabled={booksQuery.data.length < 10}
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

export default App;
