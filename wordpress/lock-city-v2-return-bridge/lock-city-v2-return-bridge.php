<?php
/**
 * Plugin Name: Lock City V2 Return Bridge
 * Description: Validates WooCommerce PayPal returns before handing a one-time result to Lock City V2.
 * Version: 0.3.6
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce, woocommerce-paypal-payments
 */

defined( 'ABSPATH' ) || exit;

function lc_v2_frontend_url(): string {
	$wp_host = strtolower( (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
	$default = 'pruebasv2.lockcityclothes.com' === $wp_host
		? 'https://lock-city-staging.vercel.app'
		: 'https://lock-city.vercel.app';
	$url = defined( 'LOCK_CITY_V2_URL' ) ? (string) LOCK_CITY_V2_URL : $default;
	$parts = wp_parse_url( $url );
	$host  = is_array( $parts ) && isset( $parts['host'] ) ? strtolower( (string) $parts['host'] ) : '';
	$valid = is_array( $parts )
		&& isset( $parts['scheme'] )
		&& 'https' === strtolower( (string) $parts['scheme'] )
		&& in_array( $host, array( 'lock-city.vercel.app', 'lock-city-staging.vercel.app', 'lockcityclothes.com', 'www.lockcityclothes.com' ), true )
		&& empty( $parts['user'] )
		&& empty( $parts['pass'] )
		&& empty( $parts['query'] )
		&& empty( $parts['fragment'] );
	return $valid ? untrailingslashit( esc_url_raw( $url ) ) : $default;
}

function lc_v2_is_allowed_paypal_gateway( string $gateway ): bool {
	return in_array( $gateway, array( 'ppcp-gateway', 'ppcp-card-button-gateway' ), true );
}

function lc_v2_bridge_secret(): string {
	$constant = defined( 'LOCK_CITY_V2_BRIDGE_SECRET' ) ? (string) LOCK_CITY_V2_BRIDGE_SECRET : '';
	$option   = (string) get_option( 'lc_v2_bridge_secret', '' );
	$wp_host  = strtolower( (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
	// Staging administrators must be able to rotate the isolated bridge after
	// plugin replacement without editing wp-config. Production keeps its
	// deployment-managed constant authoritative.
	if ( 'pruebasv2.lockcityclothes.com' === $wp_host && strlen( $option ) >= 32 ) {
		return $option;
	}
	return '' !== $constant ? $constant : $option;
}

function lc_v2_store_bridge_secret( string $secret ): bool {
	if ( strlen( $secret ) < 32 ) {
		return false;
	}
	if ( false === get_option( 'lc_v2_bridge_secret', false ) ) {
		return add_option( 'lc_v2_bridge_secret', $secret, '', false );
	}
	return update_option( 'lc_v2_bridge_secret', $secret, false );
}

/** Register the opaque checkout-attempt capability on Store API checkout. */
function lc_v2_register_return_extension(): void {
	$schema = '\\Automattic\\WooCommerce\\StoreApi\\Schemas\\V1\\CheckoutSchema';
	if ( ! function_exists( 'woocommerce_store_api_register_endpoint_data' ) || ! class_exists( $schema ) ) {
		return;
	}
	woocommerce_store_api_register_endpoint_data(
		array(
			'endpoint'        => $schema::IDENTIFIER,
			'namespace'       => 'lock-city-return',
			'data_callback'   => static function (): array { return array(); },
			'schema_callback' => static function (): array {
				return array( 'attempt_token' => array( 'type' => 'string', 'maxLength' => 43 ) );
			},
			'schema_type'     => ARRAY_A,
		)
	);
}
add_action( 'woocommerce_blocks_loaded', 'lc_v2_register_return_extension' );

/** Persist only the hash of the browser-bound checkout capability. */
function lc_v2_persist_return_attempt( WC_Order $order, WP_REST_Request $request ): void {
	$extensions = $request->get_param( 'extensions' );
	$payload    = is_array( $extensions ) && isset( $extensions['lock-city-return'] )
		&& is_array( $extensions['lock-city-return'] ) ? $extensions['lock-city-return'] : array();
	$token = isset( $payload['attempt_token'] ) && is_string( $payload['attempt_token'] )
		? $payload['attempt_token'] : '';
	if ( '' === $token ) {
		return; // Backwards-compatible with checkouts started before bridge 0.3.5.
	}
	if ( 1 !== preg_match( '/^[A-Za-z0-9_-]{43}$/', $token ) ) {
		throw new \Automattic\WooCommerce\StoreApi\Exceptions\RouteException(
			'lock_city_invalid_checkout_attempt',
			'Checkout attempt could not be verified.',
			400
		);
	}
	$order->update_meta_data( '_lock_city_checkout_attempt_hash', hash( 'sha256', $token ) );
}
add_action(
	'woocommerce_store_api_checkout_update_order_from_request',
	'lc_v2_persist_return_attempt',
	PHP_INT_MAX,
	2
);

add_action(
	'admin_menu',
	static function (): void {
		add_options_page(
			'Lock City V2 Bridge',
			'Lock City V2 Bridge',
			'manage_options',
			'lock-city-v2-bridge',
			'lc_v2_bridge_settings_page'
		);
	}
);

function lc_v2_bridge_settings_page(): void {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$configured = strlen( lc_v2_bridge_secret() ) >= 32;
	?>
	<div class="wrap">
		<h1><?php esc_html_e( 'Lock City V2 Return Bridge', 'lock-city-v2' ); ?></h1>
		<?php if ( isset( $_GET['updated'] ) ) : // phpcs:ignore WordPress.Security.NonceVerification.Recommended ?>
			<div class="notice notice-success is-dismissible"><p><?php esc_html_e( 'Bridge settings saved.', 'lock-city-v2' ); ?></p></div>
		<?php endif; ?>
		<p><?php echo esc_html( $configured ? 'Bridge secret is configured.' : 'Bridge secret is not configured.' ); ?></p>
		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="lc_v2_save_bridge_settings">
			<?php wp_nonce_field( 'lc_v2_save_bridge_settings' ); ?>
			<table class="form-table" role="presentation"><tbody><tr>
				<th scope="row"><label for="lc-v2-bridge-secret"><?php esc_html_e( 'Bridge secret', 'lock-city-v2' ); ?></label></th>
				<td><input id="lc-v2-bridge-secret" name="bridge_secret" type="password" class="regular-text" autocomplete="new-password" minlength="32" required>
				<p class="description"><?php esc_html_e( 'Enter the server-side secret. The saved value is never displayed.', 'lock-city-v2' ); ?></p></td>
			</tr></tbody></table>
			<?php submit_button( 'Save bridge secret' ); ?>
		</form>
	</div>
	<?php
}

add_action(
	'admin_post_lc_v2_save_bridge_settings',
	static function (): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Unauthorized.', 'lock-city-v2' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'lc_v2_save_bridge_settings' );
		$secret = isset( $_POST['bridge_secret'] ) ? sanitize_text_field( wp_unslash( $_POST['bridge_secret'] ) ) : '';
		if ( strlen( $secret ) < 32 ) {
			wp_die( esc_html__( 'The bridge secret must contain at least 32 characters.', 'lock-city-v2' ), '', array( 'response' => 400 ) );
		}
		lc_v2_store_bridge_secret( $secret );
		wp_safe_redirect( add_query_arg( 'updated', '1', admin_url( 'options-general.php?page=lock-city-v2-bridge' ) ) );
		exit;
	}
);

function lc_v2_code(): string {
	return rtrim( strtr( base64_encode( random_bytes( 32 ) ), '+/', '-_' ), '=' );
}

function lc_v2_paypal_return_workaround_urls(): array {
	return array(
		'https://pruebasv2.lockcityclothes.com',
		'https://commerce.lockcityclothes.com',
	);
}

function lc_v2_is_paypal_return_workaround_request(): bool {
	$home_url = untrailingslashit( home_url() );
	$site_url = untrailingslashit( site_url() );
	$endpoint = isset( $_GET['wc-ajax'] ) ? sanitize_key( wp_unslash( $_GET['wc-ajax'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended

	return $home_url === $site_url
		&& in_array( $home_url, lc_v2_paypal_return_workaround_urls(), true )
		&& 'ppc-return-url' === $endpoint;
}

/**
 * PayPal Payments 4.1.x loses the separate Standard Card gateway after it
 * replaces the WooCommerce session during the full-page return flow. Restore
 * only that enabled gateway, and only for the plugin's own return endpoint.
 */
function lc_v2_restore_card_gateway_on_paypal_return( array $available_gateways ): array {
	if ( ! lc_v2_is_paypal_return_workaround_request() ) {
		return $available_gateways;
	}
	if ( isset( $available_gateways['ppcp-card-button-gateway'] ) || ! function_exists( 'WC' ) ) {
		return $available_gateways;
	}

	$woocommerce = WC();
	if ( ! $woocommerce || ! is_callable( array( $woocommerce, 'payment_gateways' ) ) ) {
		return $available_gateways;
	}
	$registry = $woocommerce->payment_gateways();
	if ( ! $registry || ! is_callable( array( $registry, 'payment_gateways' ) ) ) {
		return $available_gateways;
	}
	$all_gateways = $registry->payment_gateways();
	$card_gateway = is_array( $all_gateways ) && isset( $all_gateways['ppcp-card-button-gateway'] )
		? $all_gateways['ppcp-card-button-gateway']
		: null;
	if ( ! is_object( $card_gateway ) || 'yes' !== (string) $card_gateway->enabled ) {
		return $available_gateways;
	}

	$available_gateways['ppcp-card-button-gateway'] = $card_gateway;
	return $available_gateways;
}

add_filter( 'woocommerce_available_payment_gateways', 'lc_v2_restore_card_gateway_on_paypal_return', 999 );

function lc_v2_transient_key( string $code ): string {
	return 'lc_v2_checkout_' . hash( 'sha256', $code );
}

function lc_v2_redeemed_key( string $code ): string {
	return 'lc_v2_checkout_redeemed_' . hash( 'sha256', $code );
}

function lc_v2_is_verified_result( $result ): bool {
	return is_array( $result )
		&& true === ( $result['verified'] ?? false )
		&& isset( $result['status'], $result['order_number'] )
		&& in_array( $result['status'], array( 'paid', 'pending', 'failed' ), true )
		&& is_string( $result['order_number'] );
}

/** Return bounded line identifiers used to clear only the purchased units. */
function lc_v2_purchased_items( WC_Order $order ): array {
	$items = array();
	foreach ( $order->get_items( 'line_item' ) as $item ) {
		if ( ! $item instanceof WC_Order_Item_Product ) {
			continue;
		}
		$id       = $item->get_variation_id() ?: $item->get_product_id();
		$quantity = $item->get_quantity();
		if ( $id > 0 && $quantity > 0 && $quantity <= 99 ) {
			$items[] = array( 'id' => $id, 'quantity' => $quantity );
		}
		if ( count( $items ) > 24 ) {
			return array();
		}
	}
	return $items;
}

/** Build a sanitized result from WooCommerce, the payment authority. */
function lc_v2_order_result( WC_Order $order ): ?array {
	if ( ! lc_v2_is_allowed_paypal_gateway( $order->get_payment_method() ) ) {
		return null;
	}
	$result = array(
		'verified'     => true,
		'status'       => $order->is_paid() ? 'paid' : ( $order->has_status( array( 'pending', 'on-hold' ) ) ? 'pending' : 'failed' ),
		'order_number' => (string) $order->get_order_number(),
	);
	if ( 'paid' === $result['status'] ) {
		$result['purchased_items'] = lc_v2_purchased_items( $order );
		if ( empty( $result['purchased_items'] ) ) {
			return null;
		}
	}
	if ( 'failed' === $result['status'] ) {
		$result['retry_items']   = lc_v2_failed_retry_items( $order );
		$retry_coupons = array_values(
			array_filter(
				array_map( 'sanitize_text_field', $order->get_coupon_codes() ),
				static function ( string $code ): bool {
					return 1 === preg_match( '/^[A-Za-z0-9._-]{1,64}$/', $code );
				}
			)
		);
		$result['retry_coupons'] = count( $retry_coupons ) <= 12 ? $retry_coupons : array();
	}
	return $result;
}

function lc_v2_current_bridge_code(): string {
	$request_code = isset( $GLOBALS['lc_v2_bridge_code'] ) ? (string) $GLOBALS['lc_v2_bridge_code'] : '';
	if ( preg_match( '/^[A-Za-z0-9_-]{43}$/', $request_code ) ) {
		return $request_code;
	}
	$code = isset( $_COOKIE['lc_v2_bridge'] ) ? sanitize_text_field( wp_unslash( $_COOKIE['lc_v2_bridge'] ) ) : '';
	return preg_match( '/^[A-Za-z0-9_-]{43}$/', $code ) ? $code : '';
}

/**
 * Resolve the failed WooCommerce order attached to the PayPal order returning
 * through ppc-return-url. PayPal Payments applies its error-URL filter only
 * after process_payment() has failed, so the request token is the authoritative
 * link when no bridge code was queued earlier in the request.
 */
function lc_v2_failed_order_from_return_token(): ?WC_Order {
	$token    = isset( $_GET['token'] ) ? sanitize_text_field( wp_unslash( $_GET['token'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
	if ( ! lc_v2_is_paypal_return_workaround_request() || 1 !== preg_match( '/^[A-Z0-9]{17}$/', $token ) ) {
		return null;
	}
	$orders = wc_get_orders(
		array(
			'limit'      => 2,
			'return'     => 'objects',
			'meta_query' => array( // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
				array(
					'key'     => '_ppcp_paypal_order_id',
					'value'   => $token,
					'compare' => '=',
				),
			),
		)
	);
	if ( 1 !== count( $orders ) || ! $orders[0] instanceof WC_Order ) {
		return null;
	}
	$order = $orders[0];
	return $order->has_status( 'failed' ) && 'ppcp-card-button-gateway' === $order->get_payment_method() ? $order : null;
}

function lc_v2_failed_retry_items( WC_Order $order ): array {
	$items = array();
	foreach ( $order->get_items( 'line_item' ) as $item ) {
		if ( ! $item instanceof WC_Order_Item_Product ) {
			continue;
		}
		$id       = $item->get_variation_id() ?: $item->get_product_id();
		$quantity = $item->get_quantity();
		if ( $id > 0 && $quantity > 0 && $quantity <= 99 ) {
			$items[] = array( 'id' => $id, 'quantity' => $quantity );
		}
		if ( count( $items ) > 12 ) {
			return array();
		}
	}
	return $items;
}

function lc_v2_queue_order_result( WC_Order $order ): ?string {
	try {
		$code = lc_v2_code();
	} catch ( Throwable $error ) {
		return null;
	}
	set_transient(
		lc_v2_transient_key( $code ),
		array(
			'order_id'  => $order->get_id(),
			'order_key' => $order->get_order_key(),
		),
		5 * MINUTE_IN_SECONDS
	);
	$GLOBALS['lc_v2_bridge_code'] = $code;
	wc_setcookie( 'lc_v2_bridge', $code, time() + ( 5 * MINUTE_IN_SECONDS ), true, true );
	return $code;
}

function lc_v2_verified_order_result( $record ): ?array {
	if ( ! is_array( $record ) || empty( $record['order_id'] ) || empty( $record['order_key'] ) ) {
		return null;
	}
	$order = wc_get_order( absint( $record['order_id'] ) );
	if ( ! $order instanceof WC_Order
		|| ! lc_v2_is_allowed_paypal_gateway( $order->get_payment_method() )
		|| ! hash_equals( $order->get_order_key(), (string) $record['order_key'] ) ) {
		return null;
	}
	return lc_v2_order_result( $order );
}

/** Capture a failed Standard Card return before PayPal destroys its session data. */
add_action(
	'woocommerce_order_status_failed',
	static function ( int $order_id, $order ): void {
		if ( ! lc_v2_is_paypal_return_workaround_request() ) {
			return;
		}
		$order = $order instanceof WC_Order ? $order : wc_get_order( $order_id );
		if ( $order instanceof WC_Order && 'ppcp-card-button-gateway' === $order->get_payment_method() ) {
			lc_v2_queue_order_result( $order );
		}
	},
	20,
	2
);

/** Mark only a bridge-verified PayPal failure redirect for the headless handoff. */
add_filter(
	'ppcp_return_url_error_args',
	static function ( array $args ): array {
		if ( ! lc_v2_is_paypal_return_workaround_request() ) {
			return $args;
		}
		$code   = lc_v2_current_bridge_code();
		$result = $code ? lc_v2_verified_order_result( get_transient( lc_v2_transient_key( $code ) ) ) : null;
		if ( ! is_array( $result ) || 'failed' !== $result['status'] ) {
			$order = lc_v2_failed_order_from_return_token();
			$code  = $order instanceof WC_Order ? lc_v2_queue_order_result( $order ) : null;
			$result = $code ? lc_v2_verified_order_result( get_transient( lc_v2_transient_key( $code ) ) ) : null;
		}
		if ( is_array( $result ) && 'failed' === $result['status'] ) {
			$args['lc_v2_payment'] = 'failed';
		}
		return $args;
	},
	20
);

/**
 * PayPal Payments empties its session before redirecting a declined card back
 * to the Woo checkout. Woo then canonicalizes that empty checkout to /cart/
 * before template_redirect can perform the V2 handoff. Replace only the
 * plugin-marked, bridge-verified failure redirect in the same request.
 */
add_filter(
	'wp_redirect',
	static function ( string $location, int $status ): string {
		if ( ! lc_v2_is_paypal_return_workaround_request() ) {
			return $location;
		}
		$query = wp_parse_url( $location, PHP_URL_QUERY );
		$args  = array();
		if ( is_string( $query ) ) {
			wp_parse_str( $query, $args );
		}
		if ( 'failed' !== ( $args['lc_v2_payment'] ?? '' ) ) {
			return $location;
		}
		$code   = lc_v2_current_bridge_code();
		$result = $code ? lc_v2_verified_order_result( get_transient( lc_v2_transient_key( $code ) ) ) : null;
		return is_array( $result ) && 'failed' === $result['status']
			? home_url( '/?wc-api=lock_city_v2_complete' )
			: $location;
	},
	20,
	2
);

/** Keep the PayPal success callback on WooCommerce; only cancellation changes. */
add_filter(
	'ppcp_create_order_request_body_data',
	static function ( array $data, string $payment_method ): array {
		if ( ! lc_v2_is_allowed_paypal_gateway( $payment_method ) || empty( $data['payment_source']['paypal'] ) ) {
			return $data;
		}
		$cancel_url = home_url( '/?wc-api=lock_city_v2_cancel' );
		$paypal     = $data['payment_source']['paypal'];
		if ( is_object( $paypal ) && isset( $paypal->experience_context ) ) {
			if ( is_object( $paypal->experience_context ) ) {
				$paypal->experience_context->cancel_url = $cancel_url;
			} elseif ( is_array( $paypal->experience_context ) ) {
				$paypal->experience_context['cancel_url'] = $cancel_url;
			}
			$data['payment_source']['paypal'] = $paypal;
		} elseif ( is_array( $paypal ) && isset( $paypal['experience_context'] ) ) {
			if ( is_object( $paypal['experience_context'] ) ) {
				$paypal['experience_context']->cancel_url = $cancel_url;
			} elseif ( is_array( $paypal['experience_context'] ) ) {
				$paypal['experience_context']['cancel_url'] = $cancel_url;
			}
			$data['payment_source']['paypal'] = $paypal;
		}
		return $data;
	},
	20,
	2
);

/** Called by WooCommerce PayPal Payments only after its own return handler. */
add_filter(
	'woocommerce_get_return_url',
	static function ( string $return_url, $order ): string {
		$endpoint = isset( $_GET['wc-ajax'] ) ? sanitize_key( wp_unslash( $_GET['wc-ajax'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		if ( 'ppc-return-url' !== $endpoint || ! $order instanceof WC_Order || ! lc_v2_is_allowed_paypal_gateway( $order->get_payment_method() ) ) {
			return $return_url;
		}
		if ( null === lc_v2_queue_order_result( $order ) ) {
			return $return_url;
		}
		return home_url( '/?wc-api=lock_city_v2_complete' );
	},
	100,
	2
);

/**
 * PayPal Payments 4.1.x can send the browser directly to the order-received
 * endpoint after it has processed the callback. Validate that endpoint before
 * handing the result to V2. The order key never leaves WordPress.
 */
add_action(
	'template_redirect',
	static function (): void {
		$payment = isset( $_GET['lc_v2_payment'] ) ? sanitize_key( wp_unslash( $_GET['lc_v2_payment'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		if ( 'failed' === $payment ) {
			$code   = lc_v2_current_bridge_code();
			$result = $code ? lc_v2_verified_order_result( get_transient( lc_v2_transient_key( $code ) ) ) : null;
			if ( is_array( $result ) && 'failed' === $result['status'] ) {
				wp_safe_redirect( home_url( '/?wc-api=lock_city_v2_complete' ), 303, 'Lock City V2' );
				exit;
			}
		}
		if ( ! function_exists( 'is_wc_endpoint_url' ) || ! is_wc_endpoint_url( 'order-received' ) ) {
			return;
		}
		$order_id = absint( get_query_var( 'order-received' ) );
		$order_key = isset( $_GET['key'] ) ? wc_clean( wp_unslash( $_GET['key'] ) ) : ''; // phpcs:ignore WordPress.Security.NonceVerification.Recommended
		$order = $order_id > 0 ? wc_get_order( $order_id ) : false;
		if ( ! $order instanceof WC_Order
			|| ! lc_v2_is_allowed_paypal_gateway( $order->get_payment_method() )
			|| '' === $order_key
			|| ! hash_equals( $order->get_order_key(), $order_key ) ) {
			return;
		}
		if ( null === lc_v2_queue_order_result( $order ) ) {
			return;
		}
		wp_safe_redirect( home_url( '/?wc-api=lock_city_v2_complete' ), 303, 'Lock City V2' );
		exit;
	},
	20
);

add_action(
	'woocommerce_api_lock_city_v2_complete',
	static function (): void {
		$code   = lc_v2_current_bridge_code();
		$record = $code ? get_transient( lc_v2_transient_key( $code ) ) : false;
		if ( null === lc_v2_verified_order_result( $record ) ) {
			wp_die( esc_html__( 'The checkout result could not be verified.', 'lock-city-v2' ), '', array( 'response' => 400 ) );
		}
		wc_setcookie( 'lc_v2_bridge', '', time() - HOUR_IN_SECONDS, true, true );
		$action    = esc_url( lc_v2_frontend_url() . '/order-confirmation' );
		$csp_nonce = lc_v2_code();
		nocache_headers();
		header( "Content-Security-Policy: default-src 'none'; script-src 'nonce-" . $csp_nonce . "'; form-action " . esc_url_raw( lc_v2_frontend_url() ) . "; base-uri 'none'; frame-ancestors 'none'" );
		header( 'Referrer-Policy: no-referrer' );
		?>
		<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Returning to Lock City</title></head>
		<body><form id="lc-v2-return" method="post" action="<?php echo $action; ?>">
		<input type="hidden" name="bridge_code" value="<?php echo esc_attr( $code ); ?>"></form>
		<script nonce="<?php echo esc_attr( $csp_nonce ); ?>">document.getElementById('lc-v2-return').submit();</script>
		<noscript><button type="submit" form="lc-v2-return">Continue to Lock City</button></noscript></body></html>
		<?php
		exit;
	}
);

add_action(
	'woocommerce_api_lock_city_v2_cancel',
	static function (): void {
		wp_redirect( lc_v2_frontend_url() . '/checkout?payment=cancelled', 303, 'Lock City V2' ); // phpcs:ignore WordPress.Security.SafeRedirect.wp_redirect_wp_redirect
		exit;
	}
);

add_action(
	'rest_api_init',
	static function (): void {
		register_rest_route(
			'lock-city/v1',
			'/checkout-result',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'permission_callback' => static function ( WP_REST_Request $request ) {
					$secret = lc_v2_bridge_secret();
					$header = $request->get_header( 'authorization' );
					$token  = 0 === stripos( $header, 'Bearer ' ) ? substr( $header, 7 ) : '';
					return strlen( $secret ) >= 32 && hash_equals( $secret, $token )
						? true
						: new WP_Error( 'lock_city_unauthorized', 'Unauthorized.', array( 'status' => 401 ) );
				},
				'callback'            => static function ( WP_REST_Request $request ) {
					$code = sanitize_text_field( (string) $request->get_param( 'code' ) );
					if ( ! preg_match( '/^[A-Za-z0-9_-]{43}$/', $code ) ) {
						return new WP_Error( 'lock_city_invalid_code', 'Invalid result.', array( 'status' => 400 ) );
					}
					$redeemed_key = lc_v2_redeemed_key( $code );
					$redeemed     = get_transient( $redeemed_key );
					if ( lc_v2_is_verified_result( $redeemed ) ) {
						return rest_ensure_response( $redeemed );
					}

					$key    = lc_v2_transient_key( $code );
					$record = get_transient( $key );
					$result = lc_v2_verified_order_result( $record );
					if ( null === $result ) {
						delete_transient( $key );
						return new WP_Error( 'lock_city_mismatch', 'Result mismatch.', array( 'status' => 409 ) );
					}
					// Keep only the verified, non-sensitive result so a lost network response
					// can be retried without replaying checkout or exposing the order key.
					set_transient( $redeemed_key, $result, 5 * MINUTE_IN_SECONDS );
					delete_transient( $key );
					return rest_ensure_response( $result );
				},
			)
		);
		register_rest_route(
			'lock-city/v1',
			'/checkout-reconcile',
			array(
				'methods'             => WP_REST_Server::CREATABLE,
				'permission_callback' => static function ( WP_REST_Request $request ) {
					$secret = lc_v2_bridge_secret();
					$header = $request->get_header( 'authorization' );
					$token  = 0 === stripos( $header, 'Bearer ' ) ? substr( $header, 7 ) : '';
					return strlen( $secret ) >= 32 && hash_equals( $secret, $token )
						? true
						: new WP_Error( 'lock_city_unauthorized', 'Unauthorized.', array( 'status' => 401 ) );
				},
				'callback'            => static function ( WP_REST_Request $request ) {
					$attempt = sanitize_text_field( (string) $request->get_param( 'attempt_token' ) );
					if ( 1 !== preg_match( '/^[A-Za-z0-9_-]{43}$/', $attempt ) ) {
						return new WP_Error( 'lock_city_invalid_attempt', 'Invalid result.', array( 'status' => 400 ) );
					}
					$orders = wc_get_orders(
						array(
							'limit'      => 2,
							'return'     => 'objects',
							'meta_query' => array( // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_query
								array(
									'key'     => '_lock_city_checkout_attempt_hash',
									'value'   => hash( 'sha256', $attempt ),
									'compare' => '=',
								),
							),
						)
					);
					if ( 1 !== count( $orders ) || ! $orders[0] instanceof WC_Order ) {
						return new WP_Error( 'lock_city_attempt_not_found', 'Result unavailable.', array( 'status' => 409 ) );
					}
					$result = lc_v2_order_result( $orders[0] );
					return null === $result
						? new WP_Error( 'lock_city_attempt_mismatch', 'Result mismatch.', array( 'status' => 409 ) )
						: rest_ensure_response( $result );
				},
			)
		);
	}
);
