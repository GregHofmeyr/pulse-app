use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(name = "pulse-app-server")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Subcommand)]
enum Cmd {
    /// Run the HTTP + gateway server
    Serve,
    /// Apply any pending database migrations and exit (needs only PULSE_DB_URL)
    Migrate,
    /// Check the clips storage settings: PUT, HEAD, GET and DELETE a tiny probe object (needs
    /// only the PULSE_CLIPS_S3_* variables)
    ClipsCheck,
    /// Print each server's live clip storage and the estimated monthly cost (needs only
    /// PULSE_DB_URL)
    ClipStorage,
    /// Print what the bucket holds by kind (message files, temporary files, unsent uploads, clips)
    /// and what's on disk (thumbnails, sounds, emoji, avatars, …), with the estimated monthly cost,
    /// then the top people by sent files kept (#291) (needs only PULSE_DB_URL)
    Storage,
    /// Print who's on which app version: each person's version, last update check (and what it was told) and last
    /// seen (#534) (needs only PULSE_DB_URL; reads PULSE_UPDATES_DIR for the published version)
    Versions,
    /// Print who keeps trying invite codes that don't work (#485): each address (and account, when signed in) with
    /// its failures by kind, first and last seen, the codes it tried (cut to 4 characters) and whether it's blocked
    /// now; unknown codes and traps first (needs only PULSE_DB_URL)
    InviteFailures {
        /// How many days back to look
        #[arg(long, default_value_t = pulse_server::servers::invite_failures::DEFAULT_DAYS,
              value_parser = clap::value_parser!(i64).range(1..=3650))]
        days: i64,
        /// Print each failed lookup instead, newest first
        #[arg(long)]
        raw: bool,
    },
    /// Print a fresh single-use invite code (bootstraps the first account)
    CreateInvite,
    /// Write a consistent snapshot of the database to PATH (must not exist yet)
    Backup { path: std::path::PathBuf },
    /// Turn off two-factor authentication for a user who is locked out (needs no key)
    #[command(name = "reset-2fa")]
    Reset2fa { username: String },
    /// Set a user's password, read as one line from stdin (never an argument), and sign out all
    /// of their sessions
    ResetPassword { username: String },
    /// Sign a user out everywhere: delete all of their sessions
    RevokeSessions { username: String },
    /// List the newest bug/crash reports and ideas
    Reports {
        #[arg(long, default_value_t = 20)]
        limit: i64,
    },
    /// Show one report (by the short id from `reports`) and mark it seen
    Report {
        id: String,
        /// Also print the attached app log
        #[arg(long)]
        log: bool,
        /// Write the attached mic sample's two WAVs into the current folder
        #[arg(long)]
        sample: bool,
    },
    /// Award, reset or inspect badges (testing; never exposed in the app)
    #[command(subcommand)]
    Badge(BadgeCmd),
}

#[derive(Subcommand)]
enum BadgeCmd {
    /// Give a user a badge at a tier (unseen; the running server shows no toast)
    Award {
        username: String,
        key: String,
        #[arg(long, default_value_t = 1)]
        tier: u8,
    },
    /// Take a badge away, or with --tier only that tier and above
    Reset {
        username: String,
        key: String,
        #[arg(long)]
        tier: Option<u8>,
    },
    /// Print a user's badge counters and the badges they hold
    Stats { username: String },
    /// Set one badge counter, so the next real event triggers the unlock
    SetStat {
        username: String,
        stat: String,
        value: i64,
    },
    /// Give a badge a picture (PNG, JPEG, GIF or WebP; a still, fitted within 256 px), replacing
    /// any it had; it shows instead of the emoji on the next catalogue load
    Art {
        key: String,
        path: std::path::PathBuf,
    },
    /// Take a badge's picture away: it shows its emoji again
    ClearArt { key: String },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();
    let cmd = Cli::parse().cmd;
    // Every arm that needs the full settings loads them itself: `migrate` and `clips-check` read
    // only their own variables, so they run without the LiveKit settings.
    let cfg = || pulse_server::config::Config::from_env();
    match cmd {
        Cmd::Migrate => migrate().await,
        Cmd::ClipsCheck => clips_check().await,
        Cmd::ClipStorage => clip_storage().await,
        Cmd::Storage => storage().await,
        Cmd::Versions => versions().await,
        Cmd::InviteFailures { days, raw } => invite_failures(days, raw).await,
        Cmd::Serve => pulse_server::serve(cfg()?).await,
        Cmd::CreateInvite => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            println!("{}", pulse_server::auth::invites::create(&db, None).await?);
            Ok(())
        }
        Cmd::Backup { path } => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            pulse_server::db::backup(&db, &path).await
        }
        Cmd::Reset2fa { username } => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let name = pulse_server::auth::two_factor::reset(&db, &username).await?;
            println!(
                "two-factor turned off for {name}: they can sign in with their password and set it up again"
            );
            Ok(())
        }
        // The running server isn't told directly: REST calls with a deleted session fail at once,
        // and the sessions are noted as revoked, so its sweeper closes their real-time connections
        // (the apps go to sign-in) and ends their calls, streams and ghost watches within about
        // 10 s (#372, #466).
        Cmd::ResetPassword { username } => {
            let cfg = cfg()?;
            let password = pulse_server::auth::routes::read_password_line(std::io::stdin().lock())?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let (name, n) =
                pulse_server::auth::routes::reset_password(&db, &username, &password).await?;
            println!("password reset for {name}; signed out {n} {}", sessions(n));
            Ok(())
        }
        Cmd::RevokeSessions { username } => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let (name, n) = pulse_server::auth::routes::revoke_sessions(&db, &username).await?;
            println!("signed out {n} {} of {name}", sessions(n));
            Ok(())
        }
        Cmd::Badge(cmd) => {
            use pulse_server::badges::admin;
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let lines = match cmd {
                BadgeCmd::Award {
                    username,
                    key,
                    tier,
                } => vec![admin::award(&db, &username, &key, tier).await?],
                BadgeCmd::Reset {
                    username,
                    key,
                    tier,
                } => vec![admin::reset(&db, &username, &key, tier).await?],
                BadgeCmd::Stats { username } => admin::show(&db, &username).await?,
                BadgeCmd::SetStat {
                    username,
                    stat,
                    value,
                } => vec![admin::set_stat(&db, &username, &stat, value).await?],
                BadgeCmd::Art { key, path } => {
                    pulse_server::media::writes_ok(&cfg)?;
                    vec![admin::set_art(&db, &cfg.media_dir, &key, &path).await?]
                }
                BadgeCmd::ClearArt { key } => vec![admin::clear_art(&db, &key).await?],
            };
            for l in lines {
                println!("{l}");
            }
            Ok(())
        }
        Cmd::Reports { limit } => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let rows = pulse_server::reports::store::list(&db, limit).await?;
            if rows.is_empty() {
                println!("no reports");
            }
            for r in rows {
                println!(
                    "{}  {}  {:<16} {:<15} {:3}  {}",
                    r.short,
                    &r.created_at[..16],
                    r.username,
                    r.kind,
                    if r.seen { "" } else { "new" },
                    r.headline
                );
            }
            Ok(())
        }
        Cmd::Report { id, log, sample } => {
            let cfg = cfg()?;
            let db = pulse_server::db::connect(&cfg.db_url).await?;
            let r = pulse_server::reports::store::find(&db, &id).await?;
            let l = &r.listed;
            println!(
                "#{}  {}  {}  {}\n",
                l.short, l.created_at, l.username, l.kind
            );
            println!(
                "{}\n",
                if r.text.is_empty() {
                    "(no text)"
                } else {
                    &r.text
                }
            );
            // #607: the performance figures first, then everything
            let summary = pulse_server::reports::summary::lines(&r.meta);
            if !summary.is_empty() {
                println!("{}\n", summary.join("\n"));
            }
            println!("{}", serde_json::to_string_pretty(&r.meta)?);
            if log {
                println!("\n----- app log -----\n{}", r.log);
            } else {
                println!("\n({} KB of log: add --log)", r.log.len() / 1024);
            }
            if sample {
                match pulse_server::reports::store::mic_sample(&db, &l.id).await? {
                    Some(s) => {
                        let here = std::env::current_dir()?;
                        for (tap, bytes) in [("raw", &s.raw), ("sent", &s.sent)] {
                            let path = pulse_server::reports::store::write_sample_file(
                                &here, &l.short, tap, bytes,
                            )?;
                            println!("wrote {}", path.display());
                        }
                    }
                    None => println!("(no mic sample with this report)"),
                }
            } else if r.has_sample {
                println!("(a mic sample came with it: add --sample to write its WAVs here)");
            }
            pulse_server::reports::store::mark_seen(&db, &l.id).await?;
            Ok(())
        }
    }
}

fn sessions(n: u64) -> &'static str {
    if n == 1 { "session" } else { "sessions" }
}

/// `migrate` reads only the database URL: no LiveKit settings are needed to run it.
async fn migrate() -> anyhow::Result<()> {
    let url = std::env::var("PULSE_DB_URL").unwrap_or_else(|_| "sqlite://pulse.db".into());
    println!("database: {url}");
    let version = pulse_server::db::migrate(&url).await?;
    println!("migrated: {version}");
    Ok(())
}

/// Likewise `clips-check` needs only the storage settings.
async fn clips_check() -> anyhow::Result<()> {
    let Some(store) = pulse_server::config::ClipStoreConfig::from_env()? else {
        anyhow::bail!("clips storage isn't configured: set the PULSE_CLIPS_S3_* variables");
    };
    let r2 = pulse_server::media::r2::R2::new(&store)?;
    match r2.probe().await {
        Ok(()) => {
            println!("clips storage ok");
            Ok(())
        }
        Err(step) => anyhow::bail!("{step}"),
    }
}

/// `storage` reads only the database, opened read-only, like `clip-storage`.
async fn storage() -> anyhow::Result<()> {
    let url = std::env::var("PULSE_DB_URL").unwrap_or_else(|_| "sqlite://pulse.db".into());
    let db = pulse_server::db::connect_read_only(&url)
        .await
        .map_err(|e| anyhow::anyhow!("couldn't open the database {url}: {e}"))?;
    use pulse_server::attachments::storage;
    let usage = storage::usage(&db).await?;
    println!("{}", storage::format_report(&usage));
    let people = storage::by_person(&db, storage::TOP_PEOPLE).await?;
    println!("\n{}", storage::format_people(&people));
    Ok(())
}

/// `versions` reads only the database, opened read-only, and the published manifest's version if there is one.
async fn versions() -> anyhow::Result<()> {
    let url = std::env::var("PULSE_DB_URL").unwrap_or_else(|_| "sqlite://pulse.db".into());
    let db = pulse_server::db::connect_read_only(&url)
        .await
        .map_err(|e| anyhow::anyhow!("couldn't open the database {url}: {e}"))?;
    let dir = std::env::var("PULSE_UPDATES_DIR").unwrap_or_else(|_| "/data/updates".into());
    let latest = std::fs::read(std::path::Path::new(&dir).join("latest.json"))
        .ok()
        .and_then(|b| pulse_server::app_versions::manifest_version(&b));
    let rows = pulse_server::app_versions::list(&db).await?;
    println!(
        "{}",
        pulse_server::app_versions::format_report(&rows, latest.as_deref())
    );
    Ok(())
}

/// `invite-failures` reads only the database, opened read-only.
async fn invite_failures(days: i64, raw: bool) -> anyhow::Result<()> {
    use pulse_server::servers::invite_failures as report;
    let url = std::env::var("PULSE_DB_URL").unwrap_or_else(|_| "sqlite://pulse.db".into());
    let db = pulse_server::db::connect_read_only(&url)
        .await
        .map_err(|e| anyhow::anyhow!("couldn't open the database {url}: {e}"))?;
    let now = jiff::Timestamp::now();
    if raw {
        let since = now - jiff::SignedDuration::from_hours(days * 24);
        println!("{}", report::format_raw(&report::rows(&db, since).await?));
    } else {
        println!(
            "{}",
            report::format_report(&report::report(&db, days, now).await?)
        );
    }
    Ok(())
}

/// `clip-storage` reads only the database, opened read-only: it never migrates or creates one.
async fn clip_storage() -> anyhow::Result<()> {
    let url = std::env::var("PULSE_DB_URL").unwrap_or_else(|_| "sqlite://pulse.db".into());
    let db = pulse_server::db::connect_read_only(&url)
        .await
        .map_err(|e| anyhow::anyhow!("couldn't open the database {url}: {e}"))?;
    let usage = pulse_server::clips::usage_by_server(&db).await?;
    println!("{}", pulse_server::clips::format_storage_report(&usage));
    Ok(())
}
