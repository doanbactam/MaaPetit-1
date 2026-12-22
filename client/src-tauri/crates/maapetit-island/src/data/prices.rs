use super::s;
use serde_json::{json, Value};

struct Row {
    name: String,
    rarity: &'static str,
    rank: u8,
    count: u64,
    radiant: u64,
}

pub(super) struct SpeciesProjection {
    pub income: String,
    pub rows: Vec<String>,
    pub entries: Vec<Value>,
    pub counts: [u64; 4], // [radiant, gold, purple, normal]
    pub kinds: usize,
}
pub(super) fn number(v: u64, lang: &str) -> String {
    let sep = if lang == "vi-VN" { '.' } else { ',' };
    let text = v.to_string();
    let mut result = String::new();
    for (i, c) in text.chars().enumerate() {
        if i != 0 && (text.len() - i).is_multiple_of(3) {
            result.push(sep)
        }
        result.push(c)
    }
    result
}
pub(super) fn lookup<'a>(c: &'a Value, name: &str) -> &'a Value {
    let key = name.trim();
    if let Some(item) = c["prices"].get(key) {
        return item;
    }
    let normalized: String = key
        .chars()
        .map(|ch| {
            c["variants"][ch.to_string()]
                .as_str()
                .and_then(|v| v.chars().next())
                .unwrap_or(ch)
        })
        .collect();
    &c["prices"][c["aliases"][&normalized].as_str().unwrap_or(&normalized)]
}
fn items_in<'a>(doc: &'a Value, field: &str) -> impl Iterator<Item = (&'a String, &'a Value)> {
    doc[field]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, qty)| qty.as_u64().unwrap_or_default() > 0)
}
pub(super) fn lookup_shore<'a>(c: &'a Value, name: &str) -> &'a Value {
    let key = name.trim();
    if let Some(item) = c["shorePrices"].get(key) {
        return item;
    }
    let normalized: String = key
        .chars()
        .map(|ch| {
            c["variants"][ch.to_string()]
                .as_str()
                .and_then(|v| v.chars().next())
                .unwrap_or(ch)
        })
        .collect();
    &c["shorePrices"][&normalized]
}
#[cfg(test)]
pub(super) fn estimate(doc: &Value, day: &Value, c: &Value) -> (String, Vec<String>) {
    let proj = estimate_fish_panel(doc, day, c);
    (proj.income, proj.rows)
}

fn split_entries(rows: &[Row]) -> (Vec<Value>, [u64; 4]) {
    let mut radiant_entries = vec![];
    let mut regular_entries = vec![];
    let mut counts = [0u64; 4]; // [radiant, gold, purple, normal]
    for r in rows {
        let regular = r.count.saturating_sub(r.radiant);
        if r.radiant > 0 {
            counts[0] += r.radiant;
            radiant_entries.push(json!({
                "name": r.name,
                "rarity": r.rarity,
                "radiant": true,
                "count": r.radiant,
                "revenue": "",
            }));
        }
        if regular > 0 {
            match r.rarity {
                "gold" => counts[1] += regular,
                "purple" => counts[2] += regular,
                _ => counts[3] += regular,
            }
            regular_entries.push(json!({
                "name": r.name,
                "rarity": r.rarity,
                "radiant": false,
                "count": regular,
                "revenue": "",
            }));
        }
    }
    radiant_entries.extend(regular_entries);
    radiant_entries.truncate(512);
    (radiant_entries, counts)
}

fn species_income(kinds: usize, c: &Value) -> String {
    let unit = c["words"]["speciesUnit"].as_str().unwrap_or("种");
    format!("{}{}", number(kinds as u64, s(c, "lang")), unit)
}

fn legacy_rows(rows: Vec<Row>) -> Vec<String> {
    rows.into_iter()
        .take(512)
        .map(|r| format!("{}   ·   × {}", r.name, r.count))
        .collect()
}

pub(super) fn estimate_fish_panel(doc: &Value, day: &Value, c: &Value) -> SpeciesProjection {
    let mut rows = vec![];
    for (name, q) in items_in(doc, "fish") {
        let item = lookup(c, name);
        let qty = q.as_u64().unwrap_or_default();
        let rarity_str = item["rarity"]
            .as_str()
            .or(doc["fish_rarity"][name].as_str())
            .or(day["fish_rarity"][name].as_str())
            .unwrap_or_default();
        let (rarity, rank) = match rarity_str {
            "gold" => ("gold", 0),
            "purple" => ("purple", 1),
            _ => ("normal", 2),
        };
        let radiant = qty.min(doc["radiant_fish"][name].as_u64().unwrap_or_default());
        rows.push(Row {
            name: item["name"].as_str().unwrap_or(name).to_owned(),
            rarity,
            rank,
            count: qty,
            radiant,
        });
    }
    rows.sort_by(|a, b| {
        a.rank
            .cmp(&b.rank)
            .then(b.count.cmp(&a.count))
            .then_with(|| a.name.cmp(&b.name))
    });
    let kinds = rows.len();
    let (entries, counts) = split_entries(&rows);
    SpeciesProjection {
        income: species_income(kinds, c),
        rows: legacy_rows(rows),
        entries,
        counts,
        kinds,
    }
}

pub(super) fn estimate_shore_panel(doc: &Value, day: &Value, c: &Value) -> SpeciesProjection {
    let mut rows = vec![];
    for (name, q) in items_in(doc, "species") {
        let item = lookup_shore(c, name);
        let qty = q.as_u64().unwrap_or_default();
        let rarity_str = item["rarity"]
            .as_str()
            .or(doc["species_rarity"][name].as_str())
            .or(day["species_rarity"][name].as_str())
            .unwrap_or_default();
        let (rarity, rank) = match rarity_str {
            "gold" => ("gold", 0),
            "purple" => ("purple", 1),
            _ => ("normal", 2),
        };
        let radiant = qty.min(doc["radiant_species"][name].as_u64().unwrap_or_default());
        let display = item["name"]
            .as_str()
            .or(c["names"][name].as_str())
            .unwrap_or(name)
            .to_owned();
        rows.push(Row {
            name: display,
            rarity,
            rank,
            count: qty,
            radiant,
        });
    }
    rows.sort_by(|a, b| {
        a.rank
            .cmp(&b.rank)
            .then(b.count.cmp(&a.count))
            .then_with(|| a.name.cmp(&b.name))
    });
    let kinds = rows.len();
    let (entries, counts) = split_entries(&rows);
    SpeciesProjection {
        income: species_income(kinds, c),
        rows: legacy_rows(rows),
        entries,
        counts,
        kinds,
    }
}
