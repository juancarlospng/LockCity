<?php
/**
 * Plugin Name: Lock City AW26 Pre-order
 * Description: Applies the approved AW26 pre-order prices and persists trusted order metadata for Store API checkout.
 * Version: 0.4.9
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce
 */

use Automattic\WooCommerce\StoreApi\Schemas\V1\CheckoutSchema;
use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;

defined( 'ABSPATH' ) || exit;

const LC_AW26_PREORDER_START = '2026-11-11T00:00:00Z';
const LC_AW26_PREORDER_END   = '2026-11-22T23:59:59Z';
const LC_AW26_STAGING_TEST_MODE_OPTION = 'lc_aw26_staging_test_mode';
const LC_AW26_CONTROLLED_TEST_PRICE_OPTION = 'lc_aw26_controlled_test_price';
const LC_AW26_CONTROLLED_TEST_PRODUCT_ID   = 4067;
const LC_AW26_CONTROLLED_TEST_VARIATION_ID = 4070;
const LC_AW26_CONTROLLED_TEST_PRICE        = '43.10';

/**
 * Render reCAPTCHA on the WooCommerce origin and pass only the short-lived
 * proof to the configured V2 origin. Secret keys never leave WordPress.
 */
function lc_aw26_render_recaptcha_bridge(): void {
	if ( ! isset( $_GET['lock_city_recaptcha'] ) || '1' !== sanitize_text_field( wp_unslash( $_GET['lock_city_recaptcha'] ) ) ) {
		return;
	}
	$origin = defined( 'LOCK_CITY_V2_ORIGIN' ) ? (string) LOCK_CITY_V2_ORIGIN : 'https://lock-city.vercel.app';
	$parts  = wp_parse_url( $origin );
	if ( ! is_array( $parts ) || 'https' !== ( $parts['scheme'] ?? '' ) || empty( $parts['host'] ) ) {
		status_header( 503 );
		exit;
	}
	$origin   = 'https://' . $parts['host'] . ( isset( $parts['port'] ) ? ':' . absint( $parts['port'] ) : '' );
	$settings = get_option( 'woocommerce_ppcp-recaptcha_settings', array() );
	$version  = isset( $_GET['version'] ) && 'v2' === sanitize_text_field( wp_unslash( $_GET['version'] ) ) ? 'v2' : 'v3';
	$site_key = is_array( $settings ) ? (string) ( $settings[ 'site_key_' . $version ] ?? '' ) : '';
	$theme    = is_array( $settings ) && 'dark' === ( $settings['v2_theme'] ?? '' ) ? 'dark' : 'light';
	nocache_headers();
	header( 'Content-Type: text/html; charset=utf-8' );
	header( "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' https://www.google.com https://www.gstatic.com; frame-src https://www.google.com; connect-src https://www.google.com; style-src 'unsafe-inline'; frame-ancestors " . $origin );
	$key_json     = wp_json_encode( $site_key );
	$origin_json  = wp_json_encode( $origin );
	$version_json = wp_json_encode( $version );
	if ( '' === $site_key ) {
		echo '<!doctype html><meta charset="utf-8"><script>parent.postMessage({type:"lock-city-recaptcha-error"},' . $origin_json . ');</script>';
		exit;
	}
	if ( 'v2' === $version ) {
		$theme_json = wp_json_encode( $theme );
		echo '<!doctype html><meta charset="utf-8"><div id="captcha"></div><script>function lcReady(){grecaptcha.render("captcha",{sitekey:' . $key_json . ',theme:' . $theme_json . ',callback:function(token){parent.postMessage({type:"lock-city-recaptcha",token:token,version:' . $version_json . '},' . $origin_json . ');}});}</script><script src="https://www.google.com/recaptcha/api.js?onload=lcReady&render=explicit" async defer></script>';
		exit;
	}
	echo '<!doctype html><meta charset="utf-8"><script src="https://www.google.com/recaptcha/api.js?render=' . esc_attr( rawurlencode( $site_key ) ) . '"></script><script>grecaptcha.ready(function(){grecaptcha.execute(' . $key_json . ',{action:"checkout"}).then(function(token){parent.postMessage({type:"lock-city-recaptcha",token:token,version:' . $version_json . '},' . $origin_json . ');}).catch(function(){parent.postMessage({type:"lock-city-recaptcha-error"},' . $origin_json . ');});});</script>';
	exit;
}
add_action( 'template_redirect', 'lc_aw26_render_recaptcha_bridge', 0 );

/** Server-owned prices. Browser values are never accepted as prices. */
function lc_aw26_preorder_prices(): array {
	return array(
		3823 => '69.00',
		3854 => '75.00',
		3915 => '32.00',
		3932 => '52.00',
		3941 => '50.00',
		3950 => '43.00',
		3973 => '38.00',
		3979 => '46.00',
		3996 => '57.00',
		4005 => '75.00',
		4022 => '43.00',
		4040 => '38.00',
		4048 => '46.00',
		4067 => '79.00',
		4084 => '57.00',
		4093 => '38.00',
		4143 => '64.00',
	);
}

function lc_aw26_excluded_product_ids(): array {
	return array( 3923, 4102 );
}

function lc_aw26_preorder_sales_enabled(): bool {
	return defined( 'AW26_PREORDER_SALES_ENABLED' ) && true === AW26_PREORDER_SALES_ENABLED;
}

/** Fail closed unless both configured WordPress URLs are the exact staging origin. */
function lc_aw26_is_exact_staging_target(): bool {
	$expected = 'https://pruebasv2.lockcityclothes.com';
	return $expected === untrailingslashit( home_url( '/' ) )
		&& $expected === untrailingslashit( site_url( '/' ) );
}

/** Fail closed unless WordPress identifies the exact production origin and environment. */
function lc_aw26_is_exact_production_target(): bool {
	$expected = 'https://commerce.lockcityclothes.com';
	return 'production' === wp_get_environment_type()
		&& $expected === untrailingslashit( home_url( '/' ) )
		&& $expected === untrailingslashit( site_url( '/' ) );
}

function lc_aw26_production_controlled_mode_requested(): bool {
	return defined( 'AW26_PREORDER_CONTROLLED_MODE' )
		&& true === AW26_PREORDER_CONTROLLED_MODE;
}

/** Parse the controlled product without permissive numeric coercion. */
function lc_aw26_production_controlled_product_id(): int {
	if ( ! defined( 'AW26_PREORDER_CONTROLLED_PRODUCT_ID' ) ) {
		return 0;
	}
	$raw = AW26_PREORDER_CONTROLLED_PRODUCT_ID;
	if ( is_int( $raw ) ) {
		$product_id = $raw;
	} elseif ( is_string( $raw ) && 1 === preg_match( '/^[0-9]+$/D', $raw ) ) {
		$product_id = (int) $raw;
	} else {
		return 0;
	}
	return 4067 === $product_id ? $product_id : 0;
}

function lc_aw26_production_controlled_mode_enabled(): bool {
	return lc_aw26_production_controlled_mode_requested()
		&& lc_aw26_is_exact_production_target()
		&& 4067 === lc_aw26_production_controlled_product_id();
}

/** The temporary price can exist only inside the exact controlled production window. */
function lc_aw26_controlled_test_price_enabled(): bool {
	return lc_aw26_production_controlled_mode_enabled()
		&& 'yes' === get_option( LC_AW26_CONTROLLED_TEST_PRICE_OPTION, 'no' );
}

/** Resolve only the verified L variation; all other products and sizes fail closed. */
function lc_aw26_controlled_test_price_for_product( $product ): ?string {
	if ( ! lc_aw26_controlled_test_price_enabled() || ! $product instanceof WC_Product_Variation ) {
		return null;
	}
	if ( LC_AW26_CONTROLLED_TEST_VARIATION_ID !== $product->get_id()
		|| LC_AW26_CONTROLLED_TEST_PRODUCT_ID !== $product->get_parent_id()
		|| 'l' !== strtolower( trim( (string) $product->get_attribute( 'size' ) ) ) ) {
		return null;
	}
	return LC_AW26_CONTROLLED_TEST_PRICE;
}

function lc_aw26_staging_test_option_enabled(): bool {
	return lc_aw26_is_exact_staging_target()
		&& 'yes' === get_option( LC_AW26_STAGING_TEST_MODE_OPTION, 'no' );
}

/**
 * Expose only the effective runtime switch to authenticated operators.
 * WooCommerce REST authentication handles Consumer Key/Secret server-side;
 * no configuration values, paths or credentials are returned.
 */
function lc_aw26_register_observability_routes(): void {
	register_rest_route(
		'wc/v3',
		'/lock-city/preorder/status',
		array(
			'methods'             => WP_REST_Server::READABLE,
			'permission_callback' => static function (): bool {
				return current_user_can( 'manage_woocommerce' );
			},
			'callback'            => static function (): WP_REST_Response {
				return new WP_REST_Response(
					array(
						'aw26_preorder_sales_enabled' => lc_aw26_preorder_sales_enabled(),
						'aw26_preorder_test_mode'     => lc_aw26_preorder_test_mode(),
						'aw26_preorder_test_product'  => lc_aw26_preorder_test_product_id(),
						'aw26_preorder_controlled_mode'    => lc_aw26_production_controlled_mode_enabled(),
						'aw26_preorder_controlled_product' => lc_aw26_production_controlled_product_id(),
						'aw26_controlled_test_price'       => lc_aw26_controlled_test_price_enabled(),
						'aw26_controlled_test_variation'   => lc_aw26_controlled_test_price_enabled() ? LC_AW26_CONTROLLED_TEST_VARIATION_ID : 0,
						'source'                       => 'wordpress_runtime',
						'environment'                  => wp_get_environment_type(),
						'checked_at'                   => gmdate( 'c' ),
					),
					200
				);
			},
		)
	);
}
add_action( 'rest_api_init', 'lc_aw26_register_observability_routes' );

function lc_aw26_preorder_test_mode(): bool {
	if ( ! lc_aw26_is_exact_staging_target() ) {
		return false;
	}
	return lc_aw26_staging_test_option_enabled()
		|| ( defined( 'AW26_PREORDER_TEST_MODE' ) && true === AW26_PREORDER_TEST_MODE );
}

function lc_aw26_preorder_test_product_id(): int {
	if ( lc_aw26_staging_test_option_enabled() ) {
		return 4067;
	}
	return defined( 'AW26_PREORDER_TEST_PRODUCT_ID' ) ? absint( AW26_PREORDER_TEST_PRODUCT_ID ) : 0;
}

function lc_aw26_preorder_window_open( ?int $timestamp = null ): bool {
	$now = null === $timestamp ? time() : $timestamp;
	return $now >= strtotime( LC_AW26_PREORDER_START ) && $now <= strtotime( LC_AW26_PREORDER_END );
}

/** After the campaign, AW26 continues as ordinary retail at stored Woo prices. */
function lc_aw26_standard_retail_open( ?int $timestamp = null ): bool {
	$now = null === $timestamp ? time() : $timestamp;
	return $now > strtotime( LC_AW26_PREORDER_END );
}

/**
 * Resolve the single staging checkout fixture without changing its physical
 * WooCommerce IDs. Both WordPress URLs must match the exact staging hostname,
 * so this alias is inert if the plugin package is ever copied to production.
 */
function lc_aw26_canonical_product_id( int $product_id, int $variation_id = 0 ): int {
	if ( 3834 !== $product_id || ( 0 !== $variation_id && 3835 !== $variation_id ) ) {
		return $product_id;
	}
	if ( ! lc_aw26_is_exact_staging_target() ) {
		return $product_id;
	}
	if ( 3835 === $variation_id ) {
		$variation = wc_get_product( $variation_id );
		if ( ! $variation instanceof WC_Product_Variation
			|| 3834 !== $variation->get_parent_id()
			|| '3xl' !== strtolower( (string) $variation->get_attribute( 'size' ) ) ) {
			return $product_id;
		}
	}
	return 4067;
}

function lc_aw26_preorder_open_for_product( int $product_id ): bool {
	if ( lc_aw26_preorder_test_mode() ) {
		return $product_id > 0 && $product_id === lc_aw26_preorder_test_product_id();
	}
	if ( lc_aw26_production_controlled_mode_requested() ) {
		return lc_aw26_production_controlled_mode_enabled() && 4067 === $product_id;
	}
	if ( ! lc_aw26_preorder_sales_enabled() ) {
		return false;
	}
	return lc_aw26_preorder_window_open();
}

/** Staging-only switch; capability and nonce protected, and inert off-target. */
function lc_aw26_register_staging_test_page(): void {
	add_submenu_page(
		'woocommerce',
		'AW26 Staging Test',
		'AW26 Staging Test',
		'manage_woocommerce',
		'lc-aw26-staging-test',
		'lc_aw26_render_staging_test_page'
	);
}
add_action( 'admin_menu', 'lc_aw26_register_staging_test_page' );

/** Capability and nonce protected production-only switch for one verified test variation. */
function lc_aw26_register_controlled_test_price_page(): void {
	add_submenu_page(
		'woocommerce',
		'AW26 Controlled Test Price',
		'AW26 Controlled Test Price',
		'manage_woocommerce',
		'lc-aw26-controlled-test-price',
		'lc_aw26_render_controlled_test_price_page'
	);
}
add_action( 'admin_menu', 'lc_aw26_register_controlled_test_price_page' );

function lc_aw26_render_controlled_test_price_page(): void {
	if ( ! current_user_can( 'manage_woocommerce' ) ) {
		wp_die( esc_html__( 'You do not have permission to manage this setting.', 'lock-city-aw26-preorder' ) );
	}
	$exact_production = lc_aw26_is_exact_production_target();
	$controlled       = lc_aw26_production_controlled_mode_enabled();
	if ( isset( $_POST['lc_aw26_save_controlled_fixture'] ) ) {
		check_admin_referer( 'lc_aw26_controlled_test_price' );
		if ( ! $exact_production ) {
			wp_die( esc_html__( 'Controlled test pricing is unavailable on this WordPress target.', 'lock-city-aw26-preorder' ) );
		}
		$requested = isset( $_POST['lc_aw26_controlled_fixture'] );
		if ( $requested && ! $controlled ) {
			wp_die( esc_html__( 'Open the exact 4067 controlled window before enabling its test price.', 'lock-city-aw26-preorder' ) );
		}
		update_option( LC_AW26_CONTROLLED_TEST_PRICE_OPTION, $requested ? 'yes' : 'no', false );
		echo '<div class="notice notice-success"><p>Controlled test price updated.</p></div>';
	}
	$enabled = lc_aw26_controlled_test_price_enabled();
	echo '<div class="wrap"><h1>AW26 Controlled Test Price</h1>';
	echo '<p>Exact production target: <strong>' . ( $exact_production ? 'YES' : 'NO' ) . '</strong></p>';
	echo '<p>4067 controlled window: <strong>' . ( $controlled ? 'OPEN' : 'CLOSED' ) . '</strong></p>';
	echo '<p>This temporary switch applies <strong>43.10 USD</strong> only to variation <strong>4070 / L</strong>. The normal 79.00 USD AW26 price remains unchanged.</p>';
	echo '<form method="post">';
	wp_nonce_field( 'lc_aw26_controlled_test_price' );
	echo '<label><input type="checkbox" name="lc_aw26_controlled_fixture" value="1" ' . checked( $enabled, true, false ) . ( $exact_production && $controlled ? '' : ' disabled' ) . '> Enable temporary 4070 / L controlled test price</label>';
	echo '<p><button type="submit" class="button button-primary" name="lc_aw26_save_controlled_fixture" value="1"' . ( $exact_production ? '' : ' disabled' ) . '>Save controlled test price</button></p>';
	echo '</form></div>';
}

function lc_aw26_render_staging_test_page(): void {
	if ( ! current_user_can( 'manage_woocommerce' ) ) {
		wp_die( esc_html__( 'You do not have permission to manage this setting.', 'lock-city-aw26-preorder' ) );
	}

	$exact_staging = lc_aw26_is_exact_staging_target();
	if ( isset( $_POST['lc_aw26_save_staging_test_mode'] ) ) {
		check_admin_referer( 'lc_aw26_staging_test_mode' );
		if ( ! $exact_staging ) {
			wp_die( esc_html__( 'Staging test mode is unavailable on this WordPress target.', 'lock-city-aw26-preorder' ) );
		}
		$enabled = isset( $_POST['lc_aw26_staging_test_mode'] ) ? 'yes' : 'no';
		update_option( LC_AW26_STAGING_TEST_MODE_OPTION, $enabled, false );
		echo '<div class="notice notice-success"><p>Staging test mode updated.</p></div>';
	}

	$enabled = lc_aw26_staging_test_option_enabled();
	echo '<div class="wrap"><h1>AW26 Staging Test</h1>';
	echo '<p>Exact staging target: <strong>' . ( $exact_staging ? 'YES' : 'NO' ) . '</strong></p>';
	echo '<form method="post">';
	wp_nonce_field( 'lc_aw26_staging_test_mode' );
	echo '<label><input type="checkbox" name="lc_aw26_staging_test_mode" value="1" ' . checked( $enabled, true, false ) . ( $exact_staging ? '' : ' disabled' ) . '> Temporarily treat canonical product 4067 as open for staging checkout</label>';
	echo '<p><button type="submit" class="button button-primary" name="lc_aw26_save_staging_test_mode" value="1"' . ( $exact_staging ? '' : ' disabled' ) . '>Save staging test mode</button></p>';
	echo '</form></div>';
}

function lc_aw26_parent_product_id( $product ): int {
	if ( ! $product instanceof WC_Product ) {
		return 0;
	}
	$product_id   = $product->is_type( 'variation' ) ? $product->get_parent_id() : $product->get_id();
	$variation_id = $product->is_type( 'variation' ) ? $product->get_id() : 0;
	return lc_aw26_canonical_product_id( $product_id, $variation_id );
}

function lc_aw26_preorder_price( int $product_id ): ?string {
	$prices = lc_aw26_preorder_prices();
	return isset( $prices[ $product_id ] ) ? $prices[ $product_id ] : null;
}

function lc_aw26_effective_preorder_price( $product ): ?string {
	$controlled_price = lc_aw26_controlled_test_price_for_product( $product );
	return null !== $controlled_price ? $controlled_price : lc_aw26_preorder_price( lc_aw26_parent_product_id( $product ) );
}

function lc_aw26_cart_kinds( WC_Cart $cart ): array {
	$has_preorder = false;
	$has_standard = false;
	$has_excluded = false;
	foreach ( $cart->get_cart() as $cart_item ) {
		$product    = isset( $cart_item['data'] ) ? $cart_item['data'] : null;
		$product_id = lc_aw26_parent_product_id( $product );
		if ( in_array( $product_id, lc_aw26_excluded_product_ids(), true ) ) {
			$has_excluded = true;
		} elseif ( null !== lc_aw26_preorder_price( $product_id ) && lc_aw26_preorder_open_for_product( $product_id ) ) {
			$has_preorder = true;
		} else {
			$has_standard = true;
		}
	}
	return compact( 'has_preorder', 'has_standard', 'has_excluded' );
}

function lc_aw26_add_to_cart_allowed( bool $passed, int $product_id, int $quantity, int $variation_id = 0 ): bool {
	unset( $quantity );
	$resolved_id = $variation_id > 0 ? wp_get_post_parent_id( $variation_id ) : $product_id;
	$resolved_id = lc_aw26_canonical_product_id( $resolved_id, $variation_id );
	if ( in_array( $resolved_id, lc_aw26_excluded_product_ids(), true ) ) {
		wc_add_notice( 'This AW26 product is not available for pre-order.', 'error' );
		return false;
	}
	$is_aw26      = null !== lc_aw26_preorder_price( $resolved_id );
	$is_preorder  = $is_aw26 && lc_aw26_preorder_open_for_product( $resolved_id );
	if ( $is_preorder && lc_aw26_controlled_test_price_enabled() && LC_AW26_CONTROLLED_TEST_PRODUCT_ID === $resolved_id ) {
		$variation = $variation_id > 0 ? wc_get_product( $variation_id ) : null;
		if ( null === lc_aw26_controlled_test_price_for_product( $variation ) ) {
			wc_add_notice( 'Only size L is available during this controlled test.', 'error' );
			return false;
		}
	}
	if ( $is_aw26 && ! $is_preorder && ! lc_aw26_standard_retail_open() ) {
		wc_add_notice( 'AW26 pre-order is not open.', 'error' );
		return false;
	}
	if ( WC()->cart instanceof WC_Cart && ! WC()->cart->is_empty() ) {
		$kinds = lc_aw26_cart_kinds( WC()->cart );
		if ( ( $is_preorder && $kinds['has_standard'] ) || ( ! $is_preorder && $kinds['has_preorder'] ) ) {
			wc_add_notice( 'Pre-order and in-stock items must be placed in separate orders.', 'error' );
			return false;
		}
	}
	return $passed;
}
add_filter( 'woocommerce_add_to_cart_validation', 'lc_aw26_add_to_cart_allowed', PHP_INT_MAX, 4 );

/** Apply the trusted unit price before WooCommerce calculates cart totals. */
add_action(
	'woocommerce_before_calculate_totals',
	static function ( WC_Cart $cart ): void {
		foreach ( $cart->get_cart() as $cart_item ) {
			$product = isset( $cart_item['data'] ) ? $cart_item['data'] : null;
			$product_id = lc_aw26_parent_product_id( $product );
			$price   = lc_aw26_effective_preorder_price( $product );
			if ( null !== $price && lc_aw26_preorder_open_for_product( $product_id ) && $product instanceof WC_Product ) {
				$product->set_price( $price );
			}
		}
	},
	PHP_INT_MAX
);

/** Block coupons at the WooCommerce layer whenever a pre-order is present. */
add_filter(
	'woocommerce_coupon_is_valid',
	static function ( bool $valid ): bool {
		if ( WC()->cart instanceof WC_Cart && lc_aw26_cart_kinds( WC()->cart )['has_preorder'] ) {
			return false;
		}
		return $valid;
	},
	PHP_INT_MAX
);

/** Validate before Store API creates the checkout order. */
add_action(
	'woocommerce_store_api_cart_errors',
	static function ( WP_Error $errors, WC_Cart $cart ): void {
		$kinds = lc_aw26_cart_kinds( $cart );
		if ( $kinds['has_excluded'] ) {
			$errors->add( 'lock_city_preorder_excluded', 'This AW26 product is not available for pre-order.' );
		}
		if ( ! $kinds['has_preorder'] ) {
			return;
		}
		if ( $kinds['has_standard'] ) {
			$errors->add( 'lock_city_preorder_mixed_cart', 'Pre-order and in-stock items must be placed in separate orders.' );
		}
		if ( count( $cart->get_applied_coupons() ) > 0 ) {
			$errors->add( 'lock_city_preorder_coupon', 'Promotional codes do not apply to pre-order items.' );
		}
		foreach ( $cart->get_cart() as $cart_item ) {
			$product     = isset( $cart_item['data'] ) ? $cart_item['data'] : null;
			$product_id  = lc_aw26_parent_product_id( $product );
			$price       = lc_aw26_effective_preorder_price( $product );
			$quantity    = isset( $cart_item['quantity'] ) ? (float) $cart_item['quantity'] : 0.0;
			$expected    = null === $price ? null : (float) $price * $quantity;
			$actual_unit = $product instanceof WC_Product ? (float) $product->get_price( 'edit' ) : -1.0;
			if ( null === $price ) {
				continue;
			}
			if ( ! lc_aw26_preorder_open_for_product( $product_id ) ) {
				$errors->add( 'lock_city_preorder_closed', 'AW26 pre-order is not open for this product.' );
				continue;
			}
			if ( abs( $actual_unit - (float) $price ) > 0.001 ) {
				$errors->add( 'lock_city_preorder_price', 'The pre-order price could not be verified.' );
			}
			if ( isset( $cart_item['line_subtotal'], $cart_item['line_total'] )
				&& ( abs( (float) $cart_item['line_subtotal'] - $expected ) > 0.001
					|| abs( (float) $cart_item['line_total'] - $expected ) > 0.001 ) ) {
				$errors->add( 'lock_city_preorder_discount', 'Discounts do not apply to pre-order items.' );
			}
		}
	},
	PHP_INT_MAX,
	2
);

function lc_aw26_clean_extension_text( $value, int $limit ): string {
	$value = is_string( $value ) ? sanitize_text_field( $value ) : '';
	return strlen( $value ) <= $limit ? $value : '';
}

/** Register the only browser-supplied fields: attribution, never pricing. */
add_action(
	'woocommerce_blocks_loaded',
	static function (): void {
		if ( ! function_exists( 'woocommerce_store_api_register_endpoint_data' ) || ! class_exists( CheckoutSchema::class ) ) {
			return;
		}
		woocommerce_store_api_register_endpoint_data(
			array(
				'endpoint'        => CheckoutSchema::IDENTIFIER,
				'namespace'       => 'lock-city-preorder',
				'data_callback'   => static function (): array {
					return array();
				},
				'schema_callback' => static function (): array {
					return array(
						'affiliate_id'    => array( 'type' => 'string', 'maxLength' => 100 ),
						'affiliate_code'  => array( 'type' => 'string', 'maxLength' => 100 ),
						'referral_source' => array( 'type' => 'string', 'maxLength' => 500 ),
						'attributed_at'   => array( 'type' => 'string', 'format' => 'date-time' ),
					);
				},
				'schema_type'     => ARRAY_A,
			)
		);
	}
);

/** Persist server-derived campaign data and sanitized attribution on the real order. */
add_action(
	'woocommerce_store_api_checkout_update_order_from_request',
	static function ( WC_Order $order, WP_REST_Request $request ): void {
		$prices       = array();
		$product_ids  = array();
		$has_standard = false;
		foreach ( $order->get_items( 'line_item' ) as $item ) {
			$product_id = lc_aw26_canonical_product_id( $item->get_product_id(), $item->get_variation_id() );
			$product    = $item->get_product();
			if ( in_array( $product_id, lc_aw26_excluded_product_ids(), true ) ) {
				throw new RouteException( 'lock_city_preorder_excluded', 'This AW26 product is not available for pre-order.', 409 );
			}
			$price = lc_aw26_effective_preorder_price( $product );
			if ( null === $price || ! lc_aw26_preorder_open_for_product( $product_id ) ) {
				$has_standard = true;
				continue;
			}
			$quantity = (float) $item->get_quantity();
			$expected = (float) $price * $quantity;
			if ( abs( (float) $item->get_subtotal() - $expected ) > 0.001
				|| abs( (float) $item->get_total() - $expected ) > 0.001 ) {
				throw new RouteException( 'lock_city_preorder_price', 'The pre-order price could not be verified.', 409 );
			}
			$prices[] = $price;
			$product_ids[] = $product_id;
			$item->add_meta_data( 'lock_city_preorder_price', $price, true );
			$item->save();
		}
		if ( empty( $prices ) ) {
			return;
		}
		if ( $has_standard || count( array_filter( $product_ids, 'lc_aw26_preorder_open_for_product' ) ) !== count( $product_ids )
			|| count( $order->get_coupon_codes() ) > 0 ) {
			throw new RouteException( 'lock_city_preorder_invalid', 'The pre-order checkout could not be validated.', 409 );
		}
		$order->update_meta_data( 'lock_city_order_type', 'PRE_ORDER' );
		$order->update_meta_data( 'lock_city_campaign', 'AW26' );
		$order->update_meta_data( 'lock_city_preorder_start', LC_AW26_PREORDER_START );
		$order->update_meta_data( 'lock_city_preorder_end', LC_AW26_PREORDER_END );
		if ( 1 === count( array_unique( $prices ) ) ) {
			$order->update_meta_data( 'lock_city_preorder_price', reset( $prices ) );
		}
		$order->update_meta_data( 'lock_city_fulfillment_hold', true );
		// WooCommerce serializes boolean false as an empty string. Persist the
		// explicit policy value so operational reads cannot confuse false with
		// missing metadata.
		$order->update_meta_data( 'lock_city_allow_cancellation', 'false' );

		$extensions  = $request->get_param( 'extensions' );
		$attribution = is_array( $extensions ) && isset( $extensions['lock-city-preorder'] )
			&& is_array( $extensions['lock-city-preorder'] ) ? $extensions['lock-city-preorder'] : array();
		$fields      = array(
			'affiliate_id'    => array( 'limit' => 100, 'meta' => 'lock_city_affiliate_id' ),
			'affiliate_code'  => array( 'limit' => 100, 'meta' => 'lock_city_affiliate_code' ),
			'referral_source' => array( 'limit' => 500, 'meta' => 'lock_city_referral_source' ),
			'attributed_at'   => array( 'limit' => 40, 'meta' => 'lock_city_attributed_at' ),
		);
		foreach ( $fields as $field => $definition ) {
			$value = lc_aw26_clean_extension_text( $attribution[ $field ] ?? '', $definition['limit'] );
			if ( 'attributed_at' === $field && '' !== $value && false === strtotime( $value ) ) {
				$value = '';
			}
			if ( '' !== $value ) {
				$order->update_meta_data( $definition['meta'], $value );
			}
		}
	},
	PHP_INT_MAX,
	2
);
