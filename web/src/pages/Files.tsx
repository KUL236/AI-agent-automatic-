import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { Box, Download, FileArchive, FileAudio, FileCode2, FileSpreadsheet, FileText, FileVideo, FolderOpen, Image as ImageIcon, Loader2, Search, Trash2, Upload } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useAuth, useQuery } from "../lib/hooks";
import type { FileRow } from "../lib/types";
import { ALLOWED_EXT, AUDIO_EXT, MODEL_EXT, IMAGE_EXT, VIDEO_EXT, extOf, fmtBytes, fmtDate, validateUpload } from "../lib/util";
import { ConfirmDialog, EmptyState, ErrorState, PageHeader, Pill, SkeletonList, useToast } from "../components/ui";
import { downloadFile } from "./TaskDetail";
const Viewer3D = lazy(() => import("../components/Viewer3D"));

const icon = (n: string) => { const e = extOf(n); return MODEL_EXT.includes(e) ? Box : e === "xlsx" || e === "csv" ? FileSpreadsheet : e === "zip" ? FileArchive : IMAGE_EXT.includes(e) ? ImageIcon : VIDEO_EXT.includes(e) ? FileVideo : AUDIO_EXT.includes(e) ? FileAudio : ["py", "js", "ts", "tsx", "jsx", "html", "css", "json", "sql", "yml", "yaml"].includes(e) ? FileCode2 : FileText; };

export default function Files() {
  const { session } = useAuth();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [type, setType] = useState("all");
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [del, setDel] = useState<FileRow | null>(null);
  const [view3d, setView3d] = useState<FileRow | null>(null);
  const list = useQuery<FileRow[]>(async () => {
    const { data, error } = await supabase.from("files").select("*").order("created_at", { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data ?? []) as FileRow[];
  }, []);

  async function upload(fl: FileList | File[]) {
    setUploading(true);
    let ok = 0;
    for (const f of Array.from(fl).slice(0, 10)) {
      const bad = validateUpload(f);
      if (bad) { toast("error", `${f.name}: ${bad}`); continue; }
      const safe = f.name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-100);
      const path = `${session!.user.id}/uploads/${crypto.randomUUID()}-${safe}`;
      const up = await supabase.storage.from("user-files").upload(path, f, { contentType: f.type || "application/octet-stream" });
      if (up.error) { toast("error", `${f.name}: ${up.error.message}`); continue; }
      const ins = await supabase.from("files").insert({ user_id: session!.user.id, name: f.name.slice(0, 200), storage_path: path, mime_type: f.type || null, size_bytes: f.size, kind: "upload" });
      if (ins.error) { await supabase.storage.from("user-files").remove([path]); toast("error", ins.error.message); continue; }
      ok++;
    }
    setUploading(false);
    if (ok) { toast("success", `${ok} file${ok > 1 ? "s" : ""} uploaded.`); list.reload(); }
  }

  async function remove(f: FileRow) {
    await supabase.storage.from("user-files").remove([f.storage_path]);
    const { error } = await supabase.from("files").delete().eq("id", f.id);
    if (error) toast("error", error.message); else { toast("success", "File deleted."); list.reload(); }
    setDel(null);
  }

  const rows = useMemo(() => (list.data ?? []).filter((f) => (kind === "all" || f.kind === kind) && (type === "all" || extOf(f.name) === type) && (!q || f.name.toLowerCase().includes(q.toLowerCase()))), [list.data, q, kind, type]);
  const total = (list.data ?? []).reduce((n, f) => n + (f.size_bytes ?? 0), 0);
  const types = Array.from(new Set((list.data ?? []).map((f) => extOf(f.name)))).sort();

  return (
    <>
      <PageHeader title="File Manager" subtitle={`${(list.data ?? []).length} files · ${fmtBytes(total)} used of 1 GB (Supabase Free).`}
        actions={<button className="btn btn-primary" onClick={() => input.current?.click()} disabled={uploading}>{uploading ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}Upload</button>} />
      <input ref={input} type="file" multiple hidden accept={[...ALLOWED_EXT.map((e) => `.${e}`), "audio/*", "video/*", "image/*"].join(",")} onChange={(e) => { if (e.target.files) upload(e.target.files); e.target.value = ""; }} />
      <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); upload(e.dataTransfer.files); }}
        className="mb-5 rounded-2xl border border-dashed p-6 text-center text-sm transition-colors" style={{ borderColor: drag ? "var(--accent)" : "var(--line)", background: drag ? "var(--accent-soft)" : "transparent" }}>
        <p className="muted">Drop files here. Documents (PDF, DOCX, XLSX, CSV, TXT, code, ZIP) up to 10 MB. Photos, mp4 videos and mp3 audio up to 50 MB.</p>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_150px_150px]">
        <div className="relative"><Search size={15} className="faint absolute left-3 top-3" /><input className="input !pl-9" placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter files" /></div>
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Source"><option value="all">All files</option><option value="upload">Uploaded</option><option value="generated">Generated</option></select>
        <select className="select" value={type} onChange={(e) => setType(e.target.value)} aria-label="Type"><option value="all">All types</option>{types.map((t) => <option key={t} value={t}>.{t}</option>)}</select>
      </div>
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading ? <SkeletonList /> : rows.length === 0 ? <div className="card"><EmptyState icon={<FolderOpen size={22} />} title={(list.data ?? []).length ? "No matching files" : "No files yet"} text="Upload documents for the agent to read. Reports it creates appear here too." /></div> : (
        <div className="card-flat p-1">{rows.map((f) => { const I = icon(f.name); return (
          <div key={f.id} className="row-hover flex items-center gap-3 rounded-xl px-3 py-2.5"><I size={18} className="muted shrink-0" />
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{f.name}</p><p className="faint text-xs">{fmtBytes(f.size_bytes)} · {fmtDate(f.created_at)}</p></div>
            <Pill color={f.kind === "generated" ? "var(--accent)" : "var(--muted)"}>{f.kind}</Pill>
            {["glb", "gltf", "stl", "obj"].includes(extOf(f.name)) && <button className="btn btn-sm btn-icon" aria-label={`View ${f.name} in 3D`} onClick={() => setView3d(f)}><Box size={14} /></button>}
            <button className="btn btn-sm btn-icon" aria-label={`Download ${f.name}`} onClick={() => downloadFile(f).catch((e) => toast("error", e.message))}><Download size={14} /></button>
            <button className="btn btn-sm btn-icon btn-danger" aria-label={`Delete ${f.name}`} onClick={() => setDel(f)}><Trash2 size={14} /></button></div>); })}</div>)}
      {view3d && <Suspense fallback={null}><Viewer3D file={view3d} onClose={() => setView3d(null)} /></Suspense>}
      <ConfirmDialog open={!!del} danger title="Delete this file?" confirmLabel="Delete file" message={<>“{del?.name}” will be permanently removed.</>} onCancel={() => setDel(null)} onConfirm={() => remove(del!)} />
    </>
  );
}
