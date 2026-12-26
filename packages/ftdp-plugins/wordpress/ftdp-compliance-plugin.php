<?php
/**
 * Plugin Name: FTDP Compliance Proofs & Smart Contact Lists
 * Description: Adds GDPR/CCPA/TCPA verifiable consent receipts, zero-email revocations, and auto-compliant Smart Contact Lists to WordPress forms via [ftdp_consent_form].
 * Version: 1.6.0
 * License: MIT
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('admin_menu', function () {
    add_options_page(
        'FTDP Compliance',
        'FTDP Compliance',
        'manage_options',
        'ftdp-compliance',
        'ftdp_compliance_render_settings'
    );
});

add_action('admin_init', function () {
    register_setting('ftdp_compliance', 'ftdp_endpoint', ['sanitize_callback' => 'esc_url_raw']);
    register_setting('ftdp_compliance', 'ftdp_deployment_id', ['sanitize_callback' => 'sanitize_text_field']);
    register_setting('ftdp_compliance', 'ftdp_write_token', ['sanitize_callback' => 'sanitize_text_field']);
    register_setting('ftdp_compliance', 'ftdp_policy_version', ['sanitize_callback' => 'sanitize_text_field']);
    register_setting('ftdp_compliance', 'ftdp_default_list_slug', ['sanitize_callback' => 'sanitize_title']);
});

function ftdp_compliance_render_settings() {
    ?>
    <div class="wrap">
        <h1>FTDP Compliance Proofs &amp; Smart Contact Lists</h1>
        <p>Configure your Fair Trade Data Protocol deployment. Every opt-in produces a tamper-proof consent receipt; revocations erase encrypted contacts and automatically update HubSpot, Klaviyo, Mailchimp, and Zapier.</p>
        <form method="post" action="options.php">
            <?php settings_fields('ftdp_compliance'); ?>
            <table class="form-table">
                <tr>
                    <th scope="row">FTDP Node Endpoint</th>
                    <td><input type="url" name="ftdp_endpoint" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app')); ?>" /></td>
                </tr>
                <tr>
                    <th scope="row">Deployment ID</th>
                    <td><input type="text" name="ftdp_deployment_id" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_deployment_id', '')); ?>" /></td>
                </tr>
                <tr>
                    <th scope="row">Deployment Write Token</th>
                    <td>
                        <input type="password" name="ftdp_write_token" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_write_token', '')); ?>" />
                        <p class="description">Kept strictly server-side in WordPress REST proxy (never exposed in page HTML).</p>
                    </td>
                </tr>
                <tr>
                    <th scope="row">Policy Version</th>
                    <td><input type="text" name="ftdp_policy_version" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_policy_version', '2026-01')); ?>" /></td>
                </tr>
                <tr>
                    <th scope="row">Default List Slug</th>
                    <td><input type="text" name="ftdp_default_list_slug" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_default_list_slug', 'wp-newsletter')); ?>" /></td>
                </tr>
            </table>
            <?php submit_button(); ?>
        </form>
    </div>
    <?php
}

add_action('rest_api_init', function () {
    register_rest_route('ftdp/v1', '/opt-in', [
        'methods' => 'POST',
        'permission_callback' => '__return_true',
        'callback' => function (WP_REST_Request $req) {
            $endpoint = rtrim(get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app'), '/');
            $dep_id = get_option('ftdp_deployment_id', '');
            $token = get_option('ftdp_write_token', '');
            if (!$dep_id || !$token) {
                return new WP_REST_Response(['error' => 'FTDP plugin not configured'], 500);
            }
            $email = sanitize_email((string) $req->get_param('email'));
            $phone = preg_replace('/[^\d+]/', '', (string) $req->get_param('phone'));
            $list = sanitize_title((string) ($req->get_param('listSlug') ?: get_option('ftdp_default_list_slug', 'wp-newsletter')));
            $sms = (bool) $req->get_param('smsConsent');
            if (!$email && !$phone) {
                return new WP_REST_Response(['error' => 'Email or phone required'], 400);
            }
            $subject_hash = $email
                ? '0x' . hash('sha256', $dep_id . ':contact:' . strtolower($email))
                : '0x' . hash('sha256', $dep_id . ':phone:' . $phone);

            $payload = [
                'deploymentId' => $dep_id,
                'subjectHash' => $subject_hash,
                'purposes' => $sms ? ['marketing_email', 'marketing_sms'] : ['marketing_email'],
                'jurisdiction' => $sms ? 'TCPA' : 'GDPR',
                'channel' => $sms ? 'sms' : 'email',
                'listSlug' => $list,
                'policyVersion' => get_option('ftdp_policy_version', '2026-01'),
                'optInMethod' => 'checkbox_form',
                'snippetVersion' => '1.6.0',
            ];
            if ($email) {
                $payload['contactPayload'] = ['email' => $email];
            }

            $resp = wp_remote_post($endpoint . '/v1/compliance/opt-ins', [
                'headers' => [
                    'Content-Type' => 'application/json',
                    'x-ftdp-write-token' => $token,
                ],
                'body' => wp_json_encode($payload),
                'timeout' => 10,
            ]);
            if (is_wp_error($resp)) {
                return new WP_REST_Response(['error' => $resp->get_error_message()], 502);
            }
            return new WP_REST_Response(json_decode(wp_remote_retrieve_body($resp), true), wp_remote_retrieve_response_code($resp));
        },
    ]);
});

add_shortcode('ftdp_consent_form', function ($atts) {
    $a = shortcode_atts(['list' => get_option('ftdp_default_list_slug', 'wp-newsletter')], $atts);
    $rest_url = esc_url_raw(rest_url('ftdp/v1/opt-in'));
    $list_slug = esc_attr($a['list']);
    ob_start();
    ?>
    <form class="ftdp-wp-consent" data-list="<?php echo $list_slug; ?>">
        <p><label>Email <input type="email" name="email" required /></label></p>
        <p><label>SMS (optional) <input type="tel" name="phone" placeholder="+14155550199" /></label></p>
        <p><label><input type="checkbox" name="emailConsent" required /> I agree to email updates (verifiable receipt, instant opt-out).</label></p>
        <p><label><input type="checkbox" name="smsConsent" /> I agree to SMS updates (TCPA quiet hours enforced).</label></p>
        <button type="submit">Subscribe with Receipt</button>
        <span class="ftdp-wp-status" role="status"></span>
    </form>
    <script>
      (function () {
        document.querySelectorAll('.ftdp-wp-consent').forEach(function (form) {
          if (form.dataset.bound) return;
          form.dataset.bound = '1';
          form.addEventListener('submit', async function (ev) {
            ev.preventDefault();
            var status = form.querySelector('.ftdp-wp-status');
            var fd = new FormData(form);
            var res = await fetch(<?php echo wp_json_encode($rest_url); ?>, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: fd.get('email'),
                phone: fd.get('phone'),
                smsConsent: fd.get('smsConsent') === 'on',
                listSlug: form.dataset.list
              })
            });
            var data = await res.json().catch(function () { return {}; });
            if (status) {
              status.textContent = res.ok && data.consent
                ? ' Verified receipt: ' + data.consent.consentProofHash.slice(0, 14) + '...'
                : ' Error: ' + (data.error || 'failed');
            }
          });
        });
      })();
    </script>
    <?php
    return ob_get_clean();
});
