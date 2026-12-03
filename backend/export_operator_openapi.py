"""Export the integration contract without loading deployment secrets or MongoDB."""
import json
from pathlib import Path
from typing import Any

from operator_api import Aw26HardHide, Aw26ProductPatch, Rename
from operator_affiliates import (AffiliateCreate, AffiliatePatch,
                                 CommissionMutation, CommissionSync,
                                 WithdrawalCreate, WithdrawalMutation)
from operator_affiliate_applications import (
    AffiliateApplicationApprove, AffiliateApplicationPatch,
    AffiliateApplicationSubmit)
from operator_auth import LoginBody
from operator_orders import AdminOrderCreate, AdminOrderEmail


def embedded_model_schema(model, name):
    """Keep Pydantic's local $defs references valid after component embedding."""
    schema = model.model_json_schema()

    def rewrite(value):
        if isinstance(value, dict):
            return {key: (item.replace("#/$defs/", f"#/components/schemas/{name}/$defs/")
                          if key == "$ref" and isinstance(item, str) else rewrite(item))
                    for key, item in value.items()}
        if isinstance(value, list):
            return [rewrite(item) for item in value]
        return value

    return rewrite(schema)


def contract():
    error = {
        "type": "object", "required": ["error"],
        "properties": {"error": {"type": "string"},
                       "operation_id": {"type": "string", "format": "uuid"},
                       "verified": {"type": "boolean"}},
    }
    product = {
        "type": "object", "required": ["id", "name", "slug", "status", "type", "version"],
        "properties": {
            "id": {"type": "integer"}, "name": {"type": "string"},
            "slug": {"type": "string"}, "status": {"type": "string"},
            "type": {"type": "string"},
            "version": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
        },
    }
    ref = {"$ref": "#/components/schemas/Product"}
    patch_result = {
        "type": "object", "required": ["operation_id", "verified"],
        "properties": {"operation_id": {"type": "string", "format": "uuid"},
                       "verified": {"type": "boolean"}, "product": ref,
                       "error": {"type": "string"}},
    }
    audit_record = {
        "type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "product_id": {"type": "integer"}, "reason": {"type": "string"},
            "actor": {"type": "string"}, "created_at": {"type": "string", "format": "date-time"},
            "state": {"type": "string"},
            "before": {"anyOf": [ref, {"type": "null"}]},
            "after": {"anyOf": [ref, {"type": "null"}]},
            "http_status": {"type": "integer"}, "result": patch_result,
        },
    }
    schemas = {
        "Product": product, "Error": error, "Rename": Rename.model_json_schema(),
        "Login": embedded_model_schema(LoginBody, "Login"),
        "AdminOrderCreate": embedded_model_schema(AdminOrderCreate, "AdminOrderCreate"),
        "AdminOrderEmail": embedded_model_schema(AdminOrderEmail, "AdminOrderEmail"),
        "AffiliateCreate": embedded_model_schema(AffiliateCreate, "AffiliateCreate"),
        "AffiliatePatch": embedded_model_schema(AffiliatePatch, "AffiliatePatch"),
        "CommissionSync": embedded_model_schema(CommissionSync, "CommissionSync"),
        "CommissionMutation": embedded_model_schema(CommissionMutation, "CommissionMutation"),
        "WithdrawalCreate": embedded_model_schema(WithdrawalCreate, "WithdrawalCreate"),
        "WithdrawalMutation": embedded_model_schema(
            WithdrawalMutation, "WithdrawalMutation"),
        "AffiliateApplicationSubmit": embedded_model_schema(
            AffiliateApplicationSubmit, "AffiliateApplicationSubmit"),
        "AffiliateApplicationPatch": embedded_model_schema(
            AffiliateApplicationPatch, "AffiliateApplicationPatch"),
        "AffiliateApplicationApprove": embedded_model_schema(
            AffiliateApplicationApprove, "AffiliateApplicationApprove"),
        "AuthSession": {"type": "object", "required": [
            "authenticated", "email", "csrf_token", "expires_at"], "properties": {
                "authenticated": {"type": "boolean"}, "email": {"type": "string"},
                "csrf_token": {"type": "string"},
                "expires_at": {"type": "string", "format": "date-time"}}},
        "AdminOrderResult": {"type": "object", "required": [
            "operation_id", "order_id", "status", "verified"], "properties": {
                "operation_id": {"type": "string", "format": "uuid"},
                "order_id": {"type": "integer"}, "status": {"type": "string"},
                "currency": {"type": "string"}, "total": {"type": "string"},
                "verified": {"type": "boolean"}, "replayed": {"type": "boolean"}}},
        "AdminEmailResult": {"type": "object", "required": [
            "operation_id", "order_id", "template", "sent", "verified"],
                             "properties": {
                                 "operation_id": {"type": "string", "format": "uuid"},
                                 "order_id": {"type": "integer"},
                                 "template": {"type": "string"},
                                 "sent": {"type": "boolean"},
                                 "verified": {"type": "boolean"},
                                 "replayed": {"type": "boolean"}}},
        "WooEmailTemplates": {"type": "object", "required": ["templates"],
                              "properties": {"templates": {"type": "array", "items": {
                                  "type": "object", "required": ["id", "enabled", "class"],
                                  "properties": {"id": {"type": "string"},
                                                 "enabled": {"type": "boolean"},
                                                 "class": {"type": "string"}}}}}},
        "Aw26ProductPatch": Aw26ProductPatch.model_json_schema(),
        "Aw26HardHide": Aw26HardHide.model_json_schema(),
        "Aw26Product": {"type": "object", "required": [
            "id", "name", "status", "type", "categories", "images", "attributes",
            "variation_ids", "variations", "printful", "version"], "properties": {
                "id": {"type": "integer"}, "name": {"type": "string"},
                "slug": {"type": "string"}, "status": {"type": "string"},
                "type": {"type": "string"}, "catalog_visibility": {"type": "string"},
                "description": {"type": "string"},
                "short_description": {"type": "string"}, "menu_order": {"type": "integer"},
                "categories": {"type": "array", "items": {"type": "object"}},
                "images": {"type": "array", "items": {"type": "object"}},
                "attributes": {"type": "array", "items": {"type": "object"}},
                "variation_ids": {"type": "array", "items": {"type": "integer"}},
                "variations": {"type": "array", "items": {"type": "object"}},
                "printful": {"type": "array", "items": {"type": "object"}},
                "version": {"type": "string", "pattern": "^[a-f0-9]{64}$"}}},
        "Aw26Products": {"type": "object", "required": ["products"], "properties": {
            "products": {"type": "array", "items": {
                "$ref": "#/components/schemas/Aw26Product"}}}},
        "Aw26PatchResult": {"type": "object", "required": ["operation_id", "verified"],
                            "properties": {
                                "operation_id": {"type": "string", "format": "uuid"},
                                "verified": {"type": "boolean"},
                                "product": {"$ref": "#/components/schemas/Aw26Product"},
                                "error": {"type": "string"}}},
        "Aw26Category": {"type": "object", "required": [
            "id", "name", "slug", "parent", "parent_name"], "properties": {
                "id": {"type": "integer"}, "name": {"type": "string"},
                "slug": {"type": "string"}, "parent": {"type": "integer"},
                "parent_name": {"type": "string"}, "created": {"type": "boolean"}}},
        "Aw26Categories": {"type": "object", "required": ["categories"], "properties": {
            "categories": {"type": "array", "items": {
                "$ref": "#/components/schemas/Aw26Category"}}}},
        "Status": {"type": "object", "required": [
            "status", "audit", "woocommerce", "environment", "woo_target",
            "wordpress_target", "paypal_environment", "printful_context", "writes_enabled",
            "order_create_enabled", "email_send_enabled", "affiliate_writes_enabled"],
                   "properties": {"status": {"type": "string"}, "audit": {"type": "string"},
                                  "woocommerce": {"type": "string"}, "writes_enabled": {"type": "boolean"},
                                  "order_create_enabled": {"type": "boolean"},
                                  "email_send_enabled": {"type": "boolean"},
                                  "affiliate_writes_enabled": {"type": "boolean"},
                                  "environment": {"type": "string", "enum": ["production", "staging"]},
                                  "woo_target": {"type": ["string", "null"]},
                                  "wordpress_target": {"type": ["string", "null"]},
                                  "paypal_environment": {"type": "string"},
                                  "printful_context": {"type": "object",
                                                       "properties": {
                                                           "store_configured": {"type": "boolean"},
                                                           "access": {"type": "string"}},
                                                       "required": ["store_configured", "access"]},
                                  "aw26_product_writes_enabled": {"type": "boolean"},
                                  "aw26_publish_enabled": {"type": "boolean"}}},
        "PreorderStatus": {"type": "object", "required": [
            "aw26_preorder_sales_enabled", "source", "environment", "checked_at"],
            "properties": {
                "aw26_preorder_sales_enabled": {"type": "boolean"},
                "source": {"type": "string", "const": "wordpress_runtime"},
                "environment": {"type": "string"},
                "checked_at": {"type": "string", "format": "date-time"}}},
        "OrderLine": {"type": "object", "required": [
            "product_id", "variation_id", "quantity", "subtotal", "total"],
            "properties": {
                "product_id": {"type": "integer"}, "variation_id": {"type": "integer"},
                "quantity": {"type": "number"}, "subtotal": {"type": "string"},
                "total": {"type": "string"}}},
        "Order": {"type": "object", "required": [
            "order_id", "status", "currency", "total", "shipping_total",
            "payment_method", "transaction_id_present", "payment_captured", "line_items",
            "metadata", "order_notes"], "properties": {
                "order_id": {"type": "integer"},
                "date_created": {"type": ["string", "null"]},
                "status": {"type": "string"}, "currency": {"type": "string"},
                "total": {"type": "string"}, "shipping_total": {"type": "string"},
                "payment_method": {"type": "string"},
                "transaction_id_present": {"type": "boolean"},
                "payment_captured": {"type": "boolean"},
                "line_items": {"type": "array", "items": {
                    "$ref": "#/components/schemas/OrderLine"}},
                "metadata": {"type": "object"},
                "order_notes": {"type": "array", "items": {"type": "object"}}}},
        "Orders": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/Order"}},
            "count": {"type": "integer"}, "scanned": {"type": "integer"},
            "scan_limited": {"type": "boolean"}}},
        "Products": {"type": "object", "properties": {
            "products": {"type": "array", "items": ref}, "page": {"type": "integer"},
            "per_page": {"type": "integer"}, "total": {"type": "integer"},
            "total_pages": {"type": "integer"}, "next_page": {"type": ["integer", "null"]}}},
        "PatchResult": patch_result,
        "Audit": {"type": "object", "properties": {
            "operations": {"type": "array", "items": audit_record},
            "events": {"type": "array", "items": {"type": "object"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "Affiliate": {"type": "object", "required": [
            "affiliate_id", "display_name", "status", "commission_rate",
            "created_at", "updated_at"], "properties": {
                "affiliate_id": {"type": "string", "format": "uuid"},
                "display_name": {"type": "string"}, "status": {"type": "string"},
                "coupon_code": {"type": ["string", "null"]},
                "referral_slug": {"type": ["string", "null"],
                                  "pattern": "^[a-z0-9]+(?:-[a-z0-9]+)*$"},
                "commission_rate": {"type": "string"},
                "pending": {"type": "string"}, "available": {"type": "string"},
                "reserved": {"type": "string"}, "paid": {"type": "string"},
                "total_commissions": {"type": "integer"},
                "total_orders_attributed": {"type": "integer"},
                "created_at": {"type": "string", "format": "date-time"},
                "updated_at": {"type": "string", "format": "date-time"}}},
        "AffiliateList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/Affiliate"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "AffiliateMutationResult": {"type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "verified": {"type": "boolean"}, "replayed": {"type": "boolean"},
            "affiliate": {"$ref": "#/components/schemas/Affiliate"}}},
        "ReferralResolution": {"type": "object", "required": [
            "affiliate_id", "referral_slug"], "properties": {
                "affiliate_id": {"type": "string", "format": "uuid"},
                "referral_slug": {"type": "string",
                                  "pattern": "^[a-z0-9]+(?:-[a-z0-9]+)*$"}}},
        "Commission": {"type": "object", "properties": {
            "commission_id": {"type": "string", "format": "uuid"},
            "affiliate_id": {"type": "string", "format": "uuid"},
            "order_id": {"type": "integer"}, "order_line_id": {"type": "integer"},
            "product_id": {"type": "integer"}, "product_name": {"type": ["string", "null"]},
            "eligible_net_amount": {"type": "string"},
            "refunded_eligible_net_amount": {"type": "string"},
            "commission_rate_snapshot": {"type": "string"},
            "commission_amount": {"type": "string"}, "status": {"type": "string"}}},
        "CommissionList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/Commission"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "CommissionMutationResult": {"type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "verified": {"type": "boolean"}, "replayed": {"type": "boolean"},
            "commission": {"$ref": "#/components/schemas/Commission"},
            "commissions": {"type": "array", "items": {
                "$ref": "#/components/schemas/Commission"}}}},
        "AffiliateSummary": {"type": "object", "properties": {
            "affiliate_id": {"type": "string", "format": "uuid"},
            "currency": {"type": "string"}, "pending": {"type": "string"},
            "available": {"type": "string"}, "reserved": {"type": "string"},
            "paid": {"type": "string"}, "reversed": {"type": "string"},
            "total_commissions": {"type": "integer"},
            "total_orders_attributed": {"type": "integer"}}},
        "Withdrawal": {"type": "object", "properties": {
            "withdrawal_id": {"type": "string", "format": "uuid"},
            "affiliate_id": {"type": "string", "format": "uuid"},
            "amount": {"type": "string"}, "status": {"type": "string", "enum": [
                "requested", "approved", "paid", "cancelled"]},
            "requested_at": {"type": "string", "format": "date-time"},
            "approved_at": {"type": ["string", "null"], "format": "date-time"},
            "paid_at": {"type": ["string", "null"], "format": "date-time"},
            "approved_by": {"type": ["string", "null"]},
            "approval_reason": {"type": ["string", "null"]},
            "paid_by": {"type": ["string", "null"]},
            "payment_reason": {"type": ["string", "null"]},
            "payment_reference": {"type": ["string", "null"]}}},
        "WithdrawalList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/Withdrawal"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "WithdrawalMutationResult": {"type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "verified": {"type": "boolean"}, "replayed": {"type": "boolean"},
            "withdrawal": {"$ref": "#/components/schemas/Withdrawal"}}},
        "AffiliateAudit": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"type": "object"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "AffiliateApplication": {"type": "object", "required": [
            "application_id", "full_name", "email", "country", "status", "created_at"],
            "properties": {
                "application_id": {"type": "string", "format": "uuid"},
                "full_name": {"type": "string"}, "email": {"type": "string", "format": "email"},
                "country": {"type": "string", "pattern": "^[A-Z]{2}$"},
                "instagram_url": {"type": ["string", "null"], "format": "uri"},
                "tiktok_url": {"type": ["string", "null"], "format": "uri"},
                "website_url": {"type": ["string", "null"], "format": "uri"},
                "audience_size": {"type": ["integer", "null"]},
                "about": {"type": ["string", "null"]}, "motivation": {"type": "string"},
                "status": {"type": "string", "enum": [
                    "pending", "under_review", "approved", "rejected"]},
                "internal_notes": {"type": ["string", "null"]},
                "affiliate_id": {"type": ["string", "null"], "format": "uuid"},
                "created_at": {"type": "string", "format": "date-time"},
                "updated_at": {"type": "string", "format": "date-time"}}},
        "AffiliateApplicationList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {
                "$ref": "#/components/schemas/AffiliateApplication"}},
            "page": {"type": "integer"}, "per_page": {"type": "integer"}}},
        "AffiliateApplicationSubmitResult": {"type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "application_id": {"type": "string", "format": "uuid"},
            "status": {"type": "string", "const": "pending"},
            "verified": {"type": "boolean"}, "replayed": {"type": "boolean"}}},
        "AffiliateApplicationPublicStatus": {"type": "object", "required": [
            "submissions_enabled"], "properties": {
                "submissions_enabled": {"type": "boolean"}}},
        "AffiliateApplicationMutationResult": {"type": "object", "properties": {
            "operation_id": {"type": "string", "format": "uuid"},
            "verified": {"type": "boolean"}, "replayed": {"type": "boolean"},
            "application": {"$ref": "#/components/schemas/AffiliateApplication"},
            "affiliate": {"$ref": "#/components/schemas/Affiliate"}}},
        "PrintfulStatus": {"type": "object", "required": [
            "ok", "productTemplatesRead", "syncProductsRead"], "properties": {
                "ok": {"type": "boolean"}, "productTemplatesRead": {"type": "boolean"},
                "syncProductsRead": {"type": "boolean"},
                "errors": {"type": "object", "additionalProperties": {"type": "string"}}}},
        "PrintfulScopes": {
            "type": "object", "required": ["scopes", "orders_read"],
            "properties": {
                "scopes": {"type": "array", "items": {"type": "string"}},
                "orders_read": {"type": "boolean"}}},
        "PrintfulTemplate": {"type": "object", "required": [
            "id", "title", "catalogProductId", "externalProductId", "availableVariantIds",
            "colors", "sizes", "mockupUrl", "placements", "createdAt", "updatedAt"],
            "properties": {
                "id": {"type": "integer"}, "title": {"type": "string"},
                "catalogProductId": {"type": ["integer", "null"]},
                "externalProductId": {"type": ["string", "null"]},
                "availableVariantIds": {"type": "array", "items": {"type": "integer"}},
                "colors": {"type": "array", "items": {"type": "object"}},
                "sizes": {"type": "array", "items": {}},
                "mockupUrl": {"type": ["string", "null"]},
                "placements": {"type": "array", "items": {"type": "object"}},
                "createdAt": {"type": ["string", "null"]},
                "updatedAt": {"type": ["string", "null"]}}},
        "PrintfulTemplateList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/PrintfulTemplate"}},
            "limit": {"type": "integer"}, "offset": {"type": "integer"},
            "total": {"type": ["integer", "null"]}}},
        "PrintfulMockup": {"type": "object", "required": [
            "url", "placement", "position", "color", "variantIds", "type"],
            "properties": {
                "url": {"type": "string"}, "placement": {"type": ["string", "null"]},
                "position": {"type": ["string", "null"]}, "color": {"type": ["string", "null"]},
                "variantIds": {"type": "array", "items": {"type": "integer"}},
                "type": {"type": ["string", "null"]}}},
        "PrintfulTemplateDetail": {"allOf": [
            {"$ref": "#/components/schemas/PrintfulTemplate"},
            {"type": "object", "required": ["mockups"], "properties": {
                "mockups": {"type": "array", "items": {
                    "$ref": "#/components/schemas/PrintfulMockup"}}}}]},
        "MockupStyleCandidate": {"type": "object", "required": [
            "id", "category", "view", "restrictedVariantIds"], "properties": {
                "id": {"type": "integer"}, "category": {"type": ["string", "null"]},
                "view": {"type": ["string", "null"]},
                "restrictedVariantIds": {"type": "array", "items": {"type": "integer"}}}},
        "MockupStyles": {"type": "object", "properties": {
            "templateId": {"type": "integer"}, "availableVariantIds": {"type": "array", "items": {"type": "integer"}},
            "colors": {"type": "array", "items": {"type": "object"}},
            "placements": {"type": "array", "items": {"type": "object"}},
            "templatePlacements": {"type": "array", "items": {"type": "string"}},
            "stylesByPlacement": {"type": "object", "additionalProperties": {
                "type": "array", "items": {"$ref": "#/components/schemas/MockupStyleCandidate"}}},
            "styles": {"type": "array", "items": {"type": "object"}}}},
        "MockupPlan": {"type": "object", "properties": {
            "planId": {"type": "string", "format": "uuid"},
            "templateId": {"type": "integer"}, "product": {"type": "object"},
            "selectedRepresentativeVariants": {"type": "array", "items": {"type": "object"}},
            "colors": {"type": "array", "items": {"type": ["string", "null"]}},
            "templatePlacements": {"type": "array", "items": {"type": "string"}},
            "supportedStylesByPlacement": {"type": "object", "additionalProperties": {
                "type": "array", "items": {"$ref": "#/components/schemas/MockupStyleCandidate"}}},
            "recommendedCandidateStylesByPlacement": {"type": "object", "additionalProperties": {
                "type": "array", "items": {"$ref": "#/components/schemas/MockupStyleCandidate"}}},
            "plannedMockupStyleIds": {"type": "array", "items": {"type": "integer"}},
            "estimatedGeneratedFiles": {"type": "integer"},
            "plannedTaskCount": {"type": "integer"},
            "placements": {"type": "array", "items": {"type": "string"}},
            "requestedStyles": {"type": "array", "items": {"type": "object"}},
            "estimatedTaskCount": {"type": "integer"}}},
        "MockupPlanSelection": {"type": "object", "required": ["variantIds", "styleIds"],
                                "additionalProperties": False, "properties": {
                                    "variantIds": {"type": "array", "minItems": 1,
                                                   "maxItems": 20, "uniqueItems": True,
                                                   "items": {"type": "integer", "minimum": 1}},
                                    "styleIds": {"type": "array", "minItems": 1,
                                                 "maxItems": 50, "uniqueItems": True,
                                                 "items": {"type": "integer", "minimum": 1}}}},
        "MockupRequest": {"type": "object", "required": ["planId"],
                          "additionalProperties": False, "properties": {
                              "planId": {"type": "string", "format": "uuid"}}},
        "MockupTaskCreated": {"type": "object", "properties": {
            "templateId": {"type": "integer"}, "planId": {"type": "string", "format": "uuid"},
            "taskKeys": {"type": "array", "items": {"type": "integer"}},
            "status": {"type": "string"},
            "requestedVariants": {"type": "array", "items": {"type": "object"}},
            "requestedStyles": {"type": "array", "items": {"type": "object"}}}},
        "MockupTaskOutput": {"type": "object", "properties": {
            "url": {"type": "string", "format": "uri"},
            "variantId": {"type": "integer"},
            "designPlacement": {"type": ["string", "null"]},
            "mockupStyleId": {"type": "integer"},
            "mockupStyleName": {"type": ["string", "null"]},
            "mockupViewName": {"type": ["string", "null"]},
            "technique": {"type": ["string", "null"]},
            "dimensions": {"type": ["object", "null"]},
            "extraUpstreamOutput": {"type": "boolean"}}},
        "MockupTask": {"type": "object", "properties": {
            "id": {"type": "integer"}, "status": {"type": "string"},
            "failed": {"type": "boolean"},
            "resultStatus": {"type": ["string", "null"], "enum": [
                "PASS", "PASS_WITH_EXTRA_OUTPUT", "FAIL", None]},
            "requestedStylesPresent": {"type": "boolean"},
            "missingStyleIds": {"type": "array", "items": {"type": "integer"}},
            "extraStyleIds": {"type": "array", "items": {"type": "integer"}},
            "validationErrors": {"type": "array", "items": {"type": "string"}},
            "mockups": {"type": "array", "items": {
                "$ref": "#/components/schemas/MockupTaskOutput"}},
            "editorialRecommendation": {"type": ["object", "null"]}}},
        "PrintfulSyncProduct": {"type": "object", "required": [
            "syncProductId", "externalId", "name", "variantCount", "syncedCount",
            "thumbnailUrl", "ignored", "variants"], "properties": {
                "syncProductId": {"type": "integer"}, "externalId": {"type": ["string", "null"]},
                "name": {"type": "string"}, "variantCount": {"type": "integer"},
                "syncedCount": {"type": ["integer", "null"]},
                "thumbnailUrl": {"type": ["string", "null"]},
                "ignored": {"type": ["boolean", "null"]},
                "variants": {"type": "array", "items": {"type": "object"}}}},
        "PrintfulSyncProductList": {"type": "object", "properties": {
            "items": {"type": "array", "items": {"$ref": "#/components/schemas/PrintfulSyncProduct"}},
            "limit": {"type": "integer"}, "offset": {"type": "integer"},
            "total": {"type": ["integer", "null"]}}},
        "PrintfulOrder": {"type": "object", "required": [
            "printful_order_id", "status", "retail_costs", "items", "shipments",
            "manual_confirm_required", "production_started", "fulfillment_confirmed"],
            "properties": {
                "printful_order_id": {"type": "integer"},
                "external_id": {"type": ["string", "null"]},
                "status": {"type": "string"},
                "created_at": {"type": ["string", "null"]},
                "updated_at": {"type": ["string", "null"]},
                "retail_costs": {"type": "object"},
                "items": {"type": "array", "items": {"type": "object"}},
                "shipments": {"type": "array", "items": {"type": "object"}},
                "manual_confirm_required": {"type": ["boolean", "null"]},
                "production_started": {"type": ["boolean", "null"]},
                "fulfillment_confirmed": {"type": ["boolean", "null"]}}},
        "PrintfulOrders": {"type": "object", "properties": {
            "items": {"type": "array", "items": {
                "$ref": "#/components/schemas/PrintfulOrder"}},
            "limit": {"type": "integer"}, "offset": {"type": "integer"},
            "total": {"type": ["integer", "null"]}}},
        "PrintfulCatalogVariantPrices": {"type": "object", "required": [
            "catalogVariantId", "currency", "productionCurrency", "sellingRegionName",
            "variant", "product", "placements"], "properties": {
                "catalogVariantId": {"type": "integer"},
                "currency": {"type": ["string", "null"]},
                "productionCurrency": {"type": ["string", "null"]},
                "sellingRegionName": {"type": "string"},
                "variant": {"type": "object"}, "product": {"type": "object"},
                "placements": {"type": "array", "items": {"type": "object"}}}},
        "PrintfulCatalogProductPrices": {"type": "object", "required": [
            "catalogProductId", "currency", "productionCurrency", "sellingRegionName",
            "product", "placements", "variants"], "properties": {
                "catalogProductId": {"type": "integer"},
                "currency": {"type": ["string", "null"]},
                "productionCurrency": {"type": ["string", "null"]},
                "sellingRegionName": {"type": "string"},
                "product": {"type": "object"},
                "placements": {"type": "array", "items": {"type": "object"}},
                "variants": {"type": "array", "items": {"type": "object"}}}},
    }
    pagination = [{"name": name, "in": "query", "schema": {
        "type": "integer", "minimum": 1, "maximum": maximum, "default": default}}
        for name, maximum, default in [("page", 100000, 1), ("per_page", 100, 20)]]
    identifier = [{"name": "id", "in": "path", "required": True,
                   "schema": {"type": "integer", "minimum": 1, "maximum": 2147483647}}]
    affiliate_identifier = [{"name": "id", "in": "path", "required": True,
                             "schema": {"type": "string", "format": "uuid"}}]
    printful_pagination = [{"name": name, "in": "query", "schema": {
        "type": "integer", "minimum": minimum, "maximum": maximum, "default": default}}
        for name, minimum, maximum, default in [
            ("limit", 1, 100, 20), ("offset", 0, 1000000, 0)]]
    order_filters = [
        {"name": "status", "in": "query", "schema": {"type": "string"}},
        {"name": "product_id", "in": "query", "schema": {"type": "integer", "minimum": 1}},
        {"name": "after", "in": "query", "schema": {"type": "string", "format": "date-time"}},
        {"name": "before", "in": "query", "schema": {"type": "string", "format": "date-time"}},
        {"name": "payment_method", "in": "query", "schema": {"type": "string"}},
        {"name": "limit", "in": "query", "schema": {
            "type": "integer", "minimum": 1, "maximum": 100, "default": 20}},
    ]
    printful_order_filters = [
        *printful_pagination,
        {"name": "status", "in": "query", "schema": {"type": "string"}},
        {"name": "external_id", "in": "query", "schema": {"type": "string"}},
    ]
    printful_order_identifier = [{"name": "id", "in": "path", "required": True,
                                  "schema": {"type": "string", "pattern": "^@?[A-Za-z0-9_-]+$"}}]
    affiliate_filters = [
        *pagination,
        {"name": "status", "in": "query", "schema": {
            "type": "string", "enum": ["pending", "active", "suspended", "closed"]}},
        {"name": "coupon_code", "in": "query", "schema": {"type": "string"}},
        {"name": "search", "in": "query", "schema": {"type": "string", "maxLength": 100}},
    ]
    commission_filters = [
        *affiliate_identifier, *pagination,
        {"name": "status", "in": "query", "schema": {
            "type": "string", "enum": ["pending", "available", "reversed", "reserved", "paid"]}},
    ]
    application_filters = [
        *pagination,
        {"name": "status", "in": "query", "schema": {"type": "string", "enum": [
            "pending", "under_review", "approved", "rejected"]}},
        {"name": "search", "in": "query", "schema": {"type": "string", "maxLength": 100}},
    ]
    paths: dict[str, dict[str, dict[str, Any]]] = {}
    for suffix, method, operation_id, response, parameters in [
        ("/status", "get", "getStatus", "Status", []),
        ("/products", "get", "getProducts", "Products", pagination),
        ("/products/{id}", "get", "getProduct", "Product", identifier),
        ("/products/{id}", "patch", "updateProduct", "PatchResult", identifier),
        ("/preorder/status", "get", "getPreorderStatus", "PreorderStatus", []),
        ("/orders", "get", "getOrders", "Orders", order_filters),
        ("/orders", "post", "createAdminOrder", "AdminOrderResult", []),
        ("/orders/{id}", "get", "getOrder", "Order", identifier),
        ("/orders/{id}/email", "post", "sendAdminOrderEmail", "AdminEmailResult", identifier),
        ("/email-templates", "get", "getWooEmailTemplates", "WooEmailTemplates", []),
        ("/aw26/products", "get", "getAw26Products", "Aw26Products", []),
        ("/aw26/products/{id}", "get", "getAw26Product", "Aw26Product", identifier),
        ("/aw26/products/{id}", "patch", "updateAw26Product", "Aw26PatchResult", identifier),
        ("/aw26/products/{id}/hard-hide", "patch", "hardHideAw26Product", "Aw26PatchResult", identifier),
        ("/aw26/categories", "get", "getAw26Categories", "Aw26Categories", []),
        ("/aw26/categories/bootstrap", "post", "bootstrapAw26Categories", "Aw26Categories", []),
        ("/audit", "get", "getAudit", "Audit", pagination),
        ("/affiliates", "get", "getAffiliates", "AffiliateList", affiliate_filters),
        ("/affiliates", "post", "createAffiliate", "AffiliateMutationResult", []),
        ("/affiliate-applications/public-status", "get",
         "getAffiliateApplicationPublicStatus", "AffiliateApplicationPublicStatus", []),
        ("/affiliate-applications", "post", "submitAffiliateApplication",
         "AffiliateApplicationSubmitResult", []),
        ("/affiliate-applications", "get", "getAffiliateApplications",
         "AffiliateApplicationList", application_filters),
        ("/affiliate-applications/{id}", "get", "getAffiliateApplication",
         "AffiliateApplication", affiliate_identifier),
        ("/affiliate-applications/{id}/audit", "get", "getAffiliateApplicationAudit",
         "AffiliateAudit", [*affiliate_identifier, *pagination]),
        ("/affiliate-applications/{id}", "patch", "updateAffiliateApplication",
         "AffiliateApplicationMutationResult", affiliate_identifier),
        ("/affiliate-applications/{id}/approve", "post", "approveAffiliateApplication",
         "AffiliateApplicationMutationResult", affiliate_identifier),
        ("/referrals/{slug}", "get", "resolveReferral", "ReferralResolution", [{
            "name": "slug", "in": "path", "required": True,
            "schema": {"type": "string", "pattern": "^[a-z0-9]+(?:-[a-z0-9]+)*$",
                       "minLength": 2, "maxLength": 80}}]),
        ("/affiliates/{id}", "get", "getAffiliate", "Affiliate", affiliate_identifier),
        ("/affiliates/{id}", "patch", "updateAffiliate", "AffiliateMutationResult", affiliate_identifier),
        ("/affiliates/{id}/commissions", "get", "getAffiliateCommissions", "CommissionList",
         commission_filters),
        ("/affiliates/{id}/commissions/sync", "post", "syncAffiliateCommissions",
         "CommissionMutationResult", affiliate_identifier),
        ("/affiliates/{id}/summary", "get", "getAffiliateSummary", "AffiliateSummary",
         affiliate_identifier),
        ("/affiliates/{id}/withdrawals", "get", "getAffiliateWithdrawals", "WithdrawalList",
         [*affiliate_identifier, *pagination]),
        ("/affiliates/{id}/withdrawals", "post", "createAffiliateWithdrawal",
         "WithdrawalMutationResult", affiliate_identifier),
        ("/affiliates/{id}/audit", "get", "getAffiliateAudit", "AffiliateAudit",
         [*affiliate_identifier, *pagination]),
        ("/commissions/{id}/approve", "post", "approveCommission",
         "CommissionMutationResult", affiliate_identifier),
        ("/commissions/{id}/reverse", "post", "reverseCommission",
         "CommissionMutationResult", affiliate_identifier),
        ("/withdrawals/{id}/approve", "post", "approveWithdrawal",
         "WithdrawalMutationResult", affiliate_identifier),
        ("/withdrawals/{id}/paid", "post", "markWithdrawalPaid",
         "WithdrawalMutationResult", affiliate_identifier),
        ("/withdrawals/{id}/cancel", "post", "cancelWithdrawal",
         "WithdrawalMutationResult", affiliate_identifier),
        ("/printful/status", "get", "getPrintfulStatus", "PrintfulStatus", []),
        ("/printful/scopes", "get", "getPrintfulScopes", "PrintfulScopes", []),
        ("/printful/templates", "get", "getPrintfulTemplates", "PrintfulTemplateList", printful_pagination),
        ("/printful/templates/{id}", "get", "getPrintfulTemplate", "PrintfulTemplateDetail", identifier),
        ("/printful/orders", "get", "getPrintfulOrders", "PrintfulOrders", printful_order_filters),
        ("/printful/orders/{id}", "get", "getPrintfulOrder", "PrintfulOrder", printful_order_identifier),
        ("/printful/templates/{id}/mockup-styles", "get", "getPrintfulMockupStyles", "MockupStyles", identifier),
        ("/printful/templates/{id}/mockup-tasks/dry-run", "post", "createPrintfulMockupPlan", "MockupPlan", identifier),
        ("/printful/templates/{id}/mockup-tasks", "post", "createPrintfulMockupTask", "MockupTaskCreated", identifier),
        ("/printful/mockup-tasks/{id}", "get", "getPrintfulMockupTask", "MockupTask", identifier),
        ("/printful/sync-products", "get", "getPrintfulSyncProducts",
         "PrintfulSyncProductList", printful_pagination),
        ("/printful/sync-products/{id}", "get", "getPrintfulSyncProduct",
         "PrintfulSyncProduct", identifier),
        ("/printful/catalog-variants/{id}/prices", "get",
         "getPrintfulCatalogVariantPrices", "PrintfulCatalogVariantPrices", identifier),
        ("/printful/catalog-products/{id}/prices", "get",
         "getPrintfulCatalogProductPrices", "PrintfulCatalogProductPrices", identifier),
    ]:
        operation: dict[str, Any] = {
            "operationId": operation_id, "security": [{"OperatorBearer": []}],
            "parameters": parameters,
            "responses": {"200": {"description": "Success", "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/" + response}}}}},
        }
        for code, description in {
            "400": "Invalid input", "401": "Unauthorized", "403": "Writes disabled",
            "404": "Product not found", "409": "Version conflict, idempotency conflict or operation busy",
            "413": "Body too large", "502": "WooCommerce or verification error",
            "503": "Not configured, unavailable or uncertain outcome",
        }.items():
            operation["responses"][code] = {"description": description, "content": {
                "application/json": {"schema": {"$ref": "#/components/schemas/Error"}}}}
        if operation_id == "updateProduct":
            operation["description"] = (
                "Rename only. Production writes must remain disabled. Uses expected_version from GET, "
                "reason and idempotency_key. No other WooCommerce fields are accepted. "
                "An uncertain operation must not be retried with a different key. "
                "External WordPress edits are not protected by an atomic compare-and-swap.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Rename"}}}}
        if operation_id == "createAdminOrder":
            operation["description"] = (
                "Create a pending/on-hold Woo order. Woo validates products, variations, stock, "
                "prices, tax and shipping. Prices, totals, payment data and set_paid are forbidden. "
                "Requires a cookie session + CSRF or the server-to-server bearer credential, a "
                "separate feature flag, generalized audit reservation and read-after-write.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/AdminOrderCreate"}}}}
            operation["responses"]["201"] = operation["responses"].pop("200")
        if operation_id == "sendAdminOrderEmail":
            operation["description"] = (
                "Send one allowlisted WooCommerce customer template. The recipient is always read "
                "from the order; arbitrary recipients, subjects and HTML are forbidden.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/AdminOrderEmail"}}}}
        affiliate_bodies = {
            "createAffiliate": "AffiliateCreate", "updateAffiliate": "AffiliatePatch",
            "syncAffiliateCommissions": "CommissionSync",
            "createAffiliateWithdrawal": "WithdrawalCreate",
            "approveCommission": "CommissionMutation", "reverseCommission": "CommissionMutation",
            "approveWithdrawal": "WithdrawalMutation", "markWithdrawalPaid": "WithdrawalMutation",
            "cancelWithdrawal": "CommissionMutation",
            "updateAffiliateApplication": "AffiliateApplicationPatch",
            "approveAffiliateApplication": "AffiliateApplicationApprove",
        }
        if operation_id in affiliate_bodies:
            operation["description"] = (
                "Authenticated affiliate V02 mutation. Disabled unless the dedicated affiliate "
                "write flag is true; all mutations are audited and idempotent.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/" + affiliate_bodies[operation_id]}}}}
            if operation_id in {"createAffiliate", "createAffiliateWithdrawal"}:
                operation["responses"]["201"] = operation["responses"].pop("200")
        if operation_id == "submitAffiliateApplication":
            operation["security"] = []
            operation["description"] = (
                "Public, server-proxied application intake. Requires the private signed proxy "
                "contract, an idempotency key and database-backed rate limiting.")
            operation["parameters"] = [
                {"name": "Idempotency-Key", "in": "header", "required": True,
                 "schema": {"type": "string"}},
                {"name": "X-Lock-City-Application-Timestamp", "in": "header", "required": True,
                 "schema": {"type": "string"}},
                {"name": "X-Lock-City-Client-Fingerprint", "in": "header", "required": True,
                 "schema": {"type": "string", "pattern": "^[a-f0-9]{64}$"}},
                {"name": "X-Lock-City-Application-Signature", "in": "header", "required": True,
                 "schema": {"type": "string", "pattern": "^[a-f0-9]{64}$"}}]
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/AffiliateApplicationSubmit"}}}}
            operation["responses"]["201"] = operation["responses"].pop("200")
        if operation_id == "getAffiliateApplicationPublicStatus":
            operation["security"] = []
            operation["description"] = (
                "Public, cache-disabled boolean availability derived from the effective Operator "
                "submission flag. Missing configuration remains disabled and no secrets are exposed.")
        if operation_id == "updateAw26Product":
            operation["description"] = (
                "Controlled AW26 update restricted to the server-side WooCommerce product allowlist. "
                "Requires a separate feature flag, requires draft/hidden pre-launch state, keeps "
                "publication disabled, applies retail_price to the existing variations of variable "
                "products or the parent price of a simple product, and verifies the full product after "
                "writing.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Aw26ProductPatch"}}}}
        if operation_id == "hardHideAw26Product":
            operation["description"] = (
                "Set one verified AW26 allowlisted product to draft and hidden. No commercial field is "
                "accepted from the caller; every other normalized parent and variation field is verified "
                "unchanged after the write.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Aw26HardHide"}}}}
        if operation_id == "bootstrapAw26Categories":
            operation["description"] = (
                "Ensure only the root Accessories and AW26 categories. Existing categories are resolved "
                "by slug, name and hierarchy before creation. Requires AW26 writes enabled and "
                "publication disabled.")
        if operation_id == "createPrintfulMockupPlan":
            operation["description"] = ("Build and audit an AW26 representative-color mockup plan using only "
                                        "Printful GET requests. An optional exact variant/style selection is "
                                        "validated against the template. It never creates a Printful task.")
            operation["requestBody"] = {"required": False, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/MockupPlanSelection"}}}}
        if operation_id == "createPrintfulMockupTask":
            operation["description"] = ("Generate images for one existing Printful template. Requires the separate "
                                        "PRINTFUL_MOCKUP_GENERATION_ENABLED flag and a prior dry-run plan; "
                                        "does not publish products.")
            operation["requestBody"] = {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/MockupRequest"}}}}
        paths.setdefault("/api/operator/v1" + suffix, {})[method] = operation
    paths.update({
        "/api/auth/login": {"post": {
            "operationId": "operatorLogin", "security": [],
            "requestBody": {"required": True, "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Login"}}}},
            "responses": {"200": {"description": "Session created", "content": {
                "application/json": {"schema": {"$ref": "#/components/schemas/AuthSession"}}}},
                "401": {"description": "Generic login failure"},
                "429": {"description": "Rate limited"}}}},
        "/api/auth/logout": {"post": {
            "operationId": "operatorLogout", "security": [{"OperatorSession": []}],
            "parameters": [{"name": "X-CSRF-Token", "in": "header", "required": True,
                            "schema": {"type": "string"}}],
            "responses": {"200": {"description": "Session revoked"},
                          "403": {"description": "CSRF or origin rejected"}}}},
        "/api/auth/me": {"get": {
            "operationId": "getOperatorSession", "security": [{"OperatorSession": []}],
            "responses": {"200": {"description": "Current session", "content": {
                "application/json": {"schema": {"$ref": "#/components/schemas/AuthSession"}}}},
                "401": {"description": "Unauthorized"}}}},
    })
    return {
        "openapi": "3.1.0", "info": {
            "title": "LOCK CITY Operator API", "version": "1.0.0",
            "description": "Digital Administrator contract. Supply Bearer credentials separately; never in this file."},
        "servers": [{"url": "https://lock-city-operator-api.onrender.com"}],
        "security": [{"OperatorBearer": []}], "paths": paths,
        "components": {"securitySchemes": {
                           "OperatorBearer": {"type": "http", "scheme": "bearer"},
                           "OperatorSession": {"type": "apiKey", "in": "cookie",
                                               "name": "__Host-lc_operator_session"}},
                       "schemas": schemas},
    }


if __name__ == "__main__":
    Path(__file__).with_name("operator-openapi.json").write_text(
        json.dumps(contract(), indent=2) + "\n", encoding="utf-8")
