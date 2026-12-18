import { useEffect, useRef, useState, type ComponentType } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  Bot, Brain, CalendarClock, Cpu, Plug, FolderOpen, Globe, History, LayoutDashboard, ListChecks, LogOut, Menu, MessageSquare,
  Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, Workflow, X,
} from "lucide-react";
import { useActiveCount, useAuth } from "../lib/hooks";
import { NeuralField } from "./Neural";
import { PixiIcon } from "./Pixi";

type NavIcon = ComponentType<{ size?: number | string; className?: string }>;
const NAV: { to: string; label: string; icon: NavIcon }[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/chat", label: "AI Chat", icon: MessageSquare },
  { to: "/voice", label: "Pixi (Voice)", icon: PixiIcon },
  { to: "/tasks", label: "Agent Tasks", icon: ListChecks },
  { to: "/research", label: "Research", icon: Search },
  { to: "/browser", label: "Browser Automation", icon: Globe },
  { to: "/files", label: "File Manager", icon: FolderOpen },
  { to: "/memory", label: "Memory", icon: Brain },
  { to: "/workflows", label: "Workflows", icon: Workflow },
  { to: "/schedules", label: "Autopilot", icon: CalendarClock },
  { to: "/connections", label: "Connected Accounts", icon: Plug },
  { to: "/providers", label: "Models & Providers", icon: Cpu },
  { to: "/history", label: "Task History", icon: History },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--raised)" stroke="var(--line)" />
      <path d="M9 22l7-12 7 12" stroke="var(--accent)" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="19" r="2" fill="var(--accent)" />
    </svg>
  );
}

function NavList({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  return (
    <nav className="flex flex-col gap-1 px-3" aria-label="Main">
      {NAV.map(({ to, label, icon: Icon }) => (
        <NavLink key={to} to={to} end={to === "/"} onClick={onNavigate} title={collapsed ? label : undefined}
          className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`}>
          <Icon size={18} className="shrink-0" />
          {!collapsed && <span className="truncate">{label}</span>}
        </NavLink>
      ))}
    </nav>
  );
}

export default function Layout() {
  const { profile, setTheme, signOut, session } = useAuth();
  const [collapsed, setCollapsed] = useState(localStorage.getItem("sidebar") === "1");
  const [drawer, setDrawer] = useState(false);
  const loc = useLocation();
  const swipe = useRef<number | null>(null);
  const [typing, setTyping] = useState(false);   // hide the bottom tabs while the on-screen keyboard is open
  const running = useActiveCount(true);
  const isChat = loc.pathname.startsWith("/chat");
  const dark = (profile?.theme ?? document.documentElement.dataset.theme) !== "light";

  // Close the menu on navigation, on Escape, when the screen becomes wide, and keep the page behind it from scrolling.
  useEffect(() => { setDrawer(false); }, [loc.pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDrawer(false); };
    const mq = window.matchMedia("(min-width: 1024px)");
    const onMq = () => { if (mq.matches) setDrawer(false); };
    window.addEventListener("keydown", onKey); mq.addEventListener("change", onMq);
    return () => { window.removeEventListener("keydown", onKey); mq.removeEventListener("change", onMq); };
  }, []);
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
    const on = (e: FocusEvent) => { if (isField(e.target)) setTyping(true); };
    const off = () => setTyping(false);
    document.addEventListener("focusin", on); document.addEventListener("focusout", off);
    return () => { document.removeEventListener("focusin", on); document.removeEventListener("focusout", off); };
  }, []);
  useEffect(() => { document.body.style.overflow = drawer ? "hidden" : ""; return () => { document.body.style.overflow = ""; }; }, [drawer]);

  const toggle = () => { const v = !collapsed; setCollapsed(v); localStorage.setItem("sidebar", v ? "1" : "0"); };
  const footer = (c: boolean) => (
    <div className="mt-auto space-y-1 p-3" style={{ borderTop: "1px solid var(--line-soft)" }}>
      <button className="nav-item" onClick={() => setTheme(dark ? "light" : "dark")} title="Switch theme">
        {dark ? <Sun size={18} /> : <Moon size={18} />}{!c && <span>{dark ? "Light theme" : "Dark theme"}</span>}
      </button>
      <button className="nav-item" onClick={signOut} title="Sign out"><LogOut size={18} />{!c && <span className="truncate">Sign out</span>}</button>
      {!c && <p className="faint truncate px-3 pt-1 text-xs">{session?.user.email}</p>}
    </div>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden shrink-0 flex-col lg:flex" style={{ width: collapsed ? 68 : 252, background: "var(--surface)", borderRight: "1px solid var(--line)", transition: "width .2s" }}>
        <div className="flex h-16 items-center gap-3 px-4">
          <Logo />{!collapsed && <span className="text-[15px] font-semibold tracking-tight">Agent OS</span>}{!collapsed && running > 0 && <span className="chip-live"><span className="dot pulse" />{running} live</span>}
          <button type="button" className="btn btn-ghost btn-icon btn-sm ml-auto" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <NavList collapsed={collapsed} />
        {footer(collapsed)}
      </aside>

      {/* Phone / tablet menu. Always mounted and driven by plain CSS, so it can never get stuck open. */}
      <div className={`drawer-wrap lg:hidden ${drawer ? "open" : ""}`} aria-hidden={!drawer}>
        <div className="drawer-backdrop" onClick={() => setDrawer(false)} />
        <aside className="drawer-panel" role="dialog" aria-modal="true" aria-label="Menu"
          onTouchStart={(e) => { swipe.current = e.touches[0].clientX; }}
          onTouchEnd={(e) => { if (swipe.current !== null && swipe.current - e.changedTouches[0].clientX > 60) setDrawer(false); swipe.current = null; }}>
          <div className="flex h-16 shrink-0 items-center gap-3 px-4"><Logo /><span className="font-semibold">Agent OS</span>
            <button type="button" className="btn btn-icon ml-auto" onClick={() => setDrawer(false)} aria-label="Close menu"><X size={20} /></button></div>
          <NavList collapsed={false} onNavigate={() => setDrawer(false)} />
          {footer(false)}
        </aside>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-header flex h-auto min-h-14 items-center gap-3 px-4 lg:hidden" style={{ borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
          <button type="button" className="btn btn-ghost btn-icon" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu size={18} /></button>
          <Bot size={18} style={{ color: "var(--accent)" }} /><span className="font-semibold">Agent OS</span>
        </header>
        <main className={`relative min-h-0 flex-1 ${isChat ? "overflow-hidden" : "overflow-y-auto"}`}>
          {!isChat && <div className="pointer-events-none fixed inset-y-0 right-0 hidden lg:block" style={{ left: collapsed ? 68 : 252 }}><NeuralField intensity={Math.min(1, running / 2)} opacity={0.5} /></div>}
          <div className={isChat ? "h-full" : "relative mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8"}><Outlet /></div>
        </main>
        {!typing && (
          <nav className="bottom-nav lg:hidden" aria-label="Quick tabs">
            <NavLink to="/" end className={({ isActive }) => `tab ${isActive ? "active" : ""}`}><LayoutDashboard size={22} /><span>Home</span></NavLink>
            <NavLink to="/chat" className={({ isActive }) => `tab ${isActive ? "active" : ""}`}><MessageSquare size={22} /><span>Chat</span></NavLink>
            <NavLink to="/voice" className={({ isActive }) => `tab tab-pixi ${isActive ? "active" : ""}`} aria-label="Pixi"><span className="bubble"><PixiIcon size={38} className="pixi-icon" /></span><span>Pixi</span></NavLink>
            <NavLink to="/tasks" className={({ isActive }) => `tab ${isActive ? "active" : ""}`}><ListChecks size={22} /><span>Tasks</span></NavLink>
            <button type="button" className="tab" onClick={() => setDrawer(true)} aria-label="More menu"><Menu size={22} /><span>More</span></button>
          </nav>)}
      </div>
    </div>
  );
}
