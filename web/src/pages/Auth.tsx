import { useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "../lib/supabase";
import { Logo } from "../components/Layout";

export default function Auth() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try {
      if (mode === "in") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        if (password.length < 8) throw new Error("Use at least 8 characters for the password.");
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.session) setMsg({ ok: true, text: "Check your email to confirm your account, then sign in." });
      }
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Could not sign in." });
    } finally { setBusy(false); }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-6" style={{ background: "radial-gradient(900px 400px at 50% -10%, var(--accent-soft), transparent)" }}>
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center"><Logo size={44} />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">Agent OS</h1>
          <p className="muted mt-1">Your personal autonomous AI agent</p></div>
        <form onSubmit={submit} className="card space-y-4 p-6">
          <div><label className="lbl" htmlFor="em">Email</label><input id="em" className="input" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="pw">Password</label><input id="pw" className="input" type="password" required minLength={mode === "up" ? 8 : 1}
            autoComplete={mode === "in" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          {msg && <p className="text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--err)" }} role="alert">{msg.text}</p>}
          <button className="btn btn-primary w-full" disabled={busy}>{busy && <Loader2 size={14} className="animate-spin" />}{mode === "in" ? "Sign in" : "Create account"}</button>
          <p className="muted text-center text-sm">
            {mode === "in" ? "New here?" : "Already have an account?"}{" "}
            <button type="button" className="underline" style={{ color: "var(--accent)" }} onClick={() => { setMode(mode === "in" ? "up" : "in"); setMsg(null); }}>
              {mode === "in" ? "Create an account" : "Sign in"}</button>
          </p>
        </form>
      </div>
    </div>
  );
}
