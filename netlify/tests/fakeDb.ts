/** Tiny in-memory stand-in for the Supabase query builder (only what the functions use). */
type Row = Record<string, any>;
type Result = { data: any; error: { message: string } | null; count?: number | null };

export class FakeDb {
  t: Record<string, Row[]> = {};
  storage = { from: () => ({ remove: async () => ({}) }) };
  seed(table: string, ...rows: Row[]) { (this.t[table] ??= []).push(...rows.map((r) => ({ ...r }))); return this; }
  rows(table: string) { return this.t[table] ?? []; }
  from(name: string) { return new Query(this, name); }
  auth = { getUser: async () => ({ data: { user: { id: "u1" } }, error: null }) };
}

import { randomUUID } from "node:crypto";
class Query implements PromiseLike<Result> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private filters: ((r: Row) => boolean)[] = [];
  private payload: any; private conflict?: string;
  private returning = false; private head = false; private wantCount = false; private one: "single" | "maybe" | null = null;
  private lim = Infinity; private ord?: { col: string; asc: boolean };
  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) { this.returning = true; if (opts?.count) this.wantCount = true; if (opts?.head) this.head = true; return this; }
  insert(rows: Row | Row[]) { this.op = "insert"; this.payload = rows; return this; }
  upsert(rows: Row | Row[], opts?: { onConflict?: string }) { this.op = "upsert"; this.payload = rows; this.conflict = opts?.onConflict; return this; }
  update(patch: Row) { this.op = "update"; this.payload = patch; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c: string, v: any) { this.filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: any) { this.filters.push((r) => r[c] !== v); return this; }
  like(c: string, pat: string) {
    const re = new RegExp("^" + pat.replace(/[.*+?^${}()|[\]\\]/g, (m) => (m === "\\" ? m : "\\" + m)).replace(/\\_/g, "_").replace(/%/g, ".*") + "$");
    this.filters.push((r) => typeof r[c] === "string" && re.test(r[c])); return this;
  }
  in(c: string, vs: any[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
  lt(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] < v); return this; }
  lte(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] <= v); return this; }
  gte(c: string, v: any) { this.filters.push((r) => r[c] != null && r[c] >= v); return this; }
  order(col: string, o?: { ascending?: boolean }) { this.ord = { col, asc: o?.ascending !== false }; return this; }
  limit(k: number) { this.lim = k; return this; }
  single() { this.one = "single"; return this; }
  maybeSingle() { this.one = "maybe"; return this; }

  private run(): Result {
    const rows = (this.db.t[this.table] ??= []);
    const match = () => rows.filter((r) => this.filters.every((f) => f(r)));
    let out: Row[] = [];
    if (this.op === "insert" || this.op === "upsert") {
      for (const p of Array.isArray(this.payload) ? this.payload : [this.payload]) {
        const keys = (this.conflict ?? "").split(",").filter(Boolean);
        const existing = this.op === "upsert" && keys.length ? rows.find((r) => keys.every((k) => r[k] === p[k])) : undefined;
        if (existing) { Object.assign(existing, p); out.push(existing); }
        else { const row = { id: p.id ?? randomUUID(), ...p }; rows.push(row); out.push(row); }
      }
    } else if (this.op === "update") { out = match(); out.forEach((r) => Object.assign(r, this.payload)); }
    else if (this.op === "delete") { out = match(); this.db.t[this.table] = rows.filter((r) => !out.includes(r)); }
    else out = match();
    if (this.ord) { const { col, asc } = this.ord; out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1)); }
    out = out.slice(0, this.lim);
    const count = this.wantCount ? out.length : null;
    if (this.head) return { data: null, error: null, count };
    if (this.op !== "select" && !this.returning) return { data: null, error: null, count };
    if (this.one === "single") return out[0] ? { data: out[0], error: null, count } : { data: null, error: { message: "No rows" }, count };
    if (this.one === "maybe") return { data: out[0] ?? null, error: null, count };
    return { data: out.map((r) => ({ ...r })), error: null, count };
  }
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    try { return Promise.resolve(this.run()).then(ok, bad); } catch (e) { return Promise.reject(e).then(ok, bad); }
  }
}
