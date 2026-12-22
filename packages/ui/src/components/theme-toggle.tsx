import { MoonIcon, SunIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { SidebarMenuButton } from '@/components/ui/sidebar';

/**
 * The desktop app's one-click theme switch, at the bottom of the sidebar: a moon in light mode, a sun in dark mode. It sets the
 * explicit opposite of the look on screen (also from System). Settings > General still offers System.
 */
export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const label = dark ? 'Light mode' : 'Dark mode';
  return (
    <SidebarMenuButton
      tooltip={label}
      aria-label={label}
      onClick={() => setTheme(dark ? 'light' : 'dark')}
    >
      {dark ? <SunIcon /> : <MoonIcon />}
      <span>{label}</span>
    </SidebarMenuButton>
  );
}
