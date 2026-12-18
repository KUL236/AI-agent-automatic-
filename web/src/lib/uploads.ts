import { supabase } from "./supabase";
import { validateUpload } from "./util";

export interface Uploaded { id: string; name: string; size: number }

/** Upload one file to the user's private storage and register it in the files table. Throws a readable Error on any problem. */
export async function uploadAttachment(userId: string, f: File): Promise<Uploaded> {
  const bad = validateUpload(f);
  if (bad) throw new Error(`${f.name}: ${bad}`);
  const safe = f.name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-100);
  const path = `${userId}/uploads/${crypto.randomUUID()}-${safe}`;
  const up = await supabase.storage.from("user-files").upload(path, f, { contentType: f.type || "application/octet-stream" });
  if (up.error) throw new Error(`${f.name}: ${up.error.message}`);
  const ins = await supabase.from("files").insert({ user_id: userId, name: f.name.slice(0, 200), storage_path: path, mime_type: f.type || null, size_bytes: f.size, kind: "upload" }).select("id").single();
  if (ins.error || !ins.data) { await supabase.storage.from("user-files").remove([path]); throw new Error(ins.error?.message ?? "Could not save the file."); }
  return { id: ins.data.id as string, name: f.name, size: f.size };
}
