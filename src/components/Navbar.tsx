"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { DRAWER_STATE_EVENT, DRAWER_TOGGLE_EVENT } from '@/lib/useMobileDrawer';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOut } from 'next-auth/react';
import { FiMenu, FiX } from 'react-icons/fi';
import styles from './Navbar.module.css';
import ThemeToggle from './ThemeToggle';
import MobileBackButton from './MobileBackButton';

const NAVBAR_IDLE_HIDE_MS = 3200;
const SCROLL_DELTA_THRESHOLD = 6;
const TOP_PIN_THRESHOLD = 20;

export default function Navbar() {
  const pathname = usePathname();
  const [openMenuPathname, setOpenMenuPathname] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [hiddenOnPath, setHiddenOnPath] = useState<string | null>(null);

  const lastScrollYRef = useRef(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInteractingRef = useRef(false);

  const isMobileMenuOpen = openMenuPathname === pathname;
  const menuShowsOpen = isMobileMenuOpen || drawerOpen;
  const isNavbarHidden = !menuShowsOpen && hiddenOnPath === pathname;

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleAutoHide = useCallback(() => {
    clearIdleTimer();
    if (menuShowsOpen || isInteractingRef.current) return;
    if (typeof window === 'undefined' || window.scrollY <= TOP_PIN_THRESHOLD) return;

    idleTimerRef.current = setTimeout(() => {
      if (!menuShowsOpen && !isInteractingRef.current && window.scrollY > TOP_PIN_THRESHOLD) {
        setHiddenOnPath(pathname);
      }
    }, NAVBAR_IDLE_HIDE_MS);
  }, [clearIdleTimer, menuShowsOpen, pathname]);

  // Mirror the portal sidebar drawer state so the hamburger shows X while it is open.
  useEffect(() => {
    const onState = (e: Event) => setDrawerOpen(Boolean((e as CustomEvent).detail?.open));
    window.addEventListener(DRAWER_STATE_EVENT, onState);
    return () => window.removeEventListener(DRAWER_STATE_EVENT, onState);
  }, []);

  // Pause auto-hide while mobile menu or portal drawer is open; resume when closed.
  useEffect(() => {
    lastScrollYRef.current = Math.max(0, window.scrollY);
    if (menuShowsOpen) {
      clearIdleTimer();
    } else if (window.scrollY > TOP_PIN_THRESHOLD) {
      scheduleAutoHide();
    }
  }, [pathname, menuShowsOpen, clearIdleTimer, scheduleAutoHide]);

  // Hide on upward scroll, show on downward scroll, and auto-hide after inactivity.
  useEffect(() => {
    lastScrollYRef.current = Math.max(0, window.scrollY);

    const handleScroll = () => {
      const currentY = Math.max(0, window.scrollY);
      if (currentY <= TOP_PIN_THRESHOLD) {
        lastScrollYRef.current = currentY;
        clearIdleTimer();
        setHiddenOnPath(null);
        return;
      }

      const delta = currentY - lastScrollYRef.current;
      if (Math.abs(delta) < SCROLL_DELTA_THRESHOLD) return;
      lastScrollYRef.current = currentY;

      if (menuShowsOpen) {
        clearIdleTimer();
        setHiddenOnPath(null);
        return;
      }

      if (delta > 0) {
        setHiddenOnPath(null);
        scheduleAutoHide();
      } else {
        clearIdleTimer();
        setHiddenOnPath(pathname);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      clearIdleTimer();
    };
  }, [pathname, menuShowsOpen, clearIdleTimer, scheduleAutoHide]);

  const isPortal = pathname?.startsWith('/portal/') && 
                   !pathname.includes('/login') && 
                   !pathname.includes('/register') &&
                   !pathname.includes('/staff-invite') &&
                   !pathname.includes('/reset-password') &&
                   !pathname.includes('/forgot-password');

  // On portal pages the (left) hamburger toggles the page's sidebar; if the page has
  // no sidebar it falls back to the public links menu.
  const toggleMenu = () => {
    if (isPortal) {
      const detail = { handled: false };
      window.dispatchEvent(new CustomEvent(DRAWER_TOGGLE_EVENT, { detail }));
      if (detail.handled) return;
    }
    setOpenMenuPathname(isMobileMenuOpen ? null : pathname);
  };
  const closeMenu = () => setOpenMenuPathname(null);

  return (
    <nav
      className={`${styles.navbar} ${isNavbarHidden ? styles.navbarHidden : ''}`}
      onMouseEnter={() => {
        isInteractingRef.current = true;
        clearIdleTimer();
      }}
      onMouseLeave={() => {
        isInteractingRef.current = false;
        scheduleAutoHide();
      }}
      onFocusCapture={() => {
        isInteractingRef.current = true;
        clearIdleTimer();
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          isInteractingRef.current = false;
          scheduleAutoHide();
        }
      }}
    >
      <div className={`container ${styles.navContainer}`}>
        <div className={styles.navLeft}>
          <button className={styles.hamburgerBtn} onClick={toggleMenu} aria-label={menuShowsOpen ? "Close menu" : "Open menu"} aria-expanded={menuShowsOpen}>
            {menuShowsOpen ? <FiX size={20} /> : <FiMenu size={20} />}
          </button>
          <MobileBackButton />
          <Link href="/" onClick={closeMenu} className={styles.logoLink}>
            <img src="/logo.jpg" alt="Word of Faith Schools" className={styles.logoImg} />
            <span className="logo-text" style={{ fontWeight: "bold", color: "var(--text-heading)" }}>Word of Faith Schools</span>
          </Link>
        </div>
        <div className={styles.navRight}>
          <div className={styles.navLinksDesktop}>
            <Link href="/about">About Us</Link>
            <Link href="/academics">Academics</Link>
            <Link href="/admissions">Admissions</Link>
            <Link href="/gallery">Gallery</Link>
            <Link href="/news">News</Link>
            <Link href="/contact">Contact</Link>
          </div>
          <ThemeToggle />
          {isPortal ? (
            <button 
              onClick={() => { closeMenu(); signOut({ callbackUrl: '/portal/login' }); }} 
              className="btn btn-secondary portal-btn-mobile" 
            >
              Log Out
            </button>
          ) : (
            <Link href="/portal/login" onClick={closeMenu} className="btn btn-secondary portal-btn-mobile">
              Portal
            </Link>
          )}
        </div>
      </div>

      {/* Mobile Off-Canvas Menu */}
      <div className={`${styles.mobileMenuOverlay} ${isMobileMenuOpen ? styles.open : ''}`}>
        <div className={styles.mobileMenuContent}>
          <Link href="/" onClick={closeMenu} className={styles.mobileNavLink}>Home</Link>
          <Link href="/about" onClick={closeMenu} className={styles.mobileNavLink}>About Us</Link>
          <Link href="/academics" onClick={closeMenu} className={styles.mobileNavLink}>Academics</Link>
          <Link href="/admissions" onClick={closeMenu} className={styles.mobileNavLink}>Admissions</Link>
          <Link href="/gallery" onClick={closeMenu} className={styles.mobileNavLink}>Gallery</Link>
          <Link href="/news" onClick={closeMenu} className={styles.mobileNavLink}>News</Link>
          <Link href="/contact" onClick={closeMenu} className={styles.mobileNavLink}>Contact</Link>
        </div>
      </div>
    </nav>
  );
}
