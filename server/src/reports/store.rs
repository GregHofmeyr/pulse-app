use base64::Engine;
use pulse_protocol::ids::{UserId, next_ulid};
use pulse_protocol::rest::{CreateReportRequest, ReportKind, ReportMicSample};
use sqlx::SqlitePool;

use crate::db::now;
use crate::error::{AppError, AppResult};

pub const MAX_TEXT_CHARS: usize = 4000;
pub const MAX_META_BYTES: usize = 16 * 1024;
pub const MAX_LOG_BYTES: usize = 512 * 1024;
/// Each of a mic sample's two WAVs (#584): 15 s at 24 kHz mono 16-bit is 703 KB.
pub const MAX_SAMPLE_BYTES: usize = 768 * 1024;

/// A mic sample's two WAVs, decoded and checked.
pub struct Sample {
    pub raw: Vec<u8>,
    pub sent: Vec<u8>,
}

fn wav(b64: &str) -> AppResult<Vec<u8>> {
    // the base64 is 4/3 the size: refuse an oversized one before decoding it
    if b64.len() > MAX_SAMPLE_BYTES.div_ceil(3) * 4 {
        return Err(AppError::BadRequest("the mic sample is too large".into()));
    }
    let b = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|_| AppError::BadRequest("the mic sample isn't readable".into()))?;
    if b.len() > MAX_SAMPLE_BYTES {
        return Err(AppError::BadRequest("the mic sample is too large".into()));
    }
    if b.len() < 44 || &b[0..4] != b"RIFF" || &b[8..12] != b"WAVE" {
        return Err(AppError::BadRequest("the mic sample isn't a WAV".into()));
    }
    Ok(b)
}

/// The sample decoded, if the report carries one (bug reports only: crashes and ideas never do).
pub fn sample(req: &CreateReportRequest) -> AppResult<Option<Sample>> {
    let Some(ReportMicSample { raw, sent }) = &req.mic_sample else {
        return Ok(None);
    };
    if req.kind != ReportKind::Bug {
        return Err(AppError::BadRequest(
            "only a bug report can carry a mic sample".into(),
        ));
    }
    Ok(Some(Sample {
        raw: wav(raw)?,
        sent: wav(sent)?,
    }))
}

pub fn validate(req: &CreateReportRequest) -> AppResult<()> {
    let bad = |m: &str| Err(AppError::BadRequest(m.into()));
    if req.kind == ReportKind::Bug && req.text.trim().is_empty() {
        return bad("say what happened");
    }
    if req.kind == ReportKind::Idea {
        if req.text.trim().is_empty() {
            return bad("say what the idea is");
        }
        // #218: an idea is only what the person wrote
        if !req.log.is_empty() || req.meta.as_object().is_none_or(|m| !m.is_empty()) {
            return bad("an idea carries no log or diagnostics");
        }
    }
    if req.text.chars().count() > MAX_TEXT_CHARS {
        return bad("report text is too long (4000 characters max)");
    }
    if req.meta.to_string().len() > MAX_META_BYTES {
        return bad("report details are too large");
    }
    if req.log.len() > MAX_LOG_BYTES {
        return bad("report log is too large");
    }
    Ok(())
}

pub async fn insert(db: &SqlitePool, user: UserId, req: &CreateReportRequest) -> AppResult<String> {
    validate(req)?;
    let sample = sample(req)?;
    let id = next_ulid().to_string();
    let mut tx = db.begin().await?;
    sqlx::query(
        "INSERT INTO bug_reports (id, user_id, created_at, kind, text, meta, log) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user.to_string())
    .bind(now())
    .bind(req.kind.as_str())
    .bind(req.text.trim())
    .bind(req.meta.to_string())
    .bind(&req.log)
    .execute(&mut *tx)
    .await?;
    if let Some(s) = sample {
        sqlx::query("INSERT INTO report_mic_samples (report_id, raw, sent) VALUES (?, ?, ?)")
            .bind(&id)
            .bind(s.raw)
            .bind(s.sent)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(id)
}

/// The mic sample sent with report `id` (its full id), if any.
pub async fn mic_sample(db: &SqlitePool, id: &str) -> AppResult<Option<Sample>> {
    let row: Option<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT raw, sent FROM report_mic_samples WHERE report_id = ?")
            .bind(id)
            .fetch_optional(db)
            .await?;
    Ok(row.map(|(raw, sent)| Sample { raw, sent }))
}

#[derive(Debug, Clone)]
pub struct Listed {
    pub id: String,
    pub short: String,
    pub created_at: String,
    pub username: String,
    pub kind: String,
    pub seen: bool,
    pub headline: String,
}

#[derive(Debug, Clone)]
pub struct Full {
    pub listed: Listed,
    pub text: String,
    pub meta: serde_json::Value,
    pub log: String,
    /// Whether a mic sample came with it (#584); [`mic_sample`] reads it.
    pub has_sample: bool,
}

/// What lists show as a report's id: the random tail of the ULID (its head is a timestamp, so
/// reports sent close together would share a prefix).
pub fn short(id: &str) -> String {
    id[id.len().saturating_sub(6)..].to_string()
}

type Row = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    String,
);

fn listed(r: &Row) -> Listed {
    let (id, created_at, username, kind, seen_at, text, meta, _) = r;
    let meta: serde_json::Value = serde_json::from_str(meta).unwrap_or_default();
    let headline = meta["crash"]["message"]
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| text.clone());
    Listed {
        id: id.clone(),
        short: short(id),
        created_at: created_at.clone(),
        username: username.clone(),
        kind: kind.clone(),
        seen: seen_at.is_some(),
        headline: headline
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(60)
            .collect(),
    }
}

const SELECT: &str =
    "SELECT r.id, r.created_at, u.username, r.kind, r.seen_at, r.text, r.meta, r.log
     FROM bug_reports r JOIN users u ON u.id = r.user_id";
/// For one-line listings: everything but the log (up to 512 KB each).
const SELECT_NO_LOG: &str =
    "SELECT r.id, r.created_at, u.username, r.kind, r.seen_at, r.text, r.meta, '' AS log
     FROM bug_reports r JOIN users u ON u.id = r.user_id";

pub async fn list(db: &SqlitePool, limit: i64) -> AppResult<Vec<Listed>> {
    let rows: Vec<Row> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{SELECT_NO_LOG} ORDER BY r.id DESC LIMIT ?"
    )))
    .bind(limit)
    .fetch_all(db)
    .await?;
    Ok(rows.iter().map(listed).collect())
}

pub async fn find(db: &SqlitePool, short_id: &str) -> AppResult<Full> {
    // Plain letters and digits only: "" or a LIKE wildcard would match every report.
    if short_id.is_empty() || !short_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::BadRequest(format!(
            "'{short_id}' isn't a report id (letters and digits, e.g. QXRAZJ)"
        )));
    }
    // ids first (cheap); the full row, log included, only for a single match
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT id FROM bug_reports WHERE id LIKE '%' || ? ORDER BY id DESC")
            .bind(short_id.to_uppercase())
            .fetch_all(db)
            .await?;
    match ids.as_slice() {
        [] => Err(AppError::NotFound),
        [id] => {
            let r: Row = sqlx::query_as(sqlx::AssertSqlSafe(format!("{SELECT} WHERE r.id = ?")))
                .bind(id)
                .fetch_one(db)
                .await?;
            let has_sample: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM report_mic_samples WHERE report_id = ?)",
            )
            .bind(id)
            .fetch_one(db)
            .await?;
            Ok(Full {
                has_sample,
                listed: listed(&r),
                text: r.5.clone(),
                meta: serde_json::from_str(&r.6).unwrap_or_default(),
                log: r.7.clone(),
            })
        }
        all => {
            // enough of each id to tell them apart; the newest 10 (a one-letter id could match hundreds)
            let shown: Vec<&str> = all
                .iter()
                .take(10)
                .map(|id| &id[id.len().saturating_sub(10)..])
                .collect();
            let more = if all.len() > shown.len() { ", …" } else { "" };
            Err(AppError::Conflict(format!(
                "'{short_id}' matches {} reports: {}{more}; use more characters",
                all.len(),
                shown.join(", ")
            )))
        }
    }
}

pub async fn mark_seen(db: &SqlitePool, id: &str) -> AppResult<()> {
    sqlx::query("UPDATE bug_reports SET seen_at = COALESCE(seen_at, ?) WHERE id = ?")
        .bind(now())
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// `report-<short>-mic-<tap>.wav` in `dir`, for `report <id> --sample`. Never replaces a file already there.
pub fn write_sample_file(
    dir: &std::path::Path,
    short: &str,
    tap: &str,
    bytes: &[u8],
) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    let path = dir.join(format!("report-{short}-mic-{tap}.wav"));
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    f.write_all(bytes)?;
    Ok(path)
}
