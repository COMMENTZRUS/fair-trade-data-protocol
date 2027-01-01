<?php
/**
 * Plugin Name: FTDP Compliance — Smart Contact Lists & Consent Proofs
 * Plugin URI: https://fairtradedata.org/compliance
 * Description: Full-featured GDPR, CCPA, TCPA & EU AI Act Post-SSL consent layer for WordPress and WooCommerce. Captures timestamped consent receipts, enforces SMS/Voice quiet hours, adds an admin TCPA Send-Gate & audit CSV export, syncs HubSpot/Klaviyo/Mailchimp/Zapier Smart Contact Lists, and handles zero-PII revocations & webhooks.
 * Version: 2.1.0
 * Requires at least: 6.0
 * Requires PHP: 7.4
 * Author: Fair Trade Data Foundation
 * Author URI: https://fairtradedata.org
 * License: MIT
 * Text Domain: ftdp-compliance
 */

defined('ABSPATH') || exit;

define('FTDP_COMPLIANCE_VERSION', '2.1.0');
define('FTDP_COMPLIANCE_DIR', plugin_dir_path(__FILE__));
define('FTDP_COMPLIANCE_URL', plugin_dir_url(__FILE__));
define('FTDP_COMPLIANCE_TABLE', 'ftdp_consent_log');

require_once FTDP_COMPLIANCE_DIR . 'includes/class-ftdp-client.php';
require_once FTDP_COMPLIANCE_DIR . 'includes/class-ftdp-admin.php';
require_once FTDP_COMPLIANCE_DIR . 'includes/class-ftdp-integrations.php';

/**
 * Create zero-PII local receipt index table on activation.
 * Never stores raw email addresses or phone numbers — only SHA-256 hashes & proof IDs.
 */
register_activation_hook(__FILE__, function () {
    global $wpdb;
    $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
    $charset = $wpdb->get_charset_collate();

    $sql = "CREATE TABLE IF NOT EXISTS {$table} (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        subject_hash VARCHAR(66) NOT NULL,
        consent_proof_hash VARCHAR(66) NOT NULL,
        list_slug VARCHAR(64) NOT NULL DEFAULT 'wp-newsletter',
        channel VARCHAR(16) NOT NULL DEFAULT 'email',
        purposes VARCHAR(255) NOT NULL DEFAULT 'marketing_email',
        jurisdiction VARCHAR(16) NOT NULL DEFAULT 'GDPR',
        source_hook VARCHAR(32) NOT NULL DEFAULT 'shortcode',
        status VARCHAR(16) NOT NULL DEFAULT 'active',
        revocation_proof_hash VARCHAR(66) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revoked_at DATETIME NULL,
        PRIMARY KEY (id),
        KEY idx_subject_hash (subject_hash),
        KEY idx_proof_hash (consent_proof_hash),
        KEY idx_status (status)
    ) {$charset};";

    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    dbDelta($sql);

    if (get_option('ftdp_endpoint') === false) {
        add_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app', '', false);
    }
    if (get_option('ftdp_policy_version') === false) {
        add_option('ftdp_policy_version', '2026-04', '', false);
    }
    if (get_option('ftdp_default_list_slug') === false) {
        add_option('ftdp_default_list_slug', 'wp-newsletter', '', false);
    }
    if (get_option('ftdp_default_jurisdiction') === false) {
        add_option('ftdp_default_jurisdiction', 'GDPR', '', false);
    }
});

/**
 * Cleanly remove options on uninstall only when user opted in to purge.
 */
register_uninstall_hook(__FILE__, 'ftdp_compliance_uninstall');
function ftdp_compliance_uninstall() {
    if (get_option('ftdp_purge_on_uninstall', '0') !== '1') {
        return;
    }
    global $wpdb;
    $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
    $wpdb->query("DROP TABLE IF EXISTS {$table}");
    $keys = [
        'ftdp_endpoint', 'ftdp_deployment_id', 'ftdp_write_token', 'ftdp_agent_key',
        'ftdp_webhook_secret', 'ftdp_turnstile_site_key', 'ftdp_turnstile_secret', 'ftdp_snippet_sri', 'ftdp_wpforms_consent_field_id',
        'ftdp_policy_version', 'ftdp_policy_hash',
        'ftdp_default_list_slug', 'ftdp_default_jurisdiction', 'ftdp_enqueue_snippet',
        'ftdp_enable_woocommerce', 'ftdp_enable_retargeting_hooks', 'ftdp_enable_cf7', 'ftdp_enable_wpforms',
        'ftdp_enable_cron_sync', 'ftdp_purge_on_uninstall',
    ];
    foreach ($keys as $k) {
        delete_option($k);
    }
}

add_action('plugins_loaded', function () {
    FTDP_Compliance_Admin::init();
    FTDP_Compliance_Integrations::init();
});

add_action('wp_enqueue_scripts', function () {
    wp_register_style(
        'ftdp-wp-style',
        FTDP_COMPLIANCE_URL . 'assets/ftdp-wp.css',
        [],
        FTDP_COMPLIANCE_VERSION
    );
    wp_register_script(
        'ftdp-wp-script',
        FTDP_COMPLIANCE_URL . 'assets/ftdp-wp.js',
        [],
        FTDP_COMPLIANCE_VERSION,
        true
    );
    wp_localize_script('ftdp-wp-script', 'FTDP_WP', [
        'restBase' => esc_url_raw(rest_url('ftdp/v1')),
        'nonce' => wp_create_nonce('wp_rest'),
        'policyVersion' => sanitize_text_field((string) get_option('ftdp_policy_version', '2026-04')),
        'defaultJurisdiction' => sanitize_text_field((string) get_option('ftdp_default_jurisdiction', 'GDPR')),
    ]);

    if (get_option('ftdp_enqueue_snippet', '0') === '1') {
        // Optional SRI pinning: set `ftdp_snippet_sri` option (e.g. sha384-...) to enforce Subresource Integrity
        // against the hosted snippet URL; regenerate whenever upgrading past v1.8.0.
        wp_enqueue_script('ftdp-hosted-snippet', 'https://fairtradedata.org/sdk/ftdp-snippet.js', [], '1.8.0', true);
    }
});

add_filter('script_loader_tag', function ($tag, $handle, $src) {
    if ($handle !== 'ftdp-hosted-snippet') {
        return $tag;
    }
    $sri = trim((string) get_option('ftdp_snippet_sri', ''));
    if ($sri !== '' && preg_match('/^sha(?:256|384|512)-[A-Za-z0-9+\/=]+$/', $sri)) {
        return '<script src="' . esc_url($src) . '" integrity="' . esc_attr($sri) . '" crossorigin="anonymous" defer></script>' . "\n";
    }
    return $tag;
}, 10, 3);

/**
 * Optional settings quick-link on Plugins list screen.
 */
add_filter('plugin_action_links_' . plugin_basename(__FILE__), function ($links) {
    $url = admin_url('options-general.php?page=ftdp-compliance');
    array_unshift($links, '<a href="' . esc_url($url) . '">Settings</a>');
    return $links;
});

/**
 * Optional hourly WP-Cron sync hook for pulling Open-Loop Suppression hashes.
 */
add_action('ftdp_hourly_suppression_sync', function () {
    if (get_option('ftdp_enable_cron_sync', '0') !== '1') {
        return;
    }
    $client = new FTDP_Compliance_Client();
    $res = $client->pull_smart_contacts('suppression');
    if (is_wp_error($res) || empty($res['suppressed']) || !is_array($res['suppressed'])) {
        return;
    }
    foreach ($res['suppressed'] as $entry) {
        if (!empty($entry['subjectHash'])) {
            FTDP_Compliance_Integrations::mark_local_revoked(
                sanitize_text_field((string) $entry['subjectHash']),
                sanitize_text_field((string) ($entry['revocationProofHash'] ?? ''))
            );
        }
    }
});

add_action('init', function () {
    if (get_option('ftdp_enable_cron_sync', '0') === '1' && !wp_next_scheduled('ftdp_hourly_suppression_sync')) {
        wp_schedule_event(time() + 300, 'hourly', 'ftdp_hourly_suppression_sync');
    } elseif (get_option('ftdp_enable_cron_sync', '0') !== '1' && wp_next_scheduled('ftdp_hourly_suppression_sync')) {
        wp_clear_scheduled_hook('ftdp_hourly_suppression_sync');
    }
});
