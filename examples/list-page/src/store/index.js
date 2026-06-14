import { createStore, combineReducers, applyMiddleware, compose } from 'redux';
import { handleRequests } from '@redux-requests/core';
import { createDriver } from '@redux-requests/axios';
import axios from 'axios';

import { FETCH_BOOKS } from './constants';

/* ---------- Filter reducer ---------- */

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

/* ---------- Store ---------- */

const configureStore = () => {
  const { requestsReducer, requestsMiddleware } = handleRequests({
    driver: createDriver(
      axios.create({
        baseURL: 'https://jsonplaceholder.typicode.com',
      }),
    ),
  });

  const reducers = combineReducers({
    requests: requestsReducer,
    filters: filtersReducer,
  });

  const composeEnhancers =
    (typeof window !== 'undefined' &&
      window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__) ||
    compose;

  const store = createStore(
    reducers,
    composeEnhancers(applyMiddleware(...requestsMiddleware)),
  );

  return store;
};

export default configureStore;
