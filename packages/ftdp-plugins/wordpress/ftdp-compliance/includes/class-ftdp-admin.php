<?php
/**
 * Tabbed WordPress Admin UI for FTDP Compliance.
 */

defined('ABSPATH') || exit;

class FTDP_Compliance_Admin {
    public static function init() {
        add_action('admin_menu', [__CLASS__, 'add_menu']);
        add_action('admin_init', [__CLASS__, 'register_settings']);
        add_action('admin_post_ftdp_export_list', [__CLASS__, 'handle_export']);
        add_action('admin_post_ftdp_export_audit_csv', [__CLASS__, 'handle_audit_csv_export']);
    }

    /**
     * Neutralize spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) in CSV cells.
     */
    private static function csv_safe_cell($value) {
        $str = (string) $value;
        if ($str !== '' && strpos("=+-@\t\r", $str[0]) !== false) {
            return "'" . $str;
        }
        return $str;
    }

    /**
     * Format one row as RFC-4180 CSV with spreadsheet formula-injection neutralization.
     */
    private static function format_csv_row(array $fields) {
        $cells = [];
        foreach ($fields as $field) {
            $cell = self::csv_safe_cell($field);
            $cells[] = '"' . str_replace('"', '""', $cell) . '"';
        }
        return implode(',', $cells) . "\r\n";
    }

    /**
     * Re-encode an upstream CSV string row-by-row with quote-aware splitting and formula neutralization.
     */
    private static function sanitize_csv_document($raw_csv) {
        $raw = str_replace(["\r\n", "\r"], "\n", (string) $raw_csv);
        $len = strlen($raw);
        $lines = [];
        $buf = '';
        $in_quotes = false;
        for ($i = 0; $i < $len; $i++) {
            $ch = $raw[$i];
            if ($ch === '"') {
                if ($in_quotes && ($i + 1) < $len && $raw[$i + 1] === '"') {
                    $buf .= '""';
                    $i++;
                    continue;
                }
                $in_quotes = !$in_quotes;
                $buf .= $ch;
            } elseif ($ch === "\n" && !$in_quotes) {
                $lines[] = $buf;
                $buf = '';
            } else {
                $buf .= $ch;
            }
        }
        if ($buf !== '') {
            $lines[] = $buf;
        }
        $out = '';
        foreach ($lines as $line) {
            if ($line === '') {
                continue;
            }
            $cells = str_getcsv($line, ',', '"', '');
            $out .= self::format_csv_row(is_array($cells) ? $cells : [$line]);
        }
        return $out;
    }

    public static function handle_audit_csv_export() {
        if (!current_user_can('manage_options')) {
            wp_die('Forbidden', 'Forbidden', ['response' => 403]);
        }
        check_admin_referer('ftdp_export_audit_csv');
        global $wpdb;
        $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
        $rows = $wpdb->get_results(
            "SELECT status, channel, list_slug, purposes, jurisdiction, source_hook, subject_hash, consent_proof_hash, revocation_proof_hash, created_at, revoked_at FROM {$table} ORDER BY id DESC LIMIT 10000",
            ARRAY_A
        );
        nocache_headers();
        header('Content-Type: text/csv; charset=utf-8');
        header('Content-Disposition: attachment; filename="ftdp-tcpa-audit-evidence-' . gmdate('Y-m-d') . '.csv"');
        header('X-Content-Type-Options: nosniff');
        $cols = [
            'status', 'channel', 'list_slug', 'purposes', 'jurisdiction',
            'source_hook', 'subject_hash', 'consent_proof_hash',
            'revocation_proof_hash', 'created_at', 'revoked_at',
        ];
        $csv = self::format_csv_row($cols);
        if (is_array($rows)) {
            foreach ($rows as $row) {
                $safe = [];
                foreach ($cols as $c) {
                    $safe[] = $row[$c] ?? '';
                }
                $csv .= self::format_csv_row($safe);
            }
        }
        // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Plain text CSV attachment download (nosniff); every cell is formula-neutralized and RFC-4180 quoted.
        echo $csv;
        exit;
    }

    public static function add_menu() {
        add_options_page(
            'FTDP Compliance',
            'FTDP Compliance',
            'manage_options',
            'ftdp-compliance',
            [__CLASS__, 'render_page']
        );
    }

    public static function register_settings() {
        $text_opts = [
            'ftdp_deployment_id', 'ftdp_policy_version', 'ftdp_policy_hash',
            'ftdp_default_jurisdiction', 'ftdp_wpforms_consent_field_id',
            'ftdp_turnstile_site_key',
        ];
        foreach ($text_opts as $opt) {
            register_setting('ftdp_compliance', $opt, ['sanitize_callback' => 'sanitize_text_field']);
        }
        // Preserve saved secrets when the masked password input is submitted blank, unless "Clear secret" is checked.
        $secret_opts = [
            'ftdp_write_token', 'ftdp_agent_key', 'ftdp_webhook_secret', 'ftdp_turnstile_secret',
        ];
        foreach ($secret_opts as $opt) {
            register_setting('ftdp_compliance', $opt, [
                'sanitize_callback' => function ($v) use ($opt) {
                    if (!empty($_POST['ftdp_clear_' . $opt]) && current_user_can('manage_options')) {
                        return '';
                    }
                    $clean = sanitize_text_field((string) $v);
                    return $clean !== '' ? $clean : (string) get_option($opt, '');
                },
            ]);
        }
        register_setting('ftdp_compliance', 'ftdp_endpoint', [
            'sanitize_callback' => function ($v) {
                $clean = rtrim(esc_url_raw(trim((string) $v)), '/');
                if ($clean === '') {
                    return 'https://ftdp-node-production.up.railway.app';
                }
                if (!FTDP_Compliance_Client::validate_endpoint($clean)) {
                    add_settings_error(
                        'ftdp_endpoint',
                        'ftdp_invalid_endpoint',
                        'FTDP Node Endpoint must be a public https:// URL (no localhost, private IPs, or metadata hosts).'
                    );
                    return (string) get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app');
                }
                return $clean;
            },
        ]);
        register_setting('ftdp_compliance', 'ftdp_default_list_slug', ['sanitize_callback' => 'sanitize_title']);

        $bool_opts = [
            'ftdp_enqueue_snippet', 'ftdp_enable_woocommerce', 'ftdp_enable_retargeting_hooks', 'ftdp_enable_cf7',
            'ftdp_enable_wpforms', 'ftdp_enable_cron_sync', 'ftdp_purge_on_uninstall',
        ];
        foreach ($bool_opts as $opt) {
            register_setting('ftdp_compliance', $opt, [
                'sanitize_callback' => function ($v) { return $v === '1' ? '1' : '0'; },
            ]);
        }
    }

    public static function handle_export() {
        if (!current_user_can('manage_options')) {
            wp_die('Forbidden', 'Forbidden', ['response' => 403]);
        }
        check_admin_referer('ftdp_export_list');
        $format = isset($_POST['format']) ? sanitize_key((string) $_POST['format']) : 'csv';
        $allowed = ['csv', 'json', 'hubspot', 'klaviyo', 'mailchimp', 'zapier', 'suppression'];
        if (!in_array($format, $allowed, true)) {
            $format = 'csv';
        }
        $client = new FTDP_Compliance_Client();
        $res = $client->pull_smart_contacts($format);
        if (is_wp_error($res)) {
            wp_die(esc_html($res->get_error_message()), 'Export Failed', ['response' => 502]);
        }
        $ext = $format === 'csv' ? 'csv' : 'json';
        $mime = $format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8';
        nocache_headers();
        header('Content-Type: ' . $mime);
        header('Content-Disposition: attachment; filename="ftdp-smart-contacts-' . $format . '-' . gmdate('Y-m-d') . '.' . $ext . '"');
        header('X-Content-Type-Options: nosniff');
        if ($format === 'csv') {
            $csv_out = self::sanitize_csv_document((string) $res);
            // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Plain text CSV attachment download (nosniff); every cell is formula-neutralized and RFC-4180 quoted.
            echo $csv_out;
        } else {
            echo wp_json_encode($res, JSON_PRETTY_PRINT);
        }
        exit;
    }

    public static function render_page() {
        if (!current_user_can('manage_options')) {
            return;
        }
        $tab = isset($_GET['tab']) ? sanitize_key((string) $_GET['tab']) : 'connection';
        $webhook_url = rest_url('ftdp/v1/webhook');
        $verify_result = null;
        if ($tab === 'verifier' && isset($_POST['ftdp_verify_query']) && check_admin_referer('ftdp_verify_proof')) {
            $client = new FTDP_Compliance_Client();
            $verify_result = $client->verify_public_proof(sanitize_text_field((string) $_POST['ftdp_verify_query']));
        }
        $tcpa_result = null;
        if ($tab === 'tcpa' && isset($_POST['ftdp_tcpa_check_submit']) && check_admin_referer('ftdp_tcpa_check')) {
            $contact_val = sanitize_text_field((string) ($_POST['ftdp_tcpa_contact'] ?? ''));
            $purpose_val = sanitize_key((string) ($_POST['ftdp_tcpa_purpose'] ?? 'marketing_sms'));
            $allowed_purposes = ['marketing_sms', 'voice_call', 'marketing_email'];
            if (!in_array($purpose_val, $allowed_purposes, true)) {
                $purpose_val = 'marketing_sms';
            }
            $mode_val = (($_POST['ftdp_tcpa_mode'] ?? 'whitelist') === 'blacklist') ? 'blacklist' : 'whitelist';
            $tz_val = sanitize_text_field((string) ($_POST['ftdp_tcpa_timezone'] ?? ''));
            $contact_arr = strpos($contact_val, '@') !== false
                ? ['email' => $contact_val]
                : ['phone' => $contact_val];
            $client = new FTDP_Compliance_Client();
            $tcpa_result = $client->can_send_now($contact_arr, $purpose_val, $tz_val, $mode_val);
        }
        ?>
        <div class="wrap">
            <h1>FTDP Compliance — Smart Contact Lists &amp; Consent Proofs (v<?php echo esc_html(FTDP_COMPLIANCE_VERSION); ?>)</h1>
            <p><strong>SSL for After the Form:</strong> Capture timestamped GDPR, CCPA, TCPA &amp; EU AI Act consent receipts on WordPress and WooCommerce with zero raw emails exposed in webhooks or browser code.</p>

            <nav class="nav-tab-wrapper" style="margin-bottom: 18px;">
                <a href="<?php echo esc_url(admin_url('options-general.php?page=ftdp-compliance&tab=connection')); ?>" class="nav-tab <?php echo $tab === 'connection' ? 'nav-tab-active' : ''; ?>">Connection &amp; Defaults</a>
                <a href="<?php echo esc_url(admin_url('options-general.php?page=ftdp-compliance&tab=lists')); ?>" class="nav-tab <?php echo $tab === 'lists' ? 'nav-tab-active' : ''; ?>">Smart Contact Lists</a>
                <a href="<?php echo esc_url(admin_url('options-general.php?page=ftdp-compliance&tab=tcpa')); ?>" class="nav-tab <?php echo $tab === 'tcpa' ? 'nav-tab-active' : ''; ?>">TCPA Send-Gate</a>
                <a href="<?php echo esc_url(admin_url('options-general.php?page=ftdp-compliance&tab=integrations')); ?>" class="nav-tab <?php echo $tab === 'integrations' ? 'nav-tab-active' : ''; ?>">WooCommerce &amp; Forms</a>
                <a href="<?php echo esc_url(admin_url('options-general.php?page=ftdp-compliance&tab=verifier')); ?>" class="nav-tab <?php echo $tab === 'verifier' ? 'nav-tab-active' : ''; ?>">Proof Verifier</a>
            </nav>

            <?php if ($tab === 'connection') : ?>
                <form method="post" action="options.php">
                    <?php settings_fields('ftdp_compliance'); ?>
                    <table class="form-table">
                        <tr>
                            <th>FTDP Node Endpoint</th>
                            <td><input type="url" name="ftdp_endpoint" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app')); ?>" /></td>
                        </tr>
                        <tr>
                            <th>Deployment ID</th>
                            <td><input type="text" name="ftdp_deployment_id" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_deployment_id', '')); ?>" /></td>
                        </tr>
                        <tr>
                            <th>Deployment Write Token</th>
                            <td>
                                <?php $has_wt = trim((string) get_option('ftdp_write_token', '')) !== ''; ?>
                                <input type="password" name="ftdp_write_token" class="regular-text" value="" placeholder="<?php echo esc_attr($has_wt ? '•••••••• (saved — leave blank to keep)' : 'Enter write token'); ?>" autocomplete="new-password" />
                                <?php if ($has_wt) : ?>
                                    <label style="margin-left:8px;"><input type="checkbox" name="ftdp_clear_ftdp_write_token" value="1" /> Clear secret</label>
                                <?php endif; ?>
                                <p class="description">Stored strictly server-side in WordPress options (never printed in frontend or admin HTML).</p>
                            </td>
                        </tr>
                        <tr>
                            <th>Scoped Agent Key (<code>ftdp_agt_...</code>)</th>
                            <td>
                                <?php $has_ak = trim((string) get_option('ftdp_agent_key', '')) !== ''; ?>
                                <input type="password" name="ftdp_agent_key" class="regular-text" value="" placeholder="<?php echo esc_attr($has_ak ? '•••••••• (saved — leave blank to keep)' : 'Enter ftdp_agt_... key'); ?>" autocomplete="new-password" />
                                <?php if ($has_ak) : ?>
                                    <label style="margin-left:8px;"><input type="checkbox" name="ftdp_clear_ftdp_agent_key" value="1" /> Clear secret</label>
                                <?php endif; ?>
                                <p class="description">Used for exporting HubSpot, Klaviyo, Mailchimp, Zapier &amp; Suppression Smart Contact Lists.</p>
                            </td>
                        </tr>
                        <tr>
                            <th>Webhook Signing Secret</th>
                            <td>
                                <?php $has_ws = trim((string) get_option('ftdp_webhook_secret', '')) !== ''; ?>
                                <input type="password" name="ftdp_webhook_secret" class="regular-text" value="" placeholder="<?php echo esc_attr($has_ws ? '•••••••• (saved — leave blank to keep)' : 'Enter webhook secret'); ?>" autocomplete="new-password" />
                                <?php if ($has_ws) : ?>
                                    <label style="margin-left:8px;"><input type="checkbox" name="ftdp_clear_ftdp_webhook_secret" value="1" /> Clear secret</label>
                                <?php endif; ?>
                                <p class="description">Register this webhook URL in FTDP: <code><?php echo esc_html($webhook_url); ?></code></p>
                            </td>
                        </tr>
                        <tr>
                            <th>Cloudflare Turnstile Site Key (Optional)</th>
                            <td>
                                <input type="text" name="ftdp_turnstile_site_key" class="regular-text" value="<?php echo esc_attr(get_option('ftdp_turnstile_site_key', '')); ?>" placeholder="Optional Turnstile site key" autocomplete="off" />
                                <p class="description">Public site key used to render the Turnstile widget inside <code>[ftdp_consent_form]</code> and <code>[ftdp_opt_out_form]</code>.</p>
                            </td>
                        </tr>
                        <tr>
                            <th>Cloudflare Turnstile Secret (Optional)</th>
                            <td>
                                <?php
                                $has_ts = trim((string) get_option('ftdp_turnstile_secret', '')) !== '';
                                $has_tsk = trim((string) get_option('ftdp_turnstile_site_key', '')) !== '';
                                ?>
                                <input type="password" name="ftdp_turnstile_secret" class="regular-text" value="" placeholder="<?php echo esc_attr($has_ts ? '•••••••• (saved — leave blank to keep)' : 'Optional Turnstile secret key'); ?>" autocomplete="new-password" />
                                <?php if ($has_ts) : ?>
                                    <label style="margin-left:8px;"><input type="checkbox" name="ftdp_clear_ftdp_turnstile_secret" value="1" /> Clear secret</label>
                                <?php endif; ?>
                                <p class="description">When set, public <code>/wp-json/ftdp/v1/opt-in</code> and <code>/revoke</code> requests must pass Turnstile verification in addition to IP rate limiting.</p>
                                <?php if ($has_ts && !$has_tsk) : ?>
                                    <p class="description" style="color:#b32d2e;"><strong>Warning:</strong> Turnstile Secret is set without a Site Key — public shortcode forms will fail verification until a Site Key is configured or the secret is cleared.</p>
                                <?php endif; ?>
                            </td>
                        </tr>
                        <tr>
                            <th>Default Policy Version &amp; List</th>
                            <td>
                                <input type="text" name="ftdp_policy_version" value="<?php echo esc_attr(get_option('ftdp_policy_version', '2026-04')); ?>" style="width: 120px;" />
                                <input type="text" name="ftdp_default_list_slug" value="<?php echo esc_attr(get_option('ftdp_default_list_slug', 'wp-newsletter')); ?>" style="width: 180px;" />
                                <select name="ftdp_default_jurisdiction">
                                    <?php foreach (['AUTO', 'GDPR', 'CCPA', 'TCPA', 'EU_AI_ACT', 'GLOBAL'] as $j) : ?>
                                        <option value="<?php echo esc_attr($j); ?>" <?php selected(get_option('ftdp_default_jurisdiction', 'AUTO'), $j); ?>><?php echo esc_html($j === 'AUTO' ? 'AUTO (CDN / Locale Auto-Detect)' : $j); ?></option>
                                    <?php endforeach; ?>
                                </select>
                            </td>
                        </tr>
                        <tr>
                            <th>Global Snippet &amp; Sync</th>
                            <td>
                                <label><input type="checkbox" name="ftdp_enqueue_snippet" value="1" <?php checked(get_option('ftdp_enqueue_snippet', '0'), '1'); ?> /> Auto-load bundled <code>ftdp-snippet.js v1.8.0</code> on public pages</label><br/>
                                <label><input type="checkbox" name="ftdp_enable_cron_sync" value="1" <?php checked(get_option('ftdp_enable_cron_sync', '0'), '1'); ?> /> Hourly WP-Cron Open-Loop Suppression sync</label><br/>
                                <label><input type="checkbox" name="ftdp_purge_on_uninstall" value="1" <?php checked(get_option('ftdp_purge_on_uninstall', '0'), '1'); ?> /> Purge local zero-PII proof table if plugin is uninstalled</label>
                            </td>
                        </tr>
                    </table>
                    <?php submit_button('Save FTDP Settings'); ?>
                </form>

            <?php elseif ($tab === 'lists') :
                global $wpdb;
                $table = $wpdb->prefix . FTDP_COMPLIANCE_TABLE;
                $rows = $wpdb->get_results("SELECT * FROM {$table} ORDER BY id DESC LIMIT 50");
                $active = (int) $wpdb->get_var("SELECT COUNT(*) FROM {$table} WHERE status = 'active'");
                $revoked = (int) $wpdb->get_var("SELECT COUNT(*) FROM {$table} WHERE status = 'revoked'");
            ?>
                <h2>Export Auto-Compliant Smart Contact Lists</h2>
                <p>Local zero-PII proof log: <strong><?php echo esc_html((string) $active); ?> active</strong> · <strong><?php echo esc_html((string) $revoked); ?> revoked/erased</strong>. Downloads pull fresh filtered feeds directly from FTDP (auto-excluding Solana Force-Revokes).</p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px;">
                    <?php foreach (['hubspot' => 'HubSpot JSON', 'klaviyo' => 'Klaviyo JSON', 'mailchimp' => 'Mailchimp JSON', 'zapier' => 'Zapier JSON', 'csv' => 'CSV Download', 'suppression' => 'Suppression (Blacklist)'] as $fmt => $label) : ?>
                        <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>" style="display:inline;">
                            <input type="hidden" name="action" value="ftdp_export_list" />
                            <input type="hidden" name="format" value="<?php echo esc_attr($fmt); ?>" />
                            <?php wp_nonce_field('ftdp_export_list'); ?>
                            <button type="submit" class="button <?php echo $fmt === 'suppression' ? '' : 'button-primary'; ?>"><?php echo esc_html($label); ?></button>
                        </form>
                    <?php endforeach; ?>
                    <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>" style="display:inline;">
                        <input type="hidden" name="action" value="ftdp_export_audit_csv" />
                        <?php wp_nonce_field('ftdp_export_audit_csv'); ?>
                        <button type="submit" class="button">Audit Evidence CSV (Local 0-PII)</button>
                    </form>
                </div>

                <h3>Recent Local Proof Receipts (0 Bytes Raw PII)</h3>
                <table class="widefat striped">
                    <thead>
                        <tr><th>Status</th><th>Channel</th><th>List</th><th>Jurisdiction</th><th>Source</th><th>Subject Hash</th><th>Proof Hash</th><th>Created</th></tr>
                    </thead>
                    <tbody>
                        <?php if (empty($rows)) : ?>
                            <tr><td colspan="8">No receipts recorded yet. Embed <code>[ftdp_consent_form]</code> or enable WooCommerce checkout opt-in.</td></tr>
                        <?php else : foreach ($rows as $r) : ?>
                            <tr>
                                <td><strong><?php echo esc_html(strtoupper($r->status)); ?></strong></td>
                                <td><?php echo esc_html($r->channel); ?></td>
                                <td><?php echo esc_html($r->list_slug); ?></td>
                                <td><?php echo esc_html($r->jurisdiction); ?></td>
                                <td><?php echo esc_html($r->source_hook); ?></td>
                                <td><code><?php echo esc_html(substr($r->subject_hash, 0, 16)); ?>...</code></td>
                                <td><code><?php echo esc_html(substr($r->consent_proof_hash, 0, 16)); ?>...</code></td>
                                <td><?php echo esc_html($r->created_at); ?></td>
                            </tr>
                        <?php endforeach; endif; ?>
                    </tbody>
                </table>

            <?php elseif ($tab === 'tcpa') : ?>
                <h2>Pre-Send TCPA &amp; Consent Proof Gate</h2>
                <p>Check any phone number or email <strong>before</strong> sending a marketing SMS, voice call, or email. Contact values are SHA-256 hashed locally inside PHP and never transmitted or stored raw. Fails closed if quiet hours (8 AM–9 PM local), opt-in proof, or revocation checks cannot pass.</p>
                <form method="post">
                    <?php wp_nonce_field('ftdp_tcpa_check'); ?>
                    <input type="hidden" name="ftdp_tcpa_check_submit" value="1" />
                    <table class="form-table">
                        <tr>
                            <th>Phone (E.164) or Email</th>
                            <td><input type="text" name="ftdp_tcpa_contact" class="regular-text" placeholder="+14155550100 or buyer@example.com" required autocomplete="off" /></td>
                        </tr>
                        <tr>
                            <th>Channel / Purpose</th>
                            <td>
                                <select name="ftdp_tcpa_purpose">
                                    <option value="marketing_sms">Marketing SMS (TCPA 8 AM–9 PM)</option>
                                    <option value="voice_call">Voice Call (TCPA 8 AM–9 PM)</option>
                                    <option value="marketing_email">Marketing Email (GDPR/CCPA)</option>
                                </select>
                            </td>
                        </tr>
                        <tr>
                            <th>Gate Mode</th>
                            <td>
                                <select name="ftdp_tcpa_mode">
                                    <option value="whitelist">Whitelist (require verified opt-in proof)</option>
                                    <option value="blacklist">Blacklist (block revocations &amp; quiet hours)</option>
                                </select>
                            </td>
                        </tr>
                        <tr>
                            <th>Recipient IANA Timezone</th>
                            <td>
                                <input type="text" name="ftdp_tcpa_timezone" class="regular-text" placeholder="America/New_York" autocomplete="off" />
                                <p class="description">Required for SMS/Voice if no timezone was stored with the original opt-in receipt (server fails closed otherwise).</p>
                            </td>
                        </tr>
                    </table>
                    <?php submit_button('Run Live Send-Gate Check'); ?>
                </form>

                <?php if ($tcpa_result !== null) : ?>
                    <?php $is_allowed = !empty($tcpa_result['allowed']); ?>
                    <div style="margin-top:16px;padding:16px;border-radius:8px;border:1px solid <?php echo $is_allowed ? '#15803d' : '#b91c1c'; ?>;background:<?php echo $is_allowed ? '#f0fdf4' : '#fef2f2'; ?>;max-width:700px;">
                        <p style="margin:0 0 8px;font-size:16px;">
                            <strong>Decision: <?php echo $is_allowed ? 'ALLOW' : 'BLOCK'; ?></strong>
                            &nbsp;&mdash;&nbsp;<code><?php echo esc_html((string) ($tcpa_result['reason'] ?? '')); ?></code>
                        </p>
                        <?php if (!empty($tcpa_result['subjectHash'])) : ?>
                            <p style="margin:4px 0;">Subject Hash: <code><?php echo esc_html((string) $tcpa_result['subjectHash']); ?></code></p>
                        <?php endif; ?>
                        <?php if (!empty($tcpa_result['consentProofHash'])) : ?>
                            <p style="margin:4px 0;">Consent Proof Hash: <code><?php echo esc_html((string) $tcpa_result['consentProofHash']); ?></code></p>
                        <?php endif; ?>
                        <?php if (!empty($tcpa_result['verifyUrl'])) : ?>
                            <p style="margin:6px 0 0;"><a href="<?php echo esc_url((string) $tcpa_result['verifyUrl']); ?>" target="_blank" rel="noopener noreferrer">Verify Proof Receipt &rarr;</a></p>
                        <?php endif; ?>
                    </div>
                <?php endif; ?>

                <hr style="margin:24px 0;" />
                <h3>TCPA Audit Evidence Export &amp; PHP Developer Hook</h3>
                <p>Export your complete local zero-PII receipt &amp; revocation log (CSV-formula safe) for counsel or carrier disputes:</p>
                <form method="post" action="<?php echo esc_url(admin_url('admin-post.php')); ?>">
                    <input type="hidden" name="action" value="ftdp_export_audit_csv" />
                    <?php wp_nonce_field('ftdp_export_audit_csv'); ?>
                    <button type="submit" class="button button-secondary">Download Audit Evidence CSV (0 PII)</button>
                </form>
                <p style="margin-top:14px;">Gate any custom WooCommerce SMS or email sender in PHP:</p>
                <pre style="background:#061b29;color:#86efac;padding:12px;border-radius:8px;overflow:auto;max-width:760px;">$gate = (new FTDP_Compliance_Client())->can_send_now(['phone' => $phone], 'marketing_sms', $tz);
if (!$gate['allowed']) { /* block send &amp; log $gate['reason'] */ return; }</pre>

            <?php elseif ($tab === 'integrations') : ?>
                <form method="post" action="options.php">
                    <?php settings_fields('ftdp_compliance'); ?>
                    <table class="form-table">
                        <tr>
                            <th>WooCommerce Checkout</th>
                            <td>
                                <label><input type="checkbox" name="ftdp_enable_woocommerce" value="1" <?php checked(get_option('ftdp_enable_woocommerce', '1'), '1'); ?> /> Add Email &amp; TCPA SMS consent checkboxes to WooCommerce checkout &amp; attach proof hash to order meta</label><br/>
                                <label><input type="checkbox" name="ftdp_enable_retargeting_hooks" value="1" <?php checked(get_option('ftdp_enable_retargeting_hooks', '1'), '1'); ?> /> Auto-publish zero-PII restock &amp; price-drop Blind Drops (<code>/v1/retargeting/drops</code>) and post-purchase suppression hashes (<code>/v1/retargeting/suppressions</code>)</label>
                            </td>
                        </tr>
                        <tr>
                            <th>Contact Form 7</th>
                            <td>
                                <label><input type="checkbox" name="ftdp_enable_cf7" value="1" <?php checked(get_option('ftdp_enable_cf7', '1'), '1'); ?> /> Capture consent receipts automatically on <code>wpcf7_mail_sent</code> when <code>ftdp-consent</code> field is checked</label>
                            </td>
                        </tr>
                        <tr>
                            <th>WPForms</th>
                            <td>
                                <label><input type="checkbox" name="ftdp_enable_wpforms" value="1" <?php checked(get_option('ftdp_enable_wpforms', '1'), '1'); ?> /> Capture consent receipts on <code>wpforms_process_complete</code> for <code>gdpr-checkbox</code> fields (or checkboxes with CSS class <code>ftdp-consent</code>)</label>
                                <div style="margin-top:6px;">
                                    <label>Optional explicit WPForms checkbox Field ID: <input type="text" name="ftdp_wpforms_consent_field_id" value="<?php echo esc_attr(get_option('ftdp_wpforms_consent_field_id', '')); ?>" style="width:90px;" /></label>
                                </div>
                            </td>
                        </tr>
                    </table>
                    <?php submit_button('Save Integration Hooks'); ?>
                </form>
                <hr/>
                <h3>Available Shortcodes &amp; Gutenberg Block</h3>
                <ul>
                    <li><code>[ftdp_consent_form list="wp-newsletter" show_sms="yes"]</code> — Email + TCPA SMS opt-in form with instant verifiable receipt</li>
                    <li><code>[ftdp_opt_out_form]</code> — Self-service zero-PII GDPR/CCPA/TCPA opt-out &amp; erasure form</li>
                    <li><code>[ftdp_privacy_badge]</code> — Post-SSL “Verified Permission · 1-Click Revoke” trust badge</li>
                    <li>Gutenberg Block: Search <strong>“FTDP Consent Form”</strong> in the block editor</li>
                </ul>

            <?php elseif ($tab === 'verifier') : ?>
                <form method="post">
                    <?php wp_nonce_field('ftdp_verify_proof'); ?>
                    <p>
                        <input type="text" name="ftdp_verify_query" class="large-text" placeholder="Enter consentProofHash (0x...) or audit epochId (cmp_...)" />
                    </p>
                    <?php submit_button('Verify Proof Live (0 PII)'); ?>
                </form>
                <?php if ($verify_result !== null) : ?>
                    <pre style="background:#061b29;color:#86efac;padding:14px;border-radius:8px;overflow:auto;"><?php echo esc_html(is_wp_error($verify_result) ? $verify_result->get_error_message() : wp_json_encode($verify_result, JSON_PRETTY_PRINT)); ?></pre>
                <?php endif; ?>
            <?php endif; ?>
        </div>
        <?php
    }
}
