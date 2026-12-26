<?php
/**
 * Settings > Open Paywall: verify the site in one paste, and how to add a paywall.
 *
 * @package OpenPaywall
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** Registers the site code setting. */
function openpaywall_register_settings() {
	register_setting(
		'openpaywall',
		OPENPAYWALL_TOKEN_OPTION,
		array(
			'type'              => 'string',
			'sanitize_callback' => 'openpaywall_sanitize_site_token',
			'default'           => '',
		)
	);
}
add_action( 'admin_init', 'openpaywall_register_settings' );

/**
 * Keeps only the 32-character code from whatever was pasted.
 *
 * @param mixed $value Pasted value.
 * @return string
 */
function openpaywall_sanitize_site_token( $value ) {
	$raw = is_string( $value ) ? trim( $value ) : '';
	if ( '' === $raw ) {
		return '';
	}
	$token = openpaywall_parse_site_token( $raw );
	if ( '' === $token ) {
		add_settings_error(
			OPENPAYWALL_TOKEN_OPTION,
			'openpaywall_bad_token',
			__( 'That isn’t the site tag from Open Paywall. Copy the whole tag from Account, then Your sites, and paste it again.', 'open-paywall' )
		);
		return openpaywall_parse_site_token( get_option( OPENPAYWALL_TOKEN_OPTION, '' ) );
	}
	return $token;
}

/** Adds Settings > Open Paywall. */
function openpaywall_add_settings_page() {
	add_options_page(
		__( 'Open Paywall', 'open-paywall' ),
		__( 'Open Paywall', 'open-paywall' ),
		'manage_options',
		'openpaywall',
		'openpaywall_settings_page'
	);
}
add_action( 'admin_menu', 'openpaywall_add_settings_page' );

/** The site's address as Open Paywall's Your sites list should show it (with its folder, if any). */
function openpaywall_site_host() {
	return (string) preg_replace( '#^https?://#i', '', untrailingslashit( home_url() ) );
}

/** Settings page. */
function openpaywall_settings_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$token   = openpaywall_parse_site_token( get_option( OPENPAYWALL_TOKEN_OPTION, '' ) );
	$account = rtrim( OPENPAYWALL_ORIGIN, '/' ) . '/account#your-sites';
	$host    = openpaywall_site_host();
	?>
	<div class="wrap openpaywall-settings" style="max-width:640px;">
		<h1><?php esc_html_e( 'Open Paywall', 'open-paywall' ); ?></h1>
		<p style="font-size:15px;"><?php esc_html_e( 'Sell single articles on this site. Readers pay by card, Apple Pay, or USDC, and you keep the sale.', 'open-paywall' ); ?></p>

		<h2><?php esc_html_e( '1. Verify this site', 'open-paywall' ); ?></h2>
		<?php if ( '' !== $token ) : ?>
			<p style="font-size:15px;"><span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#dcfce7;color:#166534;font-weight:600;"><?php esc_html_e( 'Tag added', 'open-paywall' ); ?></span>
			<?php esc_html_e( 'Every page of this site now carries your site tag. If Open Paywall doesn’t show this site as Verified yet, tap Check there.', 'open-paywall' ); ?></p>
		<?php endif; ?>
		<ol style="font-size:15px;line-height:1.6;">
			<li>
				<?php
				printf(
					/* translators: 1: link to Open Paywall account, 2: this site's address */
					esc_html__( 'On Open Paywall, open %1$s and add %2$s.', 'open-paywall' ),
					'<a href="' . esc_url( $account ) . '" target="_blank" rel="noopener">' . esc_html__( 'Account, then Your sites', 'open-paywall' ) . '</a>',
					'<strong>' . esc_html( $host ) . '</strong>'
				);
				?>
			</li>
			<li><?php esc_html_e( 'Copy the site tag it shows and paste it below. Then tap Save.', 'open-paywall' ); ?></li>
			<li><?php esc_html_e( 'Back on Open Paywall, tap Check. Readers can pay once it says Verified.', 'open-paywall' ); ?></li>
		</ol>
		<form method="post" action="options.php">
			<?php settings_fields( 'openpaywall' ); ?>
			<label for="openpaywall-site-token" style="display:block;font-weight:600;margin:12px 0 6px;"><?php esc_html_e( 'Site tag', 'open-paywall' ); ?></label>
			<input type="text" id="openpaywall-site-token" name="<?php echo esc_attr( OPENPAYWALL_TOKEN_OPTION ); ?>"
				value="<?php echo esc_attr( '' !== $token ? '<meta name="' . OPENPAYWALL_SITE_META . '" content="' . $token . '">' : '' ); ?>"
				placeholder="<?php echo esc_attr( '<meta name="' . OPENPAYWALL_SITE_META . '" content="…">' ); ?>"
				autocomplete="off" spellcheck="false" style="width:100%;font-family:monospace;font-size:14px;padding:8px;" />
			<?php submit_button( __( 'Save', 'open-paywall' ) ); ?>
		</form>

		<h2><?php esc_html_e( '2. Add a paywall to a post', 'open-paywall' ); ?></h2>
		<ol style="font-size:15px;line-height:1.6;">
			<li><?php esc_html_e( 'Publish the article on Open Paywall first, with its price.', 'open-paywall' ); ?></li>
			<li><?php esc_html_e( 'On Open Paywall, open Account, then your article, then Manage, and tap Copy link.', 'open-paywall' ); ?></li>
			<li><?php esc_html_e( 'In your WordPress post, add the Open Paywall block and paste the link. The block shows the free preview and the paywall; readers who pay read the rest right there.', 'open-paywall' ); ?></li>
		</ol>
		<p style="font-size:15px;">
			<?php esc_html_e( 'Classic editor:', 'open-paywall' ); ?>
			<code>[openpaywall article="https://openpaywall.app/articles/your-article"]</code>
		</p>
	</div>
	<?php
}

/**
 * Settings link on the Plugins screen.
 *
 * @param array $links Action links.
 * @return array
 */
function openpaywall_action_links( $links ) {
	array_unshift(
		$links,
		'<a href="' . esc_url( admin_url( 'options-general.php?page=openpaywall' ) ) . '">' . esc_html__( 'Settings', 'open-paywall' ) . '</a>'
	);
	return $links;
}
add_filter( 'plugin_action_links_' . plugin_basename( dirname( __DIR__ ) . '/open-paywall.php' ), 'openpaywall_action_links' );

/** Until the site tag is saved, a nudge on the Dashboard and Plugins screens. */
function openpaywall_setup_notice() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
	if ( ! $screen || ! in_array( $screen->id, array( 'dashboard', 'plugins' ), true ) ) {
		return;
	}
	if ( '' !== openpaywall_parse_site_token( get_option( OPENPAYWALL_TOKEN_OPTION, '' ) ) ) {
		return;
	}
	printf(
		'<div class="notice notice-info"><p>%1$s <a href="%2$s">%3$s</a></p></div>',
		esc_html__( 'Open Paywall: verify this site so readers can pay here.', 'open-paywall' ),
		esc_url( admin_url( 'options-general.php?page=openpaywall' ) ),
		esc_html__( 'Finish setup', 'open-paywall' )
	);
}
add_action( 'admin_notices', 'openpaywall_setup_notice' );
