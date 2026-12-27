use crate::valuation::ValuationResult;
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum DupGroup {
    Single(i64),
    Group(u32),
}

impl DupGroup {
    pub fn id_string(self) -> String {
        match self {
            DupGroup::Single(id) => format!("single-{}", id),
            DupGroup::Group(id) => format!("dup-{}", id),
        }
    }
}

#[derive(Clone, Copy)]
pub struct DupInfo {
    pub group: DupGroup,
    pub count: u32,
    pub secondary: bool,
}

impl DupInfo {
    pub fn single(id: i64) -> Self {
        Self { group: DupGroup::Single(id), count: 1, secondary: false }
    }
    pub fn group_id(&self) -> String { self.group.id_string() }
    pub fn role(&self) -> &'static str { if self.secondary { "secondary" } else { "primary" } }
}

#[derive(Clone)]
pub struct PredictionResult {
    pub preference_score: f64,
    pub confidence: f64,
    pub reliability: Option<f64>,
    pub reasons: Vec<String>,
}

#[derive(Clone)]
pub struct ClassificationResult {
    pub post_type: &'static str,
    pub is_filtered: bool,
    pub spam_score: f64,
    pub reasons: Vec<String>,
}

#[derive(Clone)]
pub struct RiskResult {
    pub risk_score: f64,
    pub raw_score: f64,
    pub risk_reasons: Vec<String>,
    pub risk_level: &'static str,
}

#[derive(Clone)]
pub struct ScoreCore {
    pub deal_score: f64,
    pub is_deal: bool,
    pub price_score: f64,
    pub seller_score: f64,
    pub age_score: f64,
    pub preference_score: f64,
    pub detail_score: f64,
    pub image_score: f64,
    pub condition_score: f64,
    pub economics_score: f64,
    pub confidence_score: f64,
    pub market_confidence: f64,
    pub market_reference_median: Option<f64>,
    pub market_reference_source: &'static str,
    pub market_evidence_tier: &'static str,
    pub penalty: f64,
    pub estimated_negotiation_price: f64,
    pub price_vs_median: Option<f64>,
    pub trend_direction: &'static str,
    pub risk_flags: Vec<&'static str>,
    pub base_score: f64,
    pub confidence_adjustment: f64,
    pub bad_deal_penalty: f64,
    pub risk_penalty: f64,
    pub buying_eligible: bool,
}

impl Default for ScoreCore {
    fn default() -> Self {
        Self {
            deal_score: 0.0,
            is_deal: false,
            price_score: 0.0,
            seller_score: 0.0,
            age_score: 0.0,
            preference_score: 50.0,
            detail_score: 0.0,
            image_score: 0.0,
            condition_score: 0.0,
            economics_score: 0.0,
            confidence_score: 0.0,
            market_confidence: 0.0,
            market_reference_median: None,
            market_reference_source: "none",
            market_evidence_tier: "none",
            penalty: 0.0,
            estimated_negotiation_price: 0.0,
            price_vs_median: None,
            trend_direction: "flat",
            risk_flags: Vec::new(),
            base_score: 0.0,
            confidence_adjustment: 0.0,
            bad_deal_penalty: 0.0,
            risk_penalty: 0.0,
            buying_eligible: false,
        }
    }
}

#[derive(Clone)]
pub struct Derived {
    pub dup: DupInfo,
    pub valuation: ValuationResult,
    pub prediction: PredictionResult,
    pub classification: ClassificationResult,
    pub risk: RiskResult,
    pub relevance_score: i64,
    pub relevance_type: &'static str,
    pub relevance_flags: Vec<&'static str>,
    pub relevance_reasons: Vec<&'static str>,
    pub market_delta: Option<f64>,
    pub market_rating: &'static str,
    pub score: Option<ScoreCore>,
}

impl Default for Derived {
    fn default() -> Self {
        Self {
            dup: DupInfo::single(0),
            valuation: ValuationResult::empty(),
            prediction: PredictionResult { preference_score: 50.0, confidence: 0.0, reliability: None, reasons: vec!["No training data yet".to_string()] },
            classification: ClassificationResult { post_type: "WTS", is_filtered: false, spam_score: 0.0, reasons: Vec::new() },
            risk: RiskResult { risk_score: 0.0, raw_score: 0.0, risk_reasons: Vec::new(), risk_level: "low" },
            relevance_score: 72,
            relevance_type: "standard_listing",
            relevance_flags: Vec::new(),
            relevance_reasons: Vec::new(),
            market_delta: None,
            market_rating: "unknown",
            score: None,
        }
    }
}

#[derive(Clone)]
pub struct FilterRecord {
    pub filter_type: String,
    pub phrase: String,
    pub phrase_lower: String,
    pub reason: String,
}

#[derive(Clone)]
pub struct SellerRecord {
    pub seller_id: String,
    pub seller_name: String,
    pub reason: String,
}

#[derive(Clone)]
pub struct LabelRecord {
    pub listing_id: i64,
    pub user_rating: String,
    pub payload: Value,
}

#[derive(Clone)]
pub struct OverrideRecord {
    pub a: i64,
    pub b: i64,
    pub action: String,
}
