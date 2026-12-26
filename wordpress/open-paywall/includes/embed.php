<?php
/**
 * Pure helpers: read an article from what the writer pasted, and print the
 * paywall tag from Open Paywall's embed answer. No WordPress state here, so
 * tests can load this file alone (they define ABSPATH first).
 *
 * @package OpenPaywall
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** Attributes the paywall tag may carry. Anything else in the answer is dropped. */
const OPENPAYWALL_TAG_ATTRIBUTES = array(
	'article-id',
	'title',
	'author',
	'price',
	'payment-asset',
	'unlock-contract',
	'embed-sig',
	'publisher',
	'walletconnect-project-id',
	'allow-a-la-carte',
);

/**
 * The article's slug from a pasted link, embed link, embed code, or bare slug.
 * Returns '' when nothing usable is there.
 *
 * @param string $input What the writer pasted.
 * @return string
 */
function openpaywall_parse_article( $input ) {
	$text = trim( (string) $input );
	if ( '' === $text ) {
		return '';
	}
	// Pasted embed code: <open-paywall article-id="..."> (or the older <mon-unlock>).
	if ( preg_match( '/<(?:open-paywall|mon-unlock)\b[^>]*\barticle-id\s*=\s*(["\'])(.*?)\1/is', $text, $m ) ) {
		return openpaywall_clean_slug( html_entity_decode( $m[2], ENT_QUOTES, 'UTF-8' ) );
	}
	// A link to the article page or the embed page on Open Paywall.
	if ( preg_match( '#^(?:https?://)?(?:www\.)?openpaywall\.app/(?:articles|embed)/([^/?\#\s]+)/?(?:[?\#].*)?$#i', $text, $m ) ) {
		return openpaywall_clean_slug( rawurldecode( $m[1] ) );
	}
	if ( preg_match( '#^[a-z][a-z0-9+.-]*://#i', $text ) || false !== strpos( $text, '/' ) ) {
		return '';
	}
	return openpaywall_clean_slug( $text );
}

/**
 * A slug as Open Paywall writes them, or ''.
 *
 * @param string $slug Candidate slug.
 * @return string
 */
function openpaywall_clean_slug( $slug ) {
	$slug = trim( (string) $slug );
	return preg_match( '/^[A-Za-z0-9._~-]{1,200}$/', $slug ) ? $slug : '';
}

/**
 * The 32-character site code from a pasted meta tag, DNS value, or the code alone.
 *
 * @param string $input What the writer pasted.
 * @return string Lowercase code, or '' when none is there.
 */
function openpaywall_parse_site_token( $input ) {
	$text = trim( (string) $input );
	if ( '' === $text ) {
		return '';
	}
	if ( preg_match( '/content\s*=\s*(["\']?)\s*([a-f0-9]{32})\s*\1/i', $text, $m ) ) {
		return strtolower( $m[2] );
	}
	if ( preg_match( '/^(?:openpaywall-site-verification=)?([a-f0-9]{32})$/i', $text, $m ) ) {
		return strtolower( $m[1] );
	}
	return '';
}

/**
 * True when a widget file URL is on Open Paywall itself.
 *
 * @param string $url    URL from the embed answer.
 * @param string $origin Open Paywall origin, e.g. https://openpaywall.app.
 * @return bool
 */
function openpaywall_is_own_url( $url, $origin ) {
	$url    = (string) $url;
	$prefix = rtrim( (string) $origin, '/' ) . '/';
	return '' !== $url && 0 === strpos( $url, $prefix ) && ! preg_match( '/[\s"\'<>]/', $url );
}

/**
 * The <open-paywall> tag for one article.
 *
 * @param array  $embed Embed answer from Open Paywall (the "embed" object).
 * @param string $theme light or dark.
 * @return string HTML, or '' when the answer is unusable.
 */
function openpaywall_tag_html( $embed, $theme = 'light' ) {
	if ( ! is_array( $embed ) || empty( $embed['attributes'] ) || ! is_array( $embed['attributes'] ) ) {
		return '';
	}
	$attrs = array();
	foreach ( $embed['attributes'] as $pair ) {
		if ( ! is_array( $pair ) || 2 !== count( $pair ) ) {
			continue;
		}
		$name  = (string) $pair[0];
		$value = $pair[1];
		if ( ! in_array( $name, OPENPAYWALL_TAG_ATTRIBUTES, true ) || ! is_scalar( $value ) || isset( $attrs[ $name ] ) ) {
			continue;
		}
		$attrs[ $name ] = (string) $value;
	}
	if ( empty( $attrs['article-id'] ) ) {
		return '';
	}
	if ( 'dark' === $theme ) {
		$attrs['theme'] = 'dark';
	}
	$html = '<open-paywall';
	foreach ( $attrs as $name => $value ) {
		$html .= ' ' . $name . '="' . esc_attr( $value ) . '"';
	}
	$teaser = isset( $embed['teaser'] ) && is_scalar( $embed['teaser'] ) ? trim( (string) $embed['teaser'] ) : '';
	if ( '' === $teaser ) {
		// The paywall needs a free preview to show.
		$teaser = isset( $attrs['title'] ) ? $attrs['title'] : $attrs['article-id'];
	}
	$html  .= '><div slot="teaser">' . esc_html( $teaser ) . '</div></open-paywall>';
	return $html;
}
