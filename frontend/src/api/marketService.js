import { read } from './api'

export const listStocks = ({ query, ...options }, signal) => read(
  query ? '/stocks/search' : '/stocks',
  query ? { ...options, q: query } : options,
  signal,
)
export const getOverview = (signal) => read('/market/overview', undefined, signal)

export const getIndices = (signal) => read('/market/indices', undefined, signal)
