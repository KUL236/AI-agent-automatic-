import { useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bot, Brain, CalendarClock, Cpu, Plug, FolderOpen, Globe, History, LayoutDashboard, ListChecks, LogOut, Menu, MessageSquare,
  Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, Workflow, X,
} from "lucide-react";
import { useActiveCount, useAuth } from "../lib/hooks";
import { NeuralField } from "./Neural";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard },
  { to: "/chat", label: "AI Chat", icon: MessageSquare },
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
  const running = useActiveCount(true);
  const isChat = loc.pathname.startsWith("/chat");
  const dark = (profile?.theme ?? document.documentElement.dataset.theme) !== "light";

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
      <aside className="hidden shrink-0 flex-col md:flex" style={{ width: collapsed ? 68 : 252, background: "var(--surface)", borderRight: "1px solid var(--line)", transition: "width .2s" }}>
        <div className="flex h-16 items-center gap-3 px-4">
          <Logo />{!collapsed && <span className="text-[15px] font-semibold tracking-tight">Agent OS</span>}{!collapsed && running > 0 && <span className="chip-live"><span className="dot pulse" />{running} live</span>}
          <button className="btn btn-ghost btn-icon btn-sm ml-auto" onClick={toggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
        <NavList collapsed={collapsed} />
        {footer(collapsed)}
      </aside>

      <AnimatePresence>
        {drawer && (
          <motion.div className="fixed inset-0 z-40 md:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/60" onClick={() => setDrawer(false)} />
            <motion.aside initial={{ x: -280 }} animate={{ x: 0 }} exit={{ x: -280 }} transition={{ type: "tween", duration: 0.2 }}
              className="absolute inset-y-0 left-0 flex w-[264px] flex-col" style={{ background: "var(--surface)", borderRight: "1px solid var(--line)" }}>
              <div className="flex h-16 items-center gap-3 px-4"><Logo /><span className="font-semibold">Agent OS</span>
                <button className="btn btn-ghost btn-icon btn-sm ml-auto" onClick={() => setDrawer(false)} aria-label="Close menu"><X size={16} /></button></div>
              <NavList collapsed={false} onNavigate={() => setDrawer(false)} />
              {footer(false)}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center gap-3 px-4 md:hidden" style={{ borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
          <button className="btn btn-ghost btn-icon" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu size={18} /></button>
          <Bot size={18} style={{ color: "var(--accent)" }} /><span className="font-semibold">Agent OS</span>
        </header>
        <main className={`relative min-h-0 flex-1 ${isChat ? "overflow-hidden" : "overflow-y-auto"}`}>
          {!isChat && <div className="pointer-events-none fixed inset-y-0 right-0 hidden md:block" style={{ left: collapsed ? 68 : 252 }}><NeuralField intensity={Math.min(1, running / 2)} opacity={0.5} /></div>}
          <div className={isChat ? "h-full" : "relative mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8"}><Outlet /></div>
        </main>
      </div>
    </div>
  );
}
