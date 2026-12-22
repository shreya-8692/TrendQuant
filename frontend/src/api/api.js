import axios from 'axios'

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://127.0.0.1:4300',
  timeout: 5000,
})

export async function read(path, params, signal) {
  const { data } = await api.get(`/api${path}`, { params, signal })
  return data
}

export function unavailable(error) {
  return [404, 405, 501].includes(error.response?.status)
}
