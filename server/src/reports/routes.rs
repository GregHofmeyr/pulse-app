use axum::extract::{DefaultBodyLimit, State};
use axum::routing::post;
use axum::{Json, Router};
use pulse_protocol::rest::{CreateReportRequest, CreateReportResponse};

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};

/// Room for a 512 KB log, text and meta, and a mic sample's two 768 KB WAVs as base64 (2 MB, #584); everything else
/// keeps axum's default.
const BODY_LIMIT: usize = 3 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/reports", post(create))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

async fn create(
    State(s): State<AppState>,
    AuthUser(me): AuthUser,
    Json(req): Json<CreateReportRequest>,
) -> AppResult<Json<CreateReportResponse>> {
    if !s.limits.report_user.hit(&me.to_string()) {
        return Err(AppError::TooManyRequests(None));
    }
    crate::media::writes_ok(&s.cfg)?;
    let id = super::store::insert(&s.db, me, &req).await?;
    // whether a mic sample came, never anything of it
    let mic_sample = req.mic_sample.is_some();
    tracing::info!(%me, kind = req.kind.as_str(), %id, mic_sample, "report received");
    Ok(Json(CreateReportResponse { id }))
}
