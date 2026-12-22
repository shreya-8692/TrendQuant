import { read } from './api'
export const getRiskAlerts = (signal) => read('/guardian/alerts', undefined, signal)
export const getRiskReports = (signal) => read('/guardian/reports', undefined, signal)
