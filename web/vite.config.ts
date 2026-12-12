import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env } as Record<string, string | undefined>;
  const pick = (...names: string[]) => names.map((n) => (env[n] ?? "").trim()).find(Boolean) ?? "";
  // The Supabase URL and anon/publishable key are public by design (Row Level Security protects data).
  // Accept the server-side names too, so the app works even if the VITE_ copies were left empty.
  const supabaseUrl = pick("VITE_SUPABASE_URL", "SUPABASE_URL").replace(/\s+/g, "").replace(/\/+$/, "");
  const supabaseKey = pick("VITE_SUPABASE_ANON_KEY", "SUPABASE_ANON_KEY", "VITE_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_PUBLISHABLE_KEY");

  return {
    plugins: [react(), tailwindcss()],
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(supabaseUrl),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify(supabaseKey),
    },
    server: { proxy: { "/api": "http://localhost:8888" } },
  };
});
