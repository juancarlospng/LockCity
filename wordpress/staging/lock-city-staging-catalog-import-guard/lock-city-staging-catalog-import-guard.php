<?php
/**
 * Plugin Name: Lock City Staging Catalog Import Guard
 * Description: Prevents outbound WooCommerce webhook delivery while the approved staging catalog snapshot is imported.
 * Version: 0.1.0
 */

defined('ABSPATH') || exit;

function lock_city_catalog_import_guard_is_staging(): bool {
    $host = strtolower((string) wp_parse_url(home_url('/'), PHP_URL_HOST));
    return $host === 'pruebasv2.lockcityclothes.com';
}

function lock_city_catalog_import_guard_admin_notice(): void {
    if (!current_user_can('manage_woocommerce')) {
        return;
    }

    $message = lock_city_catalog_import_guard_is_staging()
        ? 'Lock City staging catalog import guard is active: outbound WooCommerce webhooks are blocked.'
        : 'Lock City catalog import guard is inactive because this is not the authorized staging host.';

    printf(
        '<div class="notice notice-warning"><p>%s</p></div>',
        esc_html($message)
    );
}
add_action('admin_notices', 'lock_city_catalog_import_guard_admin_notice');

function lock_city_catalog_import_guard_block_webhook(bool $should_deliver): bool {
    if (!lock_city_catalog_import_guard_is_staging()) {
        return $should_deliver;
    }

    return false;
}
add_filter('woocommerce_webhook_should_deliver', 'lock_city_catalog_import_guard_block_webhook', PHP_INT_MAX);
