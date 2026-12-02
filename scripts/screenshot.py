#!/usr/bin/env python3
"""
Take a screenshot of a page and upload it to Linear as an image attachment.

Usage:
  python3 scripts/screenshot.py <url> <output-path>
    — takes screenshot, saves to output-path

  python3 scripts/screenshot.py upload <file-path>
    — uploads a local image to Linear, prints the asset URL

  python3 scripts/screenshot.py capture-and-upload <url>
    — takes screenshot and uploads it, prints the asset URL

Signed-in capture: set THETA_SESSION_TOKEN, or leave a token in
~/.config/theta/session-token — `scripts/mint-session.sh --save` writes exactly
that file. Without one you capture the logged-out page: every piece of content
is fetched client-side with the `_t` cookie. (The signed-out redirect in
next-app/middleware.ts will NOT save you here — it treats a `HeadlessChrome`
user agent as a link unfurler and serves the shell, so a missing token looks
like an empty page rather than /login.)

Options (env vars):
  THETA_SESSION_TOKEN  the /api/v1 session token, set as the `_t` cookie
  THETA_TOKEN_FILE     where to read it from instead (default as above)
  LINEAR_API_KEY       Linear key; otherwise the nearest .linear-api-key
  SCREENSHOT_WIDTH     viewport width  (default 1280)
  SCREENSHOT_HEIGHT    viewport height (default 900)
  SCREENSHOT_WAIT_MS   extra wait after load in ms (default 4000)
"""

import sys
import os
import json
import subprocess
import tempfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TOKEN_FILE = os.environ.get(
    "THETA_TOKEN_FILE", os.path.expanduser("~/.config/theta/session-token")
)


def get_linear_key():
    """The Linear key: `LINEAR_API_KEY`, else the nearest `.linear-api-key`.

    The key is gitignored, so it exists in the main clone and NOT in the git
    worktree CONVENTIONS.md tells you to work in. Walking up from this file finds
    the clone's copy from a worktree under it as well as from the clone
    itself; `~/.linear-api-key` is the last resort.
    """
    env = os.environ.get("LINEAR_API_KEY", "").strip()
    if env:
        return env

    candidates = []
    directory = SCRIPT_DIR
    while True:
        candidates.append(os.path.join(directory, ".linear-api-key"))
        parent = os.path.dirname(directory)
        if parent == directory:
            break
        directory = parent
    candidates.append(os.path.expanduser("~/.linear-api-key"))

    for path in candidates:
        try:
            with open(path) as f:
                key = f.read().strip()
            if key:
                return key
        except (FileNotFoundError, IsADirectoryError, PermissionError):
            continue

    sys.exit(
        "No Linear API key. Set LINEAR_API_KEY, or put one in "
        "<repo-root>/.linear-api-key or ~/.linear-api-key."
    )


def get_session_token():
    """Return the `_t` session token, or None if not configured."""
    env = os.environ.get("THETA_SESSION_TOKEN")
    if env and env.strip():
        return env.strip()
    try:
        with open(TOKEN_FILE) as f:
            token = f.read().strip()
            if token:
                return token
    except (FileNotFoundError, IsADirectoryError, PermissionError):
        pass
    return None


def take_screenshot(url, output_path):
    from playwright.sync_api import sync_playwright
    from urllib.parse import urlparse

    width = int(os.environ.get("SCREENSHOT_WIDTH", 1280))
    height = int(os.environ.get("SCREENSHOT_HEIGHT", 900))
    wait_ms = int(os.environ.get("SCREENSHOT_WAIT_MS", 4000))

    token = get_session_token()

    with sync_playwright() as p:
        browser = p.chromium.launch()
        context = browser.new_context(viewport={"width": width, "height": height})

        if token:
            # `_t` is the cookie carrier of the same `sessions` row the token
            # in the sign-in response body names (D6). The name is a retained
            # Discourse one and nothing else about it survives — the value is
            # opaque, not a signed Rails cookie.
            parsed = urlparse(url)
            context.add_cookies([{
                "name": "_t",
                "value": token,
                "domain": parsed.hostname,
                "path": "/",
            }])

        page = context.new_page()
        page.goto(url, wait_until="load", timeout=30000)
        # Wait for network to quiet down after initial load.
        # Next.js lazy-loads CSS chunks after the load event; networkidle
        # would be ideal but the app's background polling keeps it busy.
        # Compromise: wait up to 4s for networkidle, accept timeout, then
        # add a fixed pause so paint + fonts finish before we capture.
        try:
            page.wait_for_load_state("networkidle", timeout=4000)
        except Exception:
            pass
        page.wait_for_timeout(wait_ms)
        page.screenshot(path=output_path, full_page=False)
        browser.close()

    return output_path


def upload_to_linear(file_path):
    """Upload a local image file to Linear and return the public asset URL."""
    size = os.path.getsize(file_path)
    filename = os.path.basename(file_path)
    ext = filename.rsplit(".", 1)[-1].lower()
    content_type = {
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "webp": "image/webp",
    }.get(ext, "image/png")

    api_key = get_linear_key()

    # Step 1: get a signed upload URL from Linear
    query = json.dumps({
        "query": f"""
        mutation {{
            fileUpload(filename: "{filename}", contentType: "{content_type}", size: {size}) {{
                uploadFile {{
                    uploadUrl
                    assetUrl
                    headers {{ key value }}
                }}
            }}
        }}
        """
    })

    resp = subprocess.run(
        ["curl", "-s", "-X", "POST", "https://api.linear.app/graphql",
         "-H", f"Authorization: {api_key}",
         "-H", "Content-Type: application/json",
         "-d", query],
        capture_output=True, text=True,
    )
    data = json.loads(resp.stdout)
    upload_info = data["data"]["fileUpload"]["uploadFile"]
    upload_url = upload_info["uploadUrl"]
    asset_url = upload_info["assetUrl"]
    extra_headers = upload_info.get("headers", [])

    # Step 2: PUT the file to the signed URL
    curl_cmd = ["curl", "-s", "-X", "PUT", upload_url,
                 "-H", f"Content-Type: {content_type}"]
    for h in extra_headers:
        curl_cmd += ["-H", f"{h['key']}: {h['value']}"]
    curl_cmd += ["--data-binary", f"@{file_path}"]

    result = subprocess.run(curl_cmd, capture_output=True, text=True)
    if result.returncode != 0 or result.stderr:
        print(f"Upload warning: {result.stderr}", file=sys.stderr)

    return asset_url


def capture_and_upload(url):
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
        tmp_path = f.name
    try:
        take_screenshot(url, tmp_path)
        asset_url = upload_to_linear(tmp_path)
        return asset_url
    finally:
        os.unlink(tmp_path)


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        sys.exit(1)

    if args[0] == "upload" and len(args) >= 2:
        print(upload_to_linear(args[1]))

    elif args[0] == "capture-and-upload" and len(args) >= 2:
        print(capture_and_upload(args[1]))

    elif len(args) >= 2:
        # screenshot <url> <output-path>
        take_screenshot(args[0], args[1])
        print(f"saved to {args[1]}")

    else:
        print(__doc__)
        sys.exit(1)
