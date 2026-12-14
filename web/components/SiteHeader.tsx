'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const NAV_LINKS = [
  { href: '/', label: 'Map' },
  { href: '/trends', label: 'Trends' },
  { href: '/home-value-model', label: 'Home Prices' },
  { href: '/score-drivers', label: 'Drivers' },
  { href: '/about', label: 'Methods & Data' },
] as const;

export default function SiteHeader() {
  const pathname = usePathname();
  return (
    <header className="site-header">
      <Link href="/" className="brand-title">
        Twin Cities Living Quality Map
      </Link>
      <nav className="site-nav" aria-label="Primary">
        {NAV_LINKS.map(({ href, label }) => (
          <Link
            key={href}
            href={href}
            aria-current={pathname === href ? 'page' : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
    </header>
  );
}
