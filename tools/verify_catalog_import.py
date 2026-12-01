#!/usr/bin/env python3
"""Read-only verification of the controlled AW26 staging catalog import."""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

import httpx


AW26_PRODUCT_IDS = (
    3823, 3854, 3915, 3932, 3941, 3950, 3973, 3979, 3996,
    4005, 4022, 4040, 4048, 4067, 4084, 4093, 4143,
)


def read_rows(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def money_minor(value: str, minor_unit: int) -> str | None:
    if not value.strip():
        return None
    try:
        amount = Decimal(value)
    except InvalidOperation:
        return None
    return str(int(amount * (Decimal(10) ** minor_unit)))


def normalized_attributes(row: dict[str, str]) -> dict[str, str]:
    result: dict[str, str] = {}
    for index in range(1, 4):
        name = row.get(f"Attribute {index} name", "").strip().casefold()
        value = row.get(f"Attribute {index} value(s)", "").strip().casefold()
        value = re.sub(r"[\s/]+", "-", value).strip("-")
        if name and value:
            result[name] = value
    return result


async def get_json(client: httpx.AsyncClient, url: str) -> dict[str, Any]:
    response: httpx.Response | None = None
    for attempt in range(3):
        response = await client.get(url)
        if response.status_code < 500:
            break
        await asyncio.sleep(0.25 * (attempt + 1))
    assert response is not None
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict):
        raise ValueError(f"Expected object from {url}")
    return payload


async def image_ok(client: httpx.AsyncClient, url: str) -> bool:
    try:
        response = await client.get(url, headers={"Range": "bytes=0-0"}, timeout=10.0)
        return response.status_code in (200, 206)
    except httpx.HTTPError:
        return False


async def verify(args: argparse.Namespace) -> dict[str, Any]:
    rows = read_rows(args.source)
    mapping = {
        int(key): int(value)
        for key, value in json.loads(args.mapping.read_text(encoding="utf-8")).items()
    }
    parents = {int(row["ID"]): row for row in rows if row.get("ID") in {str(i) for i in AW26_PRODUCT_IDS}}
    variations_by_parent: dict[int, list[dict[str, str]]] = {source_id: [] for source_id in AW26_PRODUCT_IDS}
    for row in rows:
        parent = row.get("Parent", "")
        if parent.startswith("id:"):
            source_parent = int(parent.split(":", 1)[1])
            if source_parent in variations_by_parent:
                variations_by_parent[source_parent].append(row)

    issues: list[dict[str, Any]] = []
    product_results: list[dict[str, Any]] = []
    timeout = httpx.Timeout(15.0, read=20.0)
    limits = httpx.Limits(max_connections=12, max_keepalive_connections=8)
    async with httpx.AsyncClient(timeout=timeout, limits=limits, follow_redirects=True) as client:
        parent_payloads = await asyncio.gather(*[
            get_json(client, f"{args.store_api.rstrip('/')}/products/{mapping[source_id]}")
            for source_id in AW26_PRODUCT_IDS
        ])

        variation_ids = [
            int(item["id"])
            for payload in parent_payloads
            for item in payload.get("variations", [])
        ]
        variation_payloads = await asyncio.gather(*[
            get_json(client, f"{args.store_api.rstrip('/')}/products/{variation_id}")
            for variation_id in variation_ids
        ])
        staging_variations = {int(payload["id"]): payload for payload in variation_payloads}

        image_urls = sorted({
            image.get("src", "")
            for payload in parent_payloads
            for image in payload.get("images", [])
            if image.get("src")
        })
        image_status = dict(zip(image_urls, await asyncio.gather(*[
            image_ok(client, url) for url in image_urls
        ])))

        for source_id, payload in zip(AW26_PRODUCT_IDS, parent_payloads):
            expected_parent = parents[source_id]
            expected_variations = variations_by_parent[source_id]
            staging_parent_variations = payload.get("variations", [])
            if int(payload.get("id", 0)) != mapping[source_id]:
                issues.append({"source_id": source_id, "field": "parent_id", "actual": payload.get("id")})
            if payload.get("name") != expected_parent.get("Name"):
                issues.append({"source_id": source_id, "field": "name", "expected": expected_parent.get("Name"), "actual": payload.get("name")})
            if payload.get("type") != expected_parent.get("Type"):
                issues.append({"source_id": source_id, "field": "type", "expected": expected_parent.get("Type"), "actual": payload.get("type")})
            if len(staging_parent_variations) != len(expected_variations):
                issues.append({"source_id": source_id, "field": "variation_count", "expected": len(expected_variations), "actual": len(staging_parent_variations)})

            expected_by_sku = {row.get("SKU", ""): row for row in expected_variations}
            actual_by_sku: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
            for entry in staging_parent_variations:
                detail = staging_variations[int(entry["id"])]
                actual_by_sku[str(detail.get("sku", ""))] = (entry, detail)
            if set(actual_by_sku) != set(expected_by_sku):
                issues.append({
                    "source_id": source_id,
                    "field": "variation_skus",
                    "missing": sorted(set(expected_by_sku) - set(actual_by_sku)),
                    "unexpected": sorted(set(actual_by_sku) - set(expected_by_sku)),
                })

            for sku in sorted(set(expected_by_sku) & set(actual_by_sku)):
                expected = expected_by_sku[sku]
                entry, detail = actual_by_sku[sku]
                prices = detail.get("prices", {})
                minor_unit = int(prices.get("currency_minor_unit", 2))
                expected_regular = money_minor(expected.get("Regular price", ""), minor_unit)
                if expected_regular != str(prices.get("regular_price", "")):
                    issues.append({"source_id": source_id, "sku": sku, "field": "regular_price", "expected": expected_regular, "actual": prices.get("regular_price")})
                expected_stock = expected.get("In stock?", "") == "1"
                if expected_stock != bool(detail.get("is_in_stock")):
                    issues.append({"source_id": source_id, "sku": sku, "field": "stock", "expected": expected_stock, "actual": detail.get("is_in_stock")})
                actual_attrs = {
                    str(attribute.get("name", "")).casefold(): str(attribute.get("value", "")).casefold()
                    for attribute in entry.get("attributes", [])
                }
                if normalized_attributes(expected) != actual_attrs:
                    issues.append({"source_id": source_id, "sku": sku, "field": "attributes", "expected": normalized_attributes(expected), "actual": actual_attrs})

            if expected_parent.get("Type") == "simple":
                if payload.get("sku", "") != expected_parent.get("SKU", ""):
                    issues.append({"source_id": source_id, "field": "simple_sku", "expected": expected_parent.get("SKU"), "actual": payload.get("sku")})
                prices = payload.get("prices", {})
                expected_regular = money_minor(expected_parent.get("Regular price", ""), int(prices.get("currency_minor_unit", 2)))
                if expected_regular != str(prices.get("regular_price", "")):
                    issues.append({"source_id": source_id, "field": "simple_regular_price", "expected": expected_regular, "actual": prices.get("regular_price")})

            product_images = [image.get("src", "") for image in payload.get("images", []) if image.get("src")]
            broken_images = [url for url in product_images if not image_status.get(url, False)]
            if broken_images:
                issues.append({"source_id": source_id, "field": "images", "broken": broken_images})
            product_results.append({
                "source_id": source_id,
                "staging_id": mapping[source_id],
                "name": payload.get("name"),
                "type": payload.get("type"),
                "variations_expected": len(expected_variations),
                "variations_actual": len(staging_parent_variations),
                "images": len(product_images),
                "purchasable": bool(payload.get("is_purchasable")),
            })

    return {
        "pass": not issues,
        "parents": len(product_results),
        "variations_expected": sum(len(rows) for rows in variations_by_parent.values()),
        "variations_actual": sum(item["variations_actual"] for item in product_results),
        "unique_images": len(image_status),
        "reachable_images": sum(1 for ok in image_status.values() if ok),
        "issues": issues,
        "products": product_results,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--mapping", type=Path, required=True)
    parser.add_argument("--store-api", required=True)
    args = parser.parse_args()
    print(json.dumps(asyncio.run(verify(args)), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
