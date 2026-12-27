<?php
/**
 * Plugin Name: FTDP Compliance Proofs & Smart Contact Lists (Legacy Shim)
 * Description: Deprecated v1.6.0 single-file entrypoint. Replaced by ftdp-compliance/ftdp-compliance.php (v2.0.0) with rate limiting, ownership-verified revocation, SSRF protection, and E.164 SMS handling.
 * Version: 2.0.0
 * License: MIT
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('admin_notices', function () {
    if (!current_user_can('activate_plugins')) {
        return;
    }
    echo '<div class="notice notice-warning"><p><strong>FTDP Compliance:</strong> The legacy single-file plugin (<code>ftdp-compliance-plugin.php</code>) is deprecated and disabled for security. Please install and activate the v2.0.0 plugin bundle in <code>ftdp-compliance/ftdp-compliance.php</code> (<code>ftdp-wordpress-plugin.zip</code>).</p></div>';
});
