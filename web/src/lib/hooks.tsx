import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";

/* ---------------- data fetching ---------------- */
export function useQuery<T>(fetcher: () => Promise<T>, deps: unknown[], pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const seq = useRef(0);

  const reload = useCallback(async (silent = true) => {
    const id = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const d = await fetchRef.current();
      if (id === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (id === seq.current) setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { setLoading(true); reload(false); /* eslint-disable-next-line */ }, deps);
  useEffect(() => {
    if (!pollMs) return;
    const t = setInterval(() => { if (!document.hidden) reload(true); }, pollMs);
    return () => clearInterval(t);
  }, [pollMs, reload]);
  return { data, loading, error, reload: () => reload(true), setData };
}

/* ---------------- auth + theme ---------------- */
interface Profile { id: string; display_name: string | null; theme: "dark" | "light"; settings: Record<string, any> }
interface AuthCtx {
  session: Session | null; loading: boolean; profile: Profile | null;
  refreshProfile: () => Promise<void>; setTheme: (t: "dark" | "light") => void; signOut: () => Promise<void>;
}
const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);

  const applyTheme = (t: string) => { document.documentElement.dataset.theme = t; localStorage.setItem("theme", t); };

  useEffect(() => {
    const saved = localStorage.getItem("theme");
    if (saved) applyTheme(saved);
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setLoading(false); });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!session) { setProfile(null); return; }
    const { data } = await supabase.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
    if (data) { setProfile(data as Profile); applyTheme(data.theme); }
  }, [session]);
  useEffect(() => { refreshProfile(); }, [refreshProfile]);

  const setTheme = (t: "dark" | "light") => {
    applyTheme(t);
    setProfile((p) => (p ? { ...p, theme: t } : p));
    if (session) supabase.from("profiles").update({ theme: t }).eq("id", session.user.id).then(() => {});
  };
  const signOut = async () => { await supabase.auth.signOut(); };
  return <Ctx.Provider value={{ session, loading, profile, refreshProfile, setTheme, signOut }}>{children}</Ctx.Provider>;
}

/* ---------------- realtime (falls back to polling when not connected) ---------------- */
export function useRealtime(table: string, filter: string | undefined, onChange: () => void, onStatus?: (live: boolean) => void) {
  const change = useRef(onChange); change.current = onChange;
  const status = useRef(onStatus); status.current = onStatus;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ch = supabase
      .channel(`rt-${table}-${filter ?? "all"}-${Math.random().toString(36).slice(2, 8)}`)
      .on("postgres_changes", { event: "*", schema: "public", table, ...(filter ? { filter } : {}) }, () => {
        if (timer) return;                                   // merge bursts of changes into one refresh
        timer = setTimeout(() => { timer = null; change.current(); }, 250);
      })
      .subscribe((s) => status.current?.(s === "SUBSCRIBED"));
    return () => { if (timer) clearTimeout(timer); supabase.removeChannel(ch); };
  }, [table, filter]);
}

/** Number of tasks running right now (live). Drives the ambient neural background and the sidebar chip. */
export function useActiveCount(enabled: boolean) {
  const [n, setN] = useState(0);
  const load = useCallback(async () => {
    const { count } = await supabase.from("tasks").select("id", { count: "exact", head: true }).in("status", ["queued", "planning", "running"]);
    setN(count ?? 0);
  }, []);
  useEffect(() => { if (enabled) load(); }, [enabled, load]);
  useEffect(() => { if (!enabled) return; const t = setInterval(() => { if (!document.hidden) load(); }, 20000); return () => clearInterval(t); }, [enabled, load]);
  useRealtime("tasks", undefined, () => { if (enabled) load(); });
  return n;
}
