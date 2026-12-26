<?php
/**
 * Plugin Name:       Open Paywall
 * Plugin URI:        https://openpaywall.app
 * Description:       Sell single articles on your site. Verify your site in one paste and add a paywall block to any post. Readers pay by card, Apple Pay, or USDC.
 * Version:           1.0.0
 * Requires at least: 6.3
 * Requires PHP:      7.4
 * Author:            Open Paywall
 * License:           MIT
 * License URI:       https://opensource.org/licenses/MIT
 * Text Domain:       open-paywall
 *
 * @package OpenPaywall
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'OPENPAYWALL_VERSION', '1.0.0' );
if ( ! defined( 'OPENPAYWALL_ORIGIN' ) ) {
	define( 'OPENPAYWALL_ORIGIN', 'https://openpaywall.app' );
}
const OPENPAYWALL_TOKEN_OPTION = 'openpaywall_site_token';
const OPENPAYWALL_SITE_META    = 'openpaywall-site-verification';
const OPENPAYWALL_CACHE_TTL    = 5 * MINUTE_IN_SECONDS;
const OPENPAYWALL_BACKUP_TTL   = 7 * DAY_IN_SECONDS;

require_once __DIR__ . '/includes/embed.php';

/* ── Site check tag ─────────────────────────────────────────────────────── */

/** Prints the site check tag Open Paywall looks for on the home page. */
function openpaywall_print_site_tag() {
	$token = openpaywall_parse_site_token( get_option( OPENPAYWALL_TOKEN_OPTION, '' ) );
	if ( '' === $token ) {
		return;
	}
	echo '<meta name="' . esc_attr( OPENPAYWALL_SITE_META ) . '" content="' . esc_attr( $token ) . '">' . "\n";
}
add_action( 'wp_head', 'openpaywall_print_site_tag', 1 );

/* ── Fetching the article ───────────────────────────────────────────────── */

/**
 * Open Paywall's embed answer for one article: cached for a few minutes, and
 * the last good answer kept for a week in case Open Paywall can't be reached.
 *
 * @param string $slug Article slug.
 * @return array|WP_Error The "embed" object, or an error (code not_found when the article is gone).
 */
function openpaywall_get_embed( $slug ) {
	$key    = 'openpaywall_embed_' . md5( $slug );
	$cached = get_transient( $key );
	if ( is_array( $cached ) ) {
		return $cached;
	}
	$miss = get_transient( $key . '_gone' );
	if ( $miss ) {
		return new WP_Error( 'not_found', __( 'Open Paywall has no published article with that link.', 'open-paywall' ) );
	}
	if ( get_transient( $key . '_down' ) ) {
		// Open Paywall just failed to answer: don't make every page view wait on it again.
		return new WP_Error( 'unreachable', __( 'Could not reach Open Paywall. Try again in a minute.', 'open-paywall' ) );
	}

	$url      = rtrim( OPENPAYWALL_ORIGIN, '/' ) . '/api/embed/' . rawurlencode( $slug );
	$response = wp_remote_get(
		$url,
		array(
			'timeout' => 5,
			'headers' => array( 'Accept' => 'application/json' ),
		)
	);
	$code = is_wp_error( $response ) ? 0 : (int) wp_remote_retrieve_response_code( $response );

	if ( 404 === $code ) {
		delete_transient( $key . '_backup' );
		set_transient( $key . '_gone', 1, MINUTE_IN_SECONDS );
		return new WP_Error( 'not_found', __( 'Open Paywall has no published article with that link.', 'open-paywall' ) );
	}

	$embed = null;
	if ( 200 === $code ) {
		$data = json_decode( wp_remote_retrieve_body( $response ), true );
		if ( is_array( $data ) && isset( $data['embed'] ) && is_array( $data['embed'] ) && '' !== openpaywall_tag_html( $data['embed'] ) ) {
			$embed = $data['embed'];
		}
	}

	if ( null === $embed ) {
		$backup = get_transient( $key . '_backup' );
		if ( is_array( $backup ) ) {
			// Try again in a minute; meanwhile show the last good paywall.
			set_transient( $key, $backup, MINUTE_IN_SECONDS );
			return $backup;
		}
		set_transient( $key . '_down', 1, MINUTE_IN_SECONDS );
		return new WP_Error( 'unreachable', __( 'Could not reach Open Paywall. Try again in a minute.', 'open-paywall' ) );
	}

	set_transient( $key, $embed, OPENPAYWALL_CACHE_TTL );
	set_transient( $key . '_backup', $embed, OPENPAYWALL_BACKUP_TTL );
	return $embed;
}

/* ── Printing the paywall ───────────────────────────────────────────────── */

/**
 * Loads the paywall's script and stylesheet once per page.
 *
 * @param array $embed Embed answer.
 */
function openpaywall_enqueue_assets( $embed ) {
	static $done = false;
	if ( $done ) {
		return;
	}
	$done   = true;
	$script = isset( $embed['scriptUrl'] ) ? (string) $embed['scriptUrl'] : '';
	$style  = isset( $embed['styleUrl'] ) ? (string) $embed['styleUrl'] : '';
	if ( openpaywall_is_own_url( $style, OPENPAYWALL_ORIGIN ) ) {
		// phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the URL carries Open Paywall's own version.
		wp_enqueue_style( 'openpaywall-widget', $style, array(), null );
	}
	if ( ! openpaywall_is_own_url( $script, OPENPAYWALL_ORIGIN ) ) {
		return;
	}
	if ( function_exists( 'wp_enqueue_script_module' ) ) {
		// WordPress 6.5+: printed as <script type="module">.
		wp_enqueue_script_module( 'openpaywall-widget', $script, array(), null );
		return;
	}
	// phpcs:ignore WordPress.WP.EnqueuedResourceParameters.MissingVersion -- the URL carries Open Paywall's own version.
	wp_enqueue_script( 'openpaywall-widget', $script, array(), null, true );
}

/**
 * The widget is an ES module (WordPress 6.3 and 6.4, before script modules).
 *
 * @param string $tag    Script tag.
 * @param string $handle Script handle.
 * @return string
 */
function openpaywall_module_script_tag( $tag, $handle ) {
	if ( 'openpaywall-widget' !== $handle ) {
		return $tag;
	}
	$tag = preg_replace( '/\stype=(["\'])[^"\']*\1/', '', $tag );
	return str_replace( '<script ', '<script type="module" ', $tag );
}
add_filter( 'script_loader_tag', 'openpaywall_module_script_tag', 10, 2 );

/**
 * A short note only people who can edit the post see.
 *
 * @param string $message Note text.
 * @return string
 */
function openpaywall_editor_note( $message ) {
	if ( ! current_user_can( 'edit_posts' ) ) {
		return '';
	}
	return '<p class="openpaywall-note" style="padding:12px 14px;border:1px dashed #b45309;border-radius:8px;color:#78350f;background:#fffbeb;font-size:15px;">'
		. '<strong>' . esc_html__( 'Open Paywall:', 'open-paywall' ) . '</strong> '
		. esc_html( $message ) . ' '
		. esc_html__( 'Only you see this note.', 'open-paywall' )
		. '</p>';
}

/**
 * The paywall for what the writer pasted (article link, embed link, code, or slug).
 *
 * @param string $article What the writer pasted.
 * @param string $theme   light or dark.
 * @return string HTML.
 */
function openpaywall_render( $article, $theme = 'light' ) {
	$slug = openpaywall_parse_article( $article );
	if ( '' === $slug ) {
		return openpaywall_editor_note( __( 'Paste your article’s link from Open Paywall (Account, then Manage, then Copy link).', 'open-paywall' ) );
	}
	$embed = openpaywall_get_embed( $slug );
	if ( is_wp_error( $embed ) ) {
		if ( 'not_found' === $embed->get_error_code() ) {
			return openpaywall_editor_note( $embed->get_error_message() );
		}
		// Open Paywall is unreachable and nothing is cached: send readers there.
		$href = rtrim( OPENPAYWALL_ORIGIN, '/' ) . '/articles/' . rawurlencode( $slug ) . '?via=embed';
		return openpaywall_editor_note( $embed->get_error_message() )
			. '<p class="openpaywall-fallback"><a class="wp-element-button" href="' . esc_url( $href ) . '">'
			. esc_html__( 'Read the rest on Open Paywall', 'open-paywall' ) . '</a></p>';
	}
	$html = openpaywall_tag_html( $embed, 'dark' === $theme ? 'dark' : 'light' );
	if ( '' === $html ) {
		return openpaywall_editor_note( __( 'Open Paywall sent an answer this plugin can’t read. Update the plugin.', 'open-paywall' ) );
	}
	openpaywall_enqueue_assets( $embed );
	return '<div class="openpaywall-block">' . $html . '</div>';
}

/* ── Block and shortcode ────────────────────────────────────────────────── */

/** Registers the Open Paywall block and its editor script. */
function openpaywall_register_block() {
	wp_register_script(
		'openpaywall-block-editor',
		plugins_url( 'block/index.js', __FILE__ ),
		array( 'wp-blocks', 'wp-element', 'wp-block-editor', 'wp-components', 'wp-i18n', 'wp-api-fetch' ),
		OPENPAYWALL_VERSION,
		true
	);
	register_block_type(
		__DIR__ . '/block',
		array(
			'render_callback' => 'openpaywall_render_block',
		)
	);
}
add_action( 'init', 'openpaywall_register_block' );

/**
 * Block render callback.
 *
 * @param array $attributes Block attributes.
 * @return string
 */
function openpaywall_render_block( $attributes ) {
	$article = isset( $attributes['article'] ) ? (string) $attributes['article'] : '';
	$theme   = isset( $attributes['theme'] ) ? (string) $attributes['theme'] : 'light';
	return openpaywall_render( $article, $theme );
}

/**
 * [openpaywall article="https://openpaywall.app/articles/your-article"] for the classic editor.
 *
 * @param array|string $atts Shortcode attributes.
 * @return string
 */
function openpaywall_shortcode( $atts ) {
	$atts = shortcode_atts(
		array(
			'article' => '',
			'slug'    => '',
			'theme'   => 'light',
		),
		$atts,
		'openpaywall'
	);
	$article = '' !== trim( $atts['article'] ) ? $atts['article'] : $atts['slug'];
	return openpaywall_render( $article, $atts['theme'] );
}
add_shortcode( 'openpaywall', 'openpaywall_shortcode' );

/* ── Editor preview ─────────────────────────────────────────────────────── */

/** Lets the block show the article's title and price while editing. */
function openpaywall_register_rest() {
	register_rest_route(
		'openpaywall/v1',
		'/article',
		array(
			'methods'             => 'GET',
			'permission_callback' => function () {
				return current_user_can( 'edit_posts' );
			},
			'args'                => array(
				'article' => array(
					'type'     => 'string',
					'required' => true,
				),
			),
			'callback'            => 'openpaywall_rest_article',
		)
	);
}
add_action( 'rest_api_init', 'openpaywall_register_rest' );

/**
 * REST: preview for one pasted article.
 *
 * @param WP_REST_Request $request Request.
 * @return WP_REST_Response|WP_Error
 */
function openpaywall_rest_article( $request ) {
	$slug = openpaywall_parse_article( $request->get_param( 'article' ) );
	if ( '' === $slug ) {
		return new WP_Error( 'bad_link', __( 'That doesn’t look like an Open Paywall article link.', 'open-paywall' ), array( 'status' => 400 ) );
	}
	$embed = openpaywall_get_embed( $slug );
	if ( is_wp_error( $embed ) ) {
		$status = 'not_found' === $embed->get_error_code() ? 404 : 502;
		return new WP_Error( $embed->get_error_code(), $embed->get_error_message(), array( 'status' => $status ) );
	}
	return rest_ensure_response(
		array(
			'slug'       => $slug,
			'title'      => isset( $embed['title'] ) ? (string) $embed['title'] : $slug,
			'priceLabel' => isset( $embed['priceLabel'] ) ? (string) $embed['priceLabel'] : '',
			'listed'     => ! empty( $embed['listed'] ),
			'siteReady'  => '' !== openpaywall_parse_site_token( get_option( OPENPAYWALL_TOKEN_OPTION, '' ) ),
			'settingsUrl' => admin_url( 'options-general.php?page=openpaywall' ),
		)
	);
}

if ( is_admin() ) {
	require_once __DIR__ . '/includes/admin.php';
}
