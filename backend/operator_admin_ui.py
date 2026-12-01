"""Same-origin administrative UI for the Operator affiliate MVP."""
from pathlib import Path

from fastapi import APIRouter
from starlette.responses import FileResponse, HTMLResponse, RedirectResponse


ASSET_ROOT = Path(__file__).with_name("operator_admin_assets")

SHELL = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <title>Lock City Operator</title>
  <link rel="stylesheet" href="/operator/assets/admin.css">
  <link rel="stylesheet" href="/operator/assets/applications.css">
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/operator/affiliates">LOCK CITY <span>OPERATOR</span></a>
    <nav><a href="/operator/affiliates">Affiliates</a> · <a href="/operator/applications">Applications</a></nav>
    <button id="logout" class="ghost" type="button" hidden>Log out</button>
  </header>
  <div id="safe-state" class="safe-state" hidden></div>
  <main id="app" tabindex="-1"><p class="loading">Loading Operator…</p></main>
  <div id="toast" role="status" aria-live="polite"></div>
  <script src="/operator/assets/admin.js" defer></script>
</body>
</html>"""


def create_operator_admin_router() -> APIRouter:
    router = APIRouter(include_in_schema=False)

    @router.get("/operator")
    async def operator_root():
        return RedirectResponse("/operator/affiliates", status_code=307)

    @router.get("/operator/assets/admin.css")
    async def operator_css():
        return FileResponse(
            ASSET_ROOT / "admin.css", media_type="text/css",
            headers={"Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff"})

    @router.get("/operator/assets/admin.js")
    async def operator_js():
        return FileResponse(
            ASSET_ROOT / "admin.js", media_type="text/javascript",
            headers={"Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff"})

    @router.get("/operator/assets/applications.css")
    async def operator_applications_css():
        return FileResponse(
            ASSET_ROOT / "applications.css", media_type="text/css",
            headers={"Cache-Control": "public, max-age=300",
                     "X-Content-Type-Options": "nosniff"})

    @router.get("/operator/{path:path}")
    async def operator_shell(path: str):
        allowed = path in {"login", "affiliates", "affiliates/new", "applications"}
        parts = path.split("/")
        if (len(parts) in {2, 3} and parts[0] == "affiliates"
                and parts[1] and (len(parts) == 2 or parts[2] in {"commissions", "withdrawals"})):
            allowed = True
        if len(parts) == 2 and parts[0] == "applications" and parts[1]:
            allowed = True
        if not allowed:
            return HTMLResponse("Not found", status_code=404)
        return HTMLResponse(
            SHELL,
            headers={
                "Cache-Control": "no-store",
                "Content-Security-Policy": (
                    "default-src 'self'; script-src 'self'; style-src 'self'; "
                    "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; "
                    "base-uri 'none'; form-action 'self'"),
                "Referrer-Policy": "same-origin",
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
            },
        )

    return router
