import registry from "../../../shared/providers.json";

export interface ModelDef { id: string; label: string; strengths: string[] }
export interface ProviderDef {
  id: string; name: string; keyUrl: string; supportsModelList: boolean; speed: number; quality: number;
  models: ModelDef[]; note?: string; privacy?: string; extraFields?: { key: string; label: string; placeholder: string }[];
}
export const PROVIDER_DEFS = registry.providers as unknown as ProviderDef[];
export const TASK_TYPES = registry.taskTypes as string[];
import type { ProviderRow } from "./types";

/** Providers the user added themselves (any OpenAI-compatible endpoint). Filled from the database rows. */
const customCache = new Map<string, ProviderDef>();
export const isCustomId = (id: string | null | undefined) => /^custom_[a-z0-9]{3,24}$/.test(id ?? "");
export function defFromRow(row: ProviderRow): ProviderDef | null {
  const c = row.settings?.custom;
  if (!isCustomId(row.provider) || !c) return null;
  const all = ["general", "planning", "coding", "research", "summarization"];
  return { id: row.provider, name: c.name, keyUrl: c.baseUrl, supportsModelList: true, speed: 3, quality: 3,
    models: c.models.map((m) => ({ id: m, label: m, strengths: all })), note: `Custom endpoint: ${c.baseUrl}` };
}
export function rememberProviders(rows: ProviderRow[] | null | undefined) {
  for (const r of rows ?? []) { const d = defFromRow(r); if (d) customCache.set(d.id, d); }
}
export const findDef = (id: string | null | undefined) => PROVIDER_DEFS.find((p) => p.id === id) ?? (id ? customCache.get(id) : undefined);
export const providerName = (id: string | null | undefined) =>
  findDef(id)?.name ?? (isCustomId(id) ? `Custom: ${id!.slice(7, -4) || "model"}` : id) ?? "Auto";

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—");
export function fmtBytes(n: number | null | undefined): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"]; let i = 0; let v = n;
  while (v >= 1024 && i < 3) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 && i ? 1 : 0)} ${u[i]}`;
}
export function duration(a: string | null, b: string | null): string {
  if (!a) return "—";
  const s = Math.round(((b ? new Date(b).getTime() : Date.now()) - new Date(a).getTime()) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
export const ACTIVE = ["queued", "planning", "running"];
export const IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"];
export const VIDEO_EXT = ["mp4", "mov", "webm", "mkv", "m4v", "avi"];
export const AUDIO_EXT = ["mp3", "wav", "m4a", "ogg", "aac", "flac"];
export const MODEL_EXT = ["glb", "gltf", "stl", "obj", "ply"];                       // 3D models
export const OTHER_EXT = ["pptx", "xml", "log", "ini", "toml", "rtf", "gz", "tar", "7z", "rar", "apk", "bin", "dat", "svg", "epub", "db", "sqlite"];   // only looked inside, never run
export const MEDIA_EXT = [...IMAGE_EXT, ...VIDEO_EXT, ...AUDIO_EXT, ...MODEL_EXT, ...OTHER_EXT];   // all of these may be up to 50 MB
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
export const ALLOWED_EXT = ["pdf", "docx", "xlsx", "csv", "txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "html", "css", "yml", "yaml", "sql", "zip", ...MEDIA_EXT];
export const TEXT_EXT = ["txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "csv", "html", "css", "yml", "yaml", "sql"];
export const extOf = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");
export function validateUpload(f: File): string | null {
  if (!ALLOWED_EXT.includes(extOf(f.name))) return `.${extOf(f.name) || "?"} files are not supported.`;
  if (MEDIA_EXT.includes(extOf(f.name))) { if (f.size > MAX_MEDIA_BYTES) return "Photos, videos, audio and 3D files must be 50 MB or smaller."; }
  else if (f.size > 10 * 1024 * 1024) return "Documents must be 10 MB or smaller.";
  if (f.size === 0) return "That file is empty.";
  return null;
}
export const looksSecret = (t: string) =>
  /(sk|gsk|hf|csk|AIza)[-_A-Za-z0-9]{16,}|Bearer\s+\S{12,}|(password|passwd|api[ _-]?key|secret|token)\s*(is|=|:)/i.test(t) || /\b[A-Za-z0-9+/_-]{40,}\b/.test(t);

