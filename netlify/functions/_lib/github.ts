import { env, envAny } from "./env.js";

export async function dispatchWorker(taskId: string, needsBrowser: boolean, needsVideo = false): Promise<{ ok: boolean; error?: string }> {
  const owner = env("GITHUB_OWNER", false) || "KUL236";
  const repo = env("GITHUB_REPO", false) || "AI-agent-automatic-";
  const workflow = env("GITHUB_WORKFLOW_FILE", false) || "run-task.yml";
  const ref = env("GITHUB_REF", false) || "main";
  try {
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${envAny(["GITHUB_DISPATCH_TOKEN", "GITHUB_TOKEN"])}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "agent-os",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref, inputs: { task_id: taskId, needs_browser: needsBrowser ? "true" : "false", needs_video: needsVideo ? "true" : "false" } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 204) return { ok: true };
    const hint =
      res.status === 404 ? "Workflow or repository not found (check GITHUB_OWNER, GITHUB_REPO and that run-task.yml is on the main branch)."
      : res.status === 401 || res.status === 403 ? "GitHub rejected the token (needs Actions: write on this repository)."
      : res.status === 422 ? "Workflow has no workflow_dispatch trigger or the branch name is wrong (GITHUB_REF)."
      : `GitHub returned ${res.status}.`;
    return { ok: false, error: hint };
  } catch {
    return { ok: false, error: "Could not reach GitHub." };
  }
}
