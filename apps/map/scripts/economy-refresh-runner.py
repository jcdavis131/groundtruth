#!/usr/bin/env python3
"""Isolated economy-data-refresh runner (scratch candidate, NOT applied).

Proposed repo path: apps/map/scripts/economy-refresh-runner.py
Stdlib only. Fixes preservation gaps in hardened/ candidate:
- Shared checkout is NEVER checked out, pulled, restored, or unlinked.
  It gets read-only preflight only (GIT_OPTIONAL_LOCKS=0 status + sha256
  snapshot of owned paths + untracked-owned list).
- Execution happens in fresh isolated clones from the remote ref:
  one staging clone + one throwaway clone per due script. A failed or
  unverified script's clone is discarded whole -- no restore/unlink
  race against another writer, because nothing shared is touched.
- Only verified-successful changed owned files are copied, by explicit
  path, from a script clone into the staging clone and staged there.
- Shared snapshot is rechecked after scripts and again via
  --verify-shared immediately before any push. Any concurrent tracked
  or untracked write in owned paths (incl. late writers) -> STOP,
  nothing pushed, shared work preserved exactly as found.
- merge_allowed is ALWAYS false in this version: first real PR is
  manual/unmerged until flow + freshness verified live. Flipping it
  is a separate Cameron-word change.
Exit: 0 verdict PR_MANUAL/NOOP, 2 refused dirty preflight, 3 STOP.
"""
import argparse, hashlib, json, os, re, shutil, signal, subprocess, sys, time
from pathlib import Path

# Bounded execution: overall budget is total script-EXECUTION seconds
# (clone/git overhead bounded separately by git timeouts; kill grace
# extra). Each script gets min(per-script cap, remaining execution
# budget / scripts remaining) so a hung first script, slow clone, or
# kill grace cannot starve later due scripts.
DEFAULT_SCRIPT_TIMEOUT = 600
DEFAULT_OVERALL_BUDGET = 1500
KILL_GRACE = 5

SCRIPTS = {
    "natgas": (["node", "scripts/natgas-data.mjs"],
               ["apps/map/lib/gas/data/natgas_henryhub.json"]),
    "gas": (["node", "scripts/gas-data.mjs"],
            ["apps/map/lib/gas/data/gas_prices.json",
             "apps/map/lib/gas/data/gas_forecasts.json"]),
    "energy": (["node", "scripts/energy-data.mjs"],
               ["apps/map/lib/energy/data/datacenters.json",
                "apps/map/lib/energy/data/ercot_prices.json",
                "apps/map/lib/energy/data/global_generation.json",
                "apps/map/lib/energy/data/us_electricity_prices.json"]),
}
OWNED = sorted({p for _, ps in SCRIPTS.values() for p in ps})
OWNED_DIRS = sorted({str(Path(p).parent) for p in OWNED})
RO_ENV = {**os.environ, "GIT_OPTIONAL_LOCKS": "0"}

class FailClosed(Exception):
    """Any Git/read/identity failure: STOP, never read as clean/empty."""

def sh(cwd, *args, env=None):
    return subprocess.run(args, cwd=cwd, capture_output=True, text=True,
                          env=env, timeout=300)

def git_checked(cwd, *args, env=None):
    """Run git, raise FailClosed on missing dir, spawn error, timeout,
    or ANY nonzero exit. Stdout is never trusted without rc==0."""
    if not Path(cwd).is_dir():
        raise FailClosed(f"cwd missing/not a dir: {cwd}")
    try:
        r = sh(cwd, "git", *args, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise FailClosed(f"git {' '.join(args)} spawn/timeout: {e}")
    if r.returncode != 0:
        raise FailClosed(f"git {' '.join(args)} rc={r.returncode} "
                         f"stderr={r.stderr.strip()[:300]}")
    return r.stdout

def snapshot(root, paths=OWNED):
    root = Path(root); snap = {}
    for p in paths:
        f = root / p
        if f.is_symlink() or (f.exists() and not f.is_file()):
            raise FailClosed(f"owned path not a regular file: {p}")
        if not f.exists():
            snap[p] = None; continue
        try:
            snap[p] = hashlib.sha256(f.read_bytes()).hexdigest()
        except OSError as e:
            raise FailClosed(f"owned read failed {p}: {e}")
    return snap

def untracked_owned(root):
    out = git_checked(root, "status", "--porcelain", "--untracked-files=all",
                      "--", *OWNED_DIRS, env=RO_ENV)
    return sorted(l[3:] for l in out.splitlines() if l.startswith("?? "))

def repo_identity(root, expect_toplevel=True):
    """Validate root is a real work tree; return identity dict.
    Raises FailClosed on non-repo, bare repo, bad HEAD, missing owned."""
    root = Path(root)
    if not root.is_dir():
        raise FailClosed(f"repo path missing/not a dir: {root}")
    inside = git_checked(root, "rev-parse", "--is-inside-work-tree",
                         env=RO_ENV).strip()
    if inside != "true":
        raise FailClosed(f"not inside a work tree: {root} ({inside!r})")
    top = git_checked(root, "rev-parse", "--show-toplevel", env=RO_ENV).strip()
    if expect_toplevel and Path(top).resolve() != root.resolve():
        raise FailClosed(f"toplevel mismatch: {top} != {root}")
    head = git_checked(root, "rev-parse", "--verify", "HEAD^{commit}",
                       env=RO_ENV).strip()
    if not re.fullmatch(r"[0-9a-f]{40}", head):
        raise FailClosed(f"HEAD not a full sha: {head!r}")
    branch = git_checked(root, "rev-parse", "--abbrev-ref", "HEAD",
                         env=RO_ENV).strip()
    return {"toplevel": str(Path(top).resolve()), "head": head,
            "branch": None if branch == "HEAD" else branch}

def normalize_remote(u):
    u = u.strip().rstrip("/")
    if u.endswith(".git"):
        u = u[:-4]
    m = re.match(r"^(?:git@|ssh://git@)([^:/]+)[:/](.+)$", u)
    if m:
        return f"https://{m.group(1)}/{m.group(2)}"
    return u

def shared_state(shared, expected_remote=None):
    """Read-only, fail-closed: identity, tracked dirt, owned hashes,
    untracked-owned, HEAD, origin. Any Git/read failure raises."""
    ident = repo_identity(shared)
    origin = git_checked(shared, "remote", "get-url", "origin",
                         env=RO_ENV).strip()
    if not origin:
        raise FailClosed("origin remote URL empty")
    if expected_remote and normalize_remote(origin) != normalize_remote(expected_remote):
        raise FailClosed(f"origin mismatch: {origin} != {expected_remote}")
    dirt = [l for l in git_checked(shared, "status", "--porcelain",
                                   env=RO_ENV).splitlines()
            if not l.startswith("?? ")]
    snap = snapshot(shared)
    missing = [p for p, h in snap.items() if h is None]
    if missing:
        raise FailClosed(f"owned files missing in shared: {missing}")
    return {"head": ident["head"], "branch": ident["branch"],
            "toplevel": ident["toplevel"], "origin": origin,
            "tracked_dirt": dirt, "owned_sha256": snap,
            "untracked_owned": untracked_owned(shared)}

def built_of(root, p):
    try:
        return json.loads((Path(root) / p).read_text()).get("meta", {}).get("built")
    except Exception:
        return None

def clone(remote, ref, dest):
    try:
        r = subprocess.run(["git", "clone", "--quiet", "--depth", "1",
                            "--single-branch", "--branch", ref,
                            "--no-hardlinks", remote, str(dest)],
                           capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return r.returncode == 0

def run_script(argv, cwd, timeout, kill_grace=KILL_GRACE):
    """Run one due script in its own session/process group, bounded.

    Returns dict: outcome ok|timeout|spawn_failed, exit, stdout, stderr.
    On timeout SIGTERM then SIGKILL to ONLY that process group (the
    isolated script tree; start_new_session guarantees a fresh pgid
    distinct from runner/cron), then reap. Spawn errors are returned,
    never raised, so later due scripts still run."""
    if timeout <= 0:
        return {"outcome": "timeout", "exit": None, "stdout": "",
                "stderr": "no budget remaining", "timeout_secs": timeout}
    try:
        proc = subprocess.Popen(argv, cwd=cwd, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True,
                                start_new_session=True)
    except OSError as e:  # missing binary, missing cwd, permission...
        return {"outcome": "spawn_failed", "exit": None, "stdout": "",
                "stderr": f"spawn failed: {e}", "timeout_secs": timeout}
    try:
        out, err = proc.communicate(timeout=timeout)
        return {"outcome": "ok", "exit": proc.returncode, "stdout": out,
                "stderr": err, "timeout_secs": timeout}
    except subprocess.TimeoutExpired:
        for sig, wait in ((signal.SIGTERM, kill_grace),
                          (signal.SIGKILL, kill_grace)):
            try:
                os.killpg(proc.pid, sig)  # pgid == pid (new session)
            except (ProcessLookupError, PermissionError):
                break
            try:
                out, err = proc.communicate(timeout=wait)
                return {"outcome": "timeout", "exit": proc.returncode,
                        "stdout": out or "", "stderr": err or "",
                        "timeout_secs": timeout,
                        "terminated_by": sig.name}
            except subprocess.TimeoutExpired:
                continue
        out, err = proc.communicate()  # SIGKILL reap; cannot hang
        return {"outcome": "timeout", "exit": proc.returncode,
                "stdout": out or "", "stderr": err or "",
                "timeout_secs": timeout, "terminated_by": "SIGKILL"}

def run(shared, remote, ref, due, work_root, scripts=SCRIPTS,
        script_timeout=DEFAULT_SCRIPT_TIMEOUT,
        overall_budget=DEFAULT_OVERALL_BUDGET, kill_grace=KILL_GRACE):
    shared, work_root = Path(shared), Path(work_root)
    verdict = {"scripts": {}, "staged": [], "merge_allowed": False,
               "manual_review_required": True, "decision": "STOP",
               "shared_checkout_touched": False}
    try:
        before = shared_state(shared, expected_remote=remote)
    except FailClosed as e:
        verdict.update(decision="STOP_SHARED_IDENTITY_OR_READ_FAILED",
                       error=str(e))
        return verdict, 3
    verdict["shared_before"] = before
    if before["tracked_dirt"] or before["untracked_owned"]:
        # Dirty preflight: refuse, touch nothing anywhere.
        verdict.update(decision="REFUSED_DIRTY_PREFLIGHT")
        return verdict, 2
    work_root.mkdir(parents=True, exist_ok=True)
    staging = work_root / "staging"
    if staging.exists():
        verdict.update(decision="REFUSED_WORKROOT_EXISTS")
        return verdict, 2
    if not clone(remote, ref, staging):
        verdict.update(decision="STOP_CLONE_FAILED")
        return verdict, 3
    verdict["staging_path"] = str(staging)
    try:
        sident = repo_identity(staging)
        sorigin = git_checked(staging, "remote", "get-url", "origin").strip()
        if normalize_remote(sorigin) != normalize_remote(remote):
            raise FailClosed(f"staging origin mismatch: {sorigin}")
        if sident["branch"] != ref:
            raise FailClosed(f"staging branch {sident['branch']!r} != ref {ref!r}")
        ref_sha = git_checked(staging, "rev-parse", "--verify",
                              f"refs/heads/{ref}^{{commit}}").strip()
        if ref_sha != sident["head"]:
            raise FailClosed("staging HEAD != ref sha")
        if git_checked(staging, "status", "--porcelain").strip():
            raise FailClosed("staging clone not clean at base")
        missing = [p for p, h in snapshot(staging).items() if h is None]
        if missing:
            raise FailClosed(f"owned missing at base ref: {missing}")
    except FailClosed as e:
        verdict.update(decision="STOP_STAGING_IDENTITY_OR_READ_FAILED",
                       error=str(e))
        return verdict, 3
    verdict["base_sha"] = sident["head"]
    verdict["base_ref"] = ref
    run_start = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    verdict["run_start"] = run_start
    verdict["script_timeout_secs"] = script_timeout
    verdict["overall_budget_secs"] = overall_budget
    exec_spent = 0.0
    stage = []
    for idx, name in enumerate(due):
        argv, paths = scripts[name]
        iso = work_root / f"iso-{name}"
        if not clone(str(staging), ref, iso):
            verdict["scripts"][name] = {"status": "clone_failed"}
            continue
        try:
            iident = repo_identity(iso)
            if iident["head"] != verdict["base_sha"] or iident["branch"] != ref:
                raise FailClosed(f"iso base mismatch head={iident['head']} "
                                 f"branch={iident['branch']}")
            before_iso = snapshot(iso, paths)
            remaining = overall_budget - exec_spent
            alloc = min(script_timeout, remaining / (len(due) - idx))
            t_exec = time.monotonic()
            res = run_script(argv, iso / "apps/map", alloc, kill_grace)
            # Charge only bounded execution, not kill grace/clone time.
            exec_spent += min(time.monotonic() - t_exec, max(alloc, 0))
            if res["outcome"] != "ok":
                # Timeout/spawn: discard whole iso clone incl. partials,
                # dataset stays explicitly stale, later scripts continue.
                verdict["scripts"][name] = {
                    "status": f"{res['outcome']}_discarded",
                    "exit": res["exit"], "timeout_secs": res["timeout_secs"],
                    "terminated_by": res.get("terminated_by"),
                    "error": res["stderr"].strip()[:300],
                    "partial_lines": [l for l in res["stdout"].splitlines()
                                      if l.startswith("PARTIAL:")],
                    "stale_built": {p: built_of(staging, p) for p in paths}}
                continue
            class _P:  # adapt to existing exit/stdout handling below
                returncode = res["exit"]; stdout = res["stdout"]
            proc = _P()
            after_iso = snapshot(iso, paths)
            changed = [p for p in paths if after_iso[p] != before_iso[p]]
            partial_lines = [l for l in proc.stdout.splitlines()
                             if l.startswith("PARTIAL:")]
            partial = bool(partial_lines)
            unexpected = [p for p in untracked_owned(iso) if p not in paths]
            unverified = []
            if proc.returncode == 0:
                for p in changed:
                    b = built_of(iso, p)
                    if (not isinstance(b, str)
                            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", b)
                            or b < run_start):
                        unverified.append(p)
            if proc.returncode != 0 or unverified or unexpected:
                # Discard whole isolated clone; shared + staging untouched.
                verdict["scripts"][name] = {
                    "status": "failed" if proc.returncode != 0 else "unverified_discarded",
                    "exit": proc.returncode, "unverified": unverified,
                    "unexpected_untracked_owned": unexpected,
                    "stale_built": {p: built_of(staging, p) for p in paths}}
                continue
            for p in changed:  # explicit-path copy into staging only
                dst = staging / p; dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(iso / p, dst)
            verdict["scripts"][name] = {
                "status": "partial" if partial else "ok", "exit": 0,
                "changed": changed, "partial_lines": partial_lines,
                "kept_stale": [p for p in paths if p not in changed],
                "built": {p: built_of(staging, p) for p in paths}}
            stage += changed
        except (FailClosed, OSError) as e:
            # Per-script isolation: record + discard, never starve rest.
            # (Staging copy OSError leaves residue -> STOP at staging
            # check below, fail-closed, nothing pushed.)
            verdict["scripts"][name] = {"status": "unverified_discarded",
                                        "error": str(e),
                                        "stale_built": {p: built_of(staging, p)
                                                        for p in paths}}
        finally:
            shutil.rmtree(iso, ignore_errors=True)  # own throwaway clone only
    # Concurrent / late writer check on shared (read-only recheck).
    try:
        after = shared_state(shared, expected_remote=remote)
    except FailClosed as e:
        verdict.update(decision="STOP_SHARED_RECHECK_FAILED", error=str(e),
                       note="nothing staged/pushed")
        return verdict, 3
    verdict["shared_after"] = after
    if after != before:
        verdict.update(decision="STOP_CONCURRENT_SHARED_CHANGED",
                       note="shared work preserved; nothing staged/pushed")
        return verdict, 3
    if stage:
        try:
            git_checked(staging, "add", "--", *stage)
            staged = git_checked(staging, "diff", "--cached",
                                 "--name-only").split()
            # No unstaged/untracked residue in staging beyond staged set.
            residue = [l for l in git_checked(
                staging, "status", "--porcelain").splitlines()
                if not l.startswith(("M  ", "A  "))]
            if residue:
                raise FailClosed(f"staging residue: {residue}")
        except FailClosed as e:
            verdict.update(decision="STOP_STAGING_GIT_FAILED", error=str(e))
            return verdict, 3
        if sorted(staged) != sorted(stage):
            verdict.update(decision="STOP_STAGED_MISMATCH", staged=staged)
            return verdict, 3
        verdict["staged"] = staged
    verdict["decision"] = "PR_MANUAL" if stage else "NOOP"
    return verdict, 0

def verify_shared(shared, expected, expected_remote=None):
    """Pre-push recheck: STOP if shared changed or cannot be verified."""
    try:
        now = shared_state(Path(shared), expected_remote=expected_remote)
    except FailClosed as e:
        return {"decision": "STOP_SHARED_UNVERIFIABLE", "error": str(e),
                "merge_allowed": False}, 3
    ok = now == expected
    return {"decision": "OK_TO_PUSH_MANUAL_PR" if ok else "STOP_LATE_WRITER",
            "merge_allowed": False, "shared_now": now}, 0 if ok else 3

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--shared", required=True)
    ap.add_argument("--remote", required=True)
    ap.add_argument("--ref", default="master")
    ap.add_argument("--due", default="natgas")
    ap.add_argument("--work-root", required=True)
    ap.add_argument("--script-timeout", type=float,
                    default=DEFAULT_SCRIPT_TIMEOUT)
    ap.add_argument("--overall-budget", type=float,
                    default=DEFAULT_OVERALL_BUDGET)
    ap.add_argument("--verify-shared-json",
                    help="path to verdict JSON; recheck shared vs shared_before")
    a = ap.parse_args()
    if a.verify_shared_json:
        try:
            exp = json.loads(Path(a.verify_shared_json).read_text())["shared_before"]
        except Exception as e:
            print(json.dumps({"decision": "STOP_VERDICT_UNREADABLE",
                              "error": str(e), "merge_allowed": False},
                             indent=1, sort_keys=True))
            sys.exit(3)
        v, rc = verify_shared(a.shared, exp, expected_remote=a.remote)
    else:
        v, rc = run(a.shared, a.remote, a.ref, a.due.split(","), a.work_root,
                    script_timeout=a.script_timeout,
                    overall_budget=a.overall_budget)
    print(json.dumps(v, indent=1, sort_keys=True))
    sys.exit(rc)
