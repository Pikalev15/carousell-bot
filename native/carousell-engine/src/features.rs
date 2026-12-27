use crate::patterns::{patterns, title_tokens};
use crate::product_keys::{is_val_accessory_like_text, product_keys};
use crate::util::{
    extract_location_from_free_text, js_num, js_round, json_num,
    mentions_required_deposit, normalize_text, normalized_condition_name, normalized_condition_score,
    parse_datetime_ms, proxied_image_url, searchable_text, value_string,
};
use serde_json::Value;
use std::collections::HashSet;

pub fn js_truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|n| n != 0.0 && !n.is_nan()).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

pub fn value_or_empty(payload: &Value, key: &str) -> String {
    payload.get(key).map(|v| value_string(Some(v))).unwrap_or_default()
}

pub fn field_f64(payload: &Value, key: &str) -> f64 {
    payload.get(key).map(|v| js_num(Some(v))).unwrap_or(f64::NAN)
}

pub fn field_truthy(payload: &Value, key: &str) -> bool {
    js_truthy(payload.get(key))
}

pub fn first_finite(payload: &Value, keys: &[&str]) -> Option<f64> {
    for key in keys {
        match payload.get(*key) {
            None | Some(Value::Null) => continue,
            Some(Value::String(text)) if text.is_empty() => continue,
            Some(value) => {
                let number = js_num(Some(value));
                if number.is_finite() { return Some(number); }
            }
        }
    }
    None
}

fn js_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn parse_json_number_or_none(value: Option<&Value>) -> Option<f64> {
    match value {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if text.is_empty() => None,
        Some(v) => {
            let n = js_num(Some(v));
            if n.is_finite() { Some(n) } else { None }
        }
    }
}

fn parse_optional_string_field(payload: &Value, key: &str) -> Option<String> {
    match payload.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn parse_date_field(payload: &Value, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(value) = payload.get(*key) {
            let text = match value {
                Value::String(s) if !s.is_empty() => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if let Some(ms) = parse_datetime_ms(&text) {
                if ms > 0 { return Some(ms); }
            }
        }
    }
    None
}

fn parse_date_field_raw(payload: &Value, keys: &[&str]) -> Option<i64> {
    for key in keys {
        if let Some(value) = payload.get(*key) {
            let text = match value {
                Value::String(s) if !s.is_empty() => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => continue,
            };
            if let Some(ms) = parse_datetime_ms(&text) {
                return Some(ms);
            }
        }
    }
    None
}

fn array_strings(payload: &Value, key: &str) -> Option<Vec<String>> {
    let items = payload.get(key)?.as_array()?;
    Some(items.iter().map(|item| value_string(Some(item))).collect())
}

fn has_array_field(payload: &Value, key: &str) -> bool {
    payload.get(key).map(|v| v.is_array()).unwrap_or(false)
}

fn variations_count(payload: &Value) -> usize {
    payload.get("variations").and_then(|v| v.as_array()).map(|v| v.len()).unwrap_or(0)
}

fn merged_variations_text(payload: &Value) -> String {
    let Some(items) = payload.get("variations").and_then(|v| v.as_array()) else { return String::new(); };
    items.iter().map(|item| {
        let name = item.get("name").map(|v| value_string(Some(v))).unwrap_or_default();
        let value = item.get("value").map(|v| value_string(Some(v))).unwrap_or_default();
        format!("{} {}", name, value)
    }).collect::<Vec<_>>().join(" ")
}

fn first_nonempty_string_field(payload: &Value, keys: &[&str]) -> String {
    for key in keys {
        match payload.get(*key) {
            Some(Value::String(s)) if !s.is_empty() => return s.clone(),
            Some(Value::Number(n)) => return n.to_string(),
            Some(Value::Bool(b)) => return b.to_string(),
            _ => {}
        }
    }
    String::new()
}

pub fn normalized_payload(mut payload: Value) -> Value {
    if payload.get("price_source").and_then(|v| v.as_str()) == Some("description") {
        if let Some(obj) = payload.as_object_mut() {
            let display = obj.get("display_price").map(|v| js_num(Some(v))).unwrap_or(0.0);
            let current = obj.get("current_price").map(|v| js_num(Some(v))).unwrap_or(0.0);
            let price = if display > 0.0 { display } else { current };
            obj.insert("current_price".to_string(), json_num(price));
            obj.insert("price_source".to_string(), Value::String("card".to_string()));
        }
    }
    payload
}

pub fn duplicate_image_identity(raw: &str) -> String {
    let text = raw.trim();
    if text.is_empty() || crate::util::is_bad_image_url(text) { return String::new(); }
    // The hash is only used as an internal map identity. A fast deterministic
    // 128-bit hash preserves equality semantics without pulling in a SHA crate.
    let parsed = url::Url::parse(text).ok();
    let key = match parsed {
        Some(url) => {
            let host = url.host_str().unwrap_or("").to_lowercase();
            let path = percent_decode(url.path());
            format!("{}{}", host, path)
        }
        None => text.split('?').next().unwrap_or("").to_string(),
    };
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0x84222325cbf29ce4;
    for byte in key.as_bytes() {
        h1 ^= *byte as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 ^= *byte as u64;
        h2 = h2.wrapping_mul(0x100000001b3);
        h2 = h2.rotate_left(13);
    }
    format!("{:016x}{:08x}", h1, (h2 & 0xffff_ffff) as u32)
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn count_repeated_punctuation(text: &str) -> usize {
    let pats = patterns();
    pats.repeated_punct.find_iter(text).count()
}

fn is_filter_accessory(text: &str) -> bool {
    let pats = patterns();
    if !pats.accessory.is_match(text) { return false; }
    if pats.accessory_only.is_match(text) { return true; }
    if pats.full_product.is_match(text) { return false; }
    pats.accessory_inner.is_match(text)
}

fn is_bundle(text: &str) -> bool {
    let pats = patterns();
    pats.bundle.is_match(text) && pats.core_part.is_match(text)
}

fn is_suspicious_shape(text: &str, seller_rating: f64, days_listed: f64) -> bool {
    let pats = patterns();
    let repeated = count_repeated_punctuation(text) > 3;
    let has_url = pats.suspicious_url.is_match(text);
    let letters = text.chars().filter(|c| c.is_ascii_alphabetic()).count();
    let caps = 0usize; // classifyListing always tests an already-lowercased string
    let excessive_caps = letters > 20 && (caps as f64 / letters as f64) > 0.6;
    let brand_new_no_rating = seller_rating == 0.0 && days_listed <= 1.0;
    has_url || repeated || excessive_caps || (brand_new_no_rating && (has_url || repeated || excessive_caps))
}

fn tokenize_listing_text(base_text: &str, flag_text: &str) -> Vec<String> {
    let stop_words: HashSet<&'static str> = [
        "the", "and", "for", "with", "this", "that", "you", "your", "from", "sell", "selling", "carousell", "singapore",
    ].into_iter().collect();
    let text = format!("{} {}", base_text, flag_text).to_lowercase();
    let mut tokens: Vec<String> = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_alphanumeric() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() { i += 1; }
            if i - start >= 3 {
                let token = &text[start..i];
                if !stop_words.contains(token) && !tokens.iter().any(|t| t == token) {
                    tokens.push(token.to_string());
                    if tokens.len() >= 120 { break; }
                }
            }
        } else {
            i += 1;
        }
    }
    tokens
}

pub fn extract_model_families(title: &str, category: &str) -> Vec<String> {
    let pats = patterns();
    let text = format!("{} {}", title, category).to_lowercase();
    let mut normalized = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_space && !normalized.is_empty() { normalized.push(' '); }
            pending_space = false;
            normalized.push(ch);
        } else {
            pending_space = true;
        }
    }
    let mut matches: Vec<String> = Vec::new();
    for pattern in &pats.family_patterns {
        for found in pattern.find_iter(&normalized) {
            matches.push(found.as_str().to_string());
        }
    }
    let mut out: Vec<String> = Vec::new();
    for value in matches {
        let mut normalized_family = pats.model_family_rtx.replace_all(&value, "${1} ${2}").to_string();
        normalized_family = pats.model_family_ryzen.replace_all(&normalized_family, "${1} ${2}").to_string();
        normalized_family = pats.model_family_intel.replace_all(&normalized_family, "${1} ${2}").to_string();
        normalized_family = normalized_family.split_whitespace().collect::<Vec<_>>().join(" ");
        if !out.contains(&normalized_family) {
            out.push(normalized_family);
            if out.len() >= 8 { break; }
        }
    }
    out
}

#[derive(Clone)]
pub struct Features {
    pub id: i64,
    pub title: String,
    pub description: String,
    pub category: String,
    pub condition: String,
    pub seller_id: String,
    pub seller_name: String,
    pub seller_url: String,
    pub location_resolved: String,
    pub price: f64,
    pub price_placeholder: bool,
    pub title_lower: String,
    pub desc_lower: String,
    pub text_lower: String,
    pub full_text_lower: String,
    pub desc_trim_len: usize,
    pub desc_collapsed_len: usize,
    pub category_trim: String,
    pub variations_count: usize,
    pub has_image_urls_array: bool,
    pub raw_image_urls: Vec<String>,
    pub original_image_urls_out: Vec<String>,
    pub proxied_image_urls: Vec<String>,
    pub image_quality_score: f64,
    pub has_listing_images: bool,
    pub dup_images_first: Vec<String>,
    pub dup_images_second: Vec<String>,
    pub dup_category: String,
    pub dup_seller: String,
    pub title_tokens: Vec<String>,
    pub title_counts: Vec<(String, u16)>,
    pub carousell_id: String,
    pub listing_time_fixed_ms: Option<i64>,
    pub days_listed: Option<f64>,
    pub listed_age_minutes: Option<f64>,
    pub listed_at_ms: Option<i64>,
    pub parsed_listed_at_bad: bool,
    pub comparable_date_ms: Option<i64>,
    pub category_timestamp_ms: Option<i64>,
    pub seller_identity: String,
    pub seller_rating: f64,
    pub seller_review_count: Option<f64>,
    pub seller_trust_score: f64,
    pub seller_trust_reasons: Vec<&'static str>,
    pub seller_has_profile: bool,
    pub seller_created_ms: Option<i64>,
    pub condition_class: &'static str,
    pub condition_norm: &'static str,
    pub condition_score: f64,
    pub accessory_like: bool,
    pub compatible_sale: bool,
    pub product_keys: Vec<String>,
    pub fallback_group: String,
    pub category_of_listing: String,
    pub precise_rule_category: Option<&'static str>,
    pub filter_matches: Vec<u16>,
    pub wtb_service: bool,
    pub wtb_title_prefix: bool,
    pub looking_for: bool,
    pub offplatform_spam: bool,
    pub suspicious_shape: bool,
    pub accessory: bool,
    pub bundle: bool,
    pub no_nego: bool,
    pub damaged: bool,
    pub deposit: bool,
    pub preorder: bool,
    pub detail_score: f64,
    pub confidence_base: f64,
    pub risk_keyword_reasons: Vec<&'static str>,
    pub seller_risk_base_penalty: f64,
    pub seller_risk_base_reasons: Vec<&'static str>,
    pub title_accessory_rel: bool,
    pub rel_wtb_service: bool,
    pub rel_school: bool,
    pub rel_collectible: bool,
    pub rel_broken: bool,
    pub rel_accessory: bool,
    pub rel_accessory_only: bool,
    pub rel_bundle: bool,
    pub rel_full_pc: bool,
    pub rel_type: &'static str,
    pub rel_flags: Vec<&'static str>,
    pub rel_reasons: Vec<&'static str>,
    pub rel_static_raw_score: i64,
    pub rel_actual_category: String,
    pub searchable_title: String,
    pub searchable_desc: String,
    pub searchable_category: String,
    pub searchable_all: String,
    pub title_compact: String,
    pub all_compact: String,
    pub model_families: Vec<String>,
    pub base_tokens: Vec<String>,
}

impl Features {
    pub fn from_payload(payload: &Value) -> Self {
        let pats = patterns();
        let id = js_num(payload.get("id")).round() as i64;
        let title = value_or_empty(payload, "title");
        let description = value_or_empty(payload, "description");
        let category = match payload.get("category") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => String::new(),
            Some(v) => value_string(Some(v)),
        };
        let condition = value_or_empty(payload, "condition");
        let seller_id = match payload.get("seller_id") {
            Some(Value::String(s)) => s.clone(),
            Some(v) if !v.is_null() => value_string(Some(v)),
            _ => String::new(),
        };
        let seller_name = value_or_empty(payload, "seller_name");
        let seller_url = value_or_empty(payload, "seller_url");
        let price = js_num(payload.get("current_price"));
        let price = if price.is_finite() { price } else { 0.0 };
        let placeholder_prices = [0.0, 1.0, 8.0, 12.0, 88.0, 111.0, 123.0, 888.0, 8888.0, 9999.0, 12345.0, 99999.0];
        let price_placeholder = placeholder_prices.iter().any(|p| *p == price);

        let title_lower = title.to_lowercase();
        let desc_lower = description.to_lowercase();
        let text_lower = format!("{} {}", title_lower, desc_lower);
        let full_text_lower = format!("{} {} {}", title_lower, desc_lower, category.to_lowercase());
        let desc_trim_len = js_len(description.trim());
        let desc_collapsed_len = js_len(&description.split_whitespace().collect::<Vec<_>>().join(" "));

        let existing_location = value_or_empty(payload, "location").trim().to_string();
        let location_resolved = if !existing_location.is_empty() && !existing_location.eq_ignore_ascii_case("carousell sg") {
            existing_location
        } else {
            extract_location_from_free_text(&description)
        };

        let variations_count = variations_count(payload);
        let has_image_urls_array = has_array_field(payload, "image_urls");
        let raw_image_urls = array_strings(payload, "image_urls").unwrap_or_default();
        let raw_original_image_urls_payload = array_strings(payload, "original_image_urls");
        let original_image_urls_out = if has_image_urls_array { raw_image_urls.clone() } else { Vec::new() };

        let image_quality_source = if has_image_urls_array {
            Some(raw_image_urls.clone())
        } else if has_array_field(payload, "original_image_urls") {
            raw_original_image_urls_payload.clone()
        } else {
            None
        };
        let image_quality_score = match image_quality_source {
            None => 20.0,
            Some(images) => {
                if images.is_empty() { 20.0 } else {
                    let product_images = images.iter().filter(|url| !crate::util::is_bad_image_url(url)).count();
                    if product_images == 0 { 28.0 }
                    else if product_images >= 3 { 100.0 }
                    else if product_images == 2 { 86.0 }
                    else { 72.0 }
                }
            }
        };
        let proxied_image_urls: Vec<String> = raw_image_urls.iter()
            .filter(|url| !url.is_empty())
            .filter(|url| !crate::util::is_bad_image_url(url))
            .map(|url| proxied_image_url(url))
            .collect();

        let has_listing_images = {
            let mut any = false;
            for url in raw_image_urls.iter() {
                if !url.is_empty() && !crate::util::is_bad_image_url(url) { any = true; break; }
            }
            if !any {
                if let Some(orig) = &raw_original_image_urls_payload {
                    for url in orig.iter() {
                        if !url.is_empty() && !crate::util::is_bad_image_url(url) { any = true; break; }
                    }
                }
            }
            if !any {
                for key in ["primary_image", "thumbnail_url"] {
                    if let Some(value) = payload.get(key) {
                        let url = value_string(Some(value));
                        if !url.is_empty() && !crate::util::is_bad_image_url(&url) { any = true; break; }
                    }
                }
            }
            any
        };

        let first_images_source: Vec<String> = raw_original_image_urls_payload.clone().unwrap_or_else(|| raw_image_urls.clone());
        let dup_images_first = first_images_source.iter().map(|url| duplicate_image_identity(url)).filter(|s| !s.is_empty()).collect::<Vec<_>>();
        let second_images_source: Vec<String> = if has_image_urls_array { raw_image_urls.clone() } else { Vec::new() };
        let dup_images_second = second_images_source.iter().map(|url| duplicate_image_identity(url)).filter(|s| !s.is_empty()).collect::<Vec<_>>();

        let dup_category = normalize_text(match payload.get("category") {
            Some(Value::String(s)) if !s.is_empty() => s.as_str(),
            _ => "general",
        });
        let seller_source = if !seller_id.is_empty() { seller_id.clone() } else { seller_name.clone() };
        let dup_seller = normalize_text(&seller_source);
        let title_tokens_vec = title_tokens(&title);
        let mut title_counts: Vec<(String, u16)> = Vec::new();
        for token in &title_tokens_vec {
            if let Some(entry) = title_counts.iter_mut().find(|(t, _)| t == token) {
                entry.1 += 1;
            } else {
                title_counts.push((token.clone(), 1));
            }
        }
        let carousell_id = value_or_empty(payload, "carousell_id");

        let listing_time_fixed_ms = parse_date_field_raw(payload, &["listed_at", "scraped_at", "updated_at", "created_at"]).filter(|ms| *ms > 0);
        let days_listed = match payload.get("days_listed") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let n = js_num(Some(v));
                if n.is_finite() { Some(n) } else { Some(0.0) }
            }
        };
        let listed_age_minutes = match payload.get("listed_age_minutes") {
            None | Some(Value::Null) => None,
            Some(v) => Some(js_num(Some(v))),
        };
        let listed_at_ms = match payload.get("listed_at") {
            Some(Value::String(s)) if !s.is_empty() => parse_datetime_ms(s),
            _ => None,
        };
        let parsed_listed_at_bad = payload.get("listed_at").map(|v| js_truthy(Some(v))).unwrap_or(false) && listed_at_ms.is_none();
        let comparable_date_ms = parse_date_field_raw(payload, &["listed_at", "scraped_at", "details_scraped_at"]);
        let category_timestamp_ms = parse_date_field_raw(payload, &["listed_at", "scraped_at", "updated_at", "created_at"]);

        let seller_identity = seller_source.trim().to_lowercase();
        let seller_rating = match payload.get("seller_rating") {
            None | Some(Value::Null) => 0.0,
            Some(v) => { let n = js_num(Some(v)); if n.is_finite() { n } else { if js_truthy(Some(v)) { 0.0 } else { 0.0 } } }
        };
        let seller_rating = if seller_rating.is_finite() { seller_rating } else { 0.0 };
        let seller_review_count = first_finite(payload, &["seller_review_count", "review_count", "seller_reviews", "reviews_count", "feedback_count"]);
        let seller_has_profile = !seller_url.is_empty() || !seller_id.is_empty() || !seller_name.is_empty();
        let (seller_trust_score, seller_trust_reasons) = seller_trust_score(seller_rating, seller_review_count, seller_has_profile);
        let seller_created_ms = parse_date_field_raw(payload, &["seller_created_at", "seller_joined_at", "seller_since"]);

        let condition_norm = normalized_condition_name(&condition);
        let condition_score = normalized_condition_score(&condition);
        let condition_class = crate::util::valuation_condition_class(&condition);
        let accessory_like = is_val_accessory_like_text(&text_lower);

        let explicit_type = first_nonempty_string_field(payload, &["sale_type", "post_type"])
            .to_lowercase().replace('_', " ");
        let payload_classification_filtered = payload.get("classification")
            .and_then(|c| c.get("is_filtered"))
            .map(|v| js_truthy(Some(v))).unwrap_or(false);
        let payload_classification_post_type = payload.get("classification")
            .and_then(|c| c.get("post_type"))
            .map(|v| value_string(Some(v))).unwrap_or_default();
        let explicit_type_all = {
            let mut combined = explicit_type.clone();
            if combined.is_empty() && !payload_classification_post_type.is_empty() {
                combined = payload_classification_post_type.to_lowercase().replace('_', " ");
            }
            combined
        };
        let compatible_sale = if payload_classification_filtered || pats.val_service.is_match(&text_lower) || accessory_like {
            false
        } else {
            explicit_type_all.is_empty() || matches!(explicit_type_all.as_str(), "wts" | "sell" | "selling" | "sale" | "for sale")
        };

        let product_keys_vec = product_keys(payload);
        let normalize_title = crate::util::normalize_dash(&title);
        let fallback_group = format!("{}:{}", seller_identity, normalize_title);

        // inferPreciseCategory rule result
        let precise_rule_category = if pats.rel_wtb_service.is_match(&full_text_lower) || pats.rel_service.is_match(&full_text_lower) {
            Some("service/wtb")
        } else if pats.rel_school_book.is_match(&full_text_lower) {
            Some("irrelevant")
        } else {
            pats.category_rules.iter().find(|(_, pattern)| pattern.is_match(&full_text_lower)).map(|(name, _)| *name)
        };
        let infer_precise = |fallback: &str| -> String {
            if let Some(cat) = precise_rule_category { cat.to_string() }
            else if !fallback.is_empty() { fallback.to_string() }
            else { "general".to_string() }
        };
        let category_of_listing = if crate::product_keys::is_full_pc_listing(&title_lower)
            || (pats.val_full_pc_detection.is_match(&full_text_lower) && !pats.val_laptop_exclusion.is_match(&full_text_lower)) {
            "full_pc".to_string()
        } else if accessory_like {
            "pc case accessory".to_string()
        } else {
            let fallback = {
                let normalized = crate::util::normalize_dash(&category);
                if normalized.is_empty() { "general".to_string() } else { normalized }
            };
            infer_precise(&fallback)
        };
        let rel_actual_category = infer_precise(if category.is_empty() { "general" } else { category.as_str() });

        let wtb_service = pats.wtb_service.is_match(&text_lower);
        let wtb_title_prefix = pats.wtb_title_prefix.is_match(&title_lower);
        let looking_for = pats.looking_for.is_match(&text_lower);
        let offplatform_spam = pats.off_platform_spam.is_match(&text_lower);
        let suspicious_shape = is_suspicious_shape(&text_lower, seller_rating, days_listed.unwrap_or(0.0));
        let accessory = is_filter_accessory(&text_lower);
        let bundle = is_bundle(&text_lower);
        let no_nego = pats.no_nego.is_match(&text_lower);
        let damaged = pats.damaged.is_match(&text_lower);
        let deposit = mentions_required_deposit(&text_lower);
        let preorder = pats.preorder.is_match(&text_lower);

        let detail_score = {
            let mut score = 25.0;
            if desc_trim_len >= 220 { score += 25.0; }
            else if desc_trim_len >= 80 { score += 18.0; }
            else if desc_trim_len >= 25 { score += 8.0; }
            if !location_resolved.is_empty() && location_resolved != "Carousel SG" { score += 12.0; }
            if !seller_url.is_empty() { score += 8.0; }
            else if !seller_id.is_empty() || !seller_name.is_empty() { score += 5.0; }
            if image_quality_score >= 70.0 { score += 15.0; }
            else if image_quality_score >= 45.0 { score += 6.0; }
            if variations_count > 0 { score += 7.0; }
            score.min(100.0)
        };
        let confidence_base = {
            let mut score = 0.0;
            if price > 0.0 && !price_placeholder { score += 12.0; }
            if image_quality_score >= 70.0 { score += 16.0; }
            else if image_quality_score >= 45.0 { score += 9.0; }
            if desc_trim_len >= 80 { score += 14.0; }
            else if desc_trim_len >= 25 { score += 8.0; }
            if !location_resolved.is_empty() { score += 7.0; }
            if !seller_url.is_empty() || !seller_id.is_empty() || !seller_name.is_empty() || seller_rating > 0.0 { score += 6.0; }
            if condition_norm != "unknown" { score += 5.0; }
            if variations_count > 0 { score += 3.0; }
            score
        };

        let mut risk_keyword_reasons: Vec<&'static str> = Vec::new();
        if mentions_required_deposit(&full_text_lower) { risk_keyword_reasons.push("Mentions deposit"); }
        if pats.risk_telegram.is_match(&full_text_lower) { risk_keyword_reasons.push("Pushes Telegram contact"); }
        if pats.risk_whatsapp_only.is_match(&full_text_lower) { risk_keyword_reasons.push("WhatsApp-only contact"); }
        if pats.risk_paynow.is_match(&full_text_lower) { risk_keyword_reasons.push("Asks for PayNow first"); }
        if pats.risk_delivery_only.is_match(&full_text_lower) { risk_keyword_reasons.push("Delivery only"); }
        if pats.risk_no_meetup.is_match(&full_text_lower) { risk_keyword_reasons.push("No meetups"); }
        if pats.risk_dm_price.is_match(&full_text_lower) { risk_keyword_reasons.push("DM for price"); }
        if pats.risk_pm_price.is_match(&full_text_lower) { risk_keyword_reasons.push("PM for price"); }
        if pats.risk_price_hidden.is_match(&full_text_lower) { risk_keyword_reasons.push("Price hidden"); }

        let mut seller_risk_base_penalty = 0.0;
        let mut seller_risk_base_reasons: Vec<&'static str> = Vec::new();
        if let Some(reviews) = seller_review_count {
            if reviews <= 2.0 {
                seller_risk_base_penalty += 12.0;
                seller_risk_base_reasons.push("Seller has few reviews");
            }
        } else if seller_rating <= 0.0 {
            seller_risk_base_penalty += 8.0;
            seller_risk_base_reasons.push("Seller review history unavailable");
        }
        if seller_rating > 0.0 && seller_rating < 4.0 {
            seller_risk_base_penalty += 10.0;
            seller_risk_base_reasons.push("Seller rating is low");
        }

        let title_accessory_rel = pats.accessory.is_match(&title_lower);
        let rel_wtb_service = pats.rel_wtb_service.is_match(&full_text_lower) || pats.rel_service.is_match(&full_text_lower);
        let rel_school = pats.rel_school_book.is_match(&full_text_lower);
        let rel_collectible = pats.rel_collectible.is_match(&full_text_lower);
        let rel_broken = pats.rel_broken.is_match(&full_text_lower);
        let rel_accessory = pats.rel_accessory.is_match(&full_text_lower);
        let rel_accessory_only = pats.rel_accessory_only.is_match(&full_text_lower);
        let rel_bundle = pats.rel_bundle.is_match(&full_text_lower);
        let rel_full_pc = pats.rel_full_pc.is_match(&full_text_lower);
        let mut rel_score = 72i64;
        let mut rel_type = "standard_listing";
        let mut rel_flags: Vec<&'static str> = Vec::new();
        let mut rel_reasons: Vec<&'static str> = Vec::new();
        if pats.rel_wtb_service.is_match(&full_text_lower) || pats.rel_service.is_match(&full_text_lower) {
            rel_score -= 55;
            rel_type = "wtb_or_service";
            rel_flags.push("wtb_or_service");
            rel_reasons.push("Looks like WTB/buyback/service, not a normal selling post");
        }
        if rel_school {
            rel_score -= 60;
            rel_type = "irrelevant";
            rel_flags.push("irrelevant_school_book");
            rel_reasons.push("Looks like a school/book listing, not PC hardware");
        }
        if rel_collectible {
            rel_score -= 32;
            rel_flags.push("collectible_or_display_item");
            rel_reasons.push("Retro/collectible/display wording lowers hardware relevance");
        }
        if rel_broken {
            rel_score -= 25;
            rel_flags.push("faulty_or_for_parts");
            rel_reasons.push("Faulty/for-parts wording needs manual checking");
        }
        if rel_accessory {
            rel_score -= if rel_accessory_only { 30 } else { 18 };
            rel_type = "accessory_only";
            rel_flags.push("accessory_only");
            rel_reasons.push("Accessory or add-on part, not a full component");
        }
        if rel_bundle {
            rel_score -= 12;
            if rel_type == "standard_listing" { rel_type = "bundle_or_mixed_parts"; }
            rel_flags.push("bundle_or_mixed_parts");
            rel_reasons.push("Bundle/mixed-parts listing should not share medians with one component");
        }
        if variations_count > 0 { rel_score += 8; }
        if has_image_urls_array && !raw_image_urls.is_empty() { rel_score += 6; }
        if js_len(&description) >= 80 { rel_score += 6; }

        let searchable_title = searchable_text(&title);
        let searchable_desc = searchable_text(&description);
        let searchable_category = searchable_text(&category);
        let searchable_all = format!("{} {} {}", searchable_title, searchable_desc, searchable_category).trim().to_string();
        let title_compact = searchable_title.replace(' ', "");
        let all_compact = searchable_all.replace(' ', "");

        let families = extract_model_families(&title, &category);
        let base_flag_text = rel_flags.join(" ");
        let base_token_text = format!("{} {} {} {} {}", title, description, category, merged_variations_text(payload), base_flag_text);
        let base_tokens = tokenize_listing_text(&base_token_text, "");

        Features {
            id,
            title,
            description,
            category,
            condition,
            seller_id,
            seller_name,
            seller_url,
            location_resolved,
            price,
            price_placeholder,
            title_lower,
            desc_lower,
            text_lower,
            full_text_lower,
            desc_trim_len,
            desc_collapsed_len,
            category_trim: category.trim().to_string(),
            variations_count,
            has_image_urls_array,
            raw_image_urls,
            original_image_urls_out,
            proxied_image_urls,
            image_quality_score,
            has_listing_images,
            dup_images_first,
            dup_images_second,
            dup_category,
            dup_seller,
            title_tokens: title_tokens_vec,
            title_counts,
            carousell_id,
            listing_time_fixed_ms,
            days_listed,
            listed_age_minutes,
            listed_at_ms,
            parsed_listed_at_bad,
            comparable_date_ms,
            category_timestamp_ms,
            seller_identity,
            seller_rating,
            seller_review_count,
            seller_trust_score,
            seller_trust_reasons,
            seller_has_profile,
            seller_created_ms,
            condition_class,
            condition_norm,
            condition_score,
            accessory_like,
            compatible_sale,
            product_keys: product_keys_vec,
            fallback_group,
            category_of_listing,
            precise_rule_category,
            filter_matches: Vec::new(),
            wtb_service,
            wtb_title_prefix,
            looking_for,
            offplatform_spam,
            suspicious_shape,
            accessory,
            bundle,
            no_nego,
            damaged,
            deposit,
            preorder,
            detail_score,
            confidence_base,
            risk_keyword_reasons,
            seller_risk_base_penalty,
            seller_risk_base_reasons,
            title_accessory_rel,
            rel_wtb_service,
            rel_school,
            rel_collectible,
            rel_broken,
            rel_accessory,
            rel_accessory_only,
            rel_bundle,
            rel_full_pc,
            rel_type,
            rel_flags,
            rel_reasons,
            rel_static_raw_score: rel_score,
            rel_actual_category,
            searchable_title,
            searchable_desc,
            searchable_category,
            searchable_all,
            title_compact,
            all_compact,
            model_families: families,
            base_tokens,
        }
    }

    pub fn recompute_filter_matches(&mut self, filter_phrases: &[String]) {
        let mut matches = Vec::new();
        for (index, phrase) in filter_phrases.iter().enumerate() {
            if self.text_lower.contains(phrase.as_str()) {
                matches.push(index as u16);
            }
        }
        self.filter_matches = matches;
    }

    pub fn listing_time_ms(&self, now_ms: i64) -> i64 {
        if let Some(ms) = self.listing_time_fixed_ms { return ms; }
        if let Some(days) = self.days_listed {
            return now_ms - js_round(days * 24.0 * 60.0 * 60.0 * 1000.0) as i64;
        }
        0
    }

    pub fn category_median_timestamp(&self, now_ms: i64) -> i64 {
        if let Some(ms) = self.category_timestamp_ms { return ms; }
        if let Some(days) = self.days_listed {
            return now_ms - js_round(days * 24.0 * 60.0 * 60.0 * 1000.0) as i64;
        }
        now_ms
    }

    pub fn age_hours(&self, now_ms: i64) -> f64 {
        if let Some(minutes) = self.listed_age_minutes {
            return minutes / 60.0;
        }
        if self.parsed_listed_at_bad {
            return f64::NAN;
        }
        if let Some(listed) = self.listed_at_ms {
            return ((now_ms - listed) as f64 / 3_600_000.0).max(0.0);
        }
        if let Some(days) = self.days_listed {
            return days * 24.0;
        }
        0.0
    }

    pub fn build_listing_age_hours(&self, now_ms: i64) -> f64 {
        if let Some(minutes) = self.listed_age_minutes {
            return minutes / 60.0;
        }
        if self.parsed_listed_at_bad {
            return f64::NAN;
        }
        if let Some(listed) = self.listed_at_ms {
            return ((now_ms - listed) as f64 / 3_600_000.0).max(0.0);
        }
        if let Some(days) = self.days_listed {
            return days * 24.0;
        }
        0.0
    }

    pub fn infer_precise_category(&self, fallback: &str) -> String {
        if let Some(cat) = self.precise_rule_category { return cat.to_string(); }
        if !fallback.is_empty() { return fallback.to_string(); }
        "general".to_string()
    }

    pub fn base_tokens_with_flags(&self, extra_flags: &[&str]) -> Vec<String> {
        if extra_flags.is_empty() { return self.base_tokens.clone(); }
        let mut tokens = self.base_tokens.clone();
        if tokens.len() >= 120 { return tokens; }
        let stop_words: HashSet<&'static str> = [
            "the", "and", "for", "with", "this", "that", "you", "your", "from", "sell", "selling", "carousell", "singapore",
        ].into_iter().collect();
        let flag_text = extra_flags.join(" ").to_lowercase();
        let bytes = flag_text.as_bytes();
        let mut i = 0;
        while i < bytes.len() && tokens.len() < 120 {
            if bytes[i].is_ascii_alphanumeric() {
                let start = i;
                while i < bytes.len() && bytes[i].is_ascii_alphanumeric() { i += 1; }
                if i - start >= 3 {
                    let token = &flag_text[start..i];
                    if !stop_words.contains(token) && !tokens.iter().any(|t| t == token) {
                        tokens.push(token.to_string());
                    }
                }
            } else {
                i += 1;
            }
        }
        tokens
    }
}

pub fn seller_trust_score(rating: f64, reviews: Option<f64>, has_profile: bool) -> (f64, Vec<&'static str>) {
    let mut reasons = Vec::new();
    let numeric_rating = if rating.is_finite() { rating } else { 0.0 };
    if !(numeric_rating > 0.0) {
        if let Some(count) = reviews {
            if count.is_finite() && count >= 10.0 {
                reasons.push("Seller has review history but no rating");
                return (52.0, reasons);
            }
        }
        reasons.push("Seller trust unknown");
        return (if has_profile { 40.0 } else { 32.0 }, reasons);
    }
    let evidence_count = match reviews {
        Some(count) if count.is_finite() => count.max(0.0).min(1000.0),
        _ => 6.0,
    };
    let prior_rating = 4.0;
    let prior_count = 5.0;
    let shrunk = (numeric_rating * evidence_count + prior_rating * prior_count) / (evidence_count + prior_count);
    let mut score = js_round(((shrunk - 3.0) / 2.0) * 100.0).max(0.0).min(100.0);
    if numeric_rating >= 4.8 { reasons.push("Highly rated seller"); }
    else if numeric_rating >= 4.3 { reasons.push("Good seller rating"); }
    else if numeric_rating < 4.0 { reasons.push("Seller rating is weak"); }
    else { reasons.push("Seller rating is average"); }
    if let Some(count) = reviews {
        if count.is_finite() {
            if count >= 10.0 {
                reasons.push("Seller has review history");
                score = (score + 4.0).min(100.0);
            } else if count <= 2.0 {
                reasons.push("Limited seller review history");
                score = (score - 6.0).max(12.0);
            }
        }
    }
    (js_round(score).max(0.0).min(100.0), reasons)
}

pub fn resolve_location_from_payload(payload: &Value) -> String {
    let existing = value_or_empty(payload, "location");
    let trimmed = existing.trim();
    if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("carousell sg") {
        return trimmed.to_string();
    }
    extract_location_from_free_text(&value_or_empty(payload, "description"))
}
