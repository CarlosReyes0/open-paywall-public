<?php
/**
 * Checks the plugin's pure helpers without WordPress. Run: php wordpress/tests/embed-test.php
 * Prints "ok" and exits 0 when every check passes.
 */

define( 'ABSPATH', __DIR__ . '/' );

function esc_attr( $s ) {
	return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' );
}
function esc_html( $s ) {
	return htmlspecialchars( (string) $s, ENT_QUOTES, 'UTF-8' );
}

require __DIR__ . '/../open-paywall/includes/embed.php';

$failures = 0;
function check( $label, $actual, $expected ) {
	global $failures;
	if ( $actual !== $expected ) {
		$failures++;
		fwrite( STDERR, "FAIL {$label}\n  expected: " . var_export( $expected, true ) . "\n  actual:   " . var_export( $actual, true ) . "\n" );
	}
}

// Article from what the writer pasted.
check( 'article link', openpaywall_parse_article( 'https://openpaywall.app/articles/why-i-built-openpaywall-s9dmis' ), 'why-i-built-openpaywall-s9dmis' );
check( 'www link with query', openpaywall_parse_article( ' https://www.openpaywall.app/articles/my-post?via=embed#x ' ), 'my-post' );
check( 'embed link', openpaywall_parse_article( 'https://openpaywall.app/embed/my-post/' ), 'my-post' );
check( 'no scheme', openpaywall_parse_article( 'openpaywall.app/articles/my-post' ), 'my-post' );
check( 'encoded', openpaywall_parse_article( 'https://openpaywall.app/articles/my%2Dpost' ), 'my-post' );
check( 'bare slug', openpaywall_parse_article( 'my-post_2.x~y' ), 'my-post_2.x~y' );
check( 'embed code', openpaywall_parse_article( "<link rel=\"stylesheet\" href=\"x\" />\n<open-paywall\n  article-id=\"my-post\"\n  title=\"T\"\n>" ), 'my-post' );
check( 'older tag', openpaywall_parse_article( "<mon-unlock article-id='old-one'>" ), 'old-one' );
check( 'other site', openpaywall_parse_article( 'https://evil.example/articles/my-post' ), '' );
check( 'lookalike host', openpaywall_parse_article( 'https://openpaywall.app.evil.example/articles/my-post' ), '' );
check( 'other path', openpaywall_parse_article( 'https://openpaywall.app/account' ), '' );
check( 'nested path', openpaywall_parse_article( 'https://openpaywall.app/articles/a/b' ), '' );
check( 'dot dot', openpaywall_parse_article( 'https://openpaywall.app/articles/..%2Fapi' ), '' );
check( 'spaces', openpaywall_parse_article( 'two words' ), '' );
check( 'empty', openpaywall_parse_article( '   ' ), '' );
check( 'quote in code', openpaywall_parse_article( '<open-paywall article-id="a&quot;b">' ), '' );

// Site code from what the writer pasted.
$t = '0123456789abcdef0123456789abcdef';
check( 'meta tag', openpaywall_parse_site_token( '<meta name="openpaywall-site-verification" content="' . $t . '">' ), $t );
check( 'meta tag single quotes upper', openpaywall_parse_site_token( "<meta content='" . strtoupper( $t ) . "' name='openpaywall-site-verification' />" ), $t );
check( 'dns value', openpaywall_parse_site_token( 'openpaywall-site-verification=' . $t ), $t );
check( 'code alone', openpaywall_parse_site_token( " {$t} " ), $t );
check( 'too short', openpaywall_parse_site_token( substr( $t, 1 ) ), '' );
check( 'junk', openpaywall_parse_site_token( 'hello' ), '' );
check( 'longer hex', openpaywall_parse_site_token( $t . 'ff' ), '' );

// Widget files must come from Open Paywall.
check( 'own url', openpaywall_is_own_url( 'https://openpaywall.app/dist/openpaywall.js?v=1', 'https://openpaywall.app' ), true );
check( 'lookalike url', openpaywall_is_own_url( 'https://openpaywall.app.evil.example/x.js', 'https://openpaywall.app' ), false );
check( 'other url', openpaywall_is_own_url( 'https://evil.example/x.js', 'https://openpaywall.app' ), false );
check( 'quote in url', openpaywall_is_own_url( 'https://openpaywall.app/x.js" onload="x', 'https://openpaywall.app' ), false );

// The tag.
$embed = array(
	'attributes' => array(
		array( 'article-id', 'my-post' ),
		array( 'title', 'He said "hi" <b>' ),
		array( 'price', '0.5' ),
		array( 'onclick', 'alert(1)' ),
		array( 'article-id', 'second' ),
		array( 'publisher' ),
		array( 'author', array( 'x' ) ),
	),
	'teaser'     => '<script>alert(1)</script>',
);
check(
	'tag html',
	openpaywall_tag_html( $embed ),
	'<open-paywall article-id="my-post" title="He said &quot;hi&quot; &lt;b&gt;" price="0.5"><div slot="teaser">&lt;script&gt;alert(1)&lt;/script&gt;</div></open-paywall>'
);
check(
	'dark and empty teaser',
	openpaywall_tag_html( array( 'attributes' => array( array( 'article-id', 'a' ), array( 'title', 'T' ) ), 'teaser' => '' ), 'dark' ),
	'<open-paywall article-id="a" title="T" theme="dark"><div slot="teaser">T</div></open-paywall>'
);
check( 'no article id', openpaywall_tag_html( array( 'attributes' => array( array( 'title', 'T' ) ) ) ), '' );
check( 'not an array', openpaywall_tag_html( 'x' ), '' );
check( 'theme ignored from answer', strpos( openpaywall_tag_html( array( 'attributes' => array( array( 'article-id', 'a' ), array( 'theme', 'dark' ) ) ) ), 'theme' ), false );

if ( $failures ) {
	fwrite( STDERR, "{$failures} check(s) failed\n" );
	exit( 1 );
}
echo "ok\n";
