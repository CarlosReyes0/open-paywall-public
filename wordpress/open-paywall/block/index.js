/* Open Paywall block editor. Plain script, no build step. */
( function ( wp ) {
	if ( ! wp || ! wp.blocks ) {
		return;
	}
	var el = wp.element.createElement;
	var useState = wp.element.useState;
	var useEffect = wp.element.useEffect;
	var __ = wp.i18n.__;
	var be = wp.blockEditor;
	var c = wp.components;
	var apiFetch = wp.apiFetch;

	function Preview( props ) {
		var info = props.info;
		var children = [
			el( 'p', { key: 'k', className: 'openpaywall-editor__kicker', style: { margin: 0, fontSize: '12px', fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: '#6b7280' } },
				__( 'Paywall', 'open-paywall' ) ),
			el( 'p', { key: 't', style: { margin: '4px 0 2px', fontSize: '18px', fontWeight: 600 } }, info.title ),
			el( 'p', { key: 'p', style: { margin: 0, color: '#374151' } },
				info.priceLabel ? info.priceLabel + ' · ' + __( 'Readers see the free preview and pay here.', 'open-paywall' ) : __( 'Readers see the free preview and pay here.', 'open-paywall' ) ),
		];
		if ( ! info.siteReady ) {
			children.push(
				el( c.Notice, { key: 'n', status: 'warning', isDismissible: false, className: 'openpaywall-editor__notice' },
					__( 'Readers can’t pay until this site is verified.', 'open-paywall' ) + ' ',
					el( 'a', { href: info.settingsUrl, target: '_blank', rel: 'noopener' }, __( 'Verify this site', 'open-paywall' ) ) )
			);
		}
		children.push(
			el( c.Button, { key: 'b', variant: 'secondary', onClick: props.onChange, style: { marginTop: '12px' } }, __( 'Change article', 'open-paywall' ) )
		);
		return el( 'div', { style: { border: '1px solid #e5e7eb', borderRadius: '12px', padding: '16px', background: '#fff' } }, children );
	}

	function Edit( props ) {
		var attributes = props.attributes;
		var setAttributes = props.setAttributes;
		var blockProps = be.useBlockProps();
		var article = attributes.article || '';

		var draftState = useState( '' );
		var draft = draftState[ 0 ];
		var setDraft = draftState[ 1 ];
		var editingState = useState( ! article );
		var editing = editingState[ 0 ];
		var setEditing = editingState[ 1 ];
		var lookupState = useState( { status: article ? 'loading' : 'idle' } );
		var lookup = lookupState[ 0 ];
		var setLookup = lookupState[ 1 ];

		useEffect(
			function () {
				if ( ! article ) {
					setLookup( { status: 'idle' } );
					return undefined;
				}
				var live = true;
				setLookup( { status: 'loading' } );
				apiFetch( { path: '/openpaywall/v1/article?article=' + encodeURIComponent( article ) } ).then(
					function ( info ) {
						if ( ! live ) {
							return;
						}
						setLookup( { status: 'ok', info: info } );
						if ( info && info.slug && info.slug !== article ) {
							setAttributes( { article: info.slug } );
						}
					},
					function ( err ) {
						if ( live ) {
							setLookup( { status: 'error', message: ( err && err.message ) || __( 'Could not reach Open Paywall.', 'open-paywall' ) } );
						}
					}
				);
				return function () {
					live = false;
				};
			},
			[ article ]
		);

		function submit( event ) {
			if ( event ) {
				event.preventDefault();
			}
			var value = draft.trim();
			if ( ! value ) {
				return;
			}
			setAttributes( { article: value } );
			setEditing( false );
		}

		var inspector = el(
			be.InspectorControls,
			{ key: 'inspector' },
			el(
				c.PanelBody,
				{ title: __( 'Look', 'open-paywall' ) },
				el( c.SelectControl, {
					label: __( 'Colors', 'open-paywall' ),
					value: attributes.theme,
					options: [
						{ label: __( 'Light', 'open-paywall' ), value: 'light' },
						{ label: __( 'Dark', 'open-paywall' ), value: 'dark' },
					],
					onChange: function ( theme ) {
						setAttributes( { theme: theme } );
					},
				} )
			)
		);

		var body;
		if ( editing || ! article ) {
			body = el(
				c.Placeholder,
				{
					icon: 'lock',
					label: __( 'Open Paywall', 'open-paywall' ),
					instructions: __( 'Paste your article’s link to sell it here.', 'open-paywall' ),
				},
				el(
					'form',
					{ onSubmit: submit, style: { width: '100%' } },
					el( c.TextControl, {
						label: __( 'Article link', 'open-paywall' ),
						hideLabelFromVision: true,
						placeholder: 'https://openpaywall.app/articles/…',
						value: draft,
						onChange: setDraft,
						autoComplete: 'off',
						__nextHasNoMarginBottom: true,
					} ),
					el( 'p', { style: { margin: '8px 0 0', fontSize: '13px', color: '#4b5563' } },
						__( 'On Open Paywall: Account, then your article, then Manage, then Copy link.', 'open-paywall' ) ),
					el(
						'div',
						{ style: { display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' } },
						el( c.Button, { variant: 'primary', type: 'submit', disabled: ! draft.trim() }, __( 'Add paywall', 'open-paywall' ) ),
						article
							? el( c.Button, { variant: 'tertiary', onClick: function () { setEditing( false ); setDraft( '' ); } }, __( 'Cancel', 'open-paywall' ) )
							: null
					)
				)
			);
		} else if ( lookup.status === 'ok' ) {
			body = el( Preview, {
				info: lookup.info,
				onChange: function () {
					setDraft( '' );
					setEditing( true );
				},
			} );
		} else if ( lookup.status === 'error' ) {
			body = el(
				'div',
				{ style: { border: '1px solid #e5e7eb', borderRadius: '12px', padding: '16px', background: '#fff' } },
				el( c.Notice, { status: 'error', isDismissible: false }, lookup.message ),
				el( c.Button, { variant: 'secondary', style: { marginTop: '12px' }, onClick: function () { setDraft( article ); setEditing( true ); } }, __( 'Change article', 'open-paywall' ) )
			);
		} else {
			body = el( 'div', { style: { padding: '16px' } }, el( c.Spinner ) );
		}

		return el( 'div', blockProps, inspector, body );
	}

	wp.blocks.registerBlockType( 'openpaywall/paywall', {
		edit: Edit,
		save: function () {
			return null;
		},
	} );
} )( window.wp );
