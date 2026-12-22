import { lazy, Suspense } from 'react'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import { PaperSession, usePaper } from './components/PaperSession'
import ReplayControl from './components/ReplayControl'
import AppLayout from './components/AppLayout'
import { EmptyState, LoadingSkeleton, PageTitle, Panel, useResource } from './components/Data'
import { WatchlistPanel } from './components/Trading'
import { getWatchlist } from './api/stockService'
import { AccountPage, Funds } from './pages/Account'
import Dashboard from './pages/Dashboard'
import Guardian from './pages/Guardian'
import Markets from './pages/Markets'
import Settings from './pages/Settings'
import Stock from './pages/Stock'

const Portfolio = lazy(() => import('./pages/Portfolio'))
const Analytics = lazy(() => import('./pages/Analytics'))
const Journal = lazy(() => import('./pages/Journal'))
const Intelligence = lazy(() => import('./pages/Intelligence'))

function Watchlist() {
  const resource = useResource(getWatchlist)
  const { active } = usePaper()
  return <><PageTitle title="Watchlist" action={<Link className="button" to="/markets">Browse markets</Link>} /><WatchlistPanel title="Saved stocks" resource={resource} showPrices={!active} editable /></>
}

function NotFound() {
  return <><PageTitle title="404 · Page not found" />
    <Panel title="Return to the workspace" action={<Link className="button primary" to="/">Back to dashboard</Link>}>
      <EmptyState>The page you requested could not be found.</EmptyState>
    </Panel>
  </>
}

export default function App() {
  return <BrowserRouter><PaperSession><Routes>
    <Route element={<AppLayout />}>
      <Route index element={<Dashboard />} />
      <Route path="markets" element={<Markets />} />
      <Route path="stocks/:symbol" element={<Stock />} />
      <Route path="watchlist" element={<Watchlist />} />
      <Route path="trade/:symbol" element={<Stock trading />} />
      <Route path="portfolio" element={<Suspense fallback={<LoadingSkeleton />}><Portfolio /></Suspense>} />
      <Route path="analytics" element={<Suspense fallback={<LoadingSkeleton />}><Analytics /></Suspense>} />
      <Route path="journal" element={<Suspense fallback={<LoadingSkeleton />}><Journal /></Suspense>} />
      {['positions', 'orders', 'trades', 'notifications'].map((view) =>
        <Route key={view} path={view} element={<AccountPage key={view} view={view} />} />
      )}
      <Route path="replay" element={<ReplayControl />} />
      <Route path="funds" element={<Funds />} />
      <Route path="intelligence" element={<Suspense fallback={<LoadingSkeleton />}><Intelligence /></Suspense>} />
      <Route path="guardian" element={<Guardian />} />
      <Route path="settings" element={<Settings />} />
      <Route path="*" element={<NotFound />} />
    </Route>
  </Routes></PaperSession></BrowserRouter>
}
