<?php
/**
 * Removes the plugin's saved setting when it is deleted.
 *
 * @package OpenPaywall
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'openpaywall_site_token' );
