import { useEffect, useState } from 'react'
import { Activity, Bell, BookOpen, CandlestickChart, ChartNoAxesCombined, ChevronDown, CircleUserRound, ClipboardList, Grid2X2, LayoutDashboard, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Shield, Sparkles, Star, Sun, Wallet, X } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'

import { getOverview } from '../api/marketService'
import { ReplayBanner } from './ReplayControl'
import { usePaper } from './PaperSession'
import { useResource } from './Data'

const groups = [
  ['Workspace', [
    ['/', 'Dashboard', LayoutDashboard], ['/markets', 'Markets', ChartNoAxesCombined],
    ['/watchlist', 'Watchlist', Star], ['/replay', 'Historical replay', BookOpen], ['/trade/RELIANCE.NS', 'Trading terminal', CandlestickChart],
  ]],
  ['Account', [
    ['/portfolio', 'Portfolio', Grid2X2], ['/analytics', 'Trading analytics', ChartNoAxesCombined], ['/positions', 'Positions', Activity],
    ['/orders', 'Orders', ClipboardList], ['/funds', 'Funds', Wallet], ['/journal', 'Journal', BookOpen],
  ]],
  ['Tools', [
    ['/intelligence', 'Market intelligence', Sparkles], ['/guardian', 'Financial Guardian', Shield],
  ]],
]

export function SearchBar() {
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  function search(event) {
    event.preventDefault()
    const value = query.trim()
    if (value) navigate(`/markets?q=${encodeURIComponent(value)}`)
  }
  return <form className="global-search" onSubmit={search} role="search">
    <button className="icon-button" aria-label="Search markets"><Search size={17} /></button>
    <input aria-label="Search company or symbol" placeholder="Search stocks…" value={query} onChange={(event) => setQuery(event.target.value)} />
  </form>
}

export function ThemeToggle({ theme, toggle }) {
  const Icon = theme === 'dark' ? Sun : Moon
  return <button className="icon-button" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={toggle}><Icon size={18} /></button>
}

export function Sidebar({ collapsed, open, toggle, close }) {
  const location = useLocation()
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose
  return <aside className={`sidebar ${open ? 'mobile-open' : ''}`}>
    <div className="brand-row">
      <Link className="brand" to="/" aria-label="TrendQuant AI" onClick={close}><span className="brand-mark"><Activity size={23} /></span><span className="nav-copy">TrendQuant <b>AI</b></span></Link>
      <button className="icon-button collapse-toggle" onClick={toggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Icon size={17} /></button>
      <button className="icon-button mobile-close" onClick={close} aria-label="Close navigation"><X size={20} /></button>
    </div>
    <nav aria-label="Main navigation">
      {groups.map(([group, links]) => <div className="nav-group" key={group}>
        <div className="nav-heading">{group}</div>
        {links.map(([href, label, ItemIcon]) => <NavLink end={href === '/'} key={href} to={href}
          className={({ isActive }) => isActive || (label === 'Trading terminal' && location.pathname.startsWith('/trade/')) ? 'active' : ''}
          title={label} aria-label={label} onClick={close}><ItemIcon size={18} /><span className="nav-copy">{label}</span></NavLink>)}
      </div>)}
      <div className="nav-group"><NavLink to="/settings" title="Settings" aria-label="Settings" onClick={close}><Settings size={18} /><span className="nav-copy">Settings</span></NavLink></div>
    </nav>
  </aside>
}

export function Navbar({ theme, toggle, open, isOpen, marketStatus }) {
  const [profile, setProfile] = useState(false)
  return <header className="navbar">
    <button className="icon-button mobile-menu" onClick={open} aria-expanded={isOpen} aria-label="Open navigation"><Menu size={21} /></button>
    <SearchBar />
    <div className="navbar-actions">
      <span className="market-status"><i className={marketStatus === 'Market open' ? 'open' : ''} />{marketStatus ?? 'Market status unavailable'}</span>
      <ThemeToggle theme={theme} toggle={toggle} />
      <NavLink className="icon-button" to="/notifications" aria-label="Notifications"><Bell size={18} /></NavLink>
      <div className="profile-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setProfile(false) }}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.currentTarget.querySelector('button').focus(); setProfile(false) } }}>
        <button className="icon-button profile-trigger" onClick={() => setProfile(!profile)} aria-expanded={profile} aria-label="Profile options"><CircleUserRound size={20} /><ChevronDown size={13} /></button>
        {profile && <div className="profile-menu"><div className="muted">Guest workspace</div><Link to="/settings" onClick={() => setProfile(false)}>Settings</Link></div>}
      </div>
    </div>
  </header>
}

export default function AppLayout() {
  const location = useLocation()
  const [theme, setTheme] = useState(() => localStorage.getItem('tq-theme') === 'light' ? 'light' : 'dark')
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('tq-sidebar') === 'collapsed')
  const [openAt, setOpenAt] = useState(null)
  const open = openAt === location.key
  const { active } = usePaper()
  const market = useResource(getOverview, !active)
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem('tq-theme', next)
    setTheme(next)
  }
  function toggleSidebar() {
    localStorage.setItem('tq-sidebar', collapsed ? 'expanded' : 'collapsed')
    setCollapsed(!collapsed)
  }
  return <div className={`shell ${collapsed ? 'collapsed' : ''}`} onKeyDown={(event) => { if (event.key === 'Escape') setOpenAt(null) }}>
    {open && <button className="nav-backdrop" aria-label="Close navigation" onClick={() => setOpenAt(null)} />}
    <Sidebar collapsed={collapsed} open={open} toggle={toggleSidebar} close={() => setOpenAt(null)} />
    <div className="workspace">
      <Navbar theme={theme} toggle={toggleTheme} open={() => setOpenAt(location.key)} isOpen={open} marketStatus={active ? 'Historical replay' : market.data?.marketStatus} />
      <main className="content"><ReplayBanner /><Outlet context={market} /></main>
    </div>
  </div>
}
