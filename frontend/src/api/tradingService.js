import { readPaper } from './paperService'
export const getOrders = (signal, session, params) => readPaper('/orders', signal, session, params)
export const getPositions = (signal, session) => readPaper('/positions', signal, session)
