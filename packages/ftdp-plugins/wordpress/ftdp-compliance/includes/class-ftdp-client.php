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
        $raw_endpoint = rtrim((string) get_option('ftdp_endpoint', 'https://ftdp-node-production.up.railway.app'), '/');
        if ($raw_endpoint === '') {
            $this->endpoint = 'https://ftdp-node-production.up.railway.app';
        } elseif (self::validate_endpoint($raw_endpoint)) {
            $this->endpoint = $raw_endpoint;
        } else {
            // Fail closed on invalid stored endpoint instead of sending tenant credentials to the default host.
            $this->endpoint = '';
        }
        $this->deployment_id = trim((string) get_option('ftdp_deployment_id', ''));
        $this->write_token = trim((string) get_option('ftdp_write_token', ''));
        $this->agent_key = trim((string) get_option('ftdp_agent_key', ''));
        $this->webhook_secret = trim((string) get_option('ftdp_webhook_secret', ''));
    }

    /**
     * Strict HTTPS + SSRF guard for outbound FTDP node requests.
     * Blocks non-HTTPS schemes, embedded credentials, loopback, RFC1918, link-local,
     * CGNAT, metadata, and private/mapped/translated/6to4 IPv6 hosts.
     */
    public static function validate_endpoint($raw_url) {
        $url = trim((string) $raw_url);
        if ($url === '') {
            return false;
        }
        $parts = function_exists('wp_parse_url') ? wp_parse_url($url) : parse_url($url);
        if (!is_array($parts)) {
            return false;
        }
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if ($scheme !== 'https') {
            return false;
        }
        if (!empty($parts['user']) || !empty($parts['pass'])) {
            return false;
        }
        $host = strtolower(rtrim(trim((string) ($parts['host'] ?? ''), '[]'), '.'));
        if ($host === '') {
            return false;
        }
        if (
            $host === 'localhost' ||
            $host === 'metadata' ||
            $host === 'metadata.google.internal' ||
            preg_match('/\.(localhost|local|internal|lan)$/', $host)
        ) {
            return false;
        }
        if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            if (!filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                return false;
            }
            $octs = array_map('intval', explode('.', $host));
            if ($octs[0] === 100 && $octs[1] >= 64 && $octs[1] <= 127) {
                return false;
            }
            if ($octs[0] === 169 && $octs[1] === 254) {
                return false;
            }
            if ($octs[0] === 0) {
                return false;
            }
        } elseif (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
            if (!filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                return false;
            }
            if (preg_match('/^(::ffff:|0{0,2}64:ff9b(:0{0,3}1)?:|2002:|fe[89ab]|f[cd])/i', $host)) {
                return false;
            }
            $packed = @inet_pton($host);
            if ($packed !== false && strlen($packed) === 16) {
                // Reject ::/96, ::ffff:0:0/96, and ::ffff:0:0:0/96 (IPv4-compatible/mapped/translated)
                if (substr($packed, 0, 8) === str_repeat("\0", 8)) {
                    return false;
                }
                // Reject NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48) including non-compressed forms
                if (substr($packed, 0, 12) === "\x00\x64\xff\x9b" . str_repeat("\0", 8)) {
                    return false;
                }
                if (substr($packed, 0, 6) === "\x00\x64\xff\x9b\x00\x01") {
                    return false;
                }
                // Reject 6to4 (2002::/16), link-local (fe80::/10), and ULA (fc00::/7)
                $b0 = ord($packed[0]);
                $b1 = ord($packed[1]);
                if (($b0 === 0x20 && $b1 === 0x02) || ($b0 === 0xfe && ($b1 & 0xc0) === 0x80) || (($b0 & 0xfe) === 0xfc)) {
                    return false;
                }
            }
        } elseif (strpos($host, '.') === false) {
            return false;
        }
        return true;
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

    public function hash_post_purchase_suppression($email) {
        $clean = strtolower(trim((string) $email));
        if ($clean === '') {
            return '';
        }
        return '0x' . hash('sha256', $this->deployment_id . ':post_purchase:' . $clean);
    }

    public function get_site_domain() {
        $host = strtolower(trim((string) (wp_parse_url(home_url(), PHP_URL_HOST) ?: '')));
        $host = preg_replace('/^www\./', '', rtrim($host, '.'));
        if (!$host || !preg_match('/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/', $host)) {
            return '';
        }
        if (preg_match('/\.(localhost|local|internal)$/', $host)) {
            return '';
        }
        return $host;
    }

    /**
     * Publish a zero-PII restock, price_drop, or offer Blind Drop alert to followers' OfferBox.
     */
    public function publish_blind_drop(array $args) {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP credentials missing.');
        }
        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }
        $domain = !empty($args['domain']) ? strtolower(preg_replace('/^www\./', '', trim((string) $args['domain']))) : $this->get_site_domain();
        if (!$domain) {
            return new WP_Error('ftdp_invalid_domain', 'A valid public site domain is required for Blind Drops.');
        }
        $alert_type = strtolower(trim((string) ($args['alertType'] ?? 'offer')));
        if (!in_array($alert_type, ['price_drop', 'restock', 'offer'], true)) {
            $alert_type = 'offer';
        }
        $cta_url = esc_url_raw(trim((string) ($args['ctaUrl'] ?? home_url('/'))), ['https']);
        if (!$cta_url || !self::validate_endpoint($cta_url)) {
            $cta_url = 'https://' . $domain . '/';
        }
        $raw_headline = sanitize_text_field((string) ($args['headline'] ?? ''));
        $raw_body_text = sanitize_text_field((string) ($args['bodyText'] ?? ''));
        $headline = function_exists('mb_substr') ? mb_substr($raw_headline, 0, 120, 'UTF-8') : substr($raw_headline, 0, 120);
        $body_text = function_exists('mb_substr') ? mb_substr($raw_body_text, 0, 280, 'UTF-8') : substr($raw_body_text, 0, 280);
        if (!$headline || !$body_text) {
            return new WP_Error('ftdp_invalid_drop', 'headline and bodyText are required.');
        }
        $ttl_hours = isset($args['ttlHours']) ? max(1, min(720, (int) $args['ttlHours'])) : 168;
        $payload = [
            'domain' => $domain,
            'alertType' => $alert_type,
            'headline' => $headline,
            'bodyText' => $body_text,
            'offerUsdc' => isset($args['offerUsdc']) ? max(0, min(1000, round((float) $args['offerUsdc'], 2))) : 0,
            'ctaUrl' => $cta_url,
            'ttlHours' => $ttl_hours,
        ];
        $resp = wp_safe_remote_post($this->endpoint . '/v1/retargeting/drops', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
            'redirection' => 0,
        ]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        $code = (int) wp_remote_retrieve_response_code($resp);
        $data = json_decode((string) wp_remote_retrieve_body($resp), true);
        if ($code < 200 || $code >= 300) {
            return new WP_Error('ftdp_http_' . $code, (string) ($data['error'] ?? ('FTDP returned HTTP ' . $code)));
        }
        return is_array($data) ? $data : ['ok' => true];
    }

    /**
     * Publish a zero-PII salted post-purchase suppression hash so recent buyers stop seeing retargeting ads.
     * Raw email addresses NEVER leave WordPress.
     */
    public function publish_blind_suppression(array $args) {
        if (!$this->is_configured()) {
            return new WP_Error('ftdp_unconfigured', 'FTDP credentials missing.');
        }
        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }
        $domain = !empty($args['domain']) ? strtolower(preg_replace('/^www\./', '', trim((string) $args['domain']))) : $this->get_site_domain();
        if (!$domain) {
            return new WP_Error('ftdp_invalid_domain', 'A valid public site domain is required for suppressions.');
        }
        $hashes = [];
        if (!empty($args['suppressedHashes']) && is_array($args['suppressedHashes'])) {
            foreach ($args['suppressedHashes'] as $h) {
                $clean = strtolower(trim((string) $h));
                if (preg_match('/^0x[0-9a-f]{64}$/', $clean)) {
                    $hashes[] = $clean;
                }
            }
        }
        if (!empty($args['email'])) {
            $computed = $this->hash_post_purchase_suppression((string) $args['email']);
            if ($computed) {
                $hashes[] = $computed;
            }
        }
        $hashes = array_values(array_unique($hashes));
        if (empty($hashes)) {
            return new WP_Error('ftdp_invalid_suppression', 'Provide an email or 0x SHA-256 suppression hash.');
        }
        $ttl_hours = isset($args['ttlHours']) ? max(1, min(2160, (int) $args['ttlHours'])) : 720;
        $payload = [
            'domain' => $domain,
            'suppressedHashes' => array_slice($hashes, 0, 5000),
            'ttlHours' => $ttl_hours,
        ];
        $resp = wp_safe_remote_post($this->endpoint . '/v1/retargeting/suppressions', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
            'redirection' => 0,
        ]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        $code = (int) wp_remote_retrieve_response_code($resp);
        $data = json_decode((string) wp_remote_retrieve_body($resp), true);
        if ($code < 200 || $code >= 300) {
            return new WP_Error('ftdp_http_' . $code, (string) ($data['error'] ?? ('FTDP returned HTTP ' . $code)));
        }
        return is_array($data) ? $data : ['ok' => true];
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
            'snippetVersion' => '1.8.0',
        ];
        if (!empty($args['quietHoursTimezone'])) {
            $payload['quietHoursTimezone'] = sanitize_text_field((string) $args['quietHoursTimezone']);
        }
        if ($email || $name || $phone) {
            $payload['contactPayload'] = [];
            if ($email) {
                $payload['contactPayload']['email'] = $email;
            }
            if ($name) {
                $payload['contactPayload']['name'] = substr($name, 0, 80);
            }
            if ($phone) {
                $payload['contactPayload']['phone'] = $phone;
            }
        }

        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }

        $resp = wp_safe_remote_post($this->endpoint . '/v1/compliance/opt-ins', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
            'redirection' => 0,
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
        $raw_subject_hash = isset($args['subjectHash']) ? trim((string) $args['subjectHash']) : '';
        if ($raw_subject_hash !== '') {
            if (!preg_match('/^0x[0-9a-fA-F]{64}$/', $raw_subject_hash)) {
                return new WP_Error('ftdp_invalid_subject', 'Invalid 0x SHA-256 subjectHash format.');
            }
            $subject_hash = strtolower($raw_subject_hash);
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

        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }

        $resp = wp_safe_remote_post($this->endpoint . '/v1/compliance/revocations', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($payload),
            'timeout' => 12,
            'redirection' => 0,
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
        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }

        $resp = wp_safe_remote_post($this->endpoint . '/v1/compliance/check', [
            'headers' => $this->write_headers(),
            'body' => wp_json_encode($body),
            'timeout' => 12,
            'redirection' => 0,
        ]);
        if (is_wp_error($resp)) {
            return $resp;
        }
        return json_decode((string) wp_remote_retrieve_body($resp), true);
    }

    /**
     * Fail-closed single-recipient pre-send gate for SMS/voice/email hooks.
     * Hashes contact locally (never transmits raw email/phone) and returns
     * ['allowed' => bool, 'decision' => 'allow'|'block', 'reason' => string, 'consentProofHash' => string, 'verifyUrl' => string].
     */
    public function can_send_now(array $contact, $purpose = 'marketing_sms', $timezone = '', $mode = 'whitelist') {
        $phone = isset($contact['phone']) ? trim((string) $contact['phone']) : '';
        $email = isset($contact['email']) ? trim((string) $contact['email']) : '';
        $is_sms_or_voice = in_array($purpose, ['marketing_sms', 'voice_call'], true);
        if ($is_sms_or_voice && $phone !== '') {
            $subject_hash = $this->hash_phone($phone);
        } elseif ($email !== '') {
            $subject_hash = $this->hash_email($email);
        } elseif ($phone !== '') {
            $subject_hash = $this->hash_phone($phone);
        } else {
            return [
                'allowed' => false,
                'decision' => 'block',
                'reason' => 'invalid_or_missing_contact',
                'subjectHash' => '',
                'consentProofHash' => '',
                'verifyUrl' => '',
            ];
        }
        if ($subject_hash === '') {
            return [
                'allowed' => false,
                'decision' => 'block',
                'reason' => 'invalid_phone_format',
                'subjectHash' => '',
                'consentProofHash' => '',
                'verifyUrl' => '',
            ];
        }

        $res = $this->check_send_gate([$subject_hash], $mode, $purpose, $timezone);
        if (is_wp_error($res) || !is_array($res) || empty($res['results'][0]) || !is_array($res['results'][0])) {
            return [
                'allowed' => false,
                'decision' => 'block',
                'reason' => is_wp_error($res) ? $res->get_error_code() : 'gate_unreachable_fail_closed',
                'subjectHash' => $subject_hash,
                'consentProofHash' => '',
                'verifyUrl' => '',
            ];
        }
        $row = $res['results'][0];
        $allowed = (($row['decision'] ?? 'block') === 'allow');
        return [
            'allowed' => $allowed,
            'decision' => $allowed ? 'allow' : 'block',
            'reason' => (string) ($row['reason'] ?? ($allowed ? 'verified_opt_in' : 'blocked')),
            'subjectHash' => $subject_hash,
            'consentProofHash' => (string) ($row['consentProofHash'] ?? ''),
            'verifyUrl' => (string) ($row['verifyUrl'] ?? ''),
        ];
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
        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }

        $resp = wp_safe_remote_get($url, [
            'headers' => $this->read_headers(),
            'timeout' => 15,
            'redirection' => 0,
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
        if (!self::validate_endpoint($this->endpoint)) {
            return new WP_Error('ftdp_invalid_endpoint', 'FTDP endpoint must be a valid public https:// URL.');
        }

        $resp = wp_safe_remote_get($this->endpoint . $path, ['timeout' => 12, 'redirection' => 0]);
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
