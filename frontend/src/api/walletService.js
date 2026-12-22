import { readPaper } from './paperService'
export const getWallet = (signal, session) => readPaper('/wallet', signal, session)
export const getTransactions = (signal, session, params) => readPaper('/wallet/transactions', signal, session, params)
