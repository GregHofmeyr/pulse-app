//! Badges (#49) from quotes, quote awards, Quote of the Year and renames.
mod common;

use common::*;
use pulse_protocol::ids::{ChannelId, LineId, ServerId, UserId};
use pulse_protocol::rest::{Badge, Channel, Message, Profile, QotyEvent};
use pulse_server::badges::{catalogue::stat, stats};
use serde_json::json;

async fn stat_of(app: &TestApp, user: UserId, key: &str) -> i64 {
    let mut c = app.db.acquire().await.unwrap();
    stats::get(&mut c, user, key).await.unwrap()
}

async fn set_stat(app: &TestApp, user: UserId, key: &str, value: i64) {
    let mut c = app.db.acquire().await.unwrap();
    stats::set(&mut c, user, key, value).await.unwrap();
}

async fn badge(app: &TestApp, token: &str, user: UserId, key: &str) -> Option<Badge> {
    get_json::<Profile>(app, token, &format!("/users/{user}/profile"))
        .await
        .badges
        .into_iter()
        .find(|b| b.key == key)
}

fn vendetta(on: UserId) -> String {
    format!("{}{on}", stat::VENDETTA_PREFIX)
}

/// alex and sam in alex's server "Main", with a quotes channel.
struct World {
    app: TestApp,
    alex: (UserId, String),
    sam: (UserId, String),
    server: ServerId,
    quotes: ChannelId,
}

async fn world() -> World {
    world_with(test_config()).await
}

async fn world_with(cfg: pulse_server::config::Config) -> World {
    let app = spawn_with(cfg).await;
    let alex = register(&app, "alex").await;
    let sam = register(&app, "sam").await;
    let s = create_server(&app, &alex.1, "Main").await;
    let r = join_server(&app, &sam.1, s.id).await;
    assert_eq!(r.status(), 200);
    let r = post_json(
        &app,
        &alex.1,
        &format!("/servers/{}/channels", s.id),
        json!({ "kind": "quotes", "name": "quotes" }),
    )
    .await;
    assert_eq!(r.status(), 200, "create quotes channel");
    let quotes = r.json::<Channel>().await.unwrap().id;
    World {
        app,
        alex,
        sam,
        server: s.id,
        quotes,
    }
}

impl World {
    async fn join(&self, token: &str) {
        let r = join_server(&self.app, token, self.server).await;
        assert_eq!(r.status(), 200);
    }
    async fn member(&self, name: &str) -> (UserId, String) {
        let m = register(&self.app, name).await;
        self.join(&m.1).await;
        m
    }
    /// A quote `token` posts with these lines.
    async fn quote(&self, token: &str, lines: serde_json::Value) -> Message {
        let r = post_json(
            &self.app,
            token,
            &format!("/channels/{}/quotes", self.quotes),
            json!({ "lines": lines }),
        )
        .await;
        assert_eq!(r.status(), 200, "post quote");
        r.json().await.unwrap()
    }
    /// alex quotes one line from each of `speakers`.
    async fn alex_quotes(&self, speakers: &[UserId]) -> Message {
        let lines: Vec<_> = speakers
            .iter()
            .map(|s| json!({ "speaker_id": s, "text": "something" }))
            .collect();
        self.quote(&self.alex.1, json!(lines)).await
    }
    async fn award(&self, token: &str, line: LineId, give: bool) -> u16 {
        let url = self.app.url(&format!("/quote-lines/{line}/award"));
        let r = if give {
            self.app.http.put(url)
        } else {
            self.app.http.delete(url)
        };
        r.bearer_auth(token).send().await.unwrap().status().as_u16()
    }
    async fn link(&self, token: &str, name: &str, user: UserId) {
        let r = self
            .app
            .http
            .put(
                self.app
                    .url(&format!("/servers/{}/speaker-links", self.server)),
            )
            .bearer_auth(token)
            .json(&json!({ "name": name, "user_id": user }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 204, "link");
    }
    async fn rename(&self, token: &str, user: UserId, nickname: Option<&str>) {
        let r = self
            .app
            .http
            .put(
                self.app
                    .url(&format!("/servers/{}/members/{user}/nickname", self.server)),
            )
            .bearer_auth(token)
            .json(&json!({ "nickname": nickname }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200, "rename");
    }
}

#[tokio::test]
async fn friendly_fire_for_quoting_yourself() {
    let w = world().await;
    w.alex_quotes(&[w.alex.0]).await;
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "friendly_fire")
            .await
            .is_some()
    );
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 0);
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(w.alex.0)).await, 0);
}

#[tokio::test]
async fn john_quoter_counts_quotes_not_lines() {
    let w = world().await;
    w.alex_quotes(&[w.sam.0, w.sam.0]).await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 1);
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(w.sam.0)).await, 1);
    // Yourself and sam in one quote: both count, once each.
    w.alex_quotes(&[w.alex.0, w.sam.0]).await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 2);
    assert_eq!(stat_of(&w.app, w.alex.0, stat::FRIENDLY_FIRE).await, 1);
    // A plain name is nobody's.
    w.quote(
        &w.alex.1,
        json!([{ "speaker_name": "A Friend", "text": "hi" }]),
    )
    .await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 2);
    // Nothing for the person quoted.
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTED_OTHERS).await, 0);
}

#[tokio::test]
async fn personal_vendetta_at_twenty_of_one_person() {
    let w = world().await;
    let kim = w.member("kim").await;
    set_stat(&w.app, w.alex.0, &vendetta(w.sam.0), 19).await;
    set_stat(&w.app, w.alex.0, stat::VENDETTA_MAX, 19).await;
    w.alex_quotes(&[w.sam.0]).await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::VENDETTA_MAX).await, 20);
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "personal_vendetta")
            .await
            .is_some()
    );
    w.alex_quotes(&[kim.0]).await;
    w.alex_quotes(&[kim.0]).await;
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(kim.0)).await, 2);
    assert_eq!(stat_of(&w.app, w.alex.0, stat::VENDETTA_MAX).await, 20);
}

#[tokio::test]
async fn quote_awards_follow_give_and_take_back() {
    let w = world().await;
    let kim = w.member("kim").await;
    let q = w.alex_quotes(&[w.sam.0]).await;
    let line = q.quote.unwrap().lines[0].id;
    assert_eq!(w.award(&kim.1, line, true).await, 204);
    assert_eq!(w.award(&kim.1, line, true).await, 204);
    assert_eq!(w.award(&w.alex.1, line, true).await, 204);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 2);
    assert_eq!(w.award(&kim.1, line, false).await, 204);
    assert_eq!(w.award(&kim.1, line, false).await, 204);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 1);
    // Your own line can't be awarded.
    assert_eq!(w.award(&w.sam.1, line, true).await, 403);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 1);

    // The tenth award unlocks Quotable.
    set_stat(&w.app, w.sam.0, stat::QUOTE_AWARDS, 9).await;
    assert_eq!(w.award(&kim.1, line, true).await, 204);
    assert!(badge(&w.app, &w.sam.1, w.sam.0, "quotable").await.is_some());
}

#[tokio::test]
async fn re_pointing_a_link_cant_farm_quote_awards() {
    let w = world().await;
    let kim = w.member("kim").await;
    let jo = w.member("jo").await;
    let q = w
        .quote(
            &w.alex.1,
            json!([{ "speaker_name": "A Friend", "text": "hi" }]),
        )
        .await;
    let line = q.quote.unwrap().lines[0].id;
    // kim has awards of her own, so a wrong debit would show.
    set_stat(&w.app, kim.0, stat::QUOTE_AWARDS, 5).await;
    // Give while it's sam's, take back while it's kim's, over and over: the take-back debits who
    // was credited (sam), never whoever the line points at now.
    w.link(&w.alex.1, "A Friend", w.sam.0).await;
    for _ in 0..3 {
        assert_eq!(w.award(&jo.1, line, true).await, 204);
        w.link(&w.alex.1, "A Friend", kim.0).await;
        assert_eq!(w.award(&jo.1, line, false).await, 204);
        w.link(&w.alex.1, "A Friend", w.sam.0).await;
    }
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 0);
    assert_eq!(stat_of(&w.app, kim.0, stat::QUOTE_AWARDS).await, 5);
    // One honest award is one.
    assert_eq!(w.award(&jo.1, line, true).await, 204);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 1);
    assert_eq!(stat_of(&w.app, kim.0, stat::QUOTE_AWARDS).await, 5);

    // Given while it was sam's, taken back after it became the giver's own: still sam's to lose.
    w.link(&w.alex.1, "A Friend", jo.0).await;
    assert_eq!(w.award(&jo.1, line, false).await, 204);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTE_AWARDS).await, 0);
    assert_eq!(stat_of(&w.app, jo.0, stat::QUOTE_AWARDS).await, 0);

    // Given while nobody's (no link), taken back once linked: nobody was credited.
    let q = w
        .quote(
            &w.alex.1,
            json!([{ "speaker_name": "Nobody Yet", "text": "hi" }]),
        )
        .await;
    let line = q.quote.unwrap().lines[0].id;
    assert_eq!(w.award(&jo.1, line, true).await, 204);
    w.link(&w.alex.1, "Nobody Yet", kim.0).await;
    assert_eq!(w.award(&jo.1, line, false).await, 204);
    assert_eq!(stat_of(&w.app, kim.0, stat::QUOTE_AWARDS).await, 5);
}

#[tokio::test]
async fn qoty_win_counts_and_reopen_takes_it_back() {
    let w = world().await;
    let (fan, _) = register(&w.app, "kim").await;
    let q = w.alex_quotes(&[w.sam.0]).await;
    // A reaction score, so the quote is an option.
    sqlx::query(
        "INSERT INTO reactions (message_id, user_id, emoji, created_at)
         VALUES (?, ?, '😂', '2026-01-01T00:00:00.000Z')",
    )
    .bind(q.id.to_string())
    .bind(fan.to_string())
    .execute(&w.app.db)
    .await
    .unwrap();
    let year = pulse_server::times::utc_date(jiff::Timestamp::now()).year();
    let r = post_json(
        &w.app,
        &w.alex.1,
        &format!("/servers/{}/qoty", w.server),
        json!({ "year": year, "minutes": null }),
    )
    .await;
    assert_eq!(r.status(), 200, "start");
    let e: QotyEvent = r.json().await.unwrap();
    let r = w
        .app
        .http
        .put(w.app.url(&format!("/qoty/{}/vote", e.id)))
        .bearer_auth(&w.alex.1)
        .json(&json!({ "message_id": q.id }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200, "vote");
    let r = post_json(&w.app, &w.alex.1, &format!("/qoty/{}/end", e.id), json!({})).await;
    assert_eq!(r.status(), 200, "end");

    assert_eq!(stat_of(&w.app, w.sam.0, stat::QOTY_WINS).await, 1);
    let won = badge(&w.app, &w.sam.1, w.sam.0, "quote_of_the_year")
        .await
        .expect("won");
    assert_eq!(won.count, 1);
    // The poster didn't win anything.
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QOTY_WINS).await, 0);

    let r = post_json(
        &w.app,
        &w.alex.1,
        &format!("/qoty/{}/reopen", e.id),
        json!({ "minutes": null }),
    )
    .await;
    assert_eq!(r.status(), 200, "reopen");
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QOTY_WINS).await, 0);
    assert!(
        badge(&w.app, &w.sam.1, w.sam.0, "quote_of_the_year")
            .await
            .is_some(),
        "badges are never taken back"
    );

    // Ending again counts the win again.
    let r = post_json(&w.app, &w.alex.1, &format!("/qoty/{}/end", e.id), json!({})).await;
    assert_eq!(r.status(), 200, "end again");
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QOTY_WINS).await, 1);
}

#[tokio::test]
async fn renamed_by_others_only() {
    let w = world().await;
    w.rename(&w.sam.1, w.alex.0, Some("Captain")).await;
    w.rename(&w.sam.1, w.alex.0, Some("Major")).await;
    // The same name again changes nothing.
    w.rename(&w.sam.1, w.alex.0, Some("Major")).await;
    w.rename(&w.alex.1, w.alex.0, Some("Me")).await;
    w.rename(&w.sam.1, w.alex.0, None).await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::RENAMED_BY_OTHERS).await, 2);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::RENAMED_BY_OTHERS).await, 0);

    set_stat(&w.app, w.alex.0, stat::RENAMED_BY_OTHERS, 9).await;
    w.rename(&w.sam.1, w.alex.0, Some("Tenth")).await;
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "identity_crisis")
            .await
            .is_some()
    );
}

/// #128: a typed name already linked to a member counts as that member when the quote is posted;
/// one nobody has linked counts as nobody. Each quote is counted once, as it was posted: linking
/// or re-pointing a name afterwards moves nothing.
#[tokio::test]
async fn a_linked_typed_name_counts_as_its_member_when_posted() {
    let w = world().await;
    let kim = w.member("kim").await;
    // Not linked yet: nobody's.
    w.quote(
        &w.alex.1,
        json!([{ "speaker_name": "Sammy", "text": "hi" }]),
    )
    .await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 0);
    w.link(&w.alex.1, "Sammy", w.sam.0).await;
    // Linking it later doesn't count the quote before.
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 0);
    // Now it's sam's: John Quoter and a vendetta on sam (any case and spacing of the name).
    w.quote(
        &w.alex.1,
        json!([{ "speaker_name": " sammy ", "text": "hi" }]),
    )
    .await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 1);
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(w.sam.0)).await, 1);
    // sam picked directly and by name in one quote: one quote of sam.
    w.quote(
        &w.alex.1,
        json!([
            { "speaker_id": w.sam.0, "text": "a" },
            { "speaker_name": "Sammy", "text": "b" },
        ]),
    )
    .await;
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(w.sam.0)).await, 2);
    // sam quoting a name linked to sam is Friendly Fire.
    w.quote(&w.sam.1, json!([{ "speaker_name": "Sammy", "text": "me" }]))
        .await;
    assert_eq!(stat_of(&w.app, w.sam.0, stat::FRIENDLY_FIRE).await, 1);
    assert_eq!(stat_of(&w.app, w.sam.0, stat::QUOTED_OTHERS).await, 0);
    // Re-pointed to kim: the quotes already counted stay sam's.
    w.link(&w.alex.1, "Sammy", kim.0).await;
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(w.sam.0)).await, 2);
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(kim.0)).await, 0);
    w.quote(
        &w.alex.1,
        json!([{ "speaker_name": "Sammy", "text": "hi" }]),
    )
    .await;
    assert_eq!(stat_of(&w.app, w.alex.0, &vendetta(kim.0)).await, 1);
    assert_eq!(stat_of(&w.app, w.alex.0, stat::QUOTED_OTHERS).await, 3);
}

/// #127: quoted by someone else in a quote posted between 02:00 and 05:00 South African time
/// earns 3 am Thoughts; quoting yourself then doesn't.
#[tokio::test]
async fn three_am_thoughts_for_being_quoted_in_the_small_hours() {
    use pulse_server::badges::{engine, hooks};
    let w = world().await;
    let kim = w.member("kim").await;
    let at = |s: &str| pulse_server::times::parse(s).unwrap();
    let quoted = |poster: UserId, speakers: Vec<UserId>, when: &'static str| {
        let app = &w.app;
        async move {
            let mut c = app.db.acquire().await.unwrap();
            let check = hooks::quoted(&mut c, poster, &speakers, at(when))
                .await
                .unwrap();
            drop(c);
            engine::after(&app.state(), &check).await;
            check
        }
    };
    // 01:59 SAST: too early.
    quoted(w.alex.0, vec![w.sam.0], "2026-11-02T23:59:00Z").await;
    assert_eq!(stat_of(&w.app, w.sam.0, stat::THREE_AM_QUOTE).await, 0);
    // 03:10 SAST: sam (and kim) quoted by alex; alex quoting himself too gets nothing.
    let check = quoted(
        w.alex.0,
        vec![w.sam.0, w.alex.0, kim.0],
        "2026-11-03T01:10:00Z",
    )
    .await;
    assert!(
        check.contains(&w.sam.0) && check.contains(&kim.0),
        "{check:?}"
    );
    assert!(
        badge(&w.app, &w.sam.1, w.sam.0, "three_am_quote")
            .await
            .is_some()
    );
    assert!(
        badge(&w.app, &kim.1, kim.0, "three_am_quote")
            .await
            .is_some()
    );
    assert_eq!(stat_of(&w.app, w.alex.0, stat::THREE_AM_QUOTE).await, 0);
    // 05:00 SAST: over.
    quoted(w.sam.0, vec![w.alex.0], "2026-11-03T03:00:00Z").await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::THREE_AM_QUOTE).await, 0);
}

/// #127 through the route: tests post quotes at the pinned midday clock, so none earns 3 am
/// Thoughts whatever the hour CI runs; with the clock pinned to the small hours, one does.
#[tokio::test]
async fn posting_a_quote_reads_the_pinned_quote_clock() {
    let w = world().await;
    w.alex_quotes(&[w.sam.0]).await;
    assert_eq!(stat_of(&w.app, w.sam.0, stat::THREE_AM_QUOTE).await, 0);

    let night = pulse_server::times::parse("2026-11-03T01:10:00Z").unwrap();
    let w = world_with(pulse_server::config::Config {
        quote_clock: Some(night),
        ..test_config()
    })
    .await;
    w.alex_quotes(&[w.sam.0]).await;
    assert!(
        badge(&w.app, &w.sam.1, w.sam.0, "three_am_quote")
            .await
            .is_some()
    );
}

impl World {
    /// `token` rewrites quote `id` to one line by `speaker` saying `text`.
    async fn edit(
        &self,
        token: &str,
        id: pulse_protocol::ids::MessageId,
        speaker: UserId,
        text: &str,
    ) {
        let r = self
            .app
            .http
            .put(self.app.url(&format!("/quotes/{id}")))
            .bearer_auth(token)
            .json(&json!({ "lines": [{ "speaker_id": speaker, "text": text }] }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200, "edit quote");
    }
}

/// #125: fumbling a quote, the third edit of the same quote within two minutes, is a Skill Issue.
#[tokio::test]
async fn skill_issue_for_three_edits_of_one_quote_in_two_minutes() {
    let w = world().await;
    let q = w.alex_quotes(&[w.sam.0]).await;
    w.edit(&w.alex.1, q.id, w.sam.0, "somethin").await;
    w.edit(&w.alex.1, q.id, w.sam.0, "something?").await;
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "skill_issue")
            .await
            .is_none(),
        "two edits"
    );
    w.edit(&w.alex.1, q.id, w.sam.0, "something!").await;
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "skill_issue")
            .await
            .is_some()
    );
    assert_eq!(stat_of(&w.app, w.alex.0, stat::SKILL_ISSUE).await, 1);
    // earned once: more fumbling doesn't stack
    for t in ["a", "b", "c"] {
        w.edit(&w.alex.1, q.id, w.sam.0, t).await;
    }
    assert_eq!(stat_of(&w.app, w.alex.0, stat::SKILL_ISSUE).await, 1);
    // the quoted person earns nothing
    assert_eq!(stat_of(&w.app, w.sam.0, stat::SKILL_ISSUE).await, 0);
}

/// #125: edits spread over different quotes, saves that change nothing, and edits more than two minutes apart don't
/// count.
#[tokio::test]
async fn skill_issue_needs_three_real_edits_of_the_same_quote_within_the_window() {
    let w = world().await;
    let a = w.alex_quotes(&[w.sam.0]).await;
    let b = w.alex_quotes(&[w.sam.0]).await;
    w.edit(&w.alex.1, a.id, w.sam.0, "one").await;
    w.edit(&w.alex.1, a.id, w.sam.0, "two").await;
    w.edit(&w.alex.1, b.id, w.sam.0, "three").await;
    // a save that leaves it as it was isn't an edit
    w.edit(&w.alex.1, a.id, w.sam.0, "two").await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::SKILL_ISSUE).await, 0);
    // a's two edits were long ago: a third now is still only one within the window
    sqlx::query(
        "UPDATE message_edits SET replaced_at = '2026-01-01T00:00:00.000Z' WHERE message_id = ?",
    )
    .bind(a.id.to_string())
    .execute(&w.app.db)
    .await
    .unwrap();
    w.edit(&w.alex.1, a.id, w.sam.0, "three").await;
    assert_eq!(stat_of(&w.app, w.alex.0, stat::SKILL_ISSUE).await, 0);
    assert!(
        badge(&w.app, &w.alex.1, w.alex.0, "skill_issue")
            .await
            .is_none()
    );
}
