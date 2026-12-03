import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function Layout() {
  const { user, logout } = useAuth();

  const navItems = [
    { to: '/entities', label: 'Identities', show: true },
    { to: '/servers', label: 'Server access', show: true },
    { to: '/tools', label: 'Tools', show: true },
    { to: '/config-doctor', label: 'Connection check', show: true },
    { to: '/operator', label: 'Operator', show: user?.is_operator },
  ];

  const avatarUrl = user?.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`
    : null;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Site header */}
      <div className="bg-bg-surface border-b border-border/50 px-6 py-4 text-center">
        <Link to="/"><span className="text-2xl font-bold text-text-primary hover:opacity-80 transition-opacity">✦ Ashwire</span></Link>
      </div>

      {/* Navigation bar */}
      <header className="bg-bg-surface border-b border-border px-6 py-2 flex items-center gap-4 overflow-x-auto">
        <nav className="flex items-center gap-1 flex-shrink-0">
          <Link to="/" className="px-2 py-1 hover:opacity-80 transition-opacity">
            <span className="text-sm font-semibold text-text-primary">Dashboard</span>
          </Link>
          <div className="w-px h-4 bg-border/50 mx-1" />
          {navItems.filter(n => n.show).map(n => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) =>
                `px-3 py-1.5 rounded text-sm whitespace-nowrap transition-colors ${
                  isActive
                    ? 'bg-accent/15 text-accent'
                    : 'text-text-muted hover:text-text-primary hover:bg-bg-card'
                }`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-3 flex-shrink-0 ml-auto">
          {avatarUrl && (
            <img src={avatarUrl} alt="" className="w-7 h-7 rounded-full" />
          )}
          <span className="text-sm text-text-muted whitespace-nowrap">{user?.username}</span>
          <button
            onClick={logout}
            className="text-xs text-text-muted hover:text-danger transition-colors whitespace-nowrap"
          >
            Logout
          </button>
        </div>
      </header>

      {/* Content */}
      <main className="flex-1 p-6 max-w-6xl mx-auto w-full">
        <Outlet />
      </main>

      {/* Footer */}
      <footer className="px-6 py-6 border-t border-border/30">
        <div className="flex flex-col items-center justify-center gap-2">
          <p className="text-[10px] text-text-muted/60">Ashwire · AGPL-3.0 · <a href="https://github.com/SolanceLab/arachne-discord-mcp" className="underline">Arachne foundation</a></p>
        </div>
      </footer>
    </div>
  );
}
