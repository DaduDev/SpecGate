#!/usr/bin/env python3
"""
SpecGate V6 (Stage 1) — Bitbucket Cloud Pipelines Diff Ingestion Helper.

Computes the complete cumulative feature-branch Git diff from `merge-base(base, HEAD)`
to the triggering commit, signs the exact serialized JSON body with HMAC-SHA256, and
POSTs it to SpecGate's static Forge Web Trigger.

Uses Python 3 standard library only (+ git CLI in the pipeline environment).
Never prints secrets, HMAC signatures, web trigger URLs, or raw diff contents.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from typing import Dict, List, Optional, Tuple

EVENT_TYPE = "bitbucket.pipeline.push"
MAX_REQUEST_BYTES = 4 * 1024 * 1024  # 4 MiB (< Forge 5 MB platform limit)
MAX_RETRIES = 3
BASE_BACKOFF_SECONDS = 2.0
FEATURE_BRANCH_RE = re.compile(r"^feature/[A-Za-z0-9][A-Za-z0-9._/-]*$")
SAFE_BRANCH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$", re.IGNORECASE)
MAX_COMMIT_LIST = 100
MAX_COMMIT_MSG_LEN = 240


def log(message: str) -> None:
    print(f"[SpecGate] {message}", flush=True)


def run_git(args: List[str], check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )


def require_env(name: str) -> str:
    val = os.environ.get(name, "").strip()
    if not val:
        log(f"ERROR: Required environment variable {name} is not set.")
        sys.exit(2)
    return val


def is_safe_branch_name(branch: str) -> bool:
    if not branch or len(branch) > 200 or not SAFE_BRANCH_RE.match(branch):
        return False
    return ".." not in branch and "//" not in branch and not branch.endswith("/") and not branch.endswith(".")


def validate_feature_branch(branch: str) -> bool:
    return is_safe_branch_name(branch) and bool(FEATURE_BRANCH_RE.match(branch))


def compute_hmac_header(secret: str, timestamp: str, raw_body: bytes) -> str:
    mac = hmac.new(secret.encode("utf-8"), digestmod=hashlib.sha256)
    mac.update(f"{timestamp}.".encode("utf-8"))
    mac.update(raw_body)
    return f"sha256={mac.hexdigest()}"


def fetch_base_branch(base_branch: str) -> bool:
    # Check if remote branch exists & fetch full ref history (do not fabricate a baseline).
    fetch_ref = f"+refs/heads/{base_branch}:refs/remotes/origin/{base_branch}"
    res = run_git(["fetch", "--no-tags", "origin", fetch_ref], check=False)
    if res.returncode != 0:
        log(f"ERROR: Could not fetch base branch 'origin/{base_branch}'. Verify SPECGATE_BASE_BRANCH and clone depth.")
        return False
    return True


def resolve_merge_base(base_branch: str, head_sha: str) -> Optional[str]:
    res = run_git(["merge-base", f"refs/remotes/origin/{base_branch}", head_sha], check=False)
    if res.returncode != 0:
        return None
    candidate = res.stdout.strip().lower()
    return candidate if SHA_RE.match(candidate) else None


def collect_commits(base_sha: str, head_sha: str) -> Tuple[List[str], List[str], int, bool]:
    rev_range = f"{base_sha}..{head_sha}"
    count_res = run_git(["rev-list", "--count", rev_range], check=False)
    total_count = int(count_res.stdout.strip()) if count_res.returncode == 0 and count_res.stdout.strip().isdigit() else 0

    log_res = run_git(
        ["log", f"--max-count={MAX_COMMIT_LIST}", "--format=%H%x1f%s%x1e", rev_range],
        check=False,
    )
    shas: List[str] = []
    messages: List[str] = []
    if log_res.returncode == 0:
        for entry in log_res.stdout.split("\x1e"):
            entry = entry.strip()
            if not entry or "\x1f" not in entry:
                continue
            sha, subject = entry.split("\x1f", 1)
            sha = sha.strip().lower()
            subject = subject.strip()[:MAX_COMMIT_MSG_LEN]
            if SHA_RE.match(sha):
                shas.append(sha)
                if subject:
                    messages.append(subject)

    truncated = total_count > len(shas)
    return shas, messages, max(total_count, len(shas)), truncated


def get_head_metadata(head_sha: str) -> Tuple[str, str]:
    res = run_git(["show", "-s", "--format=%an%x1f%aI", head_sha], check=False)
    if res.returncode == 0 and "\x1f" in res.stdout:
        author, committed_at = res.stdout.strip().split("\x1f", 1)
        author = author.strip() or "Bitbucket Pipeline"
        committed_at = committed_at.strip()
        if committed_at:
            return author, committed_at
    fallback_iso = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    return "Bitbucket Pipeline", fallback_iso


def build_deterministic_event_id(
    repo_uuid: str,
    build_number: str,
    base_sha: str,
    head_sha: str,
) -> str:
    seed = f"{repo_uuid}:{build_number}:{base_sha}:{head_sha}"
    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:24]
    return f"bbpipe-{build_number}-{digest}"


def post_with_retries(url: str, secret: str, raw_body: bytes) -> int:
    attempt = 0
    while True:
        attempt += 1
        timestamp = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
        signature = compute_hmac_header(secret, timestamp, raw_body)

        req = urllib.request.Request(
            url=url,
            data=raw_body,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-SpecGate-Timestamp": timestamp,
                "X-SpecGate-Signature": signature,
                "User-Agent": "SpecGate-Bitbucket-Pipeline/1.0",
            },
        )

        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                status = int(resp.getcode())
                log(f"SpecGate responded HTTP {status} (attempt {attempt}).")
                return status
        except urllib.error.HTTPError as err:
            status = int(err.code)
            transient = status == 429 or 500 <= status <= 599
            log(f"SpecGate returned HTTP {status} (attempt {attempt}).")
            if transient and attempt <= MAX_RETRIES:
                backoff = BASE_BACKOFF_SECONDS * (2 ** (attempt - 1))
                log(f"Retrying in {backoff:.1f}s with fresh timestamp and signature...")
                time.sleep(backoff)
                continue
            return status
        except urllib.error.URLError as err:
            log(f"Network error contacting SpecGate (attempt {attempt}): {err.reason}")
            if attempt <= MAX_RETRIES:
                backoff = BASE_BACKOFF_SECONDS * (2 ** (attempt - 1))
                log(f"Retrying in {backoff:.1f}s with fresh timestamp and signature...")
                time.sleep(backoff)
                continue
            return 0


def main() -> int:
    webtrigger_url = require_env("SPECGATE_WEBTRIGGER_URL")
    webhook_secret = require_env("SPECGATE_WEBTRIGGER_SECRET")
    base_branch = os.environ.get("SPECGATE_BASE_BRANCH", "main").strip() or "main"

    if not webtrigger_url.startswith("https://"):
        log("ERROR: SPECGATE_WEBTRIGGER_URL must use HTTPS.")
        return 2
    if len(webhook_secret) < 32:
        log("ERROR: SPECGATE_WEBTRIGGER_SECRET must be at least 32 characters.")
        return 2
    if not is_safe_branch_name(base_branch):
        log("ERROR: SPECGATE_BASE_BRANCH contains invalid characters.")
        return 2

    branch = require_env("BITBUCKET_BRANCH")
    if not validate_feature_branch(branch):
        log(f"Skipping non-feature branch '{branch}'. Stage 1 ingests feature/* branches only.")
        return 0

    head_sha = require_env("BITBUCKET_COMMIT").lower()
    if not SHA_RE.match(head_sha):
        log("ERROR: BITBUCKET_COMMIT is not a valid Git SHA.")
        return 2

    workspace_uuid = require_env("BITBUCKET_WORKSPACE_UUID")
    repository_uuid = require_env("BITBUCKET_REPO_UUID")
    repository_slug = require_env("BITBUCKET_REPO_SLUG")
    build_number = require_env("BITBUCKET_BUILD_NUMBER")

    force_push = os.environ.get("SPECGATE_FORCE_PUSH", "").strip().lower() in ("1", "true", "yes")
    rebased = os.environ.get("SPECGATE_REBASED", "").strip().lower() in ("1", "true", "yes")

    if not fetch_base_branch(base_branch):
        return 1

    base_sha = resolve_merge_base(base_branch, head_sha)
    if not base_sha:
        log(f"ERROR: Could not determine merge-base between 'origin/{base_branch}' and {head_sha[:12]}. Ensure clone depth is full.")
        return 1

    if base_sha == head_sha:
        log(f"No new commits between merge-base ({base_sha[:12]}) and HEAD. Nothing to stage.")
        return 0

    diff_res = run_git(["diff", "--no-color", "--no-ext-diff", f"{base_sha}..{head_sha}"], check=False)
    if diff_res.returncode != 0:
        log("ERROR: git diff failed for the computed feature-branch range.")
        return 1

    diff_text = diff_res.stdout
    if not diff_text.strip():
        log("Computed feature-branch diff is empty. Nothing to stage.")
        return 0

    commit_shas, commit_messages, commit_count, truncated_commits = collect_commits(base_sha, head_sha)
    if commit_count < 1:
        log("ERROR: No commits found in feature-branch range.")
        return 1

    author, committed_at = get_head_metadata(head_sha)
    diff_bytes = len(diff_text.encode("utf-8"))
    event_id = build_deterministic_event_id(repository_uuid, build_number, base_sha, head_sha)

    payload: Dict[str, object] = {
        "eventType": EVENT_TYPE,
        "eventId": event_id,
        "workspaceUuid": workspace_uuid,
        "repositoryUuid": repository_uuid,
        "repositorySlug": repository_slug,
        "branch": branch,
        "baseSha": base_sha,
        "headSha": head_sha,
        "commitShas": commit_shas,
        "commitMessages": commit_messages,
        "commitCount": commit_count,
        "author": author,
        "committedAt": committed_at,
        "pipelineBuildNumber": build_number,
        "diffBytes": diff_bytes,
        "diffText": diff_text,
        "forcePush": force_push,
        "rebased": rebased,
        "truncatedCommits": truncated_commits,
    }

    raw_body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    total_bytes = len(raw_body)
    if total_bytes > MAX_REQUEST_BYTES:
        log(
            f"ERROR: Serialized payload ({total_bytes} bytes) exceeds SpecGate 4 MiB ingress limit "
            f"({MAX_REQUEST_BYTES} bytes). Branch='{branch}', base={base_sha[:10]}, head={head_sha[:10]}, "
            f"commits={commit_count}, diffBytes={diff_bytes}. Split this branch into smaller PRs/commits."
        )
        return 1

    log(
        f"Sending branch='{branch}', range={base_sha[:10]}..{head_sha[:10]}, "
        f"commits={commit_count}, diffBytes={diff_bytes}, payloadBytes={total_bytes}, eventId={event_id}."
    )
    status = post_with_retries(webtrigger_url, webhook_secret, raw_body)

    if status == 202:
        log("Diff accepted by SpecGate. Open the Jira issue panel to run Audit Latest Push.")
        return 0
    if status == 401:
        log("ERROR: Authentication rejected (HTTP 401). Verify repository UUIDs, connection status, and SPECGATE_WEBTRIGGER_SECRET.")
        return 1
    if status == 409:
        log("ERROR: Push rejected as conflict (HTTP 409) — check Jira issue key matching/ambiguity, ordering, force-push, or lockfile-only diff.")
        return 1
    if status == 413:
        log("ERROR: Payload rejected as too large (HTTP 413).")
        return 1
    if status == 400:
        log("ERROR: Payload rejected as invalid (HTTP 400). Check branch format and metadata.")
        return 1

    log(f"ERROR: Failed to deliver diff to SpecGate (HTTP {status}).")
    return 1


if __name__ == "__main__":
    sys.exit(main())
