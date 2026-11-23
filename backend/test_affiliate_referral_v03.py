from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BRIDGE = (ROOT / "wordpress" / "lock-city-operator-bridge" /
          "lock-city-operator-bridge.php").read_text(encoding="utf-8")
PREORDER = (ROOT / "wordpress" / "lock-city-aw26-preorder" /
            "lock-city-aw26-preorder.php").read_text(encoding="utf-8")
MIGRATION = (Path(__file__).parent / "supabase" / "migrations" /
             "007_affiliate_referrals_v03.sql").read_text(encoding="utf-8")


def test_migration_keeps_coupon_fallback_and_adds_unique_normalized_slug():
    assert "add column if not exists referral_slug text" in MIGRATION
    assert "alter column coupon_code drop not null" in MIGRATION
    assert "affiliates_referral_slug_unique" in MIGRATION
    assert "lower(referral_slug)" in MIGRATION
    assert "referral_slug = lower(referral_slug)" in MIGRATION
    assert "coupon_code is not null or referral_slug is not null" in MIGRATION
    assert "revoke all on table public.affiliates from anon, authenticated" in MIGRATION


def test_bridge_accepts_only_a_signed_token_and_persists_minimal_metadata():
    assert "'namespace'       => self::REFERRAL_NAMESPACE" in BRIDGE
    assert "'token' => array( 'type' => 'string', 'maxLength' => 700 )" in BRIDGE
    assert "hash_hmac( 'sha256'" in BRIDGE
    assert "hash_equals( $expected, $signature )" in BRIDGE
    assert "_lock_city_affiliate_id" in BRIDGE
    assert "_lock_city_affiliate_source" in BRIDGE
    assert "_lock_city_affiliate_attributed_at" in BRIDGE
    assert "update_meta_data( '_lock_city_affiliate_source', 'referral_link' )" in BRIDGE
    assert "commission_rate" not in BRIDGE


def test_legacy_preorder_extension_no_longer_accepts_browser_affiliate_identity():
    assert "'affiliate_id'" not in PREORDER
    assert "lock_city_affiliate_id" not in PREORDER
    assert "lock-city-preorder" not in PREORDER
