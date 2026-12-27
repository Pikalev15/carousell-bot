use crate::features::{field_f64, Features};
use crate::model::{DupGroup, DupInfo};
use crate::util::{js_round, market_confidence_score};
use rustc_hash::FxHashMap;
use serde_json::Value;
use std::cmp::Ordering;

#[derive(Clone)]
pub struct ValuationResult {
    pub asking_price_estimate: Option<f64>,
    pub comparable_range: Option<(f64, f64)>,
    pub comparable_count: usize,
    pub independent_seller_count: usize,
    pub oldest_comparable_days: Option<i64>,
    pub confidence: &'static str,
    pub confidence_score: f64,
    pub spread_ratio: Option<f64>,
    pub comparable_tier: &'static str,
    pub comparable_source: Option<String>,
    pub category_fallback: bool,
    pub supported: bool,
    pub buying_eligible: bool,
    pub buying_savings_ratio: Option<f64>,
    pub required_savings_ratio: f64,
    pub price_feedback_count: f64,
    pub risk_flags: Vec<&'static str>,
    pub resale_estimated: Option<f64>,
    pub resale_costs: f64,
    pub resale_profit: Option<f64>,
    pub resale_return: Option<f64>,
    pub resale_eligible: bool,
}

impl ValuationResult {
    pub fn empty() -> Self {
        Self {
            asking_price_estimate: None,
            comparable_range: None,
            comparable_count: 0,
            independent_seller_count: 0,
            oldest_comparable_days: None,
            confidence: "none",
            confidence_score: 0.0,
            spread_ratio: None,
            comparable_tier: "none",
            comparable_source: None,
            category_fallback: false,
            supported: false,
            buying_eligible: false,
            buying_savings_ratio: None,
            required_savings_ratio: 0.15,
            price_feedback_count: 0.0,
            risk_flags: Vec::new(),
            resale_estimated: None,
            resale_costs: 10.0,
            resale_profit: None,
            resale_return: None,
            resale_eligible: false,
        }
    }
}

#[derive(Clone)]
struct BucketEntry {
    group: DupGroup,
    seller: String,
    price: f64,
    date: i64,
}

struct PreparedBucket {
    by_price: Vec<BucketEntry>,
    seller_order: Vec<String>,
    seller_prices: FxHashMap<String, Vec<f64>>,
    seller_entries: FxHashMap<String, Vec<BucketEntry>>,
    by_group: FxHashMap<DupGroup, BucketEntry>,
    oldest_by_seller: Vec<BucketEntry>,
    second_oldest_by_seller: FxHashMap<String, BucketEntry>,
    spread_ratio: f64,
    entries_len: usize,
}

impl PreparedBucket {
    fn from_entries(entries: Vec<BucketEntry>) -> Self {
        let entries_len = entries.len();
        let mut by_price = entries.clone();
        by_price.sort_by(|a, b| a.price.partial_cmp(&b.price).unwrap_or(Ordering::Equal));
        let mut seller_order: Vec<String> = Vec::new();
        let mut seller_prices: FxHashMap<String, Vec<f64>> = FxHashMap::default();
        let mut seller_entries: FxHashMap<String, Vec<BucketEntry>> = FxHashMap::default();
        let mut by_group: FxHashMap<DupGroup, BucketEntry> = FxHashMap::default();
        for entry in entries {
            if !seller_prices.contains_key(&entry.seller) {
                seller_order.push(entry.seller.clone());
                seller_prices.insert(entry.seller.clone(), Vec::new());
                seller_entries.insert(entry.seller.clone(), Vec::new());
            }
            seller_prices.get_mut(&entry.seller).unwrap().push(entry.price);
            seller_entries.get_mut(&entry.seller).unwrap().push(entry.clone());
            by_group.entry(entry.group).or_insert(entry);
        }
        for prices in seller_prices.values_mut() {
            prices.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
        }
        let mut oldest_by_seller: Vec<BucketEntry> = Vec::new();
        let mut second_oldest_by_seller: FxHashMap<String, BucketEntry> = FxHashMap::default();
        for seller in &seller_order {
            let list = seller_entries.get_mut(seller).unwrap();
            list.sort_by(|a, b| a.date.cmp(&b.date));
            if let Some(first) = list.get(0) {
                oldest_by_seller.push(first.clone());
            }
            if let Some(second) = list.get(1) {
                second_oldest_by_seller.insert(seller.clone(), second.clone());
            }
        }
        oldest_by_seller.sort_by(|a, b| a.date.cmp(&b.date));
        let prices: Vec<f64> = by_price.iter().map(|entry| entry.price).collect();
        let spread_ratio = spread_ratio_for_sorted_values(&prices);
        Self {
            by_price,
            seller_order,
            seller_prices,
            seller_entries,
            by_group,
            oldest_by_seller,
            second_oldest_by_seller,
            spread_ratio,
            entries_len,
        }
    }
}

struct BucketStats {
    count: usize,
    seller_count: usize,
    median: Option<f64>,
    low: Option<f64>,
    high: Option<f64>,
    oldest_date: Option<i64>,
    spread_ratio: f64,
}

struct Candidate {
    supported: bool,
    confidence_score: f64,
    count: usize,
    seller_count: usize,
    median: Option<f64>,
    low: Option<f64>,
    high: Option<f64>,
    oldest_date: Option<i64>,
    spread_ratio: f64,
    tier: &'static str,
    key: Option<String>,
}

impl Candidate {
    fn empty(tier: &'static str, key: Option<String>) -> Self {
        Self {
            supported: false,
            confidence_score: 0.0,
            count: 0,
            seller_count: 0,
            median: None,
            low: None,
            high: None,
            oldest_date: None,
            spread_ratio: 0.0,
            tier,
            key,
        }
    }
}

pub struct ValuationIndex {
    prepared: FxHashMap<String, PreparedBucket>,
    category_prepared: FxHashMap<String, PreparedBucket>,
    now_ms: i64,
    resale_costs: f64,
    min_profit: f64,
    min_return: f64,
    price_feedback: Value,
}

fn count_at_most_entries(sorted: &[BucketEntry], value: f64) -> usize {
    let mut low = 0usize;
    let mut high = sorted.len();
    while low < high {
        let mid = (low + high) / 2;
        if sorted[mid].price <= value { low = mid + 1; } else { high = mid; }
    }
    low
}

fn count_at_most_numbers(sorted: &[f64], value: f64) -> usize {
    let mut low = 0usize;
    let mut high = sorted.len();
    while low < high {
        let mid = (low + high) / 2;
        if sorted[mid] <= value { low = mid + 1; } else { high = mid; }
    }
    low
}

impl PreparedBucket {
    fn stats_for(&self, own_seller: &str, own_group: &DupGroup) -> BucketStats {
        let seller_entries = self.seller_prices.get(own_seller);
        let seller_len = seller_entries.map(|v| v.len()).unwrap_or(0);
        let own_group_entry = self.by_group.get(own_group);
        let excludes_group_separately = own_group_entry.map(|entry| entry.seller != own_seller).unwrap_or(false);
        let mut count = self.entries_len as isize - seller_len as isize - if excludes_group_separately { 1 } else { 0 };
        if count < 0 { count = 0; }
        let count = count as usize;
        let mut seller_count = self.seller_prices.len() as isize - if seller_len > 0 { 1 } else { 0 };
        if excludes_group_separately {
            if let Some(entry) = own_group_entry {
                if self.seller_prices.get(&entry.seller).map(|v| v.len()).unwrap_or(0) == 1 {
                    seller_count -= 1;
                }
            }
        }
        if seller_count < 0 { seller_count = 0; }
        let seller_count = seller_count as usize;
        let empty_prices: Vec<f64> = Vec::new();
        let seller_prices = seller_entries.unwrap_or(&empty_prices);
        let kth_price = |target: usize| -> Option<f64> {
            let mut low = 0usize;
            let mut high = self.by_price.len().saturating_sub(1);
            if self.by_price.is_empty() { return None; }
            while low < high {
                let mid = (low + high) / 2;
                let price = self.by_price[mid].price;
                let available = count_at_most_entries(&self.by_price, price) as isize
                    - count_at_most_numbers(seller_prices, price) as isize
                    - if excludes_group_separately && own_group_entry.map(|e| e.price <= price).unwrap_or(false) { 1 } else { 0 };
                if available > target as isize { high = mid; } else { low = mid + 1; }
            }
            self.by_price.get(low).map(|entry| entry.price)
        };
        let median = if count > 0 {
            if count % 2 == 1 {
                kth_price(count / 2)
            } else {
                match (kth_price(count / 2 - 1), kth_price(count / 2)) {
                    (Some(a), Some(b)) => Some((a + b) / 2.0),
                    _ => None,
                }
            }
        } else { None };
        let low = if count > 0 { kth_price(0) } else { None };
        let high = if count > 0 { kth_price(count - 1) } else { None };
        let oldest_date = self.oldest_external_date(own_seller, own_group);
        BucketStats {
            count,
            seller_count,
            median,
            low,
            high,
            oldest_date,
            spread_ratio: self.spread_ratio,
        }
    }

    fn oldest_external_date(&self, own_seller: &str, own_group: &DupGroup) -> Option<i64> {
        let first = self.oldest_by_seller.iter().find(|item| item.seller != own_seller)?;
        if &first.group != own_group { return Some(first.date); }
        let second_from_same_seller = self.second_oldest_by_seller.get(&first.seller);
        let next_seller = self.oldest_by_seller.iter().find(|item| item.seller != own_seller && item.seller != first.seller);
        match (second_from_same_seller, next_seller) {
            (None, None) => None,
            (None, Some(next)) => Some(next.date),
            (Some(second), None) => Some(second.date),
            (Some(second), Some(next)) => Some(second.date.min(next.date)),
        }
    }
}

fn quantile_sorted(sorted: &[f64], q: f64) -> Option<f64> {
    if sorted.is_empty() { return None; }
    if sorted.len() == 1 { return Some(sorted[0]); }
    let q = if !q.is_finite() { 0.0 } else { q.max(0.0).min(1.0) };
    let position = (sorted.len() - 1) as f64 * q;
    let lower = position.floor() as usize;
    let upper = position.ceil() as usize;
    if lower == upper { return Some(sorted[lower]); }
    Some(sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower as f64))
}

fn spread_ratio_for_sorted_values(values: &[f64]) -> f64 {
    let clean: Vec<f64> = values.iter().copied().filter(|v| v.is_finite() && *v > 0.0).collect();
    if clean.len() < 2 { return 0.0; }
    let median = match quantile_sorted(&clean, 0.5) { Some(v) => v, None => return 0.0 };
    if median == 0.0 { return 0.0; }
    let raw = if clean.len() >= 4 {
        let p25 = quantile_sorted(&clean, 0.25).unwrap_or(0.0);
        let p75 = quantile_sorted(&clean, 0.75).unwrap_or(0.0);
        ((p75 - p25) / median).max(0.0)
    } else {
        ((clean[clean.len() - 1] - clean[0]) / median).max(0.0)
    };
    to_fixed_number(raw, 2)
}

fn to_fixed_number(value: f64, digits: usize) -> f64 {
    if !value.is_finite() { return value; }
    let text = format!("{:.*}", digits, value);
    text.parse::<f64>().unwrap_or(value)
}

fn js_number_option(value: Option<&Value>, fallback: f64) -> f64 {
    match value {
        None | Some(Value::Null) => fallback,
        Some(v) => {
            let n = crate::util::js_num(Some(v));
            if n.is_finite() { n } else { fallback }
        }
    }
}

fn resolve_options(config: &Value) -> (f64, f64, f64, Value) {
    let valuation = config.get("valuation");
    let resale_costs = js_number_option(valuation.and_then(|v| v.get("resaleCosts")), 10.0);
    let min_profit = js_number_option(valuation.and_then(|v| v.get("minProfit")), 30.0);
    let min_return = js_number_option(valuation.and_then(|v| v.get("minReturn")), 0.15);
    (resale_costs, min_profit, min_return, config.get("trainingModel").cloned().unwrap_or(Value::Null))
}

impl ValuationIndex {
    pub fn build(features: &[Features], dup: &[DupInfo], config: &Value, training_model: &Value, now_ms: i64) -> Self {
        let default_valuation = config.get("valuation");
        let resale_costs = js_number_option(default_valuation.and_then(|v| v.get("resaleCosts")), 10.0);
        let min_profit = js_number_option(default_valuation.and_then(|v| v.get("minProfit")), 30.0);
        let min_return = js_number_option(default_valuation.and_then(|v| v.get("minReturn")), 0.15);
        let price_feedback = training_model.get("price_feedback").cloned().unwrap_or(Value::Null);

        let max_age_ms = 30.0 * 86_400_000.0;
        let mut bucket_groups: FxHashMap<String, Vec<BucketEntry>> = FxHashMap::default();
        let mut bucket_indices: FxHashMap<String, FxHashMap<DupGroup, usize>> = FxHashMap::default();
        let mut valid_records: Vec<usize> = Vec::new();
        let mut category_groups: FxHashMap<String, FxHashMap<DupGroup, BucketEntry>> = FxHashMap::default();

        for index in 0..features.len() {
            let feat = &features[index];
            let price = feat.price;
            let seller = &feat.seller_identity;
            let date = feat.comparable_date_ms.unwrap_or(0);
            let condition = feat.condition_class;
            let placeholders = [0.0, 1.0, 8.0, 12.0, 88.0, 111.0, 123.0, 888.0, 8888.0, 9999.0, 12345.0, 99999.0];
            if seller.is_empty() || placeholders.contains(&price) || price <= 0.0 || !feat.compatible_sale || condition == "unknown" {
                continue;
            }
            if date <= 0 || (now_ms as f64 - date as f64) > max_age_ms {
                continue;
            }
            valid_records.push(index);
            let group = dup[index].group;
            for key in &feat.product_keys {
                let bucket_key = format!("{}|{}", key, condition);
                let groups = bucket_groups.entry(bucket_key.clone()).or_default();
                let indices = bucket_indices.entry(bucket_key).or_default();
                if let Some(&existing_index) = indices.get(&group) {
                    if date > groups[existing_index].date {
                        groups[existing_index] = BucketEntry { group, seller: seller.clone(), price, date };
                    }
                } else {
                    indices.insert(group, groups.len());
                    groups.push(BucketEntry { group, seller: seller.clone(), price, date });
                }
            }
            let category = &feat.category_of_listing;
            let category_key = format!("{}|{}", category, condition);
            let groups = category_groups.entry(category_key).or_default();
            let should_replace = match groups.get(&group) {
                Some(existing) => date > existing.date,
                None => true,
            };
            if should_replace {
                groups.insert(group, BucketEntry { group, seller: seller.clone(), price, date });
            }
        }

        let mut prepared: FxHashMap<String, PreparedBucket> = FxHashMap::default();
        for (key, groups) in bucket_groups {
            prepared.insert(key, PreparedBucket::from_entries(groups));
        }
        let mut category_prepared: FxHashMap<String, PreparedBucket> = FxHashMap::default();
        for (key, groups) in category_groups {
            if groups.is_empty() { continue; }
            let entries: Vec<BucketEntry> = groups.into_values().collect();
            category_prepared.insert(key, PreparedBucket::from_entries(entries));
        }
        // Free indices early.
        drop(bucket_indices);
        drop(valid_records);
        let _ = resolve_options(config);
        Self {
            prepared,
            category_prepared,
            now_ms,
            resale_costs,
            min_profit,
            min_return,
            price_feedback,
        }
    }

    pub fn for_listing(&self, feat: &Features, dup: &DupInfo) -> ValuationResult {
        let keys = &feat.product_keys;
        let current = feat.price;
        let condition = feat.condition_class;
        let own_seller = feat.seller_identity.as_str();
        let own_group = dup.group;
        let mut candidates: Vec<Candidate> = Vec::new();
        for key in keys {
            let bucket_key = format!("{}|{}", key, condition);
            if let Some(bucket) = self.prepared.get(&bucket_key) {
                let stats = bucket.stats_for(own_seller, &own_group);
                candidates.push(self.evaluate_bucket(Some(&stats), "product", Some(key.clone())));
            }
        }
        let mut chosen: Candidate;
        let mut comparable_source: Option<String>;
        if let Some(first) = candidates.into_iter().next() {
            let mut best = first;
            // The JS implementation builds candidates in key order and keeps the first
            // unless another compares strictly smaller.
            // Rebuild candidates to preserve deterministic comparison.
            let mut all: Vec<Candidate> = Vec::new();
            for key in keys {
                let bucket_key = format!("{}|{}", key, condition);
                if let Some(bucket) = self.prepared.get(&bucket_key) {
                    let stats = bucket.stats_for(own_seller, &own_group);
                    all.push(self.evaluate_bucket(Some(&stats), "product", Some(key.clone())));
                }
            }
            if let Some(first) = all.first() {
                best = Candidate {
                    supported: first.supported,
                    confidence_score: first.confidence_score,
                    count: first.count,
                    seller_count: first.seller_count,
                    median: first.median,
                    low: first.low,
                    high: first.high,
                    oldest_date: first.oldest_date,
                    spread_ratio: first.spread_ratio,
                    tier: first.tier,
                    key: first.key.clone(),
                };
                for candidate in all.into_iter().skip(1) {
                    if compare_candidates(&candidate, &best) == Ordering::Less {
                        best = candidate;
                    }
                }
            }
            chosen = best;
            comparable_source = chosen.key.clone();
        } else if keys.is_empty() {
            let category = &feat.category_of_listing;
            let category_key = format!("{}|{}", category, condition);
            let bucket = if !category.is_empty() && condition != "unknown" {
                self.category_prepared.get(&category_key)
            } else {
                None
            };
            if let Some(bucket) = bucket {
                let stats = bucket.stats_for(own_seller, &own_group);
                chosen = self.evaluate_bucket(Some(&stats), "category", Some(category.clone()));
                comparable_source = Some(format!("category:{}", category));
            } else {
                chosen = self.evaluate_bucket(None, "none", None);
                comparable_source = None;
            }
        } else {
            chosen = self.evaluate_bucket(None, "none", None);
            comparable_source = None;
        }

        let count = chosen.count;
        let seller_count = chosen.seller_count;
        let median = chosen.median;
        let low = chosen.low;
        let high = chosen.high;
        let oldest_date = chosen.oldest_date;
        let spread_ratio = chosen.spread_ratio;
        let tier = chosen.tier;
        let supported = chosen.supported;
        let confidence_score = chosen.confidence_score;

        let detail = feat.desc_trim_len >= 25 && !feat.condition.is_empty() && condition != "unknown";
        let candidate_price_valid = current > 0.0 && current.is_finite() && !feat.price_placeholder;
        let mut risk_flags: Vec<&'static str> = Vec::new();
        if !detail { risk_flags.push("insufficient_details"); }
        if !candidate_price_valid { risk_flags.push("invalid_or_placeholder_price"); }
        if feat.accessory_like { risk_flags.push("accessory_or_upgrade_part"); }
        else if !feat.compatible_sale { risk_flags.push("service_or_incompatible_bundle"); }
        let saving_ratio = if let Some(m) = median {
            if candidate_price_valid { Some((m - current) / m) } else { None }
        } else { None };
        let feedback = keys.iter().filter_map(|key| self.price_feedback.get(key)).find(|item| {
            item.get("count").map(|v| crate::util::js_num(Some(v)) >= 3.0).unwrap_or(false)
        });
        let feedback_ratio = feedback.and_then(|item| item.get("mean_price_ratio")).map(|v| crate::util::js_num(Some(v))).filter(|v| v.is_finite()).unwrap_or(0.0);
        let learned_savings = if feedback_ratio >= 1.0 { 1.0 - 1.0 / feedback_ratio }
            else if feedback_ratio > 0.0 { 1.0 - feedback_ratio + 0.15 }
            else { 0.15 };
        let required_savings_ratio = to_fixed_number(learned_savings.max(0.15).min(0.35), 3);
        let safe_candidate = detail && candidate_price_valid && risk_flags.is_empty() && condition != "unknown" && confidence_score >= 50.0;
        let buying_eligible = supported && safe_candidate && saving_ratio.map(|r| r >= required_savings_ratio).unwrap_or(false);
        let resale_estimate = median.map(|m| js_round(m * 0.9));
        let total_cost = current + self.resale_costs;
        let resale_profit = match (resale_estimate, candidate_price_valid) {
            (Some(estimate), true) => Some(js_round(estimate - total_cost)),
            _ => None,
        };
        let resale_return = match resale_profit {
            Some(profit) if total_cost > 0.0 => Some(profit / total_cost),
            _ => None,
        };
        let oldest_comparable_days = if count > 0 {
            oldest_date.map(|date| ((self.now_ms - date) as f64 / 86_400_000.0).floor().max(0.0) as i64)
        } else { None };
        let confidence = if supported && confidence_score >= 50.0 { "high" } else if count > 0 { "low" } else { "none" };
        let resale_eligible = supported && safe_candidate
            && resale_profit.map(|p| p >= self.min_profit).unwrap_or(false)
            && resale_return.map(|r| r >= self.min_return).unwrap_or(false);
        let price_feedback_count = feedback.and_then(|item| item.get("count")).map(|v| crate::util::js_num(Some(v))).filter(|v| v.is_finite()).unwrap_or(0.0);

        ValuationResult {
            asking_price_estimate: median,
            comparable_range: if count > 0 { match (low, high) { (Some(l), Some(h)) => Some((l, h)), _ => None } } else { None },
            comparable_count: count,
            independent_seller_count: seller_count,
            oldest_comparable_days,
            confidence,
            confidence_score,
            spread_ratio: if count > 0 { Some(spread_ratio) } else { None },
            comparable_tier: tier,
            comparable_source,
            category_fallback: tier == "category",
            supported,
            buying_eligible,
            buying_savings_ratio: saving_ratio,
            required_savings_ratio,
            price_feedback_count,
            risk_flags,
            resale_estimated: resale_estimate,
            resale_costs: self.resale_costs,
            resale_profit,
            resale_return,
            resale_eligible,
        }
    }

    fn evaluate_bucket(&self, stats: Option<&BucketStats>, tier: &'static str, key: Option<String>) -> Candidate {
        let Some(stats) = stats else {
            return Candidate::empty(tier, key);
        };
        let supported = tier == "product" && stats.count >= 5 && stats.seller_count >= 3;
        let oldest_days = if stats.count > 0 {
            stats.oldest_date.map(|date| ((self.now_ms - date) as f64 / 86_400_000.0).floor().max(0.0))
        } else { None };
        let (confidence_score, _label) = if stats.count > 0 {
            market_confidence_score(
                stats.count as f64,
                Some(stats.seller_count as f64),
                oldest_days,
                Some(stats.spread_ratio),
                tier,
                supported,
            )
        } else { (0.0, "none") };
        Candidate {
            supported,
            confidence_score,
            count: stats.count,
            seller_count: stats.seller_count,
            median: stats.median,
            low: stats.low,
            high: stats.high,
            oldest_date: stats.oldest_date,
            spread_ratio: stats.spread_ratio,
            tier,
            key,
        }
    }
}

fn compare_candidates(a: &Candidate, b: &Candidate) -> Ordering {
    if a.supported != b.supported {
        return if a.supported { Ordering::Less } else { Ordering::Greater };
    }
    if b.confidence_score != a.confidence_score {
        return b.confidence_score.partial_cmp(&a.confidence_score).unwrap_or(Ordering::Equal);
    }
    if b.count != a.count {
        return b.count.cmp(&a.count);
    }
    if b.seller_count != a.seller_count {
        return b.seller_count.cmp(&a.seller_count);
    }
    if a.spread_ratio != b.spread_ratio {
        return a.spread_ratio.partial_cmp(&b.spread_ratio).unwrap_or(Ordering::Equal);
    }
    let ka = a.key.as_deref().unwrap_or("");
    let kb = b.key.as_deref().unwrap_or("");
    ka.cmp(kb)
}
