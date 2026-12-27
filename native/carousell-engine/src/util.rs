use regex::{Regex, RegexBuilder};
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use url::Url;

pub fn rx(pattern: &str) -> Regex {
    RegexBuilder::new(pattern)
        .unicode(false)
        .case_insensitive(false)
        .build()
        .unwrap_or_else(|error| panic!("invalid regex {pattern}: {error}"))
}

pub fn rx_ci(pattern: &str) -> Regex {
    RegexBuilder::new(pattern)
        .unicode(false)
        .case_insensitive(true)
        .build()
        .unwrap_or_else(|error| panic!("invalid regex {pattern}: {error}"))
}

pub fn js_num(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(flag)) => if *flag { 1.0 } else { 0.0 },
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() { 0.0 } else { trimmed.parse::<f64>().unwrap_or(f64::NAN) }
        }
        Some(Value::Array(_)) | Some(Value::Object(_)) => f64::NAN,
    }
}

pub fn num_value(value: Option<&Value>) -> f64 {
    js_num(value)
}

pub fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() { value } else { fallback }
}

pub fn js_round(value: f64) -> f64 {
    if !value.is_finite() { return value; }
    (value + 0.5).floor()
}

pub fn js_round_i64(value: f64) -> i64 {
    if !value.is_finite() { return 0; }
    (value + 0.5).floor() as i64
}

pub fn clamp_number(value: f64, min: f64, max: f64) -> f64 {
    if !value.is_finite() { return min; }
    value.max(min).min(max)
}

pub fn clamp_score_f(value: f64, min: f64, max: f64) -> f64 {
    js_round(clamp_number(value, min, max))
}

pub fn clamp_score(value: f64) -> f64 {
    clamp_score_f(value, 0.0, 100.0)
}

pub fn js_to_fixed(value: f64, digits: usize) -> f64 {
    if !value.is_finite() { return value; }
    let text = format!("{:.*}", digits, value);
    text.parse::<f64>().unwrap_or(value)
}

pub fn json_num(value: f64) -> Value {
    if !value.is_finite() { return Value::Null; }
    if value.fract() == 0.0 && value >= (i64::MIN as f64) && value <= (i64::MAX as f64) {
        Value::Number(serde_json::Number::from(value as i64))
    } else {
        serde_json::Number::from_f64(value).map(Value::Number).unwrap_or(Value::Null)
    }
}

pub fn js_number_string(value: f64) -> String {
    if !value.is_finite() { return "NaN".to_string(); }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        format!("{}", value as i64)
    } else {
        let mut text = format!("{}", value);
        if text.ends_with(".0") { text.truncate(text.len() - 2); }
        text
    }
}

pub fn locale_number_string(value: f64) -> String {
    let rounded = js_round(value);
    let negative = rounded < 0.0;
    let digits = format!("{}", rounded.abs() as i64);
    let mut out = String::new();
    let len = digits.len();
    for (index, ch) in digits.chars().enumerate() {
        if index > 0 && (len - index) % 3 == 0 { out.push(','); }
        out.push(ch);
    }
    if negative { format!("-{out}") } else { out }
}

pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|n| n != 0.0 && !n.is_nan()).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
    }
}

pub fn value_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => String::new(),
    }
}

pub fn first_nonempty_string(values: &[Option<&Value>]) -> String {
    for value in values {
        if truthy(*value) { return value_string(*value); }
    }
    String::new()
}

pub fn first_finite_value(values: &[Option<&Value>]) -> Option<f64> {
    for value in values {
        match value {
            None | Some(Value::Null) => continue,
            Some(Value::String(text)) if text.is_empty() => continue,
            Some(v) => {
                let number = js_num(Some(v));
                if number.is_finite() { return Some(number); }
            }
        }
    }
    None
}

pub fn first_number_string(values: &[Option<&Value>]) -> Option<f64> {
    first_finite_value(values)
}

pub fn js_bool(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().map(|n| n != 0.0 && !n.is_nan()).unwrap_or(false),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(_)) => true,
    }
}

pub fn lower(value: &str) -> String {
    value.to_lowercase()
}

pub fn normalize_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut pending_space = false;
    for ch in value.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_space && !out.is_empty() { out.push(' '); }
            pending_space = false;
            out.push(ch);
        } else {
            pending_space = true;
        }
    }
    out
}

static DUPLICATE_STOP_WORDS: OnceLock<HashSet<&'static str>> = OnceLock::new();

pub fn duplicate_stop_words() -> &'static HashSet<&'static str> {
    DUPLICATE_STOP_WORDS.get_or_init(|| ["with", "and", "for", "the", "only", "brand", "new"].into_iter().collect())
}

pub fn duplicate_title_tokens(title: &str) -> Vec<String> {
    let normalized = normalize_text(title);
    let stops = duplicate_stop_words();
    normalized
        .split(' ')
        .filter(|token| token.len() > 1 && !stops.contains(*token))
        .map(|token| token.to_string())
        .collect()
}

pub fn normalize_dash(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut pending_dash = false;
    for ch in value.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_dash && !out.is_empty() { out.push('-'); }
            pending_dash = false;
            out.push(ch);
        } else {
            pending_dash = true;
        }
    }
    out
}

pub fn parse_datetime_ms(raw: &str) -> Option<i64> {
    let text = raw.trim();
    if text.is_empty() { return None; }
    let bytes = text.as_bytes();
    if bytes.len() >= 10 && bytes[4] == b'-' && bytes[7] == b'-' {
        let year: i64 = text[0..4].parse().ok()?;
        let month: i64 = text[5..7].parse().ok()?;
        let day: i64 = text[8..10].parse().ok()?;
        let mut hour = 0i64;
        let mut minute = 0i64;
        let mut second = 0i64;
        let mut milli = 0i64;
        let mut index = 10usize;
        if bytes.len() > 10 && (bytes[10] == b'T' || bytes[10] == b' ' || bytes[10] == b't') {
            if bytes.len() >= index + 6 {
                hour = text[index + 1..index + 3].parse().ok()?;
                minute = text[index + 4..index + 6].parse().ok()?;
                index += 6;
                if bytes.len() > index && bytes[index] == b':' && bytes.len() >= index + 3 {
                    second = text[index + 1..index + 3].parse().ok()?;
                    index += 3;
                }
                if bytes.len() > index && (bytes[index] == b'.' || bytes[index] == b',') {
                    let start = index + 1;
                    let mut end = start;
                    while end < bytes.len() && bytes[end].is_ascii_digit() { end += 1; }
                    if end > start {
                        let frac = &text[start..end];
                        let mut padded = frac.to_string();
                        while padded.len() < 3 { padded.push('0'); }
                        padded.truncate(3);
                        milli = padded.parse().ok()?;
                    }
                    index = end;
                }
            }
        }
        let mut offset_minutes = 0i64;
        let rest = &text[index.min(text.len())..];
        if rest.ends_with('Z') || rest.ends_with('z') {
            offset_minutes = 0;
        } else if rest.len() >= 6 && (rest.starts_with('+') || rest.starts_with('-')) && rest.as_bytes()[3] == b':' {
            let sign = if rest.starts_with('-') { -1 } else { 1 };
            let oh: i64 = rest[1..3].parse().ok()?;
            let om: i64 = rest[4..6].parse().ok()?;
            offset_minutes = sign * (oh * 60 + om);
        } else if rest.len() >= 5 && (rest.starts_with('+') || rest.starts_with('-')) && rest.as_bytes()[3].is_ascii_digit() {
            let sign = if rest.starts_with('-') { -1 } else { 1 };
            let oh: i64 = rest[1..3].parse().ok()?;
            let om: i64 = rest[3..5].parse().ok()?;
            offset_minutes = sign * (oh * 60 + om);
        } else if !rest.is_empty() && rest != "Z" && rest != "z" {
            // Date.parse accepts many forms; numeric prefixes already cover ISO payloads.
            return None;
        }
        if !(1..=12).contains(&month) || !(1..=31).contains(&day) || !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=60).contains(&second) {
            return None;
        }
        let days = civil_to_days(year, month, day);
        let ms = days * 86_400_000 + hour * 3_600_000 + minute * 60_000 + second * 1000 + milli - offset_minutes * 60_000;
        return Some(ms);
    }
    None
}

fn civil_to_days(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn clean_location(value: &str) -> String {
    static CUT: OnceLock<Regex> = OnceLock::new();
    static TRIM: OnceLock<Regex> = OnceLock::new();
    static BANNED: OnceLock<Regex> = OnceLock::new();
    static PLACEHOLDER: OnceLock<Regex> = OnceLock::new();
    let cut = CUT.get_or_init(|| rx_ci(r"\b(?:can deliver|delivery|deliver to|can negotiate|negotiable|chat|dm|pm|read more)\b.*$"));
    let trim = TRIM.get_or_init(|| rx(r"^[\s:,-]+|[\s:,-]+$"));
    let banned = BANNED.get_or_init(|| rx_ci(r"^(singapore|carousell sg|meet-up|delivery|payment|read more)$"));
    let placeholder = PLACEHOLDER.get_or_init(|| rx_ci(r"^(my place|my convenience|my preferred station)$"));
    let mut text = cut.replace(value, "").to_string();
    text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    text = trim.replace(&text, "").to_string();
    if text.is_empty() || text.encode_utf16().count() < 3 || text.encode_utf16().count() > 90 { return String::new(); }
    if banned.is_match(&text) || placeholder.is_match(&text) { return String::new(); }
    text
}

pub fn extract_location_from_free_text(value: &str) -> String {
    static PATTERNS: OnceLock<[Regex; 3]> = OnceLock::new();
    let compiled = PATTERNS.get_or_init(|| [
        rx_ci(r"\b(?:self collect|collection|pickup|pick up)\s*(?:at|near|around|from|in)?\s*([^.\n;]{3,90})"),
        rx_ci(r"\b(?:meetup|meet-up|meet up)\s+(?:at|near|around|from|in)?\s*([^.\n;]{3,90})"),
        rx_ci(r"\b(?:deal|dealing)\s+(?:at|near|around|from|in)\s+([^.\n;]{3,90})"),
    ]);
    for pattern in compiled {
        if let Some(captures) = pattern.captures(value) {
            let candidate = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let cleaned = clean_location(candidate);
            if !cleaned.is_empty() { return cleaned; }
        }
    }
    String::new()
}

pub fn resolve_location(existing: &str, description: &str) -> String {
    let trimmed = existing.trim();
    if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("carousell sg") {
        return trimmed.to_string();
    }
    extract_location_from_free_text(description)
}

pub fn searchable_text(value: &str) -> String {
    let lowered = value.to_lowercase();
    let chars: Vec<char> = lowered.chars().collect();
    let mut expanded = String::with_capacity(lowered.len() + 8);
    for (index, ch) in chars.iter().enumerate() {
        expanded.push(*ch);
        if index + 1 < chars.len() {
            let next = chars[index + 1];
            let letter = ch.is_ascii_lowercase();
            let digit = ch.is_ascii_digit();
            let next_letter = next.is_ascii_lowercase();
            let next_digit = next.is_ascii_digit();
            if (letter && next_digit) || (digit && next_letter) {
                expanded.push(' ');
            }
        }
    }
    normalize_text(&expanded)
}

pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 2);
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

pub fn is_bad_image_url(raw: &str) -> bool {
    static BAD: OnceLock<Regex> = OnceLock::new();
    static CDN: OnceLock<Regex> = OnceLock::new();
    static USER: OnceLock<Regex> = OnceLock::new();
    static GOOGLE: OnceLock<Regex> = OnceLock::new();
    let lower = raw.to_lowercase();
    if lower.is_empty() { return true; }
    let cdn = CDN.get_or_init(|| rx(r"^https?://(?:sl3-cdn|mweb-cdn)\.karousell\.com/(?:components|build)/"));
    if cdn.is_match(&lower) { return true; }
    let bad = BAD.get_or_init(|| rx(r"\b(?:profiles?|avatar|profile[-_]?(?:pic|photo|image)|user[-_]?icon|placeholder|sprite|favicon|logo|blank\.gif|1x1|spinner|badge|star-rating|verified-icon|seller|pfp)\b"));
    if bad.is_match(&lower) { return true; }
    let user = USER.get_or_init(|| rx(r"/u/|/user/"));
    if user.is_match(&lower) { return true; }
    let google = GOOGLE.get_or_init(|| rx(r"googleusercontent\.com/.*=s(?:32|40|48|64|80|96|128)(?:-|$)"));
    if google.is_match(&lower) { return true; }
    false
}

pub fn is_cacheable_image_url(raw: &str) -> bool {
    static EXCLUDE_PATH: OnceLock<Regex> = OnceLock::new();
    static EXCLUDE_WORD: OnceLock<Regex> = OnceLock::new();
    let text = raw.trim();
    if text.is_empty() { return true == false; }
    let parsed = match Url::parse(text) {
        Ok(url) => url,
        Err(_) => return false,
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" { return false; }
    let href = parsed.as_str().to_lowercase();
    let path_rx = EXCLUDE_PATH.get_or_init(|| rx(r"/profiles?/"));
    let word_rx = EXCLUDE_WORD.get_or_init(|| rx(r"avatar|profile|logo|user-profile|seller-photo"));
    if path_rx.is_match(&href) || word_rx.is_match(&href) { return false; }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    ["carousell.sg", "carousell.com", "karousell.com"].iter().any(|allowed| host == *allowed || host.ends_with(&format!(".{allowed}")))
}

pub fn proxied_image_url(raw: &str) -> String {
    if is_cacheable_image_url(raw) {
        format!("/api/images?url={}", encode_uri_component(raw))
    } else {
        raw.to_string()
    }
}

pub fn mentions_required_deposit(text: &str) -> bool {
    static HAS: OnceLock<Regex> = OnceLock::new();
    static SCRUB1: OnceLock<Regex> = OnceLock::new();
    static SCRUB2: OnceLock<Regex> = OnceLock::new();
    static SCRUB3: OnceLock<Regex> = OnceLock::new();
    let has = HAS.get_or_init(|| rx(r"\bdeposit\b"));
    let lower = text.to_lowercase();
    if !has.is_match(&lower) { return false; }
    let scrub1 = SCRUB1.get_or_init(|| rx(r"\b(?:no|without|zero|not?\s+any)\s+(?:\w+\s+){0,2}deposit\b"));
    let scrub2 = SCRUB2.get_or_init(|| rx(r"\b(?:don'?t|doesn'?t|no\s+need(?:\s+for)?|not\s+needing)\s+(?:\w+\s+){0,2}deposit\b"));
    let scrub3 = SCRUB3.get_or_init(|| rx(r"\bdeposit\s+(?:not\s+(?:required|needed)|waived|free|optional)\b"));
    let mut scrubbed = scrub1.replace_all(&lower, " ").to_string();
    scrubbed = scrub2.replace_all(&scrubbed, " ").to_string();
    scrubbed = scrub3.replace_all(&scrubbed, " ").to_string();
    has.is_match(&scrubbed)
}

pub fn normalized_condition_score(value: &str) -> f64 {
    let text = value.to_lowercase().replace(['_', '-'], " ");
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    static NEW: OnceLock<Regex> = OnceLock::new();
    static LIKE_NEW: OnceLock<Regex> = OnceLock::new();
    static GOOD: OnceLock<Regex> = OnceLock::new();
    static FAIR: OnceLock<Regex> = OnceLock::new();
    let new = NEW.get_or_init(|| rx(r"^(?:brand )?new$|^sealed$|^bnib$|^misb$"));
    let like_new = LIKE_NEW.get_or_init(|| rx(r"^like new$|^lightly used$|^mint$|^excellent$"));
    let good = GOOD.get_or_init(|| rx(r"^good$|^used$|^very good$|^gently used$"));
    let fair = FAIR.get_or_init(|| rx(r"^fair$|^well used$|^heavily used$|^poor$|^damaged$|^for parts$"));
    if text.is_empty() || text == "unknown" { return 48.0; }
    if new.is_match(&text) { return 100.0; }
    if like_new.is_match(&text) { return 88.0; }
    if good.is_match(&text) { return 64.0; }
    if fair.is_match(&text) { return 30.0; }
    48.0
}

pub fn normalized_condition_name(value: &str) -> &'static str {
    let text = value.to_lowercase().replace(['_', '-'], " ");
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    static NEW: OnceLock<Regex> = OnceLock::new();
    static LIKE_NEW: OnceLock<Regex> = OnceLock::new();
    static GOOD: OnceLock<Regex> = OnceLock::new();
    static FAIR: OnceLock<Regex> = OnceLock::new();
    let new = NEW.get_or_init(|| rx(r"^(?:brand )?new$|^sealed$|^bnib$|^misb$"));
    let like_new = LIKE_NEW.get_or_init(|| rx(r"^like new$|^lightly used$|^mint$|^excellent$"));
    let good = GOOD.get_or_init(|| rx(r"^good$|^used$|^very good$|^gently used$"));
    let fair = FAIR.get_or_init(|| rx(r"^fair$|^well used$|^heavily used$|^poor$|^damaged$|^for parts$"));
    if text.is_empty() || text == "unknown" { return "unknown"; }
    if new.is_match(&text) { return "new"; }
    if like_new.is_match(&text) { return "like_new"; }
    if good.is_match(&text) { return "good"; }
    if fair.is_match(&text) { return "fair"; }
    "unknown"
}

pub fn valuation_condition_class(value: &str) -> &'static str {
    let text = value.to_lowercase().replace(['_', '-'], " ");
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    static NEW: OnceLock<Regex> = OnceLock::new();
    static LIKE_NEW: OnceLock<Regex> = OnceLock::new();
    static WORN: OnceLock<Regex> = OnceLock::new();
    static USED: OnceLock<Regex> = OnceLock::new();
    let new = NEW.get_or_init(|| rx(r"^(?:brand )?new$|^sealed$"));
    let like_new = LIKE_NEW.get_or_init(|| rx(r"^like new$"));
    let worn = WORN.get_or_init(|| rx(r"fair|poor|damaged|well used"));
    let used = USED.get_or_init(|| rx(r"good|used|lightly used"));
    if new.is_match(&text) { return "new"; }
    if like_new.is_match(&text) { return "used"; }
    if worn.is_match(&text) { return "worn"; }
    if used.is_match(&text) { return "used"; }
    "unknown"
}

pub fn smooth_price_score(price_ratio: f64) -> Option<f64> {
    if !price_ratio.is_finite() || price_ratio <= 0.0 { return None; }
    if price_ratio <= 1.0 {
        Some(clamp_number(50.0 + 64.0 * (1.0 - price_ratio).powf(0.65), 0.0, 100.0))
    } else {
        Some(clamp_number(50.0 - 52.0 * (price_ratio - 1.0).powf(0.8), 0.0, 100.0))
    }
}

pub fn shrink_score(score: f64, confidence: f64, neutral: f64, floor: f64) -> f64 {
    let reliability = clamp_number(confidence, 0.0, 100.0) / 100.0;
    let weight = floor + (1.0 - floor) * reliability;
    clamp_number(neutral + (score - neutral) * weight, 0.0, 100.0)
}

pub fn compact_freshness_score(age_hours: Option<f64>) -> f64 {
    match age_hours {
        None => 55.0,
        Some(value) if !value.is_finite() => 55.0,
        Some(value) => clamp_score_f(8.0 + 92.0 * (-(value.max(0.0)) / 96.0).exp(), 8.0, 100.0),
    }
}

pub fn market_confidence_score(sample_size: f64, seller_count: Option<f64>, oldest_days: Option<f64>, spread_ratio: Option<f64>, tier: &str, supported: bool) -> (f64, &'static str) {
    let samples = sample_size.max(0.0);
    if samples == 0.0 || !samples.is_finite() {
        return (0.0, "none");
    }
    let sample_factor = 1.0 - (-samples / 3.0).exp();
    let sellers = match seller_count {
        Some(value) if value.is_finite() => value.max(0.0),
        _ => samples.min(2.0).max(1.0),
    };
    let seller_factor = if sellers > 0.0 { 1.0 - (-sellers / 1.5).exp() } else { 0.25 };
    let age_factor = match oldest_days {
        None => 0.85,
        Some(value) if !value.is_finite() => 0.85,
        Some(value) if value <= 7.0 => 1.0,
        Some(value) if value <= 14.0 => 0.9,
        Some(value) if value <= 30.0 => 0.72,
        Some(_) => 0.45,
    };
    let spread_factor = match spread_ratio {
        None => 0.85,
        Some(value) if !value.is_finite() => 0.85,
        Some(value) if value <= 0.25 => 1.0,
        Some(value) if value <= 0.5 => 0.88,
        Some(value) if value <= 0.9 => 0.7,
        Some(value) if value <= 1.5 => 0.52,
        Some(_) => 0.35,
    };
    let tier_factor = match tier {
        "product" => 1.0,
        "cohort" => 0.82,
        "category" => 0.55,
        "config" => 0.5,
        _ => 0.0,
    };
    let support_factor = if supported { 1.0 } else { 0.82 };
    let score = clamp_score(sample_factor * seller_factor * age_factor * spread_factor * tier_factor * support_factor * 100.0);
    let label = if score >= 70.0 { "high" } else if score >= 45.0 { "medium" } else if score > 0.0 { "low" } else { "none" };
    (score, label)
}

pub fn bounded_contribution(value: f64, cap: f64) -> f64 {
    if !value.is_finite() || value == 0.0 { return 0.0; }
    cap * (value / cap).tanh()
}
