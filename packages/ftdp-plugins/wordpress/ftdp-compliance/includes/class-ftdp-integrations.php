<?php
/**
 * WordPress REST API, Shortcodes, Gutenberg Block, WooCommerce, CF7, WPForms & WP Privacy hooks.
 */

defined('ABSPATH') || exit;

class FTDP_Compliance_Integrations {
    public static function init() {
        add_action('rest_api_init', [__CLASS__, 'register_rest_routes']);
        add_action('init', [__CLASS__, 'register_shortcodes_and_block']);

        // WooCommerce Checkout opt-in checkboxes + order meta
        if (get_option('ftdp_enable_woocommerce', '1') === '1') {
            add_action('woocommerce_review_order_before_submit', [__CLASS__, 'wc_render_checkboxes']);
            add_action('woocommerce_checkout_order_processed', [__CLASS__, 'wc_process_order'], 20, 3);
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
                $client = new FTDP_Compliance_Client();
                $email = sanitize_email((string) $req->get_param('email'));
                $phone = (string) $req->get_param('phone');
                $name = sanitize_text_field((string) $req->get_param('name'));
                $list = sanitize_title((string) ($req->get_param('listSlug') ?: get_option('ftdp_default_list_slug', 'wp-newsletter')));
                $tz = sanitize_text_field((string) $req->get_param('quietHoursTimezone'));
                $sms = (bool) $req->get_param('smsConsent');

                $results = [];
                if ($email) {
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
                    return new WP_REST_Response(['error' => 'Provide an email or opted-in SMS number.'], 400);
                }
                $primary = $results['email'] ?? $results['sms'];
                return new WP_REST_Response(array_merge(['ok' => true], $primary, ['channels' => $results]), 201);
            },
        ]);

        register_rest_route('ftdp/v1', '/revoke', [
            'methods' => 'POST',
            'permission_callback' => '__return_true',
            'callback' => function (WP_REST_Request $req) {
                $client = new FTDP_Compliance_Client();
                $res = $client->record_revocation([
                    'email' => (string) $req->get_param('email'),
                    'phone' => (string) $req->get_param('phone'),
                    'subjectHash' => (string) $req->get_param('subjectHash'),
                    'reason' => sanitize_text_field((string) ($req->get_param('reason') ?: 'self_service_opt_out')),
                ]);
                if (is_wp_error($res)) {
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
            <button type="submit" class="ftdp-wp-btn"><?php echo esc_html($a['button_text']); ?></button>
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
            <h4 class="ftdp-wp-title">Instant Consent Revocation &amp; Erasure</h4>
            <p class="ftdp-wp-note">Your email or phone is hashed locally in PHP — raw contact details never leave this site on opt-out.</p>
            <div class="ftdp-wp-field">
                <label>Email or Phone to Remove</label>
                <input type="text" name="identifier" required placeholder="you@example.com or +14155550199" />
            </div>
            <button type="submit" class="ftdp-wp-btn ftdp-wp-btn-danger">Revoke Consent &amp; Erase</button>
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
        foreach ($fields as $f) {
            $type = $f['type'] ?? '';
            $val = $f['value'] ?? '';
            if ($type === 'email' && !$email) {
                $email = sanitize_email((string) $val);
            }
            if (($type === 'gdpr-checkbox' || $type === 'checkbox') && !empty($val)) {
                $consented = true;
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
