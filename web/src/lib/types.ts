export type TaskStatus = "queued" | "planning" | "running" | "waiting_for_approval" | "completed" | "failed" | "cancelled";
export interface Task {
  id: string; title: string; instruction: string; status: TaskStatus; progress: number; mode: string;
  provider: string | null; model: string | null; plan: { title: string; tool: string }[] | null;
  checkpoint: { inflight_write?: { position: number }; autopilot?: { name?: string }; pending_approval?: { position: number; summary: string; hash?: string; payload?: { service: string; action: string; preview: Record<string, string> } } } | null;
  result: string | null; error: string | null; cancel_requested: boolean; attempt: number; max_attempts: number; auto_retries: number;
  started_at: string | null; completed_at: string | null; created_at: string; updated_at: string;
  evaluation: { score?: number; completed?: boolean; issues?: string[]; checks?: string[] } | null;
}
export interface TaskStep { id: string; position: number; title: string; status: string; tool: string | null; input: Record<string, unknown> | null; output: Record<string, unknown> | null; started_at: string | null; finished_at: string | null }
export interface TaskLog { id: number; task_id: string; level: string; message: string; created_at: string }
export interface FileRow { id: string; task_id: string | null; name: string; storage_path: string; mime_type: string | null; size_bytes: number | null; kind: "upload" | "generated"; created_at: string }
export interface Memory { id: string; category: string; content: string; source: string | null; verified: boolean; created_at: string; updated_at: string }
export interface Workflow { id: string; name: string; description: string | null; definition: { instruction?: string; mode?: string }; enabled: boolean; created_at: string }
export interface ProviderRow {
  id: string; provider: string; enabled: boolean; priority: number; key_hint: string | null;
  status: "untested" | "connected" | "failed" | "rate_limited"; last_tested_at: string | null; last_error: string | null;
  settings: { accountId?: string; models?: Record<string, string>; custom?: { name: string; baseUrl: string; models: string[] } };
}
export interface Usage { provider: string; model: string | null; tokens_in: number | null; tokens_out: number | null; latency_ms: number | null; success: boolean; created_at: string }
export interface Conversation { id: string; title: string; provider: string | null; model: string | null; updated_at: string; task_id?: string | null }
export interface ChatMessage { id: string; role: "user" | "assistant" | "system"; content: string; provider?: string | null; model?: string | null }
export interface Proposal { id: string; kind: string; title: string; description: string; suggested_text: string | null; target: string | null; status: string; created_at: string }
export interface PromptVersion { id: string; name: string; version: number; content: string; active: boolean; note: string | null; created_at: string }

export interface ConnectedAccount { id: string; service: "gmail" | "youtube" | "instagram"; account_label: string | null; scopes: string[]; allow_write: boolean; status: "active" | "needs_reauth"; token_expires_at: string | null; last_error: string | null; connected_at: string }
export interface AccountAction { id: number; task_id: string | null; service: string; action: string; is_write: boolean; status: "ok" | "error" | "rejected" | "blocked"; summary: string | null; created_at: string }

export interface Schedule {
  id: string; name: string; enabled: boolean; time_of_day: string; timezone: string; days: number[];
  config: { prompt?: string; language?: string; seconds?: number; provider?: string; model?: string };
  outputs: { youtube?: { enabled?: boolean; privacy?: string }; instagram?: { enabled?: boolean } };
  publish_permission: { accepted_at?: string } | null; next_run_at: string | null; last_run_at: string | null; last_task_id: string | null;
  last_status: string | null; consecutive_failures: number; paused_reason: string | null;
}
export interface ScheduleRun { id: string; schedule_id: string; task_id: string | null; title: string | null; status: string; error: string | null; trigger: string; created_at: string }

export interface FreeModel {
  id: string; name: string; provider: string; rank: number; score: number; context: number | null; maxOutput: number | null;
  tools: boolean; vision: boolean; dataUse: "no-training" | "may-train" | "unknown"; retentionDays: number | null;
  rateLimit: string | null; health: string | null; servedBy: string[]; source: string | null;
}
export interface FreeModelList { updatedAt: string | null; total: number; models: FreeModel[]; stale?: boolean }
