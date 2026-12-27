use crate::features::Features;
use crate::model::*;
use crate::util::{
    bounded_contribution, clamp_number, clamp_score_f, compact_freshness_score, js_num, js_round,
    js_to_fixed, locale_number_string, lower, mentions_required_deposit, market_confidence_score,
    normalized_condition_name, shrink_score, smooth_price_score, value_string,
};
use crate::valuation::ValuationResult;
use serde_json::Value;

fn dedup_strings(items: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if !out.iter().any(|existing| existing == &item) {
            out.push(item);
        }
    }
    out
}

fn dedup_static(items: Vec<&'static str>) -> Vec<&'static str> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if !out.contains(&item) { out.push(item); }
    }
    out
}

fn model_number(value: Option<&Value>) -> Option<f64> {
    let v = value?;
    if !crate::features::js_truthy(Some(v)) { return None; }
    let n = js_num(Some(v));
    if n.is_finite() && n != 0.0 { Some(n) } else { None }
}

fn to_fixed(value: f64, digits: usize) -> f64 {
    js_to_fixed(value, digits)
}

pub fn build_relevance_default(feat: &Features, dup: &DupInfo) -> (i64, &'static str, Vec<&'static str>, Vec<&'static str>) {
    let mut flags = dedup_static(feat.rel_flags.clone());
    if dup.count > 1 { flags.push("has_similar_listings"); }
    let score = clamp_score_f(feat.rel_static_raw_score as f64, 0.0, 100.0) as i64;
    (score, feat.rel_type, flags, feat.rel_reasons.clone())
}

pub fn predict_preference(feat: &Features, model: &Value, relevance_score: i64, relevance_flags: &[&'static str]) -> PredictionResult {
    if !crate::features::js_truthy(model.get("example_count")) {
        return PredictionResult {
            preference_score: 50.0,
            confidence: 0.0,
            reliability: None,
            reasons: vec!["No training data yet".to_string()],
        };
    }
    let examples = js_num(model.get("example_count"));
    if !examples.is_finite() || examples == 0.0 {
        return PredictionResult {
            preference_score: 50.0,
            confidence: 0.0,
            reliability: None,
            reasons: vec!["No training data yet".to_string()],
        };
    }
    let static_count = feat.rel_flags.len();
    let extra_flags: Vec<&str> = if relevance_flags.len() > static_count {
        relevance_flags[static_count..].iter().map(|f| *f).collect()
    } else {
        // When static flags were already included in base tokens, any newly
        // available duplicate flag is still appended.
        relevance_flags.iter().filter(|f| !feat.rel_flags.contains(f)).map(|f| *f).collect()
    };
    let seen = feat.base_tokens_with_flags(&extra_flags);
    let mut reasons: Vec<String> = Vec::new();
    let mut token_matches: Vec<(String, f64)> = Vec::new();
    if let Some(weights) = model.get("token_weights").and_then(|v| v.as_object()) {
        for token in &seen {
            if let Some(weight) = model_number(weights.get(token)) {
                token_matches.push((token.clone(), weight));
            }
        }
    }
    token_matches.sort_by(|a, b| {
        b.1.abs().partial_cmp(&a.1.abs()).unwrap_or(std::cmp::Ordering::Equal)
    });
    let top_tokens: Vec<(String, f64)> = token_matches.into_iter().take(10).collect();
    let token_sum: f64 = top_tokens.iter().map(|(_, weight)| *weight).sum();
    let denom = (top_tokens.len().min(8).max(1) as f64).sqrt();
    let mut learned = bounded_contribution(token_sum / denom, 16.0);
    for (token, weight) in top_tokens.iter().take(3) {
        if weight.abs() >= 6.0 {
            let sign = if *weight > 0.0 { "+" } else { "" };
            reasons.push(format!("{} {}{}", token, sign, crate::util::js_number_string(js_round(*weight))));
        }
    }
    if !feat.category.is_empty() || true {
        if let Some(weight) = model.get("category_weights").and_then(|v| v.get(&feat.category)).and_then(|v| model_number(Some(v))) {
            learned += bounded_contribution(weight * 0.8, 8.0);
            let sign = if weight > 0.0 { "+" } else { "" };
            reasons.push(format!("category {}{}", sign, crate::util::js_number_string(js_round(weight))));
        }
    }
    let mut family_sum = 0.0;
    if let Some(weights) = model.get("model_weights").and_then(|v| v.as_object()) {
        for family in &feat.model_families {
            if let Some(weight) = model_number(weights.get(family)) {
                family_sum += weight * 1.1;
                let sign = if weight > 0.0 { "+" } else { "" };
                reasons.push(format!("model {} {}{}", family, sign, crate::util::js_number_string(js_round(weight))));
            }
        }
    }
    if family_sum != 0.0 { learned += bounded_contribution(family_sum, 14.0); }
    let mut issue_sum = 0.0;
    if let Some(weights) = model.get("issue_weights").and_then(|v| v.as_object()) {
        for flag in relevance_flags {
            if let Some(weight) = model_number(weights.get(*flag)) {
                issue_sum += weight * 1.2;
                if weight.abs() >= 5.0 {
                    let sign = if weight > 0.0 { "+" } else { "" };
                    reasons.push(format!("{} {}{}", flag, sign, crate::util::js_number_string(js_round(weight))));
                }
            }
        }
    }
    if issue_sum != 0.0 { learned += bounded_contribution(issue_sum, 16.0); }
    if !feat.seller_id.is_empty() {
        if let Some(weight) = model.get("seller_weights").and_then(|v| v.get(&feat.seller_id)).and_then(|v| model_number(Some(v))) {
            learned += bounded_contribution(weight, 8.0);
            let sign = if weight > 0.0 { "+" } else { "" };
            reasons.push(format!("seller {}{}", sign, crate::util::js_number_string(js_round(weight))));
        }
    }
    let reliability_raw = 0.55 + 0.45 * (examples / 20.0).min(1.0);
    let mut score = 50.0 + learned * reliability_raw;
    let relevance_score_num = relevance_score as f64;
    if relevance_score_num < 45.0 {
        score -= 18.0;
        reasons.push(format!("relevance {}/100", crate::util::js_number_string(relevance_score_num)));
    } else if relevance_score_num >= 85.0 {
        score += 5.0;
    }
    let preference_score = js_round(score.max(0.0).min(100.0));
    let confidence = (examples / 30.0).min(1.0);
    let reliability = to_fixed(reliability_raw, 3);
    reasons.truncate(7);
    PredictionResult {
        preference_score,
        confidence,
        reliability: Some(reliability),
        reasons,
    }
}

pub fn classify_listing(feat: &Features, filters: &[FilterRecord], sellers: &[SellerRecord], config: &Value) -> ClassificationResult {
    let mut reasons: Vec<String> = Vec::new();
    if let Some(blocked) = sellers.iter().find(|seller| seller.seller_id == feat.seller_id) {
        let reason = if !blocked.reason.is_empty() { blocked.reason.clone() } else { blocked.seller_name.clone() };
        reasons.push(format!("Blocked seller: {}", reason));
        return ClassificationResult { post_type: "SELLER_BLOCKED", is_filtered: true, spam_score: 100.0, reasons: dedup_strings(reasons) };
    }
    let phrase_matches: Vec<&FilterRecord> = feat.filter_matches.iter().filter_map(|idx| filters.get(*idx as usize)).collect();
    for matched in &phrase_matches {
        let reason_part = if matched.reason.is_empty() { matched.filter_type.as_str() } else { matched.reason.as_str() };
        reasons.push(format!("{}: {}", matched.phrase, reason_part));
    }
    if feat.wtb_title_prefix || feat.wtb_service {
        reasons.push("WTB/buyback/service language".to_string());
        return ClassificationResult { post_type: "WTB", is_filtered: true, spam_score: 98.0, reasons: dedup_strings(reasons) };
    }
    if feat.looking_for {
        reasons.push("Looking-for language".to_string());
        return ClassificationResult { post_type: "WTF", is_filtered: true, spam_score: 90.0, reasons: dedup_strings(reasons) };
    }
    if feat.offplatform_spam {
        reasons.push("Off-platform payment/contact spam pattern".to_string());
        return ClassificationResult { post_type: "SPAM", is_filtered: true, spam_score: 95.0, reasons: dedup_strings(reasons) };
    }
    let spam_matches = phrase_matches.iter().filter(|m| m.filter_type == "spam_keyword").count();
    if spam_matches > 0 || feat.suspicious_shape {
        if feat.suspicious_shape { reasons.push("Suspicious text or seller pattern".to_string()); }
        let score = (70.0 + spam_matches as f64 * 10.0).min(100.0);
        return ClassificationResult { post_type: "SPAM", is_filtered: true, spam_score: score, reasons: dedup_strings(reasons) };
    }
    let bad_pricer_enabled = config.get("badPricer").and_then(|v| v.get("enabled")).map(|v| crate::features::js_truthy(Some(v))).unwrap_or(false);
    if bad_pricer_enabled {
        let mut bad_reasons: Vec<String> = Vec::new();
        for matched in phrase_matches.iter().filter(|m| m.filter_type == "bad_pricer") {
            bad_reasons.push(format!("Bad pricer phrase: {}", matched.phrase));
        }
        let bait = config.get("badPricer").and_then(|v| v.get("baitPrices")).and_then(|v| v.as_array());
        if let Some(items) = bait {
            if items.iter().any(|item| js_num(Some(item)) == feat.price) {
                bad_reasons.push(format!("Bait or placeholder price: ${}", crate::util::js_number_string(feat.price)));
            }
        }
        if !bad_reasons.is_empty() {
            let mut all = reasons;
            all.extend(bad_reasons.iter().cloned());
            let score = (65.0 + bad_reasons.len() as f64 * 10.0).min(100.0);
            return ClassificationResult { post_type: "BAD_PRICER", is_filtered: true, spam_score: score, reasons: dedup_strings(all) };
        }
    }
    if !(feat.price > 0.0) {
        return ClassificationResult { post_type: "UNKNOWN", is_filtered: true, spam_score: 50.0, reasons: vec!["Missing usable price".to_string()] };
    }
    ClassificationResult { post_type: "WTS", is_filtered: false, spam_score: 0.0, reasons: dedup_strings(reasons) }
}

const REFINED_RATINGS: [&str; 17] = [
    "great_deal", "good_deal", "fair_deal", "bad_deal", "overpriced", "duplicate_listing", "bundle_mixed",
    "accessory_only", "wrong_category", "irrelevant", "wtb_service", "skip", "spam", "bad_pricer", "bought",
    "not_spam", "unmarked",
];

fn normalize_refined_rating(rating: &str) -> String {
    let value = rating.trim().to_lowercase();
    if value == "good" { return "good_deal".to_string(); }
    if value == "skip" { return "irrelevant".to_string(); }
    if REFINED_RATINGS.contains(&value.as_str()) { value } else { String::new() }
}

fn label_training_polarity(rating: &str) -> i32 {
    let normalized = normalize_refined_rating(rating);
    match normalized.as_str() {
        "great_deal" | "good_deal" | "fair_deal" | "bought" | "not_spam" => 1,
        "bad_deal" | "overpriced" | "duplicate_listing" | "bundle_mixed" | "accessory_only" | "wrong_category"
        | "irrelevant" | "wtb_service" | "spam" | "bad_pricer" => -1,
        _ => 0,
    }
}

pub fn apply_training_overrides(
    base: &ClassificationResult,
    label: Option<&LabelRecord>,
    prediction: &PredictionResult,
    model: &Value,
) -> ClassificationResult {
    let rating = label.map(|l| l.user_rating.as_str()).unwrap_or("");
    let polarity = label_training_polarity(rating);
    if polarity > 0 {
        let mut reasons = vec!["User trained as good".to_string()];
        reasons.extend(base.reasons.iter().cloned());
        return ClassificationResult { post_type: "WTS", is_filtered: false, spam_score: 0.0, reasons };
    }
    if rating == "spam" || rating == "bad_pricer" {
        let mut reasons = vec![format!("User trained as {}", rating.replace('_', " "))];
        reasons.extend(base.reasons.iter().cloned());
        return ClassificationResult {
            post_type: if rating == "spam" { "SPAM" } else { "BAD_PRICER" },
            is_filtered: true,
            spam_score: 100.0,
            reasons,
        };
    }
    if rating == "bad_deal" {
        let mut reasons = vec!["User trained as bad deal".to_string()];
        reasons.extend(base.reasons.iter().cloned());
        return ClassificationResult { post_type: "BAD_DEAL", is_filtered: false, spam_score: 0.0, reasons };
    }
    if rating == "skip" {
        let mut reasons = vec!["User trained as skip".to_string()];
        reasons.extend(base.reasons.iter().cloned());
        return ClassificationResult {
            post_type: "LEARNED_SKIP",
            is_filtered: true,
            spam_score: base.spam_score.max(75.0),
            reasons,
        };
    }
    let examples = js_num(model.get("example_count"));
    if !base.is_filtered && examples.is_finite() && examples >= 5.0 && prediction.preference_score <= 18.0 && prediction.confidence >= 0.25 {
        let mut reasons = vec![format!("Learned low preference ({}/100)", crate::util::js_number_string(prediction.preference_score))];
        reasons.extend(prediction.reasons.iter().cloned());
        reasons.extend(base.reasons.iter().cloned());
        return ClassificationResult { post_type: "LEARNED_SKIP", is_filtered: true, spam_score: 70.0, reasons };
    }
    base.clone()
}

pub fn score_listing_risk(
    feat: &Features,
    valuation: &ValuationResult,
    dup: &DupInfo,
    filters: &[FilterRecord],
    now_ms: i64,
) -> RiskResult {
    let mut reasons: Vec<String> = Vec::new();
    let mut risk_score = 0.0f64;
    let price = if feat.price.is_finite() { feat.price } else { 0.0 };
    if feat.price_placeholder || price <= 0.0 {
        risk_score += 28.0;
        reasons.push(format!("Placeholder price S${}", locale_number_string(price)));
    }
    let median = if valuation.supported { valuation.asking_price_estimate.unwrap_or(0.0) } else { 0.0 };
    let price_ratio = if median > 0.0 && price > 0.0 { Some(price / median) } else { None };
    let delta = if median > 0.0 && price > 0.0 { Some(((price - median) / median) * 100.0) } else { None };
    if let (Some(ratio), Some(delta)) = (price_ratio, delta) {
        if median > 0.0 && price > 0.0 {
            if ratio <= 0.3 {
                risk_score += 34.0;
                reasons.push(format!("{}% below market median", crate::util::js_number_string(delta.abs())));
            } else if ratio <= 0.45 {
                risk_score += 22.0;
                reasons.push(format!("{}% below market median", crate::util::js_number_string(delta.abs())));
            } else if ratio <= 0.6 {
                risk_score += 10.0;
                reasons.push("Unusually low vs market median".to_string());
            }
        }
    }
    for keyword_reason in &feat.risk_keyword_reasons {
        risk_score += 14.0;
        reasons.push((*keyword_reason).to_string());
    }
    for filter in filters {
        if matches!(filter.filter_type.as_str(), "blacklist" | "spam_keyword" | "bad_pricer") {
            let phrase = filter.phrase.trim().to_lowercase();
            if !phrase.is_empty() && feat.full_text_lower.contains(&phrase) {
                risk_score += 8.0;
                reasons.push(format!("Configured risky keyword: {}", phrase));
            }
        }
    }
    if feat.desc_collapsed_len == 0 {
        risk_score += 16.0;
        reasons.push("Missing description".to_string());
    } else if feat.desc_collapsed_len < 35 {
        risk_score += 10.0;
        reasons.push("Very short description".to_string());
    }
    if !feat.has_listing_images {
        risk_score += 12.0;
        reasons.push("Missing listing images".to_string());
    }
    risk_score += feat.seller_risk_base_penalty;
    for reason in &feat.seller_risk_base_reasons { reasons.push((*reason).to_string()); }
    if let Some(created) = feat.seller_created_ms {
        if (now_ms - created) < 30 * 24 * 60 * 60 * 1000 {
            risk_score += 12.0;
            reasons.push("Seller account appears new".to_string());
        }
    }
    if dup.count > 1 {
        let penalty = if dup.secondary { 16.0 } else { 8.0 };
        risk_score += penalty;
        reasons.push(if dup.secondary { "Likely repost/duplicate secondary listing".to_string() } else { "Similar duplicate listings detected".to_string() });
    }
    let risk_level = if risk_score >= 55.0 { "high" } else if risk_score >= 25.0 { "medium" } else { "low" };
    let mut deduped = dedup_strings(reasons);
    deduped.truncate(8);
    RiskResult {
        risk_score: js_round(risk_score.max(0.0).min(100.0)),
        raw_score: risk_score,
        risk_reasons: deduped,
        risk_level,
    }
}

fn config_positive_category_median(config: &Value, key: &str) -> f64 {
    let value = config.get("categoryMedians").and_then(|v| v.get(key));
    match value {
        Some(v) => {
            let n = js_num(Some(v));
            if n.is_finite() && n > 0.0 { n } else { 0.0 }
        }
        None => 0.0,
    }
}

pub struct MarketReference {
    pub median: f64,
    pub source: &'static str,
    pub tier: &'static str,
    pub sample_size: f64,
    pub seller_count: f64,
    pub oldest_days: Option<f64>,
    pub spread_ratio: Option<f64>,
    pub supported: bool,
    pub confidence: f64,
}

pub fn resolve_market_reference(feat: &Features, valuation: &ValuationResult, config: &Value) -> MarketReference {
    let mut median = 0.0f64;
    let mut source = "none";
    let mut tier = "none";
    let mut sample_size = 0.0f64;
    let mut seller_count = 0.0f64;
    let mut oldest_days: Option<f64> = None;
    let mut spread_ratio: Option<f64> = None;
    let mut supported = false;
    let market_median = if valuation.supported { valuation.asking_price_estimate } else { None };
    if let Some(m) = market_median.filter(|v| *v > 0.0) {
        median = m;
        source = "market_median";
    } else if let Some(estimate) = valuation.asking_price_estimate.filter(|v| *v > 0.0) {
        median = estimate;
        source = "valuation";
    } else {
        let raw_key = if feat.category.is_empty() { "general".to_string() } else { feat.category.trim().to_lowercase() };
        let inferred_raw = feat.infer_precise_category(&raw_key);
        let inferred_key = inferred_raw.trim().to_lowercase();
        let mut configured = config_positive_category_median(config, &inferred_key);
        if configured <= 0.0 && inferred_key != raw_key {
            configured = config_positive_category_median(config, &raw_key);
        }
        if configured > 0.0 {
            median = configured;
            source = "category_config";
            tier = "category";
            sample_size = 2.0;
            seller_count = 1.0;
        }
    }
    if median > 0.0 {
        let meta_sample = if valuation.comparable_count > 0 { Some(valuation.comparable_count as f64) } else { None };
        let meta_seller = if valuation.independent_seller_count > 0 { Some(valuation.independent_seller_count as f64) } else { None };
        let meta_oldest = valuation.oldest_comparable_days.map(|v| v as f64);
        let meta_spread = valuation.spread_ratio;
        if let Some(v) = meta_sample { sample_size = v; }
        if let Some(v) = meta_seller { seller_count = v; }
        if let Some(v) = meta_oldest { oldest_days = Some(v); }
        if let Some(v) = meta_spread { spread_ratio = Some(v); }
        if spread_ratio.is_none() {
            if let Some((low, high)) = valuation.comparable_range {
                if low.is_finite() && high.is_finite() && high >= low {
                    spread_ratio = Some((((high - low) / (2.0 * median)).max(0.0)));
                }
            }
        }
        supported = valuation.supported;
        let metadata_tier = if !valuation.comparable_tier.is_empty() { valuation.comparable_tier } else { "none" };
        if metadata_tier != "none" {
            tier = metadata_tier;
        } else if supported {
            tier = "product";
        } else if source == "market_category_context" || source == "category_config" {
            tier = "category";
        } else if sample_size > 0.0 {
            tier = "cohort";
        } else {
            tier = if source == "market_median" { "product" } else { "cohort" };
        }
        if source == "market_median" {
            if sample_size == 0.0 { sample_size = 5.0; }
            if seller_count == 0.0 { seller_count = 3.0; }
            if !supported && sample_size == 5.0 && metadata_tier == "none" { tier = "product"; }
        } else if source == "valuation" {
            if sample_size == 0.0 { sample_size = 4.0; }
            if seller_count == 0.0 { seller_count = 2.0; }
        } else if source == "market_reference_median" {
            if tier.is_empty() || tier == "none" { tier = "cohort"; }
            if sample_size == 0.0 { sample_size = 5.0; }
            if seller_count == 0.0 { seller_count = 3.0; }
        } else if source == "market_category_context" || source == "category_config" {
            tier = "category";
        }
    }
    let (confidence, _) = if median > 0.0 {
        market_confidence_score(sample_size, Some(seller_count), oldest_days, spread_ratio, tier, supported)
    } else { (0.0, "none") };
    MarketReference { median, source, tier, sample_size, seller_count, oldest_days, spread_ratio, supported, confidence }
}

pub fn economics_score(price: f64, valuation: &ValuationResult, market_confidence: f64) -> (f64, Vec<String>, bool) {
    let numeric_price = if price.is_finite() { price } else { 0.0 };
    let estimate = valuation.asking_price_estimate.unwrap_or(0.0);
    if !(numeric_price > 0.0) || !(estimate > 0.0) {
        let score = if valuation.supported { 45.0 } else { 40.0 };
        return (score, Vec::new(), false);
    }
    let savings = match valuation.buying_savings_ratio {
        Some(v) if v.is_finite() => v,
        _ => 0.0,
    };
    let required = (if valuation.required_savings_ratio != 0.0 { valuation.required_savings_ratio } else { 0.15 }).max(0.05);
    let discount = if savings >= 0.0 {
        (55.0 + 110.0 * savings).max(0.0).min(100.0)
    } else {
        (50.0 + 120.0 * savings).max(0.0).min(100.0)
    };
    let return_value = valuation.resale_return.unwrap_or(0.0);
    let profit_value = valuation.resale_profit.unwrap_or(0.0);
    let buying_eligible = valuation.buying_eligible;
    let resale_eligible = valuation.resale_eligible;
    let supported = valuation.supported;
    let mut score = discount;
    if buying_eligible {
        score = score.max(0.0).min(100.0).max(74.0) + 6.0;
    } else if resale_eligible {
        score = score.max(0.0).min(100.0).max(70.0) + 4.0;
    } else {
        if return_value.is_finite() {
            score += if return_value >= 0.0 { (return_value * 28.0).min(8.0) } else { (return_value * 45.0).max(-18.0) };
        }
        if profit_value.is_finite() && profit_value < 0.0 { score -= 8.0; }
    }
    if !supported {
        score = shrink_score(score, market_confidence.min(60.0), 45.0, 0.25);
    }
    if !valuation.risk_flags.is_empty() { score -= 20.0; }
    score = score.max(0.0).min(100.0);
    let mut reasons = Vec::new();
    if savings != 0.0 {
        let direction = if savings > 0.0 { "below" } else { "above" };
        let pct = js_round((savings * 100.0).abs()) as i64;
        let req_pct = js_round(required * 100.0) as i64;
        reasons.push(format!("{}% {} reference median (needs {}%)", pct, direction, req_pct));
    }
    if buying_eligible { reasons.push("Passes buying savings threshold".to_string()); }
    else if resale_eligible { reasons.push("Passes resale profit threshold".to_string()); }
    if resale_eligible {
        let profit_rounded = js_round(profit_value);
        reasons.push(format!("Estimated resale profit S${}", locale_number_string(profit_rounded)));
    }
    (clamp_score_f(score, 0.0, 100.0), reasons, buying_eligible || resale_eligible)
}

pub struct ScoreComputation {
    pub core: ScoreCore,
    pub economics_reasons: Vec<String>,
    pub deal_reasons: Vec<String>,
    pub base_is_deal: bool,
}

pub fn score_deal(
    feat: &Features,
    valuation: &ValuationResult,
    prediction: &PredictionResult,
    dup: &DupInfo,
    config: &Value,
    now_ms: i64,
) -> ScoreComputation {
    let price = if feat.price.is_finite() { feat.price } else { 0.0 };
    let reference = resolve_market_reference(feat, valuation, config);
    let median = reference.median;
    let market_confidence = reference.confidence;
    let price_ratio = if median > 0.0 && price > 0.0 { Some(price / median) } else { None };
    let accessory = feat.accessory;
    let bundle = feat.bundle;
    let product_image_score = feat.image_quality_score;
    let raw_price_score = price_ratio.and_then(smooth_price_score);
    let mut price_score = 32.0f64;
    if let (Some(raw), true) = (raw_price_score, market_confidence > 0.0) {
        let shrink_floor = if reference.source == "category_config" { 0.12 } else { 0.3 };
        price_score = shrink_score(raw, market_confidence, 50.0, shrink_floor);
    }
    if accessory { price_score = price_score.min(62.0); }
    if bundle { price_score = price_score.min(72.0); }
    if price <= 15.0 && !bundle { price_score = price_score.min(55.0); }
    price_score = clamp_number(price_score, 0.0, 100.0);

    let condition_score_value = feat.condition_score;
    let seller_score = feat.seller_trust_score;
    let age_hours = feat.age_hours(now_ms);
    let age_score = compact_freshness_score(Some(age_hours));
    let preference = prediction.preference_score;
    let preference_score = clamp_number(preference, 0.0, 100.0);
    let detail_score = feat.detail_score;
    let (economics, economics_reasons, _economics_eligible) = economics_score(price, valuation, market_confidence);
    let economics_score_value = economics;

    let mut confidence_raw = 0.0f64;
    if price > 0.0 && !feat.price_placeholder { confidence_raw += 12.0; }
    if median > 0.0 { confidence_raw += clamp_number(market_confidence * 0.28, 0.0, 28.0); }
    if product_image_score >= 70.0 { confidence_raw += 16.0; }
    else if product_image_score >= 45.0 { confidence_raw += 9.0; }
    if feat.desc_trim_len >= 80 { confidence_raw += 14.0; }
    else if feat.desc_trim_len >= 25 { confidence_raw += 8.0; }
    if !feat.location_resolved.is_empty() { confidence_raw += 7.0; }
    if !feat.seller_url.is_empty() || !feat.seller_id.is_empty() || !feat.seller_name.is_empty() || feat.seller_rating > 0.0 { confidence_raw += 6.0; }
    if feat.condition_norm != "unknown" { confidence_raw += 5.0; }
    if feat.variations_count > 0 { confidence_raw += 3.0; }
    let confidence = clamp_score_f(confidence_raw, 0.0, 100.0);

    let mut risk_penalty = 0.0f64;
    if feat.no_nego { risk_penalty += 8.0; }
    if feat.damaged { risk_penalty += 18.0; }
    if feat.deposit || feat.preorder { risk_penalty += 12.0; }
    if feat.wtb_service { risk_penalty += 30.0; }
    if feat.offplatform_spam { risk_penalty += 30.0; }
    if feat.price_placeholder { risk_penalty += 20.0; }
    if accessory { risk_penalty += 15.0; }
    if bundle { risk_penalty += 7.0; }
    if product_image_score < 45.0 { risk_penalty += 16.0; }
    if confidence < 45.0 { risk_penalty += 14.0; }
    if median > 0.0 && price_ratio.map(|r| r < 0.35).unwrap_or(false) && !bundle { risk_penalty += 10.0; }
    if feat.desc_trim_len < 25 { risk_penalty += 8.0; }
    if dup.count > 1 { risk_penalty += if dup.secondary { 12.0 } else { 5.0 }; }
    if median > 0.0 && market_confidence < 40.0 { risk_penalty += 6.0; }
    let bad_deal_penalty = if preference_score < 35.0 { (35.0 - preference_score) * 0.75 } else { 0.0 };

    let base_score =
        price_score * 0.38
        + condition_score_value * 0.1
        + seller_score * 0.08
        + age_score * 0.06
        + preference_score * 0.1
        + detail_score * 0.08
        + product_image_score * 0.06
        + economics_score_value * 0.14;
    let confidence_adjustment = if confidence >= 70.0 { 2.0 } else if confidence >= 55.0 { 0.0 } else if confidence >= 40.0 { -4.0 } else { -9.0 };
    let score = clamp_score_f(base_score + confidence_adjustment - bad_deal_penalty - risk_penalty, 0.0, 100.0);
    let estimated_negotiation_price = if !(price > 0.0) {
        0.0
    } else if !age_hours.is_finite() {
        f64::NAN
    } else {
        let age_flexibility = 0.05 + 0.09 * (1.0 - (-(age_hours.max(0.0)) / 240.0).exp());
        let above_market = if median > 0.0 && price > median { 0.02 } else { 0.0 };
        let discount = if feat.no_nego {
            (age_flexibility * 0.3).min(0.03)
        } else {
            (age_flexibility + above_market).min(0.16)
        };
        js_round(price * (1.0 - discount))
    };
    let suspicious_low = median > 0.0 && price_ratio.map(|r| r < 0.4).unwrap_or(false) && !bundle;
    let reliable_market = median > 0.0 && market_confidence >= 40.0;
    let deal_threshold = {
        let raw = config.get("dealThreshold");
        match raw {
            Some(v) if crate::features::js_truthy(Some(v)) => {
                let n = js_num(Some(v));
                if n.is_finite() { n } else { 70.0 }
            }
            _ => 70.0,
        }
    };
    let base_is_deal = score >= deal_threshold
        && confidence >= 50.0
        && risk_penalty < 35.0
        && !accessory
        && product_image_score >= 45.0
        && reliable_market
        && (!suspicious_low || confidence >= 65.0);

    let mut risk_flags: Vec<&'static str> = Vec::new();
    if accessory { risk_flags.push("accessory_or_upgrade_part"); }
    if bundle { risk_flags.push("bundle_or_parts_lot"); }
    if product_image_score < 45.0 { risk_flags.push("weak_or_profile_only_images"); }
    if confidence < 50.0 { risk_flags.push("low_data_confidence"); }
    if !(median > 0.0) { risk_flags.push("no_reference_median"); }
    else if market_confidence < 40.0 { risk_flags.push("low_market_confidence"); }
    if median > 0.0 && price_ratio.map(|r| r < 0.35).unwrap_or(false) { risk_flags.push("too_far_below_market_verify"); }
    if feat.desc_trim_len < 25 { risk_flags.push("thin_description"); }
    if feat.wtb_service { risk_flags.push("wtb_or_service_language"); }
    if feat.deposit { risk_flags.push("deposit_requested"); }
    if dup.count > 1 {
        risk_flags.push(if dup.secondary { "duplicate_repost" } else { "similar_listings_detected" });
    }

    let mut reasons: Vec<String> = Vec::new();
    if !(median > 0.0) {
        reasons.push("No reliable market reference".to_string());
    } else {
        let delta = price_ratio.map(|r| js_round((r - 1.0) * 100.0)).unwrap_or(0.0);
        let direction = if delta <= 0.0 {
            format!("{}% below", crate::util::js_number_string(delta.abs()))
        } else {
            format!("{}% above", crate::util::js_number_string(delta))
        };
        reasons.push(format!(
            "Market reference S${} ({} , confidence {})",
            js_round(median) as i64,
            direction,
            js_round(market_confidence) as i64
        ).replace(" ,", ","));
    }
    if accessory { reasons.push("Accessory/upgrade part capped".to_string()); }
    if bundle { reasons.push("Bundle/parts lot adjusted".to_string()); }
    if product_image_score < 45.0 { reasons.push("Weak or profile-only images".to_string()); }
    if market_confidence > 0.0 && market_confidence < 40.0 { reasons.push("Low market evidence confidence".to_string()); }
    for reason in economics_reasons.iter().take(2) { reasons.push(reason.clone()); }
    if confidence < 50.0 {
        reasons.push(format!("Low data confidence ({}/100)", js_round(confidence) as i64));
    }
    let critical_order = ["duplicate_repost", "deposit_requested", "too_far_below_market_verify", "wtb_or_service_language"];
    let critical_flags: Vec<&str> = critical_order.iter().filter(|flag| risk_flags.contains(flag)).map(|f| *f).collect();
    if !critical_flags.is_empty() {
        reasons.push(format!("Risk flags: {}", critical_flags.iter().take(3).cloned().collect::<Vec<_>>().join(", ")));
    }
    if let Some(first_seller_reason) = feat.seller_trust_reasons.first() {
        if !lower(first_seller_reason).contains("unknown") {
            reasons.push((*first_seller_reason).to_string());
        }
    }
    let mut deal_reasons = dedup_strings(reasons);
    deal_reasons.truncate(8);

    let penalty = js_round(bad_deal_penalty + risk_penalty);
    let price_vs_median = if median > 0.0 && price > 0.0 { Some(js_round(((price - median) / median) * 100.0)) } else { None };
    let trend = if median > 0.0 {
        match price_ratio {
            Some(r) if r < 0.98 => "down",
            Some(r) if r > 1.02 => "up",
            _ => "flat",
        }
    } else { "flat" };

    let core = ScoreCore {
        deal_score: score,
        is_deal: base_is_deal,
        price_score: js_round(price_score),
        seller_score: js_round(seller_score),
        age_score: js_round(age_score),
        preference_score: js_round(preference_score),
        detail_score: js_round(detail_score),
        image_score: js_round(product_image_score),
        condition_score: js_round(condition_score_value),
        economics_score: js_round(economics_score_value),
        confidence_score: js_round(confidence),
        market_confidence,
        market_reference_median: if median > 0.0 { Some(median) } else { None },
        market_reference_source: reference.source,
        market_evidence_tier: reference.tier,
        penalty,
        estimated_negotiation_price,
        price_vs_median,
        trend_direction: trend,
        risk_flags,
        base_score: js_round(base_score),
        confidence_adjustment,
        bad_deal_penalty: js_round(bad_deal_penalty),
        risk_penalty: js_round(risk_penalty),
        buying_eligible: valuation.buying_eligible,
    };
    ScoreComputation { core, economics_reasons, deal_reasons, base_is_deal }
}

pub fn compute_default_derived(
    feat: &Features,
    dup: DupInfo,
    valuation: &ValuationResult,
    labels_by_listing: &rustc_hash::FxHashMap<i64, LabelRecord>,
    filters: &[FilterRecord],
    sellers: &[SellerRecord],
    config: &Value,
    model: &Value,
    now_ms: i64,
) -> Derived {
    let (relevance_score, relevance_type, relevance_flags, relevance_reasons) = build_relevance_default(feat, &dup);
    let prediction = predict_preference(feat, model, relevance_score, &relevance_flags);
    let base_classification = classify_listing(feat, filters, sellers, config);
    let classification = apply_training_overrides(&base_classification, labels_by_listing.get(&feat.id), &prediction, model);
    let mut valuation_final = valuation.clone();
    let risk = score_listing_risk(feat, &valuation_final, &dup, filters, now_ms);
    if classification.is_filtered {
        valuation_final.risk_flags.push("classification_filtered");
        valuation_final.buying_eligible = false;
        valuation_final.resale_eligible = false;
    }
    if risk.risk_level == "high" {
        valuation_final.risk_flags.push("high_listing_risk");
        valuation_final.buying_eligible = false;
        valuation_final.resale_eligible = false;
    }
    let market_delta = if let (Some(estimate), true) = (valuation_final.asking_price_estimate, feat.price != 0.0 && feat.price.is_finite()) {
        if estimate != 0.0 { Some(js_round(((feat.price - estimate) / estimate) * 100.0)) } else { None }
    } else { None };
    let market_rating = if !valuation_final.supported {
        "unknown"
    } else if market_delta.map(|d| d <= -20.0).unwrap_or(false) {
        "great"
    } else if market_delta.map(|d| d >= 35.0).unwrap_or(false) {
        "overpriced"
    } else { "fair" };

    let mut score = None;
    if !classification.is_filtered {
        let comp = score_deal(feat, &valuation_final, &prediction, &dup, config, now_ms);
        let mut core = comp.core;
        let valuation_enabled = config.get("valuation").and_then(|v| v.get("mode")).and_then(|v| v.as_str()) != Some("shadow");
        core.is_deal = !classification.is_filtered
            && risk.risk_level != "high"
            && valuation_final.risk_flags.is_empty()
            && comp.base_is_deal
            && !core.risk_flags.contains(&"duplicate_repost")
            && (if valuation_enabled { valuation_final.buying_eligible } else { true });
        score = Some(core);
    }
    Derived {
        dup,
        valuation: valuation_final,
        prediction,
        classification,
        risk,
        relevance_score,
        relevance_type,
        relevance_flags,
        relevance_reasons,
        market_delta,
        market_rating,
        score,
    }
}
