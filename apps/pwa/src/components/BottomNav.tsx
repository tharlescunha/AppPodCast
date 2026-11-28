import { NavLink } from 'react-router-dom';
import { DownloadIcon, HomeIcon, LibraryIcon, SettingsIcon } from './Icons';

const items = [
  { to: '/', label: 'Início', icon: <HomeIcon />, end: true },
  { to: '/biblioteca', label: 'Biblioteca', icon: <LibraryIcon />, end: false },
  { to: '/downloads', label: 'Downloads', icon: <DownloadIcon />, end: false },
  { to: '/ajustes', label: 'Ajustes', icon: <SettingsIcon />, end: false },
];

export function BottomNav() {
  return (
    <nav className="bottom-nav" aria-label="Principal">
      {items.map((i) => (
        <NavLink
          key={i.to}
          to={i.to}
          end={i.end}
          className={({ isActive }) => (isActive ? 'nav-item active' : 'nav-item')}
        >
          {i.icon}
          <span>{i.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
