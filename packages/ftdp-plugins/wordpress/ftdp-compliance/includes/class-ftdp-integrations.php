<?php
/**
 * WordPress REST API, Shortcodes, Gutenberg Block, WooCommerce, CF7, WPForms & WP Privacy hooks.
 */

defined('ABSPATH') || exit;

class FTDP_Compliance_Integrations {
    public static function init() {
        add_action('rest_api_init', [__CLASS__, 'register_rest_routes']);
        add_action('init', [__CLASS__, 'register_shortcodes_and_block']);

        // WooCommerce Checkout opt-in checkboxes + order meta + zero-PII retargeting hooks
        if (get_option('ftdp_enable_woocommerce', '1') === '1') {
            add_action('woocommerce_review_order_before_submit', [__CLASS__, 'wc_render_checkboxes']);
            add_action('woocommerce_checkout_order_processed', [__CLASS__, 'wc_process_order'], 20, 3);
        }
        if (get_option('ftdp_enable_retargeting_hooks', '1') === '1') {
            add_action('woocommerce_payment_complete', [__CLASS__, 'wc_handle_post_purchase_suppression'], 20, 1);
            add_action('woocommerce_order_status_completed', [__CLASS__, 'wc_handle_post_purchase_suppression'], 20, 1);
            add_action('woocommerce_product_set_stock_status', [__CLASS__, 'wc_handle_stock_status_change'], 20, 3);
            add_action('woocommerce_update_product', [__CLASS__, 'wc_handle_product_price_update'], 20, 2);
        }

        // Contact Form 7 & WPForms auto-capture
        if (get_option('ftdp_enable_cf7', '1') === '1') {
            add_action('wpcf7_mail_sent', [__CLASS__, 'handle_cf7_submit']);
        }
        if (get_option('ftdp_enable_wpforms', '1') === '1') {
            add_action('wpforms_process_complete', [__CLASS__, 'handle_wpforms_submit'], 10, 4);
        }

        // Native WordPress GDPR Personal Data Eraser hook (Tools -> Erase Personal Data)
        add_filter('wp_privacy_personal_data_erasers', [__CLASS__, 'register_wp_eraser']);

        // Confirmation landing page for signed email revocation links (POST-only execution prevents link-scanner erasure)
        add_action('template_redirect', [__CLASS__, 'maybe_handle_revoke_confirm_page']);
    }

    private static function check_rate_limit($bucket, $max_hits, $window_seconds) {
        $ip = isset($_SERVER['REMOTE_ADDR']) ? (string) $_SERVER['REMOTE_ADDR'] : 'unknown';
        $key = 'ftdp_rl_' . sanitize_key((string) $bucket) . '_' . substr(hash_hmac('sha256', $ip, wp_salt('nonce')), 0, 24);
        $hits = (int) get_transient($key);
        if ($hits >= $max_hits) {
            return false;
        }
        set_transient($key, $hits + 1, $window_seconds);
        return true;
    }

    private static function verify_turnstile_if_configured($token) {
        $secret = trim((string) get_option('ftdp_turnstile_secret', ''));
        if ($secret === '') {
            return true;
        }
        $clean = trim((string) $token);
        if ($clean === '') {
            return false;
        }
        $resp = wp_safe_remote_post('https://challenges.cloudflare.com/turnstile/v0/siteverify', [
            'timeout' => 8,
            'redirection' => 0,
            'body' => [
                'secret' => $secret,
                'response' => $clean,
                'remoteip' => isset($_SERVER['REMOTE_ADDR']) ? (string) $_SERVER['REMOTE_ADDR'] : '',
            ],
        ]);
        if (is_wp_error($resp)) {
            return false;
        }
        $data = json_decode((string) wp_remote_retrieve_body($resp), true);
        return is_array($data) && !empty($data['success']);
    }

    private static function check_public_guard(WP_REST_Request $req, $bucket, $max_hits, $window_seconds) {
        $hp = trim((string) ($req->get_param('ftdp_hp') ?? $req->get_param('website') ?? ''));
        if ($hp !== '') {
            return new WP_REST_Response(['error' => 'Spam check failed.'], 400);
        }
        if (is_user_logged_in()) {
            $nonce = (string) $req->get_header('x-wp-nonce');
            if (!$nonce || !wp_verify_nonce($nonce, 'wp_rest')) {
                return new WP_REST_Response(['error' => 'Invalid request nonce.'], 403);
            }
        }
        if (!self::check_rate_limit($bucket, $max_hits, $window_seconds)) {
            return new WP_REST_Response(['error' => 'Too many requests. Please wait and try again.'], 429);
        }
        $turnstile_token = (string) ($req->get_param('turnstileToken') ?? $req->get_param('cf-turnstile-response') ?? '');
        if (!self::verify_turnstile_if_configured($turnstile_token)) {
            return new WP_REST_Response(['error' => 'Verification challenge failed.'], 403);
        }
        return null;
    }

    private static function base64url_encode($raw) {
        return rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
    }

    private static function base64url_decode($encoded) {
        $b64 = strtr((string) $encoded, '-_', '+/');
        $pad = strlen($b64) % 4;
        if ($pad > 0) {
            $b64 .= str_repeat('=', 4 - $pad);
        }
        return base64_decode($b64, true);
    }

    public static function mint_revoke_token($subject_hash, $reason = 'self_service_opt_out', $ttl_seconds = 1800) {
        $payload = wp_json_encode([
            'h' => strtolower(trim((string) $subject_hash)),
            'r' => substr(sanitize_text_field((string) $reason), 0, 80),
            'exp' => time() + max(60, (int) $ttl_seconds),
            'n' => bin2hex(random_bytes(12)),
        ]);
        $b64 = self::base64url_encode($payload);
        $sig = hash_hmac('sha256', 'ftdp:revoke-confirm:v1|' . $b64, wp_salt('auth'));
        return $b64 . '.' . $sig;
    }

    public static function verify_revoke_token($token) {
        $raw = trim((string) $token);
        $parts = explode('.', $raw, 2);
        if (count($parts) !== 2) {
            return new WP_Error('ftdp_bad_token', 'Invalid confirmation token.');
        }
        [$b64, $sig] = $parts;
        $expected = hash_hmac('sha256', 'ftdp:revoke-confirm:v1|' . $b64, wp_salt('auth'));
        if (!hash_equals($expected, strtolower(trim($sig)))) {
            return new WP_Error('ftdp_bad_sig', 'Invalid confirmation token signature.');
        }
        $decoded = self::base64url_decode($b64);
        $data = is_string($decoded) ? json_decode($decoded, true) : null;
        if (
            !is_array($data) ||
            empty($data['h']) ||
            !preg_match('/^0x[0-9a-f]{64}$/', (string) $data['h']) ||
            empty($data['n']) ||
            empty($data['exp']) ||
            (int) $data['exp'] < time()
        ) {
            return new WP_Error('ftdp_expired_token', 'Confirmation token expired or malformed.');
        }
        $used_key = 'ftdp_rt_' . hash('sha256', (string) $data['n']);
        if (get_transient($used_key)) {
            return new WP_Error('ftdp_replayed_token', 'Confirmation token has already been used.');
        }
        return [
            'subjectHash' => (string) $data['h'],
            'reason' => sanitize_text_field((string) ($data['r'] ?? 'self_service_opt_out')),
            'usedKey' => $used_key,
            'ttl' => max(60, (int) $data['exp'] - time()),
        ];
    }

    public static function release_revoke_token(array $verified) {
        if (!empty($verified['usedKey'])) {
            delete_transient((string) $verified['usedKey']);
        }
    }

    public static function consume_revoke_token($token) {
        $verified = self::verify_revoke_token($token);
        if (is_wp_error($verified)) {
            return $verified;
        }
        set_transient($verified['usedKey'], '1', $verified['ttl']);
        return $verified;
    }

    public static function maybe_handle_revoke_confirm_page() {
        if (!isset($_GET['ftdp_revoke_confirm']) && !isset($_POST['ftdp_revoke_confirm_token'])) {
            return;
        }
        $method = isset($_SERVER['REQUEST_METHOD']) ? strtoupper((string) $_SERVER['REQUEST_METHOD']) : 'GET';
        if ($method === 'POST' && isset($_POST['ftdp_revoke_confirm_token'])) {
            $csrf = isset($_POST['_wpnonce']) ? (string) $_POST['_wpnonce'] : '';
            if (!wp_verify_nonce($csrf, 'ftdp_revoke_confirm_action')) {
                wp_die('Security check failed.', 'FTDP Revocation', ['response' => 403]);
            }
            $verified = self::consume_revoke_token((string) wp_unslash($_POST['ftdp_revoke_confirm_token']));
            if (is_wp_error($verified)) {
                wp_die(esc_html($verified->get_error_message()), 'FTDP Revocation', ['response' => 400]);
            }
            $client = new FTDP_Compliance_Client();
            $res = $client->record_revocation([
                'subjectHash' => $verified['subjectHash'],
                'reason' => $verified['reason'],
            ]);
            if (is_wp_error($res)) {
                self::release_revoke_token($verified);
                wp_die(esc_html($res->get_error_message()), 'FTDP Revocation', ['response' => 502]);
            }
            wp_die(
                'Consent revoked and encrypted contact envelope erased. Zero-PII proof: ' . esc_html((string) ($res['revocationProofHash'] ?? '')),
                'FTDP Revocation Confirmed',
                ['response' => 200]
            );
        }
        $token = sanitize_text_field((string) wp_unslash($_GET['ftdp_revoke_confirm'] ?? ''));
        if ($token === '') {
            return;
        }
        status_header(200);
        nocache_headers();
        if (!headers_sent()) {
            header('Referrer-Policy: no-referrer');
            header('X-Frame-Options: DENY');
            header('X-Content-Type-Options: nosniff');
            header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
        }
        echo '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Confirm Consent Revocation</title></head><body style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:24px;">';
        echo '<h1>Confirm Consent Revocation &amp; Erasure</h1>';
        echo '<p>Click below to permanently erase your encrypted FTDP contact record and broadcast a zero-PII suppression proof.</p>';
        echo '<form method="post" action="' . esc_url(home_url('/')) . '">';
        wp_nonce_field('ftdp_revoke_confirm_action');
        echo '<input type="hidden" name="ftdp_revoke_confirm_token" value="' . esc_attr($token) . '" />';
        echo '<button type="submit" style="padding:10px 18px;font-weight:600;cursor:pointer;">Confirm Revocation &amp; Erase</button>';
        echo '</form></body></html>';
        exit;
    }

    public static function insert_local_log(array $row) {
        global $wpdb;
        $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
        $wpdb->insert($table, [
            'subject_hash' => substr(sanitize_text_field((string) ($row['subject_hash'] ?? '')), 0, 66),
            'consent_proof_hash' => substr(sanitize_text_field((string) ($row['consent_proof_hash'] ?? '')), 0, 66),
            'list_slug' => substr(sanitize_title((string) ($row['list_slug'] ?? 'wp-newsletter')), 0, 64),
            'channel' => substr(sanitize_key((string) ($row['channel'] ?? 'email')), 0, 16),
            'purposes' => substr(sanitize_text_field((string) ($row['purposes'] ?? 'marketing_email')), 0, 255),
            'jurisdiction' => substr(strtoupper(sanitize_text_field((string) ($row['jurisdiction'] ?? 'GDPR'))), 0, 16),
            'source_hook' => substr(sanitize_key((string) ($row['source_hook'] ?? 'shortcode')), 0, 32),
            'status' => 'active',
        ]);
    }

    public static function mark_local_revoked($subject_hash, $revocation_proof_hash = '') {
        global $wpdb;
        $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
        $wpdb->update(
            $table,
            [
                'status' => 'revoked',
                'revocation_proof_hash' => substr(sanitize_text_field((string) $revocation_proof_hash), 0, 66),
                'revoked_at' => current_time('mysql', true),
            ],
            ['subject_hash' => strtolower(trim((string) $subject_hash))]
        );
    }

    public static function register_rest_routes() {
        register_rest_route('ftdp/v1', '/opt-in', [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => function (WP_REST_Request $req) {
                $guard_err = self::check_public_guard($req, 'optin', 10, 300);
                if ($guard_err instanceof WP_REST_Response) {
                    return $guard_err;
                }
                $client = new FTDP_Compliance_Client();
                $email = sanitize_email((string) $req->get_param('email'));
                $phone = (string) $req->get_param('phone');
                $name = sanitize_text_field((string) $req->get_param('name'));
                $list = sanitize_title((string) ($req->get_param('listSlug') ?: get_option('ftdp_default_list_slug', 'wp-newsletter')));
                $tz = sanitize_text_field((string) $req->get_param('quietHoursTimezone'));
                $email_consent = filter_var($req->get_param('emailConsent'), FILTER_VALIDATE_BOOLEAN);
                $sms = filter_var($req->get_param('smsConsent'), FILTER_VALIDATE_BOOLEAN);

                $results = [];
                if ($email && $email_consent) {
                    $r = $client->record_opt_in([
                        'email' => $email,
                        'name' => $name,
                        'channel' => 'email',
                        'purposes' => ['marketing_email'],
                        'jurisdiction' => (string) get_option('ftdp_default_jurisdiction', 'AUTO'),
                        'listSlug' => $list,
                        'sourceHook' => 'shortcode',
                    ]);
                    if (is_wp_error($r)) {
                        return new WP_REST_Response(['error' => $r->get_error_message()], 502);
                    }
                    $results['email'] = $r;
                }
                if ($sms && trim($phone) !== '') {
                    $r_sms = $client->record_opt_in([
                        'phone' => $phone,
                        'channel' => 'sms',
                        'purposes' => ['marketing_sms'],
                        'jurisdiction' => (string) get_option('ftdp_default_jurisdiction', 'AUTO'),
                        'quietHoursTimezone' => $tz,
                        'listSlug' => $list . '-sms',
                        'sourceHook' => 'shortcode',
                    ]);
                    if (is_wp_error($r_sms)) {
                        return new WP_REST_Response(['error' => $r_sms->get_error_message()], 502);
                    }
                    $results['sms'] = $r_sms;
                }
                if (empty($results)) {
                    return new WP_REST_Response(['error' => 'Provide an explicitly consented email or SMS number.'], 400);
                }
                $primary = $results['email'] ?? $results['sms'];
                return new WP_REST_Response(array_merge(['ok' => true], $primary, ['channels' => $results]), 201);
            },
        ]);

        register_rest_route('ftdp/v1', '/revoke', [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => function (WP_REST_Request $req) {
                $guard_err = self::check_public_guard($req, 'revoke', 5, 600);
                if ($guard_err instanceof WP_REST_Response) {
                    return $guard_err;
                }
                $client = new FTDP_Compliance_Client();
                $reason = sanitize_text_field((string) ($req->get_param('reason') ?: 'self_service_opt_out'));
                $confirm_token = (string) $req->get_param('confirmToken');

                // Path 1: Valid signed single-use confirmation token
                if ($confirm_token !== '') {
                    $verified = self::consume_revoke_token($confirm_token);
                    if (is_wp_error($verified)) {
                        return new WP_REST_Response(['error' => $verified->get_error_message()], 403);
                    }
                    $res = $client->record_revocation([
                        'subjectHash' => $verified['subjectHash'],
                        'reason' => $verified['reason'],
                    ]);
                    if (is_wp_error($res)) {
                        self::release_revoke_token($verified);
                        return new WP_REST_Response(['error' => $res->get_error_message()], 400);
                    }
                    return new WP_REST_Response($res, 200);
                }

                $email = sanitize_email((string) $req->get_param('email'));
                $phone = (string) $req->get_param('phone');
                $subject_hash = trim((string) $req->get_param('subjectHash'));

                // Path 2: Authenticated WP user owning matching email (or manage_options admin) with valid REST nonce
                if (is_user_logged_in()) {
                    $current = wp_get_current_user();
                    $user_email = strtolower(trim((string) ($current->user_email ?? '')));
                    $user_hash = $user_email ? $client->hash_email($user_email) : '';
                    $owns_email = $email && $user_email && strtolower($email) === $user_email;
                    $owns_hash = $subject_hash && $user_hash && hash_equals($user_hash, strtolower($subject_hash));
                    if (current_user_can('manage_options')) {
                        $res = $client->record_revocation([
                            'email' => $email,
                            'phone' => $phone,
                            'subjectHash' => $subject_hash,
                            'reason' => $reason,
                        ]);
                        if (is_wp_error($res)) {
                            return new WP_REST_Response(['error' => $res->get_error_message()], 400);
                        }
                        return new WP_REST_Response($res, 200);
                    }
                    if ($owns_email || $owns_hash) {
                        if ($subject_hash !== '' && (!$user_hash || !hash_equals($user_hash, strtolower($subject_hash)))) {
                            return new WP_REST_Response(['error' => 'Cannot revoke a subjectHash belonging to another account.'], 403);
                        }
                        if ($email !== '' && (!$user_email || strtolower($email) !== $user_email)) {
                            return new WP_REST_Response(['error' => 'Cannot revoke an email belonging to another account.'], 403);
                        }
                        if (!$user_hash) {
                            return new WP_REST_Response(['error' => 'Unable to verify account subject hash.'], 403);
                        }
                        $res = $client->record_revocation([
                            'subjectHash' => $user_hash,
                            'reason' => $reason,
                        ]);
                        if (is_wp_error($res)) {
                            return new WP_REST_Response(['error' => $res->get_error_message()], 400);
                        }
                        return new WP_REST_Response($res, 200);
                    }
                }

                // Path 3: Unauthenticated request with email -> send signed confirmation link (anti-enumeration 202)
                if ($email) {
                    $target_hash = $client->hash_email($email);
                    $token = self::mint_revoke_token($target_hash, $reason, 1800);
                    $confirm_url = add_query_arg('ftdp_revoke_confirm', rawurlencode($token), home_url('/'));
                    $site_name = wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES);
                    $subject = sprintf('[%s] Confirm consent revocation & data erasure', $site_name ?: 'Site');
                    $message = "A request was made to revoke your consent and erase your encrypted contact record.\n\n"
                        . "Confirm here (expires in 30 minutes):\n" . $confirm_url . "\n\n"
                        . "If you did not request this, you can safely ignore this email.";
                    wp_mail($email, $subject, $message);
                    return new WP_REST_Response([
                        'ok' => true,
                        'pendingConfirmation' => true,
                        'message' => 'If a matching record exists, a confirmation link has been sent to that email address.',
                    ], 202);
                }

                return new WP_REST_Response([
                    'error' => 'Ownership verification required. Enter your email to receive a confirmation link, sign in to the matching account, or use the site privacy erasure tool.',
                ], 403);
            },
        ]);

        register_rest_route('ftdp/v1', '/revoke/confirm', [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => function (WP_REST_Request $req) {
                if (!self::check_rate_limit('revoke_confirm', 10, 600)) {
                    return new WP_REST_Response(['error' => 'Too many requests. Please wait and try again.'], 429);
                }
                $token = (string) ($req->get_param('confirmToken') ?? $req->get_param('token') ?? '');
                $verified = self::consume_revoke_token($token);
                if (is_wp_error($verified)) {
                    return new WP_REST_Response(['error' => $verified->get_error_message()], 403);
                }
                $client = new FTDP_Compliance_Client();
                $res = $client->record_revocation([
                    'subjectHash' => $verified['subjectHash'],
                    'reason' => $verified['reason'],
                ]);
                if (is_wp_error($res)) {
                    self::release_revoke_token($verified);
                    return new WP_REST_Response(['error' => $res->get_error_message()], 400);
                }
                return new WP_REST_Response($res, 200);
            },
        ]);

        register_rest_route('ftdp/v1', '/webhook', [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => function (WP_REST_Request $req) {
                $client = new FTDP_Compliance_Client();
                $raw = $req->get_body();
                $sig = $req->get_header('x-ftdp-signature');
                $ts = $req->get_header('x-ftdp-timestamp');
                if (!$client->verify_webhook_signature($ts, $sig, $raw)) {
                    return new WP_REST_Response(['error' => 'Invalid webhook signature'], 401);
                }
                $body = json_decode($raw, true);
                if (!is_array($body)) {
                    return new WP_REST_Response(['error' => 'Invalid JSON payload'], 400);
                }
                $event = (string) ($body['event'] ?? '');
                $data = is_array($body['data'] ?? null) ? $body['data'] : [];
                if ($event === 'compliance.revoked' && !empty($data['subjectHash'])) {
                    self::mark_local_revoked(
                        (string) $data['subjectHash'],
                        (string) ($data['revocationProofHash'] ?? '')
                    );
                    do_action('ftdp_consent_revoked', (string) $data['subjectHash'], (string) ($data['revocationProofHash'] ?? ''));
                }
                return new WP_REST_Response(['ok' => true, 'event' => $event], 200);
            },
        ]);

        register_rest_route('ftdp/v1', '/consent-manifest', [
            'methods' => 'GET',
            'permission_callback' => '__return_true',
            'callback' => function () {
                $client = new FTDP_Compliance_Client();
                $policy_version = sanitize_text_field((string) get_option('ftdp_policy_version', '2026-04'));
                $host = wp_parse_url(home_url(), PHP_URL_HOST) ?: 'example.com';
                $dep_id = $client->get_deployment_id();
                $ep = $client->get_endpoint();
                $policy_hash_opt = trim((string) get_option('ftdp_policy_hash', ''));
                $policy_hash = preg_match('/^0x[0-9a-fA-F]{64}$/', $policy_hash_opt)
                    ? strtolower($policy_hash_opt)
                    : '0x' . hash('sha256', 'ftdp:policy:' . $dep_id . ':' . $policy_version);
                return new WP_REST_Response([
                    'schema' => 'ftdp-consent-manifest.v1',
                    'domain' => $host,
                    'deploymentId' => $dep_id,
                    'tier' => 'free-community',
                    'policyVersion' => $policy_version,
                    'policyHash' => $policy_hash,
                    'allowedPurposes' => ['marketing_email', 'marketing_sms', 'analytics'],
                    'jurisdictions' => ['GDPR', 'CCPA', 'TCPA', 'EU_AI_ACT', 'GLOBAL'],
                    'subProcessors' => [
                        ['id' => 'wordpress', 'name' => 'WordPress', 'role' => 'cms', 'supportsSignedAck' => true],
                    ],
                    'revocationSlaSeconds' => 60,
                    'headers' => ['X-FTDP-Consent-Proof', 'X-FTDP-Receipt', 'X-FTDP-Manifest'],
                    'zeroPiiPublicProofs' => true,
                    'endpoints' => [
                        'ftdpNode' => $ep,
                        'verifyProof' => $ep . '/v1/compliance/proofs/{consentProofHash}/verify',
                        'verifyRevocationCert' => $ep . '/v1/compliance/revocations/{revocationProofHash}/certificate',
                        'forceRevokePrepare' => $ep . '/v1/consent/force-revoke/prepare',
                        'legalText' => $ep . '/v1/compliance/legal-text',
                    ],
                    'updatedAtIso' => gmdate('Y-m-d\TH:i:s.000\Z'),
                ], 200);
            },
        ]);

        register_rest_route('ftdp/v1', '/status', [
            'methods' => 'GET',
            'permission_callback' => function () { return current_user_can('manage_options'); },
            'callback' => function () {
                $client = new FTDP_Compliance_Client();
                return new WP_REST_Response([
                    'version' => FTDP_COMPLIANCE_VERSION,
                    'configured' => $client->is_configured(),
                    'deploymentId' => $client->get_deployment_id(),
                ], 200);
            },
        ]);
    }

    public static function register_shortcodes_and_block() {
        add_shortcode('ftdp_consent_form', [__CLASS__, 'render_consent_form']);
        add_shortcode('ftdp_opt_out_form', [__CLASS__, 'render_opt_out_form']);
        add_shortcode('ftdp_privacy_badge', [__CLASS__, 'render_privacy_badge']);

        if (function_exists('register_block_type')) {
            register_block_type(FTDP_COMPLIANCE_DIR . 'blocks/consent-form', [
                'render_callback' => [__CLASS__, 'render_consent_form'],
            ]);
        }
    }

    private static function render_turnstile_widget_if_configured() {
        $site_key = trim((string) get_option('ftdp_turnstile_site_key', ''));
        if ($site_key === '') {
            return;
        }
        // phpcs:ignore PluginCheck.CodeAnalysis.Offloading.OffloadedContent, PluginCheck.CodeAnalysis.EnqueuedResourceOffloading.OffloadedContent -- Optional user-configured Cloudflare Turnstile CAPTCHA service; Cloudflare requires loading api.js from challenges.cloudflare.com. Enqueued only when admin sets ftdp_turnstile_site_key (documented under External services in readme.txt).
        wp_enqueue_script('cloudflare-turnstile', 'https://challenges.cloudflare.com/turnstile/v0/api.js', [], null, true);
        echo '<div class="cf-turnstile" data-sitekey="' . esc_attr($site_key) . '" style="margin:8px 0;"></div>';
    }

    public static function render_consent_form($atts = []) {
        wp_enqueue_style('ftdp-wp-style');
        wp_enqueue_script('ftdp-wp-script');
        $a = shortcode_atts([
            'list' => (string) get_option('ftdp_default_list_slug', 'wp-newsletter'),
            'show_sms' => 'yes',
            'button_text' => 'Join Verified List',
        ], is_array($atts) ? $atts : []);
        ob_start();
        ?>
        <form class="ftdp-wp-card ftdp-wp-consent-form" data-list="<?php echo esc_attr($a['list']); ?>">
            <div class="ftdp-wp-field">
                <label>Email</label>
                <input type="email" name="email" autocomplete="email" required placeholder="you@example.com" />
            </div>
            <?php if ($a['show_sms'] === 'yes') : ?>
            <div class="ftdp-wp-field">
                <label>SMS Alerts (Optional, TCPA Quiet Hours Enforced)</label>
                <input type="tel" name="phone" autocomplete="tel" placeholder="+1 415 555 0199" />
            </div>
            <?php endif; ?>
            <label class="ftdp-wp-check">
                <input type="checkbox" name="emailConsent" required />
                <span>I agree to email updates with a timestamped consent receipt and 1-click opt-out.</span>
            </label>
            <?php if ($a['show_sms'] === 'yes') : ?>
            <label class="ftdp-wp-check">
                <input type="checkbox" name="smsConsent" />
                <span>I agree to SMS updates (8 AM–9 PM local quiet hours enforced).</span>
            </label>
            <?php endif; ?>
            <?php self::render_turnstile_widget_if_configured(); ?>
            <button type="submit" class="ftdp-wp-btn"><?php echo esc_html($a['button_text']); ?></button>
            <input type="text" name="ftdp_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;" aria-hidden="true" />
            <div class="ftdp-wp-status" role="status" aria-live="polite"></div>
        </form>
        <?php
        return ob_get_clean();
    }

    public static function render_opt_out_form() {
        wp_enqueue_style('ftdp-wp-style');
        wp_enqueue_script('ftdp-wp-script');
        ob_start();
        ?>
        <form class="ftdp-wp-card ftdp-wp-revoke-form">
            <h4 class="ftdp-wp-title">Consent Revocation &amp; Erasure</h4>
            <p class="ftdp-wp-note">Enter your email address to receive a one-time confirmation link (or revoke immediately if signed into your matching account). Your site hashes the address locally — raw emails are never forwarded to FTDP on revocation.</p>
            <div class="ftdp-wp-field">
                <label>Email Address</label>
                <input type="email" name="identifier" required placeholder="you@example.com" />
            </div>
            <?php self::render_turnstile_widget_if_configured(); ?>
            <input type="text" name="ftdp_hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;" aria-hidden="true" />
            <button type="submit" class="ftdp-wp-btn ftdp-wp-btn-danger">Request Revocation &amp; Erasure</button>
            <div class="ftdp-wp-status" role="status" aria-live="polite"></div>
        </form>
        <?php
        return ob_get_clean();
    }

    public static function render_privacy_badge() {
        wp_enqueue_style('ftdp-wp-style');
        return '<div class="ftdp-wp-badge">🔒 <strong>Post-SSL Verified</strong> · Timestamped Consent Receipts · 1-Click Revoke</div>';
    }

    public static function wc_render_checkboxes() {
        if (!function_exists('woocommerce_form_field')) {
            return;
        }
        echo '<div class="ftdp-wc-consent" style="margin:12px 0;padding:12px;border:1px solid #d1d5db;border-radius:8px;">';
        woocommerce_form_field('ftdp_wc_email_optin', [
            'type' => 'checkbox',
            'label' => 'Send me updates & offers (verifiable FTDP consent receipt, instant opt-out)',
        ]);
        woocommerce_form_field('ftdp_wc_sms_optin', [
            'type' => 'checkbox',
            'label' => 'Send me SMS order offers (TCPA 8 AM–9 PM quiet hours enforced)',
        ]);
        echo '</div>';
    }

    public static function wc_process_order($order_id, $posted_data, $order) {
        if (!$order || !is_object($order)) {
            return;
        }
        $email_opt = !empty($_POST['ftdp_wc_email_optin']);
        $sms_opt = !empty($_POST['ftdp_wc_sms_optin']);
        if (!$email_opt && !$sms_opt) {
            return;
        }
        $client = new FTDP_Compliance_Client();
        $email = $order->get_billing_email();
        $phone = $order->get_billing_phone();
        $name = $order->get_billing_first_name();
        $billing_country = method_exists($order, 'get_billing_country') ? (string) $order->get_billing_country() : '';
        $billing_state = method_exists($order, 'get_billing_state') ? (string) $order->get_billing_state() : '';
        if ($email_opt && $email) {
            $res = $client->record_opt_in([
                'email' => $email,
                'name' => $name,
                'channel' => 'email',
                'purposes' => ['marketing_email'],
                'country' => $billing_country,
                'region' => $billing_state,
                'listSlug' => 'woocommerce-buyers',
                'sourceHook' => 'woocommerce',
            ]);
            if (!is_wp_error($res) && !empty($res['consentProofHash'])) {
                $order->update_meta_data('_ftdp_consent_proof_hash', $res['consentProofHash']);
                $order->save();
            }
        }
        if ($sms_opt && $phone) {
            $client->record_opt_in([
                'phone' => $phone,
                'channel' => 'sms',
                'purposes' => ['marketing_sms'],
                'country' => $billing_country,
                'region' => $billing_state,
                'listSlug' => 'woocommerce-sms',
                'sourceHook' => 'woocommerce',
            ]);
        }
    }

    /**
     * Zero-PII post-purchase suppression hook: sends salted SHA-256 hash once per paid order
     * so recent buyers stop seeing retargeting ads without exposing their email.
     */
    public static function wc_handle_post_purchase_suppression($order_id) {
        if (!function_exists('wc_get_order')) {
            return;
        }
        $order = wc_get_order($order_id);
        if (!$order || !is_object($order)) {
            return;
        }
        if ($order->get_meta('_ftdp_suppression_sent', true) === '1') {
            return;
        }
        $email = method_exists($order, 'get_billing_email') ? (string) $order->get_billing_email() : '';
        if (!$email) {
            return;
        }
        $client = new FTDP_Compliance_Client();
        $res = $client->publish_blind_suppression([
            'email' => $email,
            'ttlHours' => 720,
        ]);
        if (!is_wp_error($res)) {
            $order->update_meta_data('_ftdp_suppression_sent', '1');
            $order->save();
        }
    }

    /**
     * WooCommerce restock Blind Drop hook (outofstock -> instock transition only).
     */
    public static function wc_handle_stock_status_change($product_id, $stock_status, $product = null) {
        $pid = (int) $product_id;
        if ($pid <= 0) {
            return;
        }
        $prev = (string) get_post_meta($pid, '_ftdp_last_stock_status', true);
        $next = strtolower(trim((string) $stock_status));
        update_post_meta($pid, '_ftdp_last_stock_status', $next);
        if ($prev !== 'outofstock' || $next !== 'instock') {
            return;
        }
        $cd_key = 'ftdp_drop_cd_' . $pid . '_restock';
        if (get_transient($cd_key)) {
            return;
        }
        if (!$product && function_exists('wc_get_product')) {
            $product = wc_get_product($pid);
        }
        $title = ($product && is_object($product) && method_exists($product, 'get_name'))
            ? (string) $product->get_name()
            : get_the_title($pid);
        $title = sanitize_text_field($title ?: 'Product');
        $permalink = get_permalink($pid) ?: home_url('/');
        $client = new FTDP_Compliance_Client();
        $res = $client->publish_blind_drop([
            'alertType' => 'restock',
            'headline' => 'Back in Stock: ' . $title,
            'bodyText' => $title . ' is available again — zero email, private OfferBox alert.',
            'ctaUrl' => $permalink,
            'offerUsdc' => 0,
            'ttlHours' => 168,
        ]);
        if (!is_wp_error($res)) {
            set_transient($cd_key, '1', 60);
        }
    }

    /**
     * WooCommerce price-drop Blind Drop hook (triggers when saved price drops by >= $0.01).
     */
    public static function wc_handle_product_price_update($product_id, $product = null) {
        $pid = (int) $product_id;
        if ($pid <= 0) {
            return;
        }
        if (!$product && function_exists('wc_get_product')) {
            $product = wc_get_product($pid);
        }
        if (!$product || !is_object($product) || !method_exists($product, 'get_price')) {
            return;
        }
        $raw_price = $product->get_price();
        if ($raw_price === '' || !is_numeric($raw_price)) {
            return;
        }
        $cur_price = (float) $raw_price;
        $prev_raw = get_post_meta($pid, '_ftdp_last_price', true);
        update_post_meta($pid, '_ftdp_last_price', (string) $cur_price);
        if ($prev_raw === '' || !is_numeric($prev_raw)) {
            return;
        }
        $prev_price = (float) $prev_raw;
        if ($prev_price <= 0 || $cur_price <= 0 || $cur_price > ($prev_price - 0.01)) {
            return;
        }
        $cd_key = 'ftdp_drop_cd_' . $pid . '_price_drop';
        if (get_transient($cd_key)) {
            return;
        }
        $title = method_exists($product, 'get_name') ? (string) $product->get_name() : get_the_title($pid);
        $title = sanitize_text_field($title ?: 'Product');
        $permalink = get_permalink($pid) ?: home_url('/');
        $client = new FTDP_Compliance_Client();
        $res = $client->publish_blind_drop([
            'alertType' => 'price_drop',
            'headline' => 'Price Drop: ' . $title,
            'bodyText' => sprintf('Now $%.2f (was $%.2f) — zero email, private OfferBox alert.', $cur_price, $prev_price),
            'ctaUrl' => $permalink,
            'offerUsdc' => 0,
            'ttlHours' => 168,
        ]);
        if (!is_wp_error($res)) {
            set_transient($cd_key, '1', 60);
        }
    }

    public static function handle_cf7_submit($contact_form) {
        if (!class_exists('WPCF7_Submission')) {
            return;
        }
        $sub = WPCF7_Submission::get_instance();
        if (!$sub) {
            return;
        }
        $data = $sub->get_posted_data();
        if (empty($data['ftdp-consent'])) {
            return;
        }
        $email = sanitize_email((string) ($data['your-email'] ?? ($data['email'] ?? '')));
        if (!$email) {
            return;
        }
        $client = new FTDP_Compliance_Client();
        $client->record_opt_in([
            'email' => $email,
            'name' => sanitize_text_field((string) ($data['your-name'] ?? ($data['name'] ?? ''))),
            'channel' => 'email',
            'purposes' => ['marketing_email'],
            'listSlug' => 'cf7-leads',
            'sourceHook' => 'cf7',
        ]);
    }

    public static function handle_wpforms_submit($fields, $entry, $form_data, $entry_id) {
        $email = '';
        $consented = false;
        if (!is_array($fields)) {
            return;
        }
        $configured_field_id = trim((string) get_option('ftdp_wpforms_consent_field_id', ''));
        $field_defs = is_array($form_data['fields'] ?? null) ? $form_data['fields'] : [];

        foreach ($fields as $field_id => $f) {
            $type = $f['type'] ?? '';
            $val = $f['value'] ?? '';
            if ($type === 'email' && !$email) {
                $email = sanitize_email((string) $val);
            }
            if ($type === 'gdpr-checkbox' && !empty($val)) {
                $consented = true;
                continue;
            }
            if ($type === 'checkbox' && !empty($val)) {
                $def = is_array($field_defs[$field_id] ?? null) ? $field_defs[$field_id] : [];
                $css = strtolower((string) ($def['css'] ?? ''));
                $id_str = (string) ($f['id'] ?? $field_id);
                $has_optin_class = (bool) preg_match('/\bftdp-consent\b/', $css);
                $matches_setting = $configured_field_id !== '' && $id_str === $configured_field_id;
                $is_explicit = apply_filters('ftdp_wpforms_is_consent_field', $has_optin_class || $matches_setting, $f, $def, $form_data);
                if ($is_explicit) {
                    $consented = true;
                }
            }
        }
        if ($email && $consented) {
            $client = new FTDP_Compliance_Client();
            $client->record_opt_in([
                'email' => $email,
                'channel' => 'email',
                'purposes' => ['marketing_email'],
                'listSlug' => 'wpforms-leads',
                'sourceHook' => 'wpforms',
            ]);
        }
    }

    public static function register_wp_eraser($erasers) {
        $erasers['ftdp-compliance'] = [
            'eraser_friendly_name' => 'FTDP Compliance Consent Proofs',
            'callback' => function ($email_address, $page = 1) {
                $client = new FTDP_Compliance_Client();
                $res = $client->record_revocation([
                    'email' => $email_address,
                    'reason' => 'wp_privacy_erasure',
                ]);
                return [
                    'items_removed' => !is_wp_error($res),
                    'items_retained' => false,
                    'messages' => is_wp_error($res) ? [$res->get_error_message()] : ['Erased encrypted FTDP contact envelope & recorded zero-PII revocation proof.'],
                    'done' => true,
                ];
            },
        ];
        return $erasers;
    }
}
