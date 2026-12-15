//! The `invite-failures` command (#485, `just invite-failures`): who keeps trying invite codes that don't work, read
//! from the failure log (`invite_failures`, kept [`rules::FAILURE_RETENTION_DAYS`] days). Each source (an address,
//! and the account when signed in) gets one line: how many failures of each kind, first and last seen, whether its
//! lookups are blocked right now, the codes it tried (cut to [`SHOWN_CODE_CHARS`] characters: a friend's typo is
//! still nearly a real code) and its last user agent. Unknown codes and traps (the suspicious ones) come first, then
//! codes that once worked (expired, used up, revoked: someone has an old link and needs a new invite). `--raw` prints
//! the rows instead. Read-only; never shown in the app.

use std::collections::HashMap;

use jiff::Timestamp;
use pulse_protocol::ids::UserId;
use sqlx::SqlitePool;

use crate::db::stamp;
use crate::error::AppResult;
use crate::limits::server_invites as rules;
use crate::servers::invites::lookups_blocked;

/// How far back the report looks when no `--days` is given.
pub const DEFAULT_DAYS: i64 = 30;
/// How much of a tried code is shown.
pub const SHOWN_CODE_CHARS: usize = 4;
/// How many of a source's codes are shown (the rest are counted).
const SHOWN_CODES: usize = 5;
/// How much of a user agent is shown.
const SHOWN_AGENT_CHARS: usize = 60;

/// The kinds that only a guesser or a script produces.
const SUSPICIOUS: [&str; 2] = ["unknown", "trap"];
/// The kinds of a code that once worked.
const DEAD_LINKS: [&str; 3] = ["expired", "used_up", "revoked"];

/// One failed lookup, as logged.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Row {
    pub at: String,
    pub ip: String,
    pub user_id: Option<String>,
    /// The account's name, when the lookup was signed in and the account still exists.
    pub username: Option<String>,
    pub user_agent: Option<String>,
    pub code: String,
    pub kind: String,
}

/// The failed lookups since `since`, newest first.
pub async fn rows(db: &SqlitePool, since: Timestamp) -> AppResult<Vec<Row>> {
    Ok(sqlx::query_as(
        "SELECT f.at, f.ip, f.user_id, u.username, f.user_agent, f.code, f.kind
         FROM invite_failures f LEFT JOIN users u ON u.id = f.user_id
         WHERE f.at >= ? ORDER BY f.at DESC, f.id DESC",
    )
    .bind(stamp(since))
    .fetch_all(db)
    .await?)
}

/// One source's failures of one group of kinds.
#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    pub ip: String,
    pub user_id: Option<String>,
    pub username: Option<String>,
    /// `(kind, count)` in the group's order, only the kinds it has.
    pub counts: Vec<(&'static str, u64)>,
    pub total: u64,
    pub first: String,
    pub last: String,
    pub last_agent: Option<String>,
    /// The distinct codes tried, newest first, cut to [`SHOWN_CODE_CHARS`].
    pub codes: Vec<String>,
    /// Whether its lookups are blocked right now (the address or the account).
    pub blocked: bool,
}

/// The report: suspicious sources first, then old links.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub days: i64,
    pub suspicious: Vec<Source>,
    pub dead_links: Vec<Source>,
}

/// `code` cut to [`SHOWN_CODE_CHARS`], with `…` when it was longer.
pub fn cut_code(code: &str) -> String {
    let mut out: String = code.chars().take(SHOWN_CODE_CHARS).collect();
    if code.chars().count() > SHOWN_CODE_CHARS {
        out.push('…');
    }
    out
}

/// `rows` (newest first) of the `kinds` grouped by source, most failures first (then the most recent).
pub fn group(rows: &[Row], kinds: &[&'static str]) -> Vec<Source> {
    let mut order: Vec<(String, Option<String>)> = Vec::new();
    let mut by: HashMap<(String, Option<String>), Source> = HashMap::new();
    for r in rows {
        let Some(&kind) = kinds.iter().find(|k| **k == r.kind) else {
            continue;
        };
        let key = (r.ip.clone(), r.user_id.clone());
        let s = by.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            // the first row seen is the newest
            Source {
                ip: r.ip.clone(),
                user_id: r.user_id.clone(),
                username: r.username.clone(),
                counts: Vec::new(),
                total: 0,
                first: r.at.clone(),
                last: r.at.clone(),
                last_agent: r.user_agent.clone(),
                codes: Vec::new(),
                blocked: false,
            }
        });
        s.total += 1;
        s.first = r.at.clone();
        match s.counts.iter_mut().find(|(k, _)| *k == kind) {
            Some((_, n)) => *n += 1,
            None => s.counts.push((kind, 1)),
        }
        let code = cut_code(&r.code);
        if !s.codes.contains(&code) {
            s.codes.push(code);
        }
    }
    let mut out: Vec<Source> = order
        .into_iter()
        .filter_map(|k| by.remove(&k))
        .map(|mut s| {
            s.counts
                .sort_by_key(|(k, _)| kinds.iter().position(|x| x == k));
            s
        })
        .collect();
    out.sort_by(|a, b| b.total.cmp(&a.total).then_with(|| b.last.cmp(&a.last)));
    out
}

/// The report over the last `days` days before `now`, with each source's block worked out as of `now`.
pub async fn report(db: &SqlitePool, days: i64, now: Timestamp) -> AppResult<Report> {
    let since = now - jiff::SignedDuration::from_hours(days * 24);
    let rows = rows(db, since).await?;
    let mut r = Report {
        days,
        suspicious: group(&rows, &SUSPICIOUS),
        dead_links: group(&rows, &DEAD_LINKS),
    };
    for s in r.suspicious.iter_mut().chain(r.dead_links.iter_mut()) {
        let user = s.user_id.as_deref().and_then(|u| u.parse::<UserId>().ok());
        s.blocked = lookups_blocked(db, &s.ip, user, now).await?;
    }
    Ok(r)
}

/// `2026-11-20T08:15:30.123Z` → `2026-11-20 08:15`.
fn short(t: &str) -> String {
    if t.len() >= 16 {
        format!("{} {}", &t[..10], &t[11..16])
    } else {
        t.to_string()
    }
}

fn who(ip: &str, username: Option<&str>, user_id: Option<&str>) -> String {
    match (username, user_id) {
        (Some(name), _) => format!("{ip} ({name})"),
        (None, Some(_)) => format!("{ip} (a deleted account)"),
        (None, None) => ip.to_string(),
    }
}

fn agent(a: Option<&str>) -> String {
    match a {
        Some(a) if a.chars().count() > SHOWN_AGENT_CHARS => {
            format!("{}…", a.chars().take(SHOWN_AGENT_CHARS).collect::<String>())
        }
        Some(a) => a.to_string(),
        None => "-".into(),
    }
}

fn section(out: &mut Vec<String>, title: &str, sources: &[Source]) {
    out.push(String::new());
    out.push(title.to_string());
    if sources.is_empty() {
        out.push("  none".into());
        return;
    }
    for s in sources {
        let counts: Vec<String> = s
            .counts
            .iter()
            .map(|(k, n)| format!("{n} {}", k.replace('_', " ")))
            .collect();
        let mut codes = s
            .codes
            .iter()
            .take(SHOWN_CODES)
            .cloned()
            .collect::<Vec<_>>()
            .join(" ");
        if s.codes.len() > SHOWN_CODES {
            codes.push_str(&format!(" (+{} more)", s.codes.len() - SHOWN_CODES));
        }
        out.push(format!(
            "{:>5}  {}{}",
            s.total,
            who(&s.ip, s.username.as_deref(), s.user_id.as_deref()),
            if s.blocked { "  BLOCKED" } else { "" }
        ));
        out.push(format!(
            "       {}  {} → {}",
            counts.join(", "),
            short(&s.first),
            short(&s.last)
        ));
        out.push(format!("       codes: {codes}"));
        out.push(format!("       agent: {}", agent(s.last_agent.as_deref())));
    }
}

/// The grouped report.
pub fn format_report(r: &Report) -> String {
    let mut out = vec![format!(
        "failed invite code lookups, last {} days (codes cut to {SHOWN_CODE_CHARS} characters; the log keeps {} days)",
        r.days,
        rules::FAILURE_RETENTION_DAYS
    )];
    section(
        &mut out,
        &format!(
            "unknown codes and traps ({} unknown codes in an hour, or one trap, block for a day):",
            rules::UNKNOWN_CODES_TO_BLOCK
        ),
        &r.suspicious,
    );
    section(
        &mut out,
        "codes that once worked (an old link: they may need a new invite):",
        &r.dead_links,
    );
    out.join("\n")
}

/// `--raw`: one line per failed lookup, newest first.
pub fn format_raw(rows: &[Row]) -> String {
    if rows.is_empty() {
        return "no failed lookups".into();
    }
    rows.iter()
        .map(|r| {
            format!(
                "{}  {:<8} {:<6} {}  {}",
                short(&r.at),
                r.kind,
                cut_code(&r.code),
                who(&r.ip, r.username.as_deref(), r.user_id.as_deref()),
                agent(r.user_agent.as_deref())
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(at: &str, ip: &str, user: Option<&str>, code: &str, kind: &str) -> Row {
        Row {
            at: format!("2026-12-{at}:00.000Z"),
            ip: ip.into(),
            user_id: user.map(|u| format!("id-{u}")),
            username: user.map(String::from),
            user_agent: Some(format!("agent-{at}")),
            code: code.into(),
            kind: kind.into(),
        }
    }

    #[test]
    fn codes_are_cut_to_four_characters() {
        assert_eq!(cut_code("abcdefghjk"), "abcd…");
        assert_eq!(cut_code("abcd"), "abcd");
        assert_eq!(cut_code("ab"), "ab");
        assert_eq!(cut_code("ééééé"), "éééé…");
    }

    #[test]
    fn sources_group_by_address_and_account_most_failures_first() {
        // newest first, as `rows` returns them
        let rows = [
            row("14T10:00", "10.0.0.2", None, "zzzzzzzzzz", "unknown"),
            row("14T09:00", "10.0.0.1", Some("kim"), "oldlinkaaa", "expired"),
            row("13T09:00", "10.0.0.1", None, "bbbbbbbbbb", "trap"),
            row("12T09:00", "10.0.0.1", None, "aaaaaaaaaa", "unknown"),
            row("11T09:00", "10.0.0.1", None, "aaaaaaaaaa", "unknown"),
            row("10T09:00", "10.0.0.1", Some("kim"), "oldlinkaaa", "used_up"),
        ];
        let sus = group(&rows, &SUSPICIOUS);
        assert_eq!(sus.len(), 2);
        let top = &sus[0];
        assert_eq!(
            (top.ip.as_str(), top.user_id.as_deref()),
            ("10.0.0.1", None)
        );
        assert_eq!(top.total, 3);
        assert_eq!(top.counts, [("unknown", 2), ("trap", 1)]);
        assert_eq!(top.codes, ["bbbb…", "aaaa…"]);
        assert_eq!(top.first, "2026-12-11T09:00:00.000Z");
        assert_eq!(top.last, "2026-12-13T09:00:00.000Z");
        assert_eq!(top.last_agent.as_deref(), Some("agent-13T09:00"));
        assert_eq!(sus[1].ip, "10.0.0.2");

        // signed in, a separate source from the same address signed out; friends' old links are kept
        let dead = group(&rows, &DEAD_LINKS);
        assert_eq!(dead.len(), 1);
        assert_eq!(dead[0].username.as_deref(), Some("kim"));
        assert_eq!(dead[0].counts, [("expired", 1), ("used_up", 1)]);
        assert_eq!(dead[0].codes, ["oldl…"]);
    }

    #[test]
    fn the_report_puts_suspicious_sources_first_and_never_prints_a_whole_code() {
        let rows = [
            row("14T09:00", "10.0.0.1", Some("kim"), "oldlinkaaa", "expired"),
            row("13T09:00", "10.0.0.9", None, "guessguess", "unknown"),
        ];
        let mut suspicious = group(&rows, &SUSPICIOUS);
        suspicious[0].blocked = true;
        let r = Report {
            days: 30,
            suspicious,
            dead_links: group(&rows, &DEAD_LINKS),
        };
        let out = format_report(&r);
        let unknown = out.find("unknown codes and traps").unwrap();
        let dead = out.find("codes that once worked").unwrap();
        assert!(unknown < dead, "{out}");
        let guess = out.find("10.0.0.9  BLOCKED").expect(&out);
        let kim = out.find("10.0.0.1 (kim)").expect(&out);
        assert!(unknown < guess && guess < dead && dead < kim, "{out}");
        assert!(
            out.contains("1 expired  2026-12-14 09:00 → 2026-12-14 09:00"),
            "{out}"
        );
        assert!(
            !out.contains("guessguess") && !out.contains("oldlinkaaa"),
            "{out}"
        );

        let empty = format_report(&Report {
            days: 7,
            suspicious: vec![],
            dead_links: vec![],
        });
        assert_eq!(empty.matches("  none").count(), 2, "{empty}");

        let raw = format_raw(&rows);
        assert_eq!(raw.lines().count(), 2);
        assert!(
            raw.starts_with("2026-12-14 09:00  expired  oldl…  10.0.0.1 (kim)"),
            "{raw}"
        );
        assert!(!raw.contains("guessguess"), "{raw}");
        assert_eq!(format_raw(&[]), "no failed lookups");
    }
}
