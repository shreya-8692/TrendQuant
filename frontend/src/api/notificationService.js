import { readPaper } from './paperService'
export const getNotifications = (signal, session, params) => readPaper('/notifications', signal, session, params)
