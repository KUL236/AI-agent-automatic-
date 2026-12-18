import { ListChecks } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useQuery } from "../lib/hooks";
import type { Task } from "../lib/types";
import { ACTIVE } from "../lib/util";
import { EmptyState, ErrorState, PageHeader, SkeletonList } from "../components/ui";
import { NewTaskForm, TaskRow } from "../components/tasks";

export default function Tasks() {
  const q = useQuery<Task[]>(async () => {
    const { data, error } = await supabase.from("tasks").select("*").order("created_at", { ascending: false }).limit(30);
    if (error) throw new Error(error.message);
    return (data ?? []) as Task[];
  }, [], 4000);
  const active = (q.data ?? []).filter((t) => ACTIVE.includes(t.status) || t.status === "waiting_for_approval");
  const recent = (q.data ?? []).filter((t) => !active.includes(t));
  return (
    <>
      <PageHeader title="Agent Tasks" subtitle="Give the agent a goal. It plans, runs on GitHub Actions, saves progress, and shows every step." />
      <div className="card mb-6 p-4"><NewTaskForm onCreated={() => q.reload()} /></div>
      {q.error && <ErrorState message={q.error} onRetry={q.reload} />}
      {q.loading && <SkeletonList />}
      {!q.loading && !q.error && (q.data ?? []).length === 0 && <div className="card"><EmptyState icon={<ListChecks size={22} />} title="No tasks yet" text="Describe a task above and press Run task." /></div>}
      {active.length > 0 && <section className="mb-6"><h2 className="muted mb-2 text-xs font-medium uppercase tracking-wider">Active</h2><div className="card-flat p-1">{active.map((t) => <TaskRow key={t.id} t={t} />)}</div></section>}
      {recent.length > 0 && <section><h2 className="muted mb-2 text-xs font-medium uppercase tracking-wider">Recent</h2><div className="card-flat p-1">{recent.map((t) => <TaskRow key={t.id} t={t} />)}</div></section>}
    </>
  );
}
