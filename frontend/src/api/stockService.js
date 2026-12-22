import { api, read } from './api'

export const stockPath = (symbol) => `/stocks/${encodeURIComponent(symbol)}`
export const getStock = (symbol, signal) => read(stockPath(symbol), undefined, signal)
export const getCandles = (symbol, signal, params = { interval: '1d' }) => read(`${stockPath(symbol)}/history`, params, signal)

export async function getWatchlist(signal) {
  const { items } = await read('/watchlists', undefined, signal)
  const watchlist = items.find(({ name }) => name === 'Default')
  if (!watchlist) return { id: null, items: [] }
  const data = await read(`/watchlists/${watchlist.id}/items`, undefined, signal)
  return { ...data, id: watchlist.id }
}

export function updateWatchlist(watchlistId, stockId, saved) {
  const path = `/api/watchlists/${watchlistId}/items`
  return saved ? api.post(path, { stockId }) : api.delete(`${path}/${stockId}`)
}
