use crate::patterns::{patterns, BrandPattern};
use crate::util::js_number_string;
use serde_json::Value;

fn dedup(items: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        if !out.contains(&item) { out.push(item); }
    }
    out
}

fn product_normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '.' {
            if pending_space && !out.is_empty() { out.push(' '); }
            pending_space = false;
            out.push(ch);
        } else {
            pending_space = true;
        }
    }
    out
}

fn tokenize_raw(text: &str) -> Vec<String> {
    text.to_lowercase()
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(|s| s.to_string())
        .collect()
}

fn normalize_capacity(value: &str) -> String {
    let mut text = value.to_string();
    if text.ends_with(".0gb") {
        let keep = text.len() - 4;
        text.truncate(keep);
        text.push_str("gb");
    } else if text.ends_with(".0tb") {
        let keep = text.len() - 4;
        text.truncate(keep);
        text.push_str("tb");
    }
    if text.ends_with("tb") {
        let keep = text.len() - 2;
        text.truncate(keep);
        text.push_str("000gb");
    }
    text
}

fn material_capacities(text: &str) -> Vec<String> {
    let pats = patterns();
    dedup(pats.capacity_any.find_iter(text).map(|m| normalize_capacity(m.as_str())).collect())
}

fn extract_brand(text: &str) -> Option<&'static BrandPattern> {
    let pats = patterns();
    for brand in &pats.brands {
        if brand.pattern.is_match(text) {
            return Some(brand);
        }
    }
    None
}

fn brand_words(brand: Option<&BrandPattern>) -> Vec<String> {
    let mut words = Vec::new();
    if let Some(brand) = brand {
        for word in tokenize_raw(brand.alias).into_iter().chain(tokenize_raw(brand.id)) {
            if !words.contains(&word) { words.push(word); }
        }
    }
    words
}

fn extract_monitor_model(text: &str) -> Option<String> {
    let pats = patterns();
    for token in tokenize_raw(text) {
        if token.len() < 3 || token.len() > 18 { continue; }
        if !token.chars().any(|c| c.is_ascii_alphabetic()) || !token.chars().any(|c| c.is_ascii_digit()) { continue; }
        if pats.monitor_model_exclude_1.is_match(&token) { continue; }
        if pats.monitor_model_exclude_2.is_match(&token) { continue; }
        if pats.monitor_model_exclude_3.is_match(&token) { continue; }
        if pats.monitor_model_exclude_4.is_match(&token) { continue; }
        if pats.monitor_model_exclude_5.is_match(&token) { continue; }
        return Some(token);
    }
    None
}

fn extract_screen_size(text: &str) -> Option<String> {
    let pats = patterns();
    let captures = pats.monitor_size.captures(text)?;
    let raw = captures.get(1)?.as_str();
    let value: f64 = raw.parse().ok()?;
    Some(js_number_string(value))
}

fn extract_resolution(text: &str) -> Option<&'static str> {
    let pats = patterns();
    if pats.monitor_res_4k.is_match(text) { return Some("4k"); }
    if pats.monitor_res_1440.is_match(text) { return Some("1440p"); }
    if pats.monitor_res_1080.is_match(text) { return Some("1080p"); }
    None
}

fn extract_storage_model(text: &str, brand: Option<&BrandPattern>) -> Option<String> {
    let pats = patterns();
    let remove = brand_words(brand);
    let generic = [
        "ssd", "nvme", "hdd", "sata", "m2", "pcie", "gen", "gen3", "gen4", "gen5", "x2", "x4", "internal", "external",
        "portable", "solid", "state", "drive", "hard", "disk", "diskdrive", "for", "with", "and", "the", "new", "used",
        "pc", "laptop", "computer", "gaming", "upgrade", "heatsink", "ps5", "ps4", "read", "write", "up", "to", "series",
        "plus", "pro", "evo", "ultra", "extreme",
    ];
    let tokens: Vec<String> = tokenize_raw(text).into_iter().filter(|token| {
        if remove.contains(token) || generic.contains(&token.as_str()) { return false; }
        if pats.storage_model_capacity.is_match(token) { return false; }
        if pats.storage_model_pcie.is_match(token) { return false; }
        if token.len() <= 1 { return false; }
        true
    }).collect();
    let meaningful: Vec<String> = tokens.iter().filter(|t| t.chars().any(|c| c.is_ascii_digit())).cloned().collect();
    let mut chosen: Vec<String> = Vec::new();
    for token in meaningful.into_iter().chain(tokens.into_iter()) {
        if chosen.contains(&token) { continue; }
        chosen.push(token);
        if chosen.len() >= 3 { break; }
    }
    if chosen.is_empty() { None } else { Some(chosen.join("-")) }
}

fn extract_case_model(text: &str) -> Option<String> {
    let pats = patterns();
    let matched = pats.case_model.find(text)?.as_str().to_lowercase();
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in matched.chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_dash && !out.is_empty() { out.push('-'); }
            pending_dash = false;
            out.push(ch);
        } else {
            pending_dash = true;
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn parse_gpu_identity(text: &str) -> Option<String> {
    let pats = patterns();
    if let Some(captures) = pats.nvidia_gpu_identity.captures(text) {
        let kind = captures.get(1)?.as_str();
        let number = captures.get(2)?.as_str();
        let suffix = if pats.ti_super_word.is_match(text) { "ti-super" }
            else if pats.super_word.is_match(text) { "super" }
            else if pats.ti_word.is_match(text) { "ti" }
            else { "base" };
        return Some(format!("{}-{}-{}", kind, number, suffix));
    }
    if let Some(captures) = pats.radeon_gpu_identity.captures(text) {
        let number = captures.get(1)?.as_str();
        let suffix = captures.get(2).map(|m| m.as_str()).unwrap_or("base");
        return Some(format!("rx-{}-{}", number, suffix));
    }
    None
}

fn parse_cpu_identity(normalized: &str) -> Option<String> {
    let pats = patterns();
    if let Some(captures) = pats.cpu_ryzen_identity.captures(normalized) {
        let series = captures.get(1)?.as_str();
        let model = captures.get(2)?.as_str();
        let suffix = captures.get(3).map(|m| format!("-{}", m.as_str())).unwrap_or_default();
        return Some(format!("ryzen-{}-{}{}", series, model, suffix));
    }
    if let Some(captures) = pats.cpu_intel_identity.captures(normalized) {
        let series = captures.get(1)?.as_str();
        let model = captures.get(2)?.as_str();
        let suffix = captures.get(3).map(|m| format!("-{}", m.as_str())).unwrap_or_default();
        return Some(format!("intel-{}-{}{}", series, model, suffix));
    }
    if let Some(captures) = pats.cpu_x3d_identity.captures(normalized) {
        let series = captures.get(1)?.as_str();
        let model = captures.get(2)?.as_str();
        return Some(format!("ryzen-{}-{}{}-x3d", series, series, model));
    }
    if let Some(captures) = pats.cpu_amd_suffix_identity.captures(normalized) {
        let series = captures.get(1)?.as_str();
        let model = captures.get(2)?.as_str();
        let suffix = captures.get(3)?.as_str();
        return Some(format!("ryzen-{}-{}{}-{}", series, series, model, suffix));
    }
    None
}

pub fn is_full_pc_listing(text: &str) -> bool {
    let pats = patterns();
    if pats.val_laptop_exclusion.is_match(text) { return false; }
    if pats.val_pc_part_exclusion.is_match(text) && !pats.val_full_pc_override.is_match(text) { return false; }
    if pats.val_full_pc_detection.is_match(text) { return true; }
    if !pats.val_full_pc_fallback.is_match(text) { return false; }
    let has_cpu_or_gpu = pats.val_has_cpu_gpu.is_match(text);
    let has_ram = pats.val_has_ram.is_match(text) || pats.val_has_ram_capacity.is_match(text);
    let has_storage = pats.val_has_storage.is_match(text);
    has_cpu_or_gpu && (has_ram || has_storage)
}

fn full_pc_keys(combined: &str, normalized: &str) -> Vec<String> {
    let cpu = parse_cpu_identity(normalized);
    let gpu = parse_gpu_identity(combined);
    let mut keys = Vec::new();
    if let (Some(cpu), Some(gpu)) = (&cpu, &gpu) {
        keys.push(format!("pc:{}|{}", cpu, gpu));
    }
    if let Some(gpu) = gpu { keys.push(format!("pc:gpu:{}", gpu)); }
    if let Some(cpu) = cpu { keys.push(format!("pc:cpu:{}", cpu)); }
    dedup(keys)
}

fn monitor_product_keys(text: &str) -> Option<Vec<String>> {
    let pats = patterns();
    if !pats.val_monitor_keyword.is_match(text) { return None; }
    if pats.val_monitor_exclude.is_match(text) { return None; }
    let brand = extract_brand(text);
    let model = extract_monitor_model(text);
    let size = extract_screen_size(text);
    let resolution = extract_resolution(text);
    let mut keys = Vec::new();
    if let (Some(brand), Some(model)) = (brand, &model) {
        keys.push(format!("monitor:{}-{}", brand.id, model));
    }
    if let (Some(brand), Some(size)) = (brand, &size) {
        let mut key = format!("monitor:{}-{}", brand.id, size);
        if let Some(res) = resolution { key.push_str(&format!("-{}", res)); }
        keys.push(key);
    } else if size.is_some() && resolution.is_some() {
        keys.push(format!("monitor:generic-{}-{}", size.unwrap(), resolution.unwrap()));
    } else if keys.is_empty() && brand.is_some() {
        keys.push(format!("monitor:{}-generic", brand.unwrap().id));
    }
    if keys.is_empty() { None } else { Some(dedup(keys)) }
}

fn motherboard_product_keys(text: &str) -> Option<Vec<String>> {
    let pats = patterns();
    let captures = pats.val_motherboard_chipset.captures(text)?;
    let keyword = pats.val_motherboard_keyword.is_match(text);
    if !keyword && !pats.val_motherboard_common.is_match(text) { return None; }
    let chipset = captures.get(1)?.as_str().to_lowercase();
    let suffix = captures.get(2).map(|m| m.as_str().to_lowercase()).unwrap_or_default();
    let brand = extract_brand(text);
    let mut keys = Vec::new();
    let suffix_m = if suffix == "m" { "m" } else { "" };
    if let Some(brand) = brand {
        keys.push(format!("motherboard:{}-{}{}", brand.id, chipset, suffix_m));
    }
    keys.push(format!("motherboard:{}{}", chipset, suffix_m));
    if suffix == "m" {
        keys.push(format!("motherboard:{}", chipset));
    }
    Some(dedup(keys))
}

fn storage_product_keys(text: &str, normalized: &str) -> Option<Vec<String>> {
    let pats = patterns();
    if !pats.val_storage_keyword.is_match(text) { return None; }
    if pats.val_storage_exclude.is_match(text) { return None; }
    if pats.val_storage_flash.is_match(text) { return None; }
    let capacities = material_capacities(normalized);
    if capacities.len() != 1 { return None; }
    let capacity = capacities[0].clone();
    let brand = extract_brand(text);
    let iface = if reg_match_nvme_m2(text) { "nvme" }
        else if reg_match_hdd(text) { "hdd" }
        else if reg_match_word(text, "sata") { "sata" }
        else if reg_match_external(text) { "external" }
        else { "ssd" };
    let model = extract_storage_model(text, brand);
    if brand.is_none() && model.is_none() { return None; }
    let mut keys = Vec::new();
    if let (Some(brand), Some(model)) = (brand, &model) {
        keys.push(format!("storage:{}-{}-{}-{}", brand.id, model, capacity, iface));
    } else if let Some(model) = &model {
        keys.push(format!("storage:{}-{}-{}", model, capacity, iface));
    } else if let Some(brand) = brand {
        keys.push(format!("storage:{}-{}-{}", brand.id, capacity, iface));
    }
    if let (Some(brand), Some(model)) = (brand, &model) {
        keys.push(format!("storage:{}-{}-{}", brand.id, capacity, iface));
        let _ = model;
    }
    Some(dedup(keys))
}

fn reg_match_nvme_m2(text: &str) -> bool {
    let bytes = text.as_bytes();
    let is_word = |ch: u8| ch.is_ascii_alphanumeric() || ch == b'_';
    let mut idx = 0;
    while idx < bytes.len() {
        if text[idx..].starts_with("nvme") && (idx == 0 || !is_word(bytes[idx - 1])) {
            let end = idx + 4;
            if end == bytes.len() || !is_word(bytes[end]) { return true; }
        }
        if bytes[idx] == b'm' && idx + 2 < bytes.len() && bytes[idx + 1] == b'.' && bytes[idx + 2] == b'2' {
            if (idx == 0 || !is_word(bytes[idx - 1])) && (idx + 3 == bytes.len() || !is_word(bytes[idx + 3])) { return true; }
        }
        if bytes[idx] == b'm' && idx + 1 < bytes.len() && bytes[idx + 1] == b'2' {
            if (idx == 0 || !is_word(bytes[idx - 1])) && (idx + 2 == bytes.len() || !is_word(bytes[idx + 2])) { return true; }
        }
        idx += 1;
    }
    false
}

fn reg_match_hdd(text: &str) -> bool {
    reg_match_word(text, "hdd") || text.contains("hard drive") || text.contains("harddisk")
}

fn reg_match_external(text: &str) -> bool {
    reg_match_word(text, "external") || reg_match_word(text, "portable")
}

fn reg_match_word(text: &str, word: &str) -> bool {
    let bytes = text.as_bytes();
    let is_word = |ch: u8| ch.is_ascii_alphanumeric() || ch == b'_';
    let mut start = 0;
    while let Some(found) = text[start..].find(word) {
        let idx = start + found;
        let end = idx + word.len();
        let left = idx == 0 || !is_word(bytes[idx - 1]);
        let right = end == bytes.len() || !is_word(bytes[end]);
        if left && right { return true; }
        start = idx + 1;
    }
    false
}

fn psu_product_keys(text: &str) -> Option<Vec<String>> {
    let pats = patterns();
    let captures = pats.val_psu_wattage.captures(text)?;
    let wattage: f64 = captures.get(1)?.as_str().parse().ok()?;
    if !(150.0..=3000.0).contains(&wattage) { return None; }
    if !pats.val_psu_keyword.is_match(text) { return None; }
    let efficiency = pats.val_psu_efficiency.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str().to_lowercase()).unwrap_or_else(|| "std".to_string());
    let form = if pats.val_psu_sfx.is_match(text) { "sfx" } else { "atx" };
    let brand = extract_brand(text).map(|b| b.id).unwrap_or("generic");
    let watt = js_number_string(wattage);
    Some(dedup(vec![
        format!("psu:{}-{}-{}w-{}", brand, form, watt, efficiency),
        format!("psu:{}-{}w-{}", form, watt, efficiency),
    ]))
}

fn case_product_keys(text: &str) -> Option<Vec<String>> {
    let pats = patterns();
    if !pats.val_case_keyword.is_match(text) { return None; }
    if is_val_accessory_like_text(text) { return None; }
    if pats.val_case_gpu_motherboard.is_match(text) { return None; }
    let brand = extract_brand(text);
    let form = if pats.val_case_itx.is_match(text) { Some("itx") }
        else if pats.val_case_matx.is_match(text) { Some("matx") }
        else if pats.val_case_eatx.is_match(text) { Some("eatx") }
        else if reg_match_word(text, "atx") { Some("atx") }
        else { None };
    let model = extract_case_model(text);
    let mut keys = Vec::new();
    if let (Some(brand), Some(model)) = (brand, &model) {
        keys.push(format!("case:{}-{}", brand.id, model));
    }
    if let (Some(brand), Some(form)) = (brand, form) {
        keys.push(format!("case:{}-{}", brand.id, form));
    } else if brand.is_none() && model.is_some() {
        keys.push(format!("case:{}", model.unwrap()));
    } else if let Some(brand) = brand {
        if keys.is_empty() { keys.push(format!("case:{}-generic", brand.id)); }
    }
    if keys.is_empty() { None } else { Some(dedup(keys)) }
}

fn cooling_product_keys(text: &str) -> Option<Vec<String>> {
    let pats = patterns();
    if !pats.val_cooling_keyword.is_match(text) { return None; }
    if pats.val_cooling_exclude.is_match(text) { return None; }
    let kind = if pats.val_cooling_type_aio.is_match(text) { "aio" }
        else if pats.val_cooling_type_fans.is_match(text) { "fan" }
        else { "air" };
    let size = pats.val_cooling_size_mm.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str().to_string())
        .or_else(|| if kind == "aio" { pats.val_cooling_size_aio.captures(text).and_then(|c| c.get(1)).map(|m| m.as_str().to_string()) } else { None });
    let brand = extract_brand(text);
    if kind == "fan" && size.is_none() && brand.is_none() { return None; }
    let mut keys = Vec::new();
    if let (Some(brand), Some(size)) = (brand, &size) {
        keys.push(format!("cooling:{}-{}-{}", brand.id, kind, size));
    }
    if let (Some(brand), None) = (brand, &size) {
        keys.push(format!("cooling:{}-{}", brand.id, kind));
    }
    if brand.is_none() {
        if let Some(size) = &size {
            keys.push(format!("cooling:{}-{}", kind, size));
        }
    }
    if keys.is_empty() { None } else { Some(dedup(keys)) }
}

pub fn is_val_accessory_like_text(text: &str) -> bool {
    let pats = patterns();
    if !pats.val_accessory_product.is_match(text) { return false; }
    if pats.val_accessory_only.is_match(text) { return true; }
    if pats.val_full_case.is_match(text) { return false; }
    pats.val_accessory_inner.is_match(text)
}

fn extended_product_keys(combined: &str, normalized: &str) -> Vec<String> {
    if let Some(keys) = monitor_product_keys(combined) { return keys; }
    if let Some(keys) = motherboard_product_keys(combined) { return keys; }
    if let Some(keys) = storage_product_keys(combined, normalized) { return keys; }
    if let Some(keys) = psu_product_keys(combined) { return keys; }
    if let Some(keys) = case_product_keys(combined) { return keys; }
    if let Some(keys) = cooling_product_keys(combined) { return keys; }
    Vec::new()
}

fn variation_text(variations: &[Value]) -> String {
    variations.iter().map(|item| {
        let name = item.get("name").map(|v| crate::util::value_string(Some(v))).unwrap_or_default();
        let value = item.get("value").map(|v| crate::util::value_string(Some(v))).unwrap_or_default();
        format!("{} {}", name, value)
    }).collect::<Vec<_>>().join(" ")
}

pub fn product_keys(listing: &Value) -> Vec<String> {
    let pats = patterns();
    let title = listing.get("title").map(|v| crate::util::value_string(Some(v))).unwrap_or_default();
    let variations: Vec<Value> = listing.get("variations").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let combined = format!("{} {}", title, variation_text(&variations)).to_lowercase();
    let normalized_combined = pats.normalize_gb.replace_all(
        &pats.normalize_tb.replace_all(&combined, "${1}tb"),
        "${1}gb",
    ).to_string();
    if is_full_pc_listing(&combined) {
        return full_pc_keys(&combined, &normalized_combined);
    }
    let title_without_ram = pats.remove_ram_capacity.replace_all(&normalized_combined, " ").to_string();
    let raw_text = product_normalize(&title_without_ram);
    let mut text = pats.remove_ram_capacity.replace_all(&title_without_ram, " ").to_string();
    text = pats.join_iphone.replace_all(&text, "iphone ${1}").to_string();
    text = pats.join_rtx.replace_all(&text, "${1} ${2} ").to_string();
    text = pats.join_tisuper_digit.replace_all(&text, "ti super ${1}").to_string();
    text = pats.join_tisuper_boundary.replace_all(&text, "ti super ").to_string();
    text = pats.join_ti.replace_all(&text, "ti ${1}").to_string();
    text = pats.join_super.replace_all(&text, "super ${1}").to_string();
    text = pats.join_series.replace_all(&text, "${1} ${2}").to_string();
    text = pats.join_suffix_digit.replace_all(&text, "${1} ${2} ${3}").to_string();
    text = pats.join_suffix_boundary.replace_all(&text, "${1} ${2} ").to_string();
    text = product_normalize(&text);

    let family: String;
    let key: String;
    if pats.iphone_family.is_match(&text) {
        family = "iphone".to_string();
        let captures = match pats.iphone_match.captures(&text) {
            Some(c) => c,
            None => return Vec::new(),
        };
        let number = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let mut parts: Vec<&str> = Vec::new();
        if let Some(m) = captures.get(2) { parts.push(m.as_str()); }
        if let Some(m) = captures.get(3) { parts.push(m.as_str()); }
        key = format!("{}-{}", number, parts.join("-"));
    } else if pats.rtx_family.is_match(&text) {
        let kind = match pats.rtx_family.captures(&text).and_then(|c| c.get(1)) {
            Some(m) => m.as_str().to_string(),
            None => return Vec::new(),
        };
        family = kind;
        let captures = match pats.rtx_match.captures(&text) {
            Some(c) => c,
            None => return Vec::new(),
        };
        let number = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let suffix = if pats.ti_super_word.is_match(&text) { "ti-super" }
            else if pats.super_word.is_match(&text) { "super" }
            else if pats.ti_word.is_match(&text) { "ti" }
            else { "base" };
        let memory = material_capacities(&text);
        if memory.len() != 1 { return Vec::new(); }
        key = format!("{}-{}-{}", number, suffix, memory[0]);
    } else if pats.rx_family.is_match(&text) {
        family = "radeon".to_string();
        let captures = match pats.rx_match.captures(&text) {
            Some(c) => c,
            None => return Vec::new(),
        };
        let memory = material_capacities(&text);
        if memory.len() != 1 { return Vec::new(); }
        let number = captures.get(1).map(|m| m.as_str()).unwrap_or("");
        let suffix = captures.get(2).map(|m| m.as_str()).unwrap_or("base");
        key = format!("{}-{}-{}", number, suffix, memory[0]);
    } else if pats.pixel_family.is_match(&text) {
        family = "pixel".to_string();
        let matched = match pats.pixel_match.find(&text) { Some(m) => m.as_str(), None => return Vec::new() };
        key = matched.replace(' ', "-");
    } else if pats.galaxy_family.is_match(&text) {
        family = "galaxy-s".to_string();
        let matched = match pats.galaxy_match.find(&text) { Some(m) => m.as_str(), None => return Vec::new() };
        key = matched.replace(' ', "-");
    } else if pats.ryzen_family.is_match(&text) {
        family = "ryzen".to_string();
        let matched = match pats.ryzen_match.find(&text) { Some(m) => m.as_str(), None => return Vec::new() };
        key = matched.replace(' ', "-");
    } else if pats.intel_family.is_match(&text) {
        family = "intel-core".to_string();
        let matched = match pats.intel_match.find(&text) { Some(m) => m.as_str(), None => return Vec::new() };
        key = matched.replace(' ', "-");
    } else if pats.ddr_word.is_match(&raw_text) {
        family = "ram".to_string();
        let ddr = match pats.ddr_word.find(&raw_text) { Some(m) => m.as_str(), None => return Vec::new() };
        let capacity = match pats.capacity_word.find(&raw_text) { Some(m) => m.as_str(), None => return Vec::new() };
        let speed = match pats.speed_word.captures(&raw_text) { Some(c) => c, None => return Vec::new() };
        let speed_num = speed.get(1).map(|m| m.as_str()).unwrap_or("");
        key = format!("{}-{}-{}mhz", ddr, normalize_capacity(capacity), speed_num);
    } else {
        return extended_product_keys(&combined, &normalized_combined);
    }

    let capacities = material_capacities(&text);
    let mut final_key = key;
    if matches!(family.as_str(), "iphone" | "pixel" | "galaxy-s") {
        if capacities.len() != 1 { return Vec::new(); }
        final_key.push('-');
        final_key.push_str(&capacities[0]);
    }
    vec![format!("{}:{}", family, final_key)]
}
