use crate::features::Features;
use crate::model::{DupGroup, DupInfo, OverrideRecord};
use rustc_hash::FxHashMap;
use std::cmp::Ordering;

const LOOKBACK_MS: f64 = 30.0 * 24.0 * 60.0 * 60.0 * 1000.0;
const MIN_TITLE_TOKEN_OVERLAP: u8 = 2;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ImageVariant {
    First,
    Second,
}

fn images_for<'a>(feature: &'a Features, variant: ImageVariant) -> Vec<&'a str> {
    let source = match variant {
        ImageVariant::First => &feature.dup_images_first,
        ImageVariant::Second => &feature.dup_images_second,
    };
    let mut out: Vec<&'a str> = Vec::with_capacity(source.len());
    for image in source {
        let text = image.as_str();
        if !text.is_empty() && !out.contains(&text) {
            out.push(text);
        }
    }
    out
}

fn listing_time_ms(feature: &Features, now_ms: i64) -> f64 {
    if let Some(ms) = feature.listing_time_fixed_ms {
        if ms > 0 {
            return ms as f64;
        }
    }
    if let Some(days) = feature.days_listed {
        return now_ms as f64 - days * 86_400_000.0;
    }
    0.0
}

struct GroupRecord<'a> {
    feature: &'a Features,
    candidate_pos: u32,
    category: &'a str,
    seller: &'a str,
    counts: &'a [(String, u16)],
    images: Vec<&'a str>,
    carousell_id: &'a str,
}

pub fn build_duplicate_groups(
    features: &[Features],
    candidates: &[usize],
    variant: ImageVariant,
    overrides: &[OverrideRecord],
    now_ms: i64,
) -> Vec<DupInfo> {
    let count = candidates.len();
    if count == 0 {
        return Vec::new();
    }
    let mut records: Vec<GroupRecord> = Vec::with_capacity(count);
    let mut times: Vec<f64> = Vec::with_capacity(count);
    for (pos, &feature_index) in candidates.iter().enumerate() {
        let feature = &features[feature_index];
        records.push(GroupRecord {
            feature,
            candidate_pos: pos as u32,
            category: feature.dup_category.as_str(),
            seller: feature.dup_seller.as_str(),
            counts: &feature.title_counts,
            images: images_for(feature, variant),
            carousell_id: feature.carousell_id.as_str(),
        });
        times.push(listing_time_ms(feature, now_ms));
    }

    let mut by_id: FxHashMap<i64, u32> = FxHashMap::default();
    for (pos, record) in records.iter().enumerate() {
        by_id.insert(record.feature.id, pos as u32);
    }

    let mut id_buckets: FxHashMap<&str, Vec<u32>> = FxHashMap::default();
    let mut seller_buckets: FxHashMap<(&str, &str), Vec<u32>> = FxHashMap::default();
    let mut image_tokens: FxHashMap<(&str, &str, &str), Vec<u32>> = FxHashMap::default();
    for record in &records {
        if !record.carousell_id.is_empty() {
            id_buckets.entry(record.carousell_id).or_default().push(record.candidate_pos);
        }
        if !record.seller.is_empty() {
            seller_buckets
                .entry((record.category, record.seller))
                .or_default()
                .push(record.candidate_pos);
        }
        for image in &record.images {
            for (token, _) in record.counts {
                image_tokens
                    .entry((record.category, *image, token.as_str()))
                    .or_default()
                    .push(record.candidate_pos);
            }
        }
    }

    let n = records.len();
    let mut adjacency: Vec<Vec<u32>> = vec![Vec::new(); n];
    let mut seen: Vec<u32> = vec![0; n];
    let mut overlap_counts: Vec<u8> = vec![0; n];
    let mut in_matches: Vec<u32> = vec![0; n];
    let mut matches: Vec<u32> = Vec::new();
    let mut pass: u32 = 0;
    for (a_pos, a) in records.iter().enumerate() {
        let a_index = a_pos as u32;
        let match_stamp = a_index + 1;
        matches.clear();
        if !a.carousell_id.is_empty() {
            if let Some(list) = id_buckets.get(a.carousell_id) {
                for &index in list {
                    if index > a_index && in_matches[index as usize] != match_stamp {
                        in_matches[index as usize] = match_stamp;
                        matches.push(index);
                    }
                }
            }
        }
        if !a.seller.is_empty() {
            if let Some(list) = seller_buckets.get(&(a.category, a.seller)) {
                for &index in list {
                    if index > a_index && in_matches[index as usize] != match_stamp {
                        in_matches[index as usize] = match_stamp;
                        matches.push(index);
                    }
                }
            }
        }
        for image in &a.images {
            pass = pass.wrapping_add(1);
            if pass == 0 {
                seen.fill(0);
                pass = 1;
            }
            for (token, _) in a.counts {
                if let Some(list) = image_tokens.get(&(a.category, *image, token.as_str())) {
                    for &index in list {
                        if index <= a_index || in_matches[index as usize] == match_stamp {
                            continue;
                        }
                        let idx = index as usize;
                        if seen[idx] != pass {
                            seen[idx] = pass;
                            overlap_counts[idx] = 0;
                        }
                        let b_count = records[idx]
                            .counts
                            .iter()
                            .find(|(b_token, _)| b_token == token)
                            .map(|(_, count)| *count)
                            .unwrap_or(0);
                        let next = overlap_counts[idx].saturating_add(b_count.min(255) as u8);
                        overlap_counts[idx] = next.min(MIN_TITLE_TOKEN_OVERLAP);
                        if overlap_counts[idx] >= MIN_TITLE_TOKEN_OVERLAP {
                            in_matches[idx] = match_stamp;
                            matches.push(index);
                        }
                    }
                }
            }
        }
        matches.sort_unstable();
        for &index in &matches {
            let b = &records[index as usize];
            if a.carousell_id.is_empty() || a.carousell_id != b.carousell_id {
                if a.category != b.category {
                    continue;
                }
                let ta = times[a_pos];
                let tb = times[index as usize];
                if ta != 0.0 && tb != 0.0 && (ta - tb).abs() > LOOKBACK_MS {
                    continue;
                }
                let same_seller = !a.seller.is_empty() && a.seller == b.seller;
                let mut overlap: i64 = 0;
                if same_seller {
                    for (token, b_count) in b.counts {
                        if a.counts.iter().any(|(a_token, _)| a_token == token) {
                            overlap += *b_count as i64;
                        }
                    }
                } else {
                    for (token, b_count) in b.counts {
                        if a.counts.iter().any(|(a_token, _)| a_token == token) {
                            overlap += *b_count as i64;
                        }
                    }
                }
                if !same_seller && overlap < MIN_TITLE_TOKEN_OVERLAP as i64 {
                    continue;
                }
                if !(same_seller && overlap >= MIN_TITLE_TOKEN_OVERLAP as i64)
                    && !b.images.iter().any(|image| a.images.contains(image))
                {
                    continue;
                }
            }
            let a_id = a_index as usize;
            let b_id = index as usize;
            adjacency[a_id].push(index);
            adjacency[b_id].push(a_index);
        }
    }
    for list in adjacency.iter_mut() {
        list.sort_unstable();
    }

    let normalized_overrides: Vec<(i64, i64, &str)> = overrides
        .iter()
        .filter_map(|item| {
            if item.a == 0 || item.b == 0 || item.a == item.b {
                return None;
            }
            let action = item.action.as_str();
            if action != "merge" && action != "split" {
                return None;
            }
            Some((item.a, item.b, action))
        })
        .collect();
    for &(a, b, action) in normalized_overrides.iter().filter(|item| item.2 == "split") {
        if let (Some(&ai), Some(&bi)) = (by_id.get(&a), by_id.get(&b)) {
            if let Some(list) = adjacency.get_mut(ai as usize) {
                if let Some(pos) = list.iter().position(|item| *item == bi) {
                    list.remove(pos);
                }
            }
            if let Some(list) = adjacency.get_mut(bi as usize) {
                if let Some(pos) = list.iter().position(|item| *item == ai) {
                    list.remove(pos);
                }
            }
        }
    }
    for &(a, b, action) in normalized_overrides.iter().filter(|item| item.2 == "merge") {
        if action == "merge" {
            if let (Some(&ai), Some(&bi)) = (by_id.get(&a), by_id.get(&b)) {
                let a_idx = ai as usize;
                let b_idx = bi as usize;
                if !adjacency[a_idx].contains(&bi) {
                    adjacency[a_idx].push(bi);
                }
                if !adjacency[b_idx].contains(&ai) {
                    adjacency[b_idx].push(ai);
                }
            }
        }
    }
    for list in adjacency.iter_mut() {
        list.sort_unstable();
    }

    let mut output: Vec<DupInfo> = vec![DupInfo::single(0); n];
    let mut visited: Vec<bool> = vec![false; n];
    let mut group_index: u32 = 1;
    for start in 0..n {
        if visited[start] {
            continue;
        }
        let mut stack: Vec<u32> = vec![start as u32];
        let mut component: Vec<u32> = Vec::new();
        while let Some(current) = stack.pop() {
            let idx = current as usize;
            if visited[idx] {
                continue;
            }
            visited[idx] = true;
            component.push(current);
            for &next in &adjacency[idx] {
                if !visited[next as usize] {
                    stack.push(next);
                }
            }
        }
        if component.len() < 2 {
            let feature = records[start].feature;
            output[start] = DupInfo::single(feature.id);
            continue;
        }
        component.sort_by(|&left, &right| {
            let a = times[left as usize];
            let b = times[right as usize];
            b.partial_cmp(&a).unwrap_or(Ordering::Equal)
        });
        let group_id = group_index;
        group_index += 1;
        let total = component.len() as u32;
        for (position, &idx) in component.iter().enumerate() {
            output[idx as usize] = DupInfo {
                group: DupGroup::Group(group_id),
                count: total,
                secondary: position != 0,
            };
        }
    }
    output
}
