"""Production launcher for the independent Operator API application."""
import os

import uvicorn


def production_settings():
    # This deployment phase is read-only regardless of a stale provider variable.
    os.environ["OPERATOR_WRITES_ENABLED"] = "false"
    os.environ["AW26_PUBLISH_ENABLED"] = "false"
    os.environ["AW26_PRODUCT_WRITE_ENABLED"] = "false"
    os.environ["PRINTFUL_MOCKUP_GENERATION_ENABLED"] = "false"
    # New administrative mutations are independently fail-closed. A deployment
    # must deliberately opt in after its database migration and bridge exist.
    os.environ.setdefault("OPERATOR_ORDER_CREATE_ENABLED", "false")
    os.environ.setdefault("OPERATOR_EMAIL_SEND_ENABLED", "false")
    os.environ.setdefault("OPERATOR_AFFILIATE_WRITE_ENABLED", "false")
    try:
        port = int(os.environ.get("PORT", "8000"))
    except ValueError as exc:
        raise RuntimeError("PORT must be an integer") from exc
    if not 1 <= port <= 65535:
        raise RuntimeError("PORT must be between 1 and 65535")
    return {"app": "operator_server:app", "host": "0.0.0.0", "port": port}


def main():
    uvicorn.run(**production_settings())


if __name__ == "__main__":
    main()
