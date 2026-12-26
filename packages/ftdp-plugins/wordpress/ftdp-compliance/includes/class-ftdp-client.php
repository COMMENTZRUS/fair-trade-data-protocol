<?php
/**
 * Server-side HTTP client for Fair Trade Data Protocol (FTDP) Compliance API.
 * All tokens (`x-ftdp-write-token`, `ftdp_agt_...`) stay strictly inside PHP / wp_options.
 */

defined('ABSPATH') || exit;

class FTDP_Compliance_Client {
    private $endpoint;
    private $deployment_id;
    private $write_token;
    private $agent_key;
    private $webhook_secret;

    public function __construct() {
        $this->endpoint = rtrim((string) get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app'), '/');
        $this->deployment_id = trim((string) get_option('ftdp_deployment_id', ''));
        $this->write_token = trim((string) get_option('ftdp_write_token', ''));
        $this->agent_key = trim((string) get_option('ftdp_agent_key', ''));
        $this->webhook_secret = trim((string) get_option('ftdp_webhook_secret', ''));
    }

    public function is_configured() {
        return !empty($this->endpoint) && !empty($this->deployment_id) && (!empty($this->write_token) || !empty($this->agent_key));
    }

    public function get_deployment_id() {
        return $this->deployment_id;
    }

    public function get_endpoint() {
        return $this->endpoint;
    }

    public static function normalize_e164_phone($raw) {
        $s = trim((string) $raw);
        if ($s === '') {
            return '';
        }
        $has_plus = substr($s, 0, 1) === '+';
        $digits = preg_replace('/\D/', '', $s);
        if (!$digits) {
            return '';
        }
        if (!$has_plus && strlen($digits) === 10) {
            $digits = '1' . $digits;
        }
        $e164 = '+' . $digits;
        return preg_match('/^\+[1-9]\d{6,14}$/', $e164) ? $e164 : '';
    }

    public function hash_email($email) {
        return '0x' . hash('sha256', $this->deployment_id . ':contact:' . strtolower(trim((string) $email)));
    }

    public function hash_phone($raw_phone) {
        $e164 = self::normalize_e164_phone($raw_phone);
        if (!$e164) {
            return '';
        }
        return '0x' . hash('sha256', $this->deployment_id . ':phone:' . $e164);
    }

    private function write_headers() {
        $headers = ['Content-Type' => 'application/json'];
        if (!empty($this->write_token)) {
            $headers['x-ftdp-write-token'] = $this->write_token;
        }
        if (!empty($this->agent_key)) {
            $headers['x-ftdp-agent-key'] = $this->agent_key;
        }
        return $headers;
    }

    private function read_headers() {
        $headers = ['Accept' => 'application/json'];
        if (!empty($this->agent_key)) {
            $headers['x-ftdp-agent-key'] = $this->agent_key;
        }
        if (!empty($this->write_token)) {
            $headers['x-ftdp-write-token'] = $this->write_token;
        }
        return $headers;
    }

    /**
     * Auto-detect visitor jurisdiction (GDPR, CCPA, TCPA, GLOBAL) from explicit override,
     * CDN country/region headers, optional billing location, or Accept-Language.
     */
    public static function detect_jurisdiction($explicit = '', $channel = 'email', $country_override = '', $region_override = '') {
        $valid = ['GDPR', 'CCPA', 'TCPA', 'EU_AI_ACT', 'GLOBAL'];
        $clean_explicit = strtoupper(trim((string) $explicit));
        if ($clean_explicit !== '' && $clean_explicit !== 'AUTO' && in_array($clean_explicit, $valid, true)) {
            return $clean_explicit;
        }

        $country = strtoupper(trim((string) $country_override));
        if ($country === '') {
            foreach (['HTTP_CF_IPCOUNTRY', 'HTTP_X_VERCEL_IP_COUNTRY', 'HTTP_CLOUDFRONT_VIEWER_COUNTRY', 'HTTP_X_COUNTRY_CODE'] as $hdr) {
                if (!empty($_SERVER[$hdr]) && strtoupper((string) $_SERVER[$hdr]) !== 'XX') {
                    $country = strtoupper(substr(trim((string) $_SERVER[$hdr]), 0, 2));
                    break;
                }
            }
        }
        $region = strtoupper(trim((string) $region_override));
        if ($region === '') {
            foreach (['HTTP_X_VERCEL_IP_COUNTRY_REGION', 'HTTP_CF_REGION_CODE', 'HTTP_CLOUDFRONT_VIEWER_COUNTRY_REGION'] as $hdr) {
                if (!empty($_SERVER[$hdr])) {
                    $region = strtoupper(substr(trim((string) $_SERVER[$hdr]), 0, 4));
                    break;
                }
            }
        }

        $eu_eea_uk = [
            'AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT',
            'LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','IS','LI','NO','GB','UK','CH',
        ];
        $us_privacy_states = ['CA','CO','CT','VA','UT','TX','OR','FL','MT','NJ','NH'];
        $ch = strtolower(trim((string) $channel));

        if ($country !== '') {
            if (in_array($country, $eu_eea_uk, true)) {
                return 'GDPR';
            }
            if ($country === 'US') {
                if ($ch === 'sms' || $ch === 'voice') {
                    return 'TCPA';
                }
                if ($region !== '' && in_array($region, $us_privacy_states, true)) {
                    return 'CCPA';
                }
                return 'GLOBAL';
            }
        }

        $lang = strtolower(trim((string) ($_SERVER['HTTP_ACCEPT_LANGUAGE'] ?? '')));
        if ($lang !== '') {
            $primary = trim(explode(',', $lang)[0]);
            if (preg_match('/^(de|fr|es|it|nl|pl|sv|da|fi|pt|cs|hu|ro|bg|el|hr|sk|sl|et|lv|lt|ga|mt|en-gb)\b/', $primary)) {
                return 'GDPR';
            }
            if (preg_match('/^en-us\b/', $primary) && ($ch === 'sms' || $ch === 'voice')) {
                return 'TCPA';
            }
        }

        return ($ch === 'sms' || $ch === 'voice') ? 'TCPA' : 'GLOBAL';
    }

    public function record_opt_in(array $args) {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP Deployment ID and Write Token/Agent Key are required.');
        }

        $email = isset($args['email']) ? sanitize_email((string) $args['email']) : '';
        $phone = isset($args['phone']) ? self::normalize_e164_phone((string) $args['phone']) : '';
        $name = isset($args['name']) ? sanitize_text_field((string) $args['name']) : '';
        if (!$email && !$phone) {
            return new WP_Error('ftdp_invalid_contact', 'A valid email or phone number is required.');
        }

        $channel = isset($args['channel']) ? sanitize_key((string) $args['channel']) : ($phone && !$email ? 'sms' : 'email');
        if (!in_array($channel, ['email', 'sms', 'voice', 'web'], true)) {
            $channel = 'email';
        }

        $purposes = isset($args['purposes']) && is_array($args['purposes'])
            ? array_values(array_unique(array_map('sanitize_key', $args['purposes'])))
            : ($channel === 'sms' ? ['marketing_sms'] : ['marketing_email']);
        sort($purposes);

        $subject_hash = ($channel === 'sms' || $channel === 'voice') && $phone
            ? $this->hash_phone($phone)
            : $this->hash_email($email);

        $policy_version = sanitize_text_field((string) ($args['policyVersion'] ?? get_option('ftdp_policy_version', '2026-04')));
        $raw_jur = (string) ($args['jurisdiction'] ?? get_option('ftdp_default_jurisdiction', 'AUTO'));
        $jurisdiction = self::detect_jurisdiction(
            $raw_jur,
            $channel,
            (string) ($args['country'] ?? ''),
            (string) ($args['region'] ?? '')
        );
        $list_slug = sanitize_title((string) ($args['listSlug'] ?? get_option('ftdp_default_list_slug', 'wp-newsletter')));
        $policy_hash_opt = trim((string) get_option('ftdp_policy_hash', ''));
        $policy_hash = preg_match('/^0x[0-9a-fA-F]{64}$/', $policy_hash_opt)
            ? strtolower($policy_hash_opt)
            : '0x' . hash('sha256', 'ftdp:policy:' . $this->deployment_id . ':' . $policy_version);

        $iso = gmdate('Y-m-d\TH:i:s.000\Z');
        $proof_hash = '0x' . hash(
            'sha256',
            'ftdp:compliance-optin:v1|' . $this->deployment_id . '|' . $subject_hash . '|' .
            implode(',', $purposes) . '|' . $policy_version . '|' . $policy_hash . '|' . $jurisdiction . '|' . $iso
        );

        $payload = [
            'deploymentId' => $this->deployment_id,
            'subjectHash' => $subject_hash,
            'purposes' => $purposes,
            'jurisdiction' => $jurisdiction,
            'channel' => $channel,
            'policyVersion' => $policy_version,
            'policyHash' => $policy_hash,
            'listSlug' => $list_slug ?: 'wp-newsletter',
            'legalBasis' => 'explicit_opt_in',
            'optInMethod' => sanitize_key((string) ($args['optInMethod'] ?? 'checkbox_form')),
            'consentTimestampIso' => $iso,
            'consentTimestampSec' => time(),
            'consentProofHash' => $proof_hash,
            'snippetVersion' => '1.7.0',
        ];
        if (!empty($args['quietHoursTimezone'])) {
            $payload['quietHoursTimezone'] = sanitize_text_field((string) $args['quietHoursTimezone']);
        }
        if ($email || $name) {
            $payload['contactPayload'] = [];
            if ($email) {
                $payload['contactPayload']['email'] = $email;
            }
            if ($name) {
                $payload['contactPayload']['name'] = substr($name, 0, 80);
            }
        }
        if ($phone) {
            $payload['phone'] = $phone;
        }

        $resp = wp_remote_post($this->endpoint . '/v1/compliance/opt-ins', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
        ]);

        if (is_wp_error($resp)) {
            return $resp;
        }
        $code = (int) wp_remote_retrieve_response_code($resp);
        $data = json_decode((string) wp_remote_retrieve_body($resp), true);
        if ($code < 200 || $code >= 300) {
            return new WP_Error('ftdp_http_' . $code, (string) ($data['error'] ?? ('FTDP returned HTTP ' . $code)));
        }

        $canonical_proof = (string) ($data['consent']['consentProofHash'] ?? $proof_hash);
        FTDP_Compliance_Integrations::insert_local_log([
            'subject_hash' => $subject_hash,
            'consent_proof_hash' => $canonical_proof,
            'list_slug' => $payload['listSlug'],
            'channel' => $channel,
            'purposes' => implode(',', $purposes),
            'jurisdiction' => $jurisdiction,
            'source_hook' => sanitize_key((string) ($args['sourceHook'] ?? 'shortcode')),
        ]);

        return [
            'saved' => true,
            'subjectHash' => $subject_hash,
            'jurisdiction' => (string) ($data['consent']['jurisdiction'] ?? $jurisdiction),
            'consentTextVersion' => (string) ($data['consent']['consentTextVersion'] ?? ''),
            'consentProofHash' => $canonical_proof,
            'verifyUrl' => (string) ($data['verifyUrl'] ?? ($this->endpoint . '/v1/compliance/proofs/' . $canonical_proof . '/verify')),
            'consentTimestampIso' => $iso,
        ];
    }

    /**
     * Zero-PII revocation: hashes email/phone inside PHP so raw PII NEVER leaves WordPress.
     */
    public function record_revocation(array $args) {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP Deployment ID and Write Token/Agent Key are required.');
        }

        $subject_hash = '';
        if (!empty($args['subjectHash']) && preg_match('/^0x[0-9a-fA-F]{64}$/', trim((string) $args['subjectHash']))) {
            $subject_hash = strtolower(trim((string) $args['subjectHash']));
        } elseif (!empty($args['email'])) {
            $subject_hash = $this->hash_email((string) $args['email']);
        } elseif (!empty($args['phone'])) {
            $subject_hash = $this->hash_phone((string) $args['phone']);
        }

        if (!$subject_hash) {
            return new WP_Error('ftdp_invalid_subject', 'Email, phone, or 0x SHA-256 subjectHash is required.');
        }

        $rev_jur = self::detect_jurisdiction(
            (string) ($args['jurisdiction'] ?? get_option('ftdp_default_jurisdiction', 'AUTO')),
            !empty($args['phone']) && empty($args['email']) ? 'sms' : 'email',
            (string) ($args['country'] ?? ''),
            (string) ($args['region'] ?? '')
        );
        $payload = [
            'deploymentId' => $this->deployment_id,
            'subjectHash' => $subject_hash,
            'jurisdiction' => $rev_jur,
            'reason' => sanitize_text_field((string) ($args['reason'] ?? 'user_opt_out')),
            'revokedTimestampIso' => gmdate('Y-m-d\TH:i:s.000\Z'),
        ];

        $resp = wp_remote_post($this->endpoint . '/v1/compliance/revocations', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
        ]);

        if (is_wp_error($resp)) {
            return $resp;
        }
        $code = (int) wp_remote_retrieve_response_code($resp);
        $data = json_decode((string) wp_remote_retrieve_body($resp), true);
        if ($code < 200 || $code >= 300) {
            return new WP_Error('ftdp_http_' . $code, (string) ($data['error'] ?? ('FTDP returned HTTP ' . $code)));
        }

        $rev_proof = (string) ($data['revocationProofHash'] ?? '');
        FTDP_Compliance_Integrations::mark_local_revoked($subject_hash, $rev_proof);
        do_action('ftdp_consent_revoked', $subject_hash, $rev_proof);

        return [
            'revoked' => true,
            'subjectHash' => $subject_hash,
            'revocationProofHash' => $rev_proof,
        ];
    }

    public function check_send_gate(array $subject_hashes, $mode = 'whitelist', $purpose = 'marketing_email', $timezone = '') {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP credentials missing.');
        }
        $body = [
            'deploymentId' => $this->deployment_id,
            'mode' => $mode === 'blacklist' ? 'blacklist' : 'whitelist',
            'purpose' => sanitize_key((string) $purpose),
            'subjectHashes' => array_slice(array_values($subject_hashes), 0, 500),
        ];
        if ($timezone) {
            $body['quietHoursTimezone'] = sanitize_text_field($timezone);
        }
        $resp = wp_remote_post($this->endpoint . '/v1/compliance/check', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($body),
            'timeout' => 12,
        ]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        return json_decode((string) wp_remote_retrieve_body($resp), true);
    }

    public function pull_smart_contacts($format = 'json', $list_slug = '') {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP credentials missing.');
        }
        $allowed = ['json', 'csv', 'hubspot', 'klaviyo', 'mailchimp', 'zapier', 'suppression'];
        if (!in_array($format, $allowed, true)) {
            $format = 'json';
        }
        $query = ['format' => $format];
        if ($list_slug) {
            $query['listSlug'] = sanitize_title($list_slug);
        }
        $url = add_query_arg(
            $query,
            $this->endpoint . '/v1/compliance/deployments/' . rawurlencode($this->deployment_id) . '/smart-contacts'
        );
        $resp = wp_remote_get($url, [
            'headers' => $this->read_headers(),
            'timeout' => 15,
        ]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        $code = (int) wp_remote_retrieve_response_code($resp);
        $raw = (string) wp_remote_retrieve_body($resp);
        if ($code < 200 || $code >= 300) {
            return new WP_Error('ftdp_http_' . $code, 'Export failed (HTTP ' . $code . ')');
        }
        return $format === 'csv' ? $raw : json_decode($raw, true);
    }

    public function verify_public_proof($id_or_hash) {
        $q = trim((string) $id_or_hash);
        if (!$q) {
            return new WP_Error('ftdp_empty', 'Enter an epochId (cmp_...) or consentProofHash (0x...).');
        }
        $path = strpos($q, 'cmp_') === 0
            ? '/v1/compliance/epochs/' . rawurlencode($q) . '/verify'
            : '/v1/compliance/proofs/' . rawurlencode($q) . '/verify';
        $resp = wp_remote_get($this->endpoint . $path, ['timeout' => 12]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        return json_decode((string) wp_remote_retrieve_body($resp), true);
    }

    /**
     * Verify HMAC-SHA256 webhook signature (`x-ftdp-signature: sha256=...`, `x-ftdp-timestamp`).
     */
    public function verify_webhook_signature($timestamp_header, $signature_header, $raw_body) {
        if (empty($this->webhook_secret)) {
            return false;
        }
        $ts = (int) $timestamp_header;
        if ($ts <= 0 || abs(time() - $ts) > 300) {
            return false;
        }
        $expected = 'sha256=' . hash_hmac('sha256', $ts . '.' . $raw_body, $this->webhook_secret);
        return hash_equals($expected, trim((string) $signature_header));
    }
}
