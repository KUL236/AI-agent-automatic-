"""LangGraph orchestration: prepare → plan → execute (loop) → evaluate → finalize."""
from __future__ import annotations

import json
import re
import time
from typing import Any, Literal, TypedDict

from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field, ValidationError

from .accounts import registry as acct
from .accounts.base import AccountError
from .memory import format_memories, relevant_memories, save_memories
from .runtime import Run
from .video import render
from .video.tool import make_video as _make_video
from .tools import browser as browser_tool
from .tools import code as code_tool
from .tools import files_read, files_write, media as media_tool, skills as skills_tool, threed
from .tools.net import UnsafeURL, fetch_page, wrap_untrusted
from .tools.search import web_search
from .util import extract_json, now_iso, redact, truncate

ToolName = Literal["research", "read_url", "read_files", "browser", "analyze", "write_code", "make_report", "make_spreadsheet", "account", "make_video", "inspect_media", "edit_media", "make_3d", "skill"]
RECOVERABLE = {"research", "read_url", "browser"}


class Step(BaseModel):
    title: str = Field(max_length=140)
    tool: ToolName
    args: dict[str, Any] = Field(default_factory=dict)
    needs_approval: bool = False


class Plan(BaseModel):
    steps: list[Step]


class State(TypedDict, total=False):
    plan: list[dict]
    idx: int
    results: dict[str, str]
    stop: str | None
    paused: bool
    evaluation: dict
    final: str


# ------------------------------------------------------------------ helpers
def llm(run: Run, system: str, user: str, task_type: str, max_tokens: int = 2500) -> str:
    res = run.router.complete(
        [{"role": "system", "content": system}, {"role": "user", "content": user}],
        task_type=task_type, max_tokens=max_tokens)
    run.log.patch(provider=res.provider, model=res.model)
    return res.text


def build_context(run: Run, state: State, upto: int) -> str:
    parts = [f"TASK:\n{run.task['instruction']}", f"USER MEMORY (may be outdated, unverified items are guesses):\n{run.memory_text}"]
    if run.attached:
        parts.append("ATTACHED FILES:\n" + truncate(run.attached, 14000))
    parts.append("SOURCES:\n" + run.sources_block())
    res = state.get("results", {})
    chunks = []
    for i in range(1, upto + 1):
        if str(i) in res:
            title = state["plan"][i - 1]["title"]
            chunks.append(f"Result of step {i} ({title}):\n{truncate(res[str(i)], 5000)}")
    ctx = "\n\n".join(chunks)
    while len(ctx) > 26000 and chunks:
        chunks.pop(0)
        ctx = "\n\n".join(chunks)
    parts.append("PREVIOUS RESULTS:\n" + (ctx or "(none yet)"))
    return "\n\n".join(parts)


def sanitize_plan(steps: list[dict], instruction: str) -> list[dict]:
    """Repair plans written by small models: a browser/read_url step without a real http(s) link becomes a web search,
    and account steps get their file placeholder checked later (see accounts.registry.resolve_file_id)."""
    out = []
    for s in steps:
        s = dict(s)
        args = dict(s.get("args") or {})
        if s.get("tool") in ("browser", "read_url"):
            url = str(args.get("url", "")).strip()
            if not re.match(r"^https?://[^\s/]+\.[^\s/]+", url, re.I):
                s = {"title": s.get("title", "Search the web")[:140], "tool": "research",
                     "args": {"queries": [str(s.get("title") or instruction)[:200]], "max_pages": 3}, "needs_approval": False}
                out.append(s)
                continue
        s["args"] = args
        out.append(s)
    return out


def _plan_fallback(run: Run) -> list[dict]:
    steps = []
    if run.mode == "research":
        steps.append({"title": "Research the topic", "tool": "research", "args": {"queries": [run.task["instruction"][:200]], "max_pages": 4}, "needs_approval": False})
        steps.append({"title": "Write the report", "tool": "make_report", "args": {"format": "pdf", "title": run.task["title"], "instruction": run.task["instruction"]}, "needs_approval": False})
    else:
        steps.append({"title": "Complete the task", "tool": "analyze", "args": {"instruction": run.task["instruction"]}, "needs_approval": False})
    return steps


# ------------------------------------------------------------------ tools
def tool_research(run: Run, args: dict, state: State, upto: int) -> str:
    queries = [str(q) for q in (args.get("queries") or [run.task["instruction"][:200]])][:3]
    max_pages = max(1, min(int(args.get("max_pages", 4) or 4), 6))
    found: list[dict] = []
    for q in queries:
        run.log.log(f"Searching: {q}")
        try:
            found += web_search(q, 5)
        except Exception as e:
            run.log.log(f"Search failed: {e}", "warn")
    seen, picks = set(), []
    for r in found:
        if r["url"] and r["url"] not in seen:
            seen.add(r["url"])
            picks.append(r)
    if not picks:
        raise RuntimeError("No search results were found.")
    out, fetched = [], 0
    for r in picks:
        n = run.add_source(r["url"], r["title"], r["snippet"])
        if fetched < max_pages and run.time_left() > 120:
            try:
                page = fetch_page(r["url"], 6000)
                run.log.log(f"Read [{n}] {r['title'][:80]}")
                out.append(f"[{n}] {page['title'] or r['title']} ({page['url']})\n" + wrap_untrusted(page["url"], truncate(page["text"], 3500)))
                fetched += 1
                continue
            except (UnsafeURL, RuntimeError, Exception) as e:
                run.log.log(f"Skipped [{n}] {r['url'][:80]}: {type(e).__name__}", "warn")
        out.append(f"[{n}] {r['title']} ({r['url']}) — snippet: {r['snippet']}")
    return "\n\n".join(out)


def tool_read_url(run: Run, args: dict, *_: Any) -> str:
    page = fetch_page(str(args.get("url", "")), 14000)
    n = run.add_source(page["url"], page["title"])
    run.log.log(f"Read [{n}] {page['title'][:80]}")
    return f"[{n}] {page['title']} ({page['url']})\n" + wrap_untrusted(page["url"], page["text"])


def tool_read_files(run: Run, *_: Any) -> str:
    return run.attached or "No files were attached to this task."


def tool_browser(run: Run, args: dict, *_: Any) -> str:
    res = browser_tool.browse(str(args.get("url", "")), args.get("actions") or [], bool(args.get("screenshot", True)), log=run.log.log)
    n = run.add_source(res["url"], res["title"])
    for i, (name, data) in enumerate(res["screenshots"]):
        run.save_file(f"screenshot-{int(time.time())}-{i}.png", data)
    for name, data in res["downloads"]:
        safe = re.sub(r"[^A-Za-z0-9._\-]", "_", name)[:80]
        try:
            files_read.validate(safe, len(data))
            run.save_file(safe, data)
        except ValueError as e:
            run.log.log(f"Download {safe} ignored: {e}", "warn")
    extra = ("\n\nExtracted:\n" + "\n---\n".join(res["extracted"])) if res["extracted"] else ""
    return f"[{n}] {res['title']} ({res['url']})\n" + wrap_untrusted(res["url"], res["text"] + extra)


def tool_analyze(run: Run, args: dict, state: State, upto: int) -> str:
    instr = str(args.get("instruction") or run.task["instruction"])
    return llm(run, run.prompts["executor"], f"{build_context(run, state, upto)}\n\nCURRENT STEP:\n{instr}", run.task_type(), 3000)


def tool_write_code(run: Run, args: dict, state: State, upto: int) -> str:
    instr = str(args.get("instruction") or run.task["instruction"])
    fmt = ("Return every file in this exact format and nothing else:\n=== FILE: path/name.ext ===\n<content>\n=== END FILE ===\n"
           "Include a README.md with run instructions. For Python include a unittest file named test_*.py that really tests the code. "
           "Use only the Python standard library unless the task requires more. No network access in tests.")
    reply = llm(run, run.prompts["executor"], f"{build_context(run, state, upto)}\n\nCURRENT STEP:\n{instr}\n\n{fmt}", "coding", 4096)
    files = code_tool.parse_files(reply)
    if not files:
        raise RuntimeError("The model did not return any files in the expected format.")
    ok, output = code_tool.run_tests(files) if args.get("run", True) else (True, "Tests were skipped.")
    for attempt in range(2):
        if ok:
            break
        run.log.log(f"Tests failed, asking the model to fix (attempt {attempt + 1}).", "warn")
        listing = "\n\n".join(f"=== FILE: {n} ===\n{b}\n=== END FILE ===" for n, b in files.items())
        reply = llm(run, run.prompts["executor"], f"Fix these files so the tests pass.\n\nTEST OUTPUT:\n{truncate(output, 2500)}\n\nFILES:\n{truncate(listing, 14000)}\n\n{fmt}", "coding", 4096)
        fixed = code_tool.parse_files(reply)
        if fixed:
            files = {**files, **fixed}
        ok, output = code_tool.run_tests(files)
    run.code_passed = ok
    run.log.log("Tests passed." if ok else "Tests still failing after repairs.", "info" if ok else "warn")
    zip_bytes = files_write.make_zip({n: b.encode("utf-8") for n, b in files.items()})
    run.save_file("project.zip", zip_bytes)
    listing = "\n".join(f"- {n} ({len(b)} chars)" for n, b in files.items())
    return f"Files created:\n{listing}\n\nTest result: {'PASS' if ok else 'FAIL'}\n{truncate(output, 1500)}"


def tool_make_report(run: Run, args: dict, state: State, upto: int) -> str:
    fmt = str(args.get("format", "pdf")).lower()
    fmt = fmt if fmt in ("pdf", "docx", "md") else "pdf"
    title = str(args.get("title") or run.task["title"])[:120]
    instr = str(args.get("instruction") or "Write a clear, well-structured report.")
    md = llm(run, run.prompts["executor"],
             f"{build_context(run, state, upto)}\n\nCURRENT STEP: Write the report in Markdown (use # / ## headings, bullet lists). "
             f"Cite web sources as [n]. Only state facts supported by the context. {instr}", run.task_type("research" if run.mode == "research" else None), 4096)
    md = re.sub(r"^```(?:markdown|md)?\s*|\s*```$", "", md.strip())
    if run.sources:
        md += "\n\n## Sources\n" + "\n".join(f"- [{s['n']}] {s['title']} — {s['url']}" for s in run.sources)
    safe = re.sub(r"[^A-Za-z0-9._\-]+", "-", title).strip("-")[:60] or "report"
    data = {"pdf": lambda: files_write.make_pdf(title, md), "docx": lambda: files_write.make_docx(title, md),
            "md": lambda: md.encode("utf-8")}[fmt]()
    run.save_file(f"{safe}.{fmt}", data)
    run.report_md = md
    return md


def tool_make_spreadsheet(run: Run, args: dict, state: State, upto: int) -> str:
    instr = str(args.get("instruction") or run.task["instruction"])
    prompt = (f"{build_context(run, state, upto)}\n\nCURRENT STEP: {instr}\nReturn ONLY JSON: "
              '{"sheets":[{"name":"Sheet1","columns":["A","B"],"rows":[["x",1]]}]}. Use real values from the context; leave a cell empty if unknown.')
    spec = None
    for _ in range(2):
        try:
            spec = extract_json(llm(run, run.prompts["executor"], prompt, "general", 3500))
            break
        except ValueError:
            prompt += "\nYour last reply was not valid JSON. Return only the JSON object."
    if not isinstance(spec, dict):
        raise RuntimeError("Could not produce a valid spreadsheet specification.")
    safe = re.sub(r"[^A-Za-z0-9._\-]+", "-", str(args.get("title") or "spreadsheet")).strip("-")[:60] or "spreadsheet"
    run.save_file(f"{safe}.xlsx", files_write.make_xlsx(spec))
    rows = sum(len(s.get("rows", [])) for s in spec.get("sheets", []))
    return f"Spreadsheet created with {len(spec.get('sheets', []))} sheet(s) and {rows} rows."


def tool_make_video(run: Run, args: dict, state: State, upto: int) -> str:
    return _make_video(run, args, lambda sys_, usr: llm(run, sys_, usr, "general", 2500))


def tool_account(run: Run, args: dict, state: State, upto: int) -> str:
    """Reads and Gmail drafts. Sends/posts/uploads/replies never come through here (see write_gate)."""
    act, _ = acct.lookup(args)
    if act.kind == "draft":
        payload = acct.prepare(run, args, build_context(run, state, upto), lambda sys_, usr: llm(run, sys_, usr, "general", 1500))
        return acct.execute(run, payload)
    return acct.run_read(run, args)


def _find_attached(run: Run, ref: str | None) -> list[dict]:
    """Files named by the plan (or all attached ones when it names none), as {id,name,storage_path}."""
    rows = [{"id": r["id"], "name": r["name"], "storage_path": r["storage_path"]} for r in run.attached_rows]
    rows += [{"id": r["id"], "name": r["name"], "storage_path": r["storage_path"]} for r in run.db.select("files", user_id=f"eq.{run.user_id}", task_id=f"eq.{run.task_id}") if r.get("storage_path")]
    seen, uniq = set(), []
    for r in rows:
        if r["id"] not in seen:
            seen.add(r["id"]); uniq.append(r)
    want = str(ref or "").strip().strip("\"'").lower()
    if want and not want.startswith("@"):
        hit = [r for r in uniq if r["name"].lower() == want] or [r for r in uniq if want in r["name"].lower()]
        if hit:
            return hit
    return uniq


def tool_inspect_media(run: Run, args: dict, state: State, upto: int) -> str:
    """What is this file, and how does it work? Works for photos, audio, video, 3D models, archives and any other file. Nothing is run."""
    rows = _find_attached(run, args.get("file"))[:4]
    if not rows:
        return "No files were attached to this task. Ask the user to attach the file (paperclip button)."
    out = []
    for r in rows:
        data = run.db.download(r["storage_path"])
        report = media_tool.inspect_bytes(r["name"], data, run, str(args.get("question") or "")[:300])
        out.append(wrap_untrusted(f"file:{r['name']}", report))
        run.log.log(f"Inspected {r['name']}")
    return "\n\n".join(out)


def tool_edit_media(run: Run, args: dict, state: State, upto: int) -> str:
    """Trim, resize, crop, convert, compress... a photo, video or audio file with a fixed set of safe operations."""
    rows = _find_attached(run, args.get("file"))
    if not rows:
        raise RuntimeError("There is no file to edit. Attach a photo, video or audio file to the task.")
    editable = media_tool.IMAGE_EXT | media_tool.VIDEO_EXT | media_tool.AUDIO_EXT
    pick = next((r for r in rows if files_read.ext_of(r["name"]) in editable), rows[0])
    data = run.db.download(pick["storage_path"])
    try:
        name, out = media_tool.edit_bytes(pick["name"], data, args.get("ops") or ([args["op"]] if isinstance(args.get("op"), dict) else None))
    except media_tool.MediaError as e:
        raise RuntimeError(str(e))
    fid = run.save_file(name, out)
    if not fid:
        raise RuntimeError("The edited file is too large to save (limit 50 MB). Try compressing or trimming more.")
    return f"Edited {pick['name']} -> {name} ({len(out) // 1024} KB). It is saved in the task files."


def tool_make_3d(run: Run, args: dict, state: State, upto: int) -> str:
    prompt = str(args.get("prompt") or args.get("instruction") or run.task["instruction"])[:1500]
    formats = [f for f in (args.get("formats") or ["glb", "stl"]) if str(f).lower() in threed.FORMATS] or ["glb", "stl"]
    msg, scene, spec = prompt + "\n\n" + threed.SPEC_HELP, None, None
    for _ in range(3):
        try:
            spec = extract_json(llm(run, run.prompts["executor"], msg, "coding", 3000))
            scene = threed.build(spec)
            break
        except (ValueError, TypeError, KeyError) as e:
            msg += f"\n\nYour last answer was rejected: {str(e)[:150]}. Return only a corrected JSON object."
    if scene is None:
        raise RuntimeError("Could not build a valid 3D model from that description. Try a simpler object.")
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", str((spec or {}).get("name") or "model")).strip("-")[:40] or "model"
    saved = []
    for f in dict.fromkeys(str(x).lower() for x in formats):
        if run.save_file(f"{stem}.{f}", threed.export(scene, f)):
            saved.append(f"{stem}.{f}")
    return f"3D model made from {len(spec['parts'])} shapes: {', '.join(saved)}. Open the .glb in the File Manager 3D viewer; the .stl can be 3D-printed."


def tool_skill(run: Run, args: dict, state: State, upto: int) -> str:
    sk = str(args.get("skill") or "").lower()
    S = skills_tool
    try:
        if sk == "weather": return S.weather(str(args.get("city", "")))
        if sk == "wikipedia": return S.wikipedia(str(args.get("query", "")), str(args.get("lang", "en")))
        if sk == "currency": return S.currency(args.get("amount", 1), str(args.get("from", "")), str(args.get("to", "")))
        if sk == "qr":
            run.save_file("qrcode.png", S.qr_png(str(args.get("text", ""))))
            return "QR code saved as qrcode.png."
        if sk == "chart":
            run.save_file("chart.png", S.chart_png(str(args.get("title", "")), str(args.get("kind", "bar")), args.get("labels") or [], args.get("values"), args.get("series")))
            return "Chart saved as chart.png."
        if sk == "image":
            data = S.ai_image(str(args.get("prompt", "")), int(args.get("width", 1024) or 1024), int(args.get("height", 1024) or 1024))
            run.save_file("ai-image." + ("png" if data[:4] == b"\x89PNG" else "jpg"), data)
            return "AI picture saved in the task files."
    except S.SkillError as e:
        raise RuntimeError(str(e))
    raise RuntimeError("Unknown skill. Available: weather, wikipedia, currency, qr, chart, image.")


TOOLS = {
    "research": tool_research, "read_url": tool_read_url, "read_files": tool_read_files, "browser": tool_browser,
    "analyze": tool_analyze, "write_code": tool_write_code, "make_report": tool_make_report,
    "make_spreadsheet": tool_make_spreadsheet, "account": tool_account, "make_video": tool_make_video,
    "inspect_media": tool_inspect_media, "edit_media": tool_edit_media, "make_3d": tool_make_3d, "skill": tool_skill,
}


# ------------------------------------------------------------------ graph
def build_graph(run: Run):
    def set_status(status: str, **extra) -> None:
        run.log.patch(status=status, **extra)

    def plan_node(state: State) -> State:
        if state.get("plan"):
            if not run.db.select("task_steps", task_id=f"eq.{run.task_id}", select="position", limit=1):   # plan was preset (e.g. by a schedule)
                run.db.insert("task_steps", [{"task_id": run.task_id, "user_id": run.user_id, "position": i + 1, "title": st["title"],
                                              "tool": st["tool"], "status": "pending", "input": st.get("args", {})} for i, st in enumerate(state["plan"])])
            run.log.log(f"Resuming with saved plan ({len(state['plan'])} steps, {state.get('idx', 0)} done).")
            set_status("running")
            return {}
        set_status("planning", progress=3)
        run.log.log("Planning…")
        hints = {"research": "The user chose Research mode: gather multiple sources and end with make_report.",
                 "coding": "The user chose Coding mode: use write_code and explain how to run it.",
                 "browser": "The user chose Browser mode: use the browser tool.",
                 "documents": "The user chose Documents mode: start with read_files.",
                 "accounts": "The user chose Accounts mode: use the account tool. Read first; propose sends/posts/uploads/replies only when the task asks for them."}
        system = run.prompts["planner"].replace("{max_steps}", str(run.max_steps)).replace("{account_tools}", acct.planner_doc())
        user = f"{build_context(run, {'plan': [], 'results': {}}, 0)}\n\n{hints.get(run.mode, '')}\nReturn the JSON plan now."
        steps: list[dict] | None = None
        for attempt in range(2):
            try:
                data = extract_json(llm(run, system, user, "planning", 1800))
                plan = Plan.model_validate(data if isinstance(data, dict) else {"steps": data})
                steps = sanitize_plan([s.model_dump() for s in plan.steps[: run.max_steps]], run.task["instruction"])
                if steps:
                    break
            except (ValueError, ValidationError) as e:
                run.log.log(f"Planner reply was invalid ({type(e).__name__}); retrying.", "warn")
                user += "\nReturn ONLY valid JSON matching the schema."
        if not steps:
            run.log.log("Using a simple fallback plan.", "warn")
            steps = _plan_fallback(run)
        run.db.insert("task_steps", [{"task_id": run.task_id, "user_id": run.user_id, "position": i + 1, "title": s["title"],
                                      "tool": s["tool"], "status": "pending", "input": s["args"]} for i, s in enumerate(steps)])
        run.log.patch(plan=steps, status="running", progress=8)
        run.save_checkpoint(plan=steps, idx=0, results={})
        run.log.log("Plan: " + " → ".join(s["title"] for s in steps))
        return {"plan": steps, "idx": 0, "results": {}}

    def write_gate(step: dict, pos: int, state: State, idx: int):
        """Returns ("pause"|"skip"|"go", payload). What you approve is exactly what runs."""
        cp = run.checkpoint
        pending, approval = cp.get("pending_approval"), cp.get("approval")
        if pending and pending.get("position") == pos and approval:
            cp.pop("pending_approval", None)
            cp.pop("approval", None)
            payload = pending.get("payload") or {}
            if approval.get("decision") != "approve":
                run.accounts.audit(payload.get("service", "?"), payload.get("action", "?"), True, "rejected", "You rejected this action.")
                return "skip", None
            h = acct.payload_hash(payload)
            if h != pending.get("hash") or approval.get("hash") != h:
                run.accounts.audit(payload.get("service", "?"), payload.get("action", "?"), True, "blocked", "Approval did not match the proposed content; refused.")
                raise AccountError("The approval does not match the proposed content, so nothing was done. Run the task again.")
            return "go", payload
        if run.writes_done >= 5:
            raise AccountError("This task already performed 5 write actions, which is the limit per task.")
        if run.accounts.writes_today() >= 25:
            raise AccountError("The daily limit of 25 write actions was reached. Try again tomorrow.")
        payload = acct.prepare(run, step["args"], build_context(run, state, idx), lambda sys_, usr: llm(run, sys_, usr, "general", 1500))
        h = acct.payload_hash(payload)
        who = acct.autopilot_allows(run, payload)
        if who:   # standing authorisation from a schedule you created: still logged, still limited to this task's own video
            run.accounts.audit(payload["service"], payload["action"], True, "ok", f"Auto-approved by {who}: {acct.summarize(payload)}")
            run.log.private(f"Auto-approved by {who}: {acct.summarize(payload)}")
            return "go", payload
        run.save_checkpoint(pending_approval={"position": pos, "summary": acct.summarize(payload), "payload": payload, "hash": h})
        set_status("waiting_for_approval")
        run.log.private(f"Waiting for your approval: {acct.summarize(payload)}", "warn")
        return "pause", None

    def execute_node(state: State) -> State:
        plan, idx = state["plan"], state.get("idx", 0)
        results = dict(state.get("results", {}))
        if idx >= len(plan):
            return {}
        if run.cancelled():
            return {"stop": "cancelled"}
        if run.time_left() < 60:
            return {"stop": "timeout"}
        step, pos = plan[idx], idx + 1
        inflight = run.checkpoint.get("inflight_write")
        if inflight and inflight.get("position") == pos:
            # A previous run died while this step was sending/posting/uploading. We cannot know if it went through.
            run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {"status": "failed", "finished_at": now_iso(),
                          "output": {"error": "Outcome unknown after an interruption."}})
            raise RuntimeError(f"UNCERTAIN_WRITE: step {pos} ({step['title']}) was interrupted while it was acting on an account or website, so it may already have happened. "
                               "Check the account, then press Resume and confirm if it should run again.")
        runner = None
        is_account = step["tool"] == "account"
        if is_account and acct.kind_of(step["args"]) == "write":
            try:
                verdict, payload = write_gate(step, pos, state, idx)
            except AccountError as e:
                run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {"status": "failed", "finished_at": now_iso(), "output": {"error": str(e)}})
                raise RuntimeError(f"Step {pos} ({step['title']}): {e}")
            if verdict == "pause":
                return {"paused": True}
            if verdict == "skip":
                run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {"status": "skipped", "finished_at": now_iso()})
                results[str(pos)] = "(skipped: the user rejected this action)"
                run.save_checkpoint(idx=pos, results=results)
                return {"idx": pos, "results": results}
            runner = lambda: acct.execute(run, payload)  # noqa: E731
        gated = (not is_account) and (step.get("needs_approval") or (step["tool"] == "browser" and browser_tool.needs_approval(step["args"].get("actions", []))))
        if gated:
            cp = run.checkpoint
            pending, approval = cp.get("pending_approval"), cp.get("approval")
            if pending and pending.get("position") == pos and approval:
                run.checkpoint.pop("pending_approval", None)
                run.checkpoint.pop("approval", None)
                if approval.get("decision") != "approve":
                    run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {"status": "skipped", "finished_at": now_iso()})
                    run.log.log(f"Step {pos} skipped because you rejected it.", "warn")
                    results[str(pos)] = "(skipped: the user rejected this action)"
                    run.save_checkpoint(idx=pos, results=results)
                    return {"idx": pos, "results": results}
                run.log.log(f"Step {pos} approved. Continuing.")
            else:
                summary = f"{step['title']} — {step['tool']} {truncate(str(step['args']), 600)}"
                run.save_checkpoint(pending_approval={"position": pos, "summary": summary})
                set_status("waiting_for_approval")
                run.log.log(f"Waiting for your approval: {step['title']}", "warn")
                return {"paused": True}

        run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {"status": "running", "started_at": now_iso()})
        run.log.log(f"Step {pos}/{len(plan)}: {step['title']}")
        output, error = "", None
        side_effect = runner is not None or bool(gated)
        if side_effect:   # write-ahead marker: if the job dies mid-action, a retry must not blindly repeat it
            run.save_checkpoint(inflight_write={"position": pos})
        for attempt in range(2 if step["tool"] in RECOVERABLE else 1):
            try:
                output = runner() if runner else TOOLS[step["tool"]](run, step["args"], state | {"results": results}, idx)
                error = None
                break
            except Exception as e:
                error = redact(str(e), 300) if isinstance(e, AccountError) else f"{type(e).__name__}: {redact(str(e), 300)}"
                run.log.log(f"Step {pos} problem: {error}", "warn")
                if isinstance(e, (browser_tool.CaptchaDetected, UnsafeURL)):
                    break
        if side_effect:   # we got a definite answer (success or a clean error), so the outcome is known
            run.checkpoint.pop("inflight_write", None)
            run.save_checkpoint()
        used = run.router.last_used
        if error:
            run.step_failures += 1
            run.db.update("task_steps", {"task_id": run.task_id, "position": pos},
                          {"status": "failed", "finished_at": now_iso(), "output": {"error": error}})
            if step["tool"] not in RECOVERABLE:
                raise RuntimeError(f"Step {pos} ({step['title']}) failed: {error}")
            results[str(pos)] = f"(step failed: {error})"
        else:
            results[str(pos)] = output
            run.db.update("task_steps", {"task_id": run.task_id, "position": pos}, {
                "status": "completed", "finished_at": now_iso(),
                "output": {"preview": truncate(output, 1500), "provider": used[0] if used else None, "model": used[1] if used else None}})
        progress = min(90, 8 + int(82 * (pos) / max(len(plan), 1)))
        run.save_checkpoint(idx=pos, results=results)
        run.log.patch(progress=progress)
        return {"idx": pos, "results": results}

    def route(state: State) -> str:
        if state.get("stop") or state.get("paused"):
            return "halt"
        return "execute" if state.get("idx", 0) < len(state["plan"]) else "evaluate"

    def evaluate_node(state: State) -> State:
        run.log.patch(progress=92)
        run.log.log("Evaluating the result…")
        checks = []
        checks.append(f"Failed steps: {run.step_failures}")
        checks.append(f"Generated files: {', '.join(g['name'] for g in run.generated) or 'none'}")
        checks.append(f"File problems: {'; '.join(run.problems) or 'none'}")
        if run.code_passed is not None:
            checks.append(f"Code tests passed: {run.code_passed}")
        if run.mode == "research":
            checks.append(f"Web sources collected: {len(run.sources)}")
        output = run.report_md or next((v for k, v in sorted(state.get("results", {}).items(), key=lambda kv: int(kv[0]), reverse=True)), "")
        evaluation: dict[str, Any] = {"checks": checks, "score": None, "completed": run.step_failures == 0 and not run.problems, "issues": [], "suggestions": []}
        try:
            data = extract_json(llm(run, run.prompts["evaluator"],
                                    f"TASK:\n{run.task['instruction']}\n\nAUTOMATIC CHECKS:\n" + "\n".join(checks) +
                                    f"\n\nSOURCES:\n{run.sources_block()}\n\nOUTPUT (excerpt):\n{truncate(output, 6000)}", "general", 1200))
            if isinstance(data, dict):
                evaluation.update({k: data[k] for k in ("score", "completed", "issues", "suggestions") if k in data})
                evaluation["completed"] = bool(data.get("completed", True)) and run.step_failures == 0 and not run.problems
        except Exception as e:
            run.log.log(f"Evaluation by the model was skipped ({type(e).__name__}).", "warn")
        for s in (evaluation.get("suggestions") or [])[:2]:
            try:
                if isinstance(s, dict) and s.get("kind") in ("prompt", "workflow", "tool", "code") and s.get("title") and s.get("description"):
                    run.db.insert("proposals", {"user_id": run.user_id, "task_id": run.task_id, "kind": s["kind"],
                                                "title": str(s["title"])[:140], "description": str(s["description"])[:1500],
                                                "suggested_text": str(s.get("suggested_text") or "")[:6000] or None,
                                                "target": s.get("target") if s.get("target") in ("planner", "executor", "evaluator") else None})
            except Exception:
                pass
        run.log.patch(evaluation=evaluation)
        return {"evaluation": evaluation}

    def finalize_node(state: State) -> State:
        results = state.get("results", {})
        final = run.report_md or next((v for _, v in sorted(results.items(), key=lambda kv: int(kv[0]), reverse=True) if not v.startswith("(step failed")), "")
        if not final:
            final = "The task finished but produced no text output. Check the generated files."
        # A failed step must never be hidden behind an earlier step's text (e.g. "here is how to upload manually").
        failed = [(int(k), v) for k, v in sorted(results.items(), key=lambda kv: int(kv[0])) if isinstance(v, str) and v.startswith("(step failed")]
        if failed:
            lines = [f"- Step {k}: {v[len('(step failed'):].strip(' :)')[:300]}" for k, v in failed]
            hint = ""
            joined = " ".join(v for _, v in failed).lower()
            if "google_client" in joined or "reconnect" in joined or "not connected" in joined or "needs_reauth" in joined:
                hint = "\n\nHow to fix: open Connected Accounts and press Reconnect, or add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to the GitHub repository secrets, then run the task again."
            final = "**⚠ Not everything worked.** These steps failed, so the result below may be incomplete:\n" + "\n".join(lines) + hint + "\n\n---\n" + final
        ev = state.get("evaluation", {})
        if ev.get("issues"):
            final += "\n\n---\n**Review notes**\n" + "\n".join(f"- {i}" for i in ev["issues"][:5])
        prof = run.db.one("profiles", id=f"eq.{run.user_id}", select="settings")
        if (prof or {}).get("settings", {}).get("auto_memory", True) and not (run.checkpoint or {}).get("autopilot"):
            try:
                items = extract_json(llm(run, "Extract at most 3 durable, non-sensitive facts about the USER's preferences, projects or decisions "
                                         "from this task. Skip anything uncertain. Never include passwords, keys, or personal identifiers. "
                                         'Return JSON: [{"category":"preference|project|previous_task|decision|fact|workflow_preference","content":"..."}] or [].',
                                         f"TASK: {run.task['instruction']}\nRESULT: {truncate(final, 2500)}", "summarization", 500))
                if isinstance(items, list):
                    n = save_memories(run.db, run.user_id, run.task_id, items)
                    if n:
                        run.log.log(f"Saved {n} unverified memory item(s). Review them in Memory.")
            except Exception:
                pass
        run.log.patch(status="completed", progress=100, result=final, completed_at=now_iso(), error=None)
        run.log.log("Task completed.")
        return {"final": final}

    g = StateGraph(State)
    g.add_node("plan", plan_node)
    g.add_node("execute", execute_node)
    g.add_node("evaluate", evaluate_node)
    g.add_node("finalize", finalize_node)
    g.set_entry_point("plan")
    g.add_edge("plan", "execute")
    g.add_conditional_edges("execute", route, {"execute": "execute", "evaluate": "evaluate", "halt": END})
    g.add_edge("evaluate", "finalize")
    g.add_edge("finalize", END)
    return g.compile()


MEDIA_KINDS = {**{e: "image" for e in render.IMAGE_EXT}, **{e: "video" for e in render.VIDEO_EXT}, **{e: "audio" for e in render.AUDIO_EXT}}


def load_attached(run: Run) -> None:
    ids = [i for i in run.checkpoint.get("fileIds", []) if re.fullmatch(r"[0-9a-f-]{36}", str(i))]
    if not ids:
        return
    rows = run.db.select("files", user_id=f"eq.{run.user_id}", id=f"in.({','.join(ids)})")
    run.attached_rows = list(rows)
    parts, total = [], 0
    run.media = []
    for r in rows:
        ext = files_read.ext_of(r["name"])
        kind = MEDIA_KINDS.get(ext)
        size_kb = (r.get("size_bytes") or 0) // 1024
        if kind:
            # Photos, clips and audio are not read as text: the make_video / inspect_media / edit_media tools use them.
            run.media.append({"id": r["id"], "name": r["name"], "storage_path": r["storage_path"], "kind": kind, "size": r.get("size_bytes") or 0})
            parts.append(f"Attached {kind} file: {r['name']} ({size_kb} KB). To find out what is in it or how it was made use inspect_media; to change it use edit_media; to use it in a new video use make_video." +
                         (f" To upload this video as it is, use youtube.upload with file_id \"@attached_video\" (no make_video step)." if kind == "video" else ""))
            run.log.log(f"Attached {kind} file {r['name']} is ready")
            continue
        if ext in files_read.INSPECT_ONLY:
            run.media.append({"id": r["id"], "name": r["name"], "storage_path": r["storage_path"], "kind": "model3d" if ext in files_read.MODEL3D_EXT else "other", "size": r.get("size_bytes") or 0})
            parts.append(f"Attached file: {r['name']} ({size_kb} KB). Use inspect_media to look inside it (it is never run).")
            run.log.log(f"Attached file {r['name']} will be inspected, not run")
            continue
        try:
            text = files_read.read_file(r["name"], run.db.download(r["storage_path"]), 20000)
            parts.append(wrap_untrusted(f"file:{r['name']}", f"File: {r['name']}\n{text}"))
            total += len(text)
            run.log.log(f"Read attached file {r['name']}")
        except Exception as e:
            run.log.log(f"Could not read {r['name']}: {type(e).__name__}: {redact(str(e), 150)}", "warn")
        if total > 60000:
            break
    run.attached = "\n\n".join(parts)


def load_memory(run: Run) -> None:
    try:
        run.memory_text = format_memories(relevant_memories(run.db, run.user_id, run.task["instruction"]))
    except Exception:
        run.memory_text = "(none)"
