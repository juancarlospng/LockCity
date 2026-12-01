#!/usr/bin/env python3
"""Build a minimal, reproducible AW26 catalog import package.

The script intentionally copies only WooCommerce's standard product columns and
adds two staging-only metadata fields. It never reads or writes customers,
orders, users, payment data, or integration credentials.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable


AW26_PRODUCT_IDS = (
    3823,
    3854,
    3915,
    3932,
    3941,
    3950,
    3973,
    3979,
    3996,
    4005,
    4022,
    4040,
    4048,
    4067,
    4084,
    4093,
    4143,
)

SOURCE_ID_META = "Meta: _lock_city_source_product_id"
META_SYNC_META = "Meta: _wc_facebook_sync_enabled"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if not reader.fieldnames:
            raise ValueError(f"CSV has no header: {path}")
        return list(reader.fieldnames), list(reader)


def write_csv(path: Path, fieldnames: list[str], rows: Iterable[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def parent_source_id(parent_value: str) -> int | None:
    if not parent_value.startswith("id:"):
        return None
    try:
        return int(parent_value[3:])
    except ValueError:
        return None


def fetch_json(url: str) -> tuple[dict[str, object], dict[str, str]]:
    request = urllib.request.Request(url, headers={"User-Agent": "Lock-City-Catalog-Snapshot/1.0"})
    with urllib.request.urlopen(request, timeout=30) as response:
        payload = json.loads(response.read().decode("utf-8"))
        headers = {key.lower(): value for key, value in response.headers.items()}
    if not isinstance(payload, dict):
        raise ValueError(f"Expected object from {url}")
    return payload, headers


def fetch_store_objects(store_api_base: str, ids: Iterable[int]) -> dict[int, dict[str, object]]:
    base = store_api_base.rstrip("/")
    objects: dict[int, dict[str, object]] = {}

    def load(product_id: int) -> tuple[int, dict[str, object]]:
        payload, _ = fetch_json(f"{base}/products/{product_id}")
        return product_id, payload

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = {pool.submit(load, product_id): product_id for product_id in ids}
        for future in as_completed(futures):
            product_id, payload = future.result()
            objects[product_id] = payload
    return objects


def fetch_store_collection(store_api_base: str) -> list[dict[str, object]]:
    base = store_api_base.rstrip("/")
    output: list[dict[str, object]] = []
    for page in range(1, 10):
        request = urllib.request.Request(
            f"{base}/products?per_page=100&page={page}",
            headers={"User-Agent": "Lock-City-Catalog-Snapshot/1.0"},
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
        if not isinstance(payload, list):
            raise ValueError("Store API collection did not return an array")
        output.extend(item for item in payload if isinstance(item, dict))
        if len(payload) < 100:
            break
    return output


def image_is_reachable(url: str) -> bool:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "Lock-City-Catalog-Snapshot/1.0", "Range": "bytes=0-0"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return 200 <= response.status < 400
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
        return False


def live_image_map(objects: dict[int, dict[str, object]]) -> tuple[dict[int, list[str]], list[str]]:
    candidates: dict[int, list[str]] = {}
    all_urls: set[str] = set()
    for product_id, payload in objects.items():
        urls = []
        for image in payload.get("images", []):
            if isinstance(image, dict) and isinstance(image.get("src"), str):
                url = image["src"].strip()
                if url and url not in urls:
                    urls.append(url)
                    all_urls.add(url)
        candidates[product_id] = urls

    reachable: dict[str, bool] = {}
    with ThreadPoolExecutor(max_workers=12) as pool:
        futures = {pool.submit(image_is_reachable, url): url for url in all_urls}
        for future in as_completed(futures):
            reachable[futures[future]] = future.result()

    filtered = {
        product_id: [url for url in urls if reachable.get(url, False)]
        for product_id, urls in candidates.items()
    }
    broken = sorted(url for url, is_ok in reachable.items() if not is_ok)
    return filtered, broken


def build_package(
    source: Path,
    staging_backup: Path,
    output: Path,
    live_source_base: str | None = None,
    staging_store_api: str | None = None,
) -> dict[str, object]:
    columns, production = read_csv(source)
    _, staging = read_csv(staging_backup)
    targets = set(AW26_PRODUCT_IDS)

    parents = [row for row in production if row.get("ID", "").isdigit() and int(row["ID"]) in targets]
    variations = [row for row in production if parent_source_id(row.get("Parent", "")) in targets]

    found_ids = {int(row["ID"]) for row in parents}
    missing = sorted(targets - found_ids)
    duplicates = sorted(pid for pid in targets if sum(int(r["ID"]) == pid for r in parents) != 1)
    if missing or duplicates:
        raise ValueError(f"Invalid parent set; missing={missing}, non_unique={duplicates}")

    sku_rows = [row for row in parents + variations if row.get("SKU", "").strip()]
    sku_counts: dict[str, int] = {}
    for row in sku_rows:
        sku = row["SKU"].strip()
        sku_counts[sku] = sku_counts.get(sku, 0) + 1
    duplicate_skus = sorted(sku for sku, count in sku_counts.items() if count > 1)
    if duplicate_skus:
        raise ValueError(f"Duplicate source SKUs: {duplicate_skus}")

    staging_skus = {row.get("SKU", "").strip() for row in staging if row.get("SKU", "").strip()}
    staging_names = {row.get("Name", "").strip() for row in staging if row.get("Name", "").strip()}
    baseline_names = set(staging_names)
    live_staging_names: set[str] = set()
    if staging_store_api:
        live_staging = fetch_store_collection(staging_store_api)
        live_staging_names = {
            str(item.get("name", "")).strip() for item in live_staging if str(item.get("name", "")).strip()
        }
        staging_names.update(live_staging_names)
    conflicts = []
    for row in parents + variations:
        sku = row.get("SKU", "").strip()
        name = row.get("Name", "").strip()
        if sku and sku in staging_skus:
            conflicts.append({"source_id": row["ID"], "kind": "sku", "value": sku})
        elif row in parents and name in baseline_names:
            conflicts.append({"source_id": row["ID"], "kind": "name", "value": name})

    if conflicts:
        raise ValueError(f"Staging conflicts detected: {json.dumps(conflicts, ensure_ascii=False)}")

    output.mkdir(parents=True, exist_ok=True)
    out_columns = columns + [SOURCE_ID_META, META_SYNC_META]

    live_images: dict[int, list[str]] = {}
    broken_images: list[str] = []
    if live_source_base:
        source_ids = [int(row["ID"]) for row in parents + variations]
        live_objects = fetch_store_objects(live_source_base, source_ids)
        live_images, broken_images = live_image_map(live_objects)

    parent_rows = []
    for source_row in parents:
        if source_row.get("Name", "").strip() in live_staging_names - baseline_names:
            continue
        row = dict(source_row)
        source_id = row["ID"]
        row["ID"] = ""
        row["Parent"] = ""
        if live_source_base:
            row["Images"] = ", ".join(live_images.get(int(source_id), []))
        row[SOURCE_ID_META] = source_id
        row[META_SYNC_META] = "no"
        parent_rows.append(row)

    variation_template_rows = []
    for source_row in variations:
        row = dict(source_row)
        source_id = row["ID"]
        parent_id = parent_source_id(row["Parent"])
        row["ID"] = ""
        row["Parent"] = f"SOURCE_ID:{parent_id}"
        if live_source_base:
            row["Images"] = ", ".join(live_images.get(int(source_id), []))
        row[SOURCE_ID_META] = source_id
        row[META_SYNC_META] = "no"
        variation_template_rows.append(row)

    parents_path = output / "aw26-parents-import.csv"
    template_path = output / "aw26-variations-template.csv"
    write_csv(parents_path, out_columns, parent_rows)
    write_csv(template_path, out_columns, variation_template_rows)

    manifest: dict[str, object] = {
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "source": {
            "host": "commerce.lockcityclothes.com",
            "file": source.name,
            "sha256": sha256(source),
            "rows": len(production),
        },
        "staging_backup": {
            "host": "pruebasv2.lockcityclothes.com",
            "file": staging_backup.name,
            "sha256": sha256(staging_backup),
            "rows": len(staging),
        },
        "scope": {
            "product_ids": list(AW26_PRODUCT_IDS),
            "parents": len(parent_rows),
            "variations": len(variation_template_rows),
            "total_rows": len(parent_rows) + len(variation_template_rows),
        },
        "safety": {
            "production_writes": 0,
            "customer_order_user_rows": 0,
            "facebook_sync_enabled": False,
            "printful_metadata_copied": False,
            "ids_preserved_as_woo_ids": False,
            "staging_conflicts": conflicts,
            "broken_source_images_excluded": broken_images,
            "reused_parent_names": sorted((live_staging_names - baseline_names) & {r["Name"] for r in parents}),
        },
        "outputs": {
            parents_path.name: sha256(parents_path),
            template_path.name: sha256(template_path),
        },
    }
    manifest_path = output / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def finalize_variations(template: Path, mapping_path: Path, output: Path) -> dict[str, object]:
    columns, rows = read_csv(template)
    mapping_raw = json.loads(mapping_path.read_text(encoding="utf-8"))
    mapping = {str(key): int(value) for key, value in mapping_raw.items()}
    expected = {str(pid) for pid in AW26_PRODUCT_IDS if any(r.get("Parent") == f"SOURCE_ID:{pid}" for r in rows)}
    missing = sorted(expected - set(mapping))
    if missing:
        raise ValueError(f"Missing parent mappings: {missing}")

    resolved = []
    for source_row in rows:
        row = dict(source_row)
        token = row.get("Parent", "")
        if not token.startswith("SOURCE_ID:"):
            raise ValueError(f"Unexpected parent token: {token}")
        source_parent = token.split(":", 1)[1]
        row["Parent"] = f"id:{mapping[source_parent]}"
        resolved.append(row)

    write_csv(output, columns, resolved)
    result = {"rows": len(resolved), "sha256": sha256(output), "parent_mapping": mapping}
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)

    build = subparsers.add_parser("build")
    build.add_argument("--source", type=Path, required=True)
    build.add_argument("--staging-backup", type=Path, required=True)
    build.add_argument("--output", type=Path, required=True)
    build.add_argument("--live-source-base")
    build.add_argument("--staging-store-api")

    finalize = subparsers.add_parser("finalize-variations")
    finalize.add_argument("--template", type=Path, required=True)
    finalize.add_argument("--mapping", type=Path, required=True)
    finalize.add_argument("--output", type=Path, required=True)

    args = parser.parse_args()
    if args.command == "build":
        result = build_package(
            args.source,
            args.staging_backup,
            args.output,
            live_source_base=args.live_source_base,
            staging_store_api=args.staging_store_api,
        )
    else:
        result = finalize_variations(args.template, args.mapping, args.output)
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
