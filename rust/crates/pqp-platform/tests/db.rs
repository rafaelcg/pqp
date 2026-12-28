//! The database rules, against a real Postgres.
//!
//! `TEST_DATABASE_URL` names it. Nothing is written: that is one of the rules.
//! Without the variable these pass without checking anything, so a laptop with
//! no database can still run the suite; CI sets it and `REQUIRE_TEST_DATABASE`,
//! which turns the skip into a failure.

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pqp_platform::breaker::Breaker;
use pqp_platform::config::{Database, Secret};
use pqp_platform::db::{Db, DbError, Statement};
use pqp_platform::flags::{Flag, Flags};
use tokio_postgres::types::Type;

fn database(pool_max: usize, query_timeout: Option<Duration>) -> Option<Db> {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        assert!(
            std::env::var("REQUIRE_TEST_DATABASE").is_err(),
            "TEST_DATABASE_URL is unset"
        );
        eprintln!("skipped: TEST_DATABASE_URL is unset");
        return None;
    };
    let settings = Database {
        url: Secret::new(url),
        tls: false,
        ca: None,
        pool_max,
        query_timeout,
    };
    Some(Db::new(&settings, Arc::new(Breaker::new(true))).unwrap())
}

static ONE: Statement = Statement {
    name: "one",
    sql: "SELECT 1",
    params: &[],
};
static SLOW: Statement = Statement {
    name: "slow",
    sql: "SELECT pg_sleep(5)",
    params: &[],
};
static WRITE: Statement = Statement {
    name: "write",
    sql: "CREATE TABLE never_created (id int)",
    params: &[],
};
static MISSING: Statement = Statement {
    name: "missing",
    sql: "SELECT no_such_column FROM pg_class",
    params: &[],
};

fn sqlstate(error: DbError) -> String {
    match error {
        DbError::Query(_, error) => error.code().unwrap().code().to_owned(),
        other => panic!("not a Postgres error: {other}"),
    }
}

#[tokio::test]
async fn postgres_itself_refuses_a_write() {
    let Some(db) = database(1, None) else { return };
    assert_eq!(sqlstate(db.query(&WRITE, &[]).await.unwrap_err()), "25006");
}

#[tokio::test]
async fn a_slow_statement_is_cancelled_and_its_connection_survives() {
    let Some(db) = database(1, Some(Duration::from_millis(200))) else {
        return;
    };
    let started = Instant::now();
    assert_eq!(sqlstate(db.query(&SLOW, &[]).await.unwrap_err()), "57014");
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "Postgres ends it, not our own timer"
    );
    db.query(&ONE, &[]).await.unwrap();
    assert_eq!(db.stats().in_use, 0);
}

#[tokio::test]
async fn a_schema_that_does_not_fit_is_found_at_boot() {
    let Some(db) = database(1, None) else { return };
    assert!(db.verify(&[&ONE]).await.unwrap());
    assert!(
        db.verify(&[&ONE, &MISSING])
            .await
            .unwrap_err()
            .contains("42703")
    );
}

/// What Node's `schema.sql` can do under us while a deploy is half way.
#[tokio::test]
async fn a_table_that_changes_does_not_break_the_plans_we_kept() {
    static READ: Statement = Statement {
        name: "read",
        sql: "SELECT n FROM pqp_plan_test",
        params: &[],
    };
    let Some(db) = database(1, None) else { return };
    let url = std::env::var("TEST_DATABASE_URL").unwrap();
    let (other, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let change = async |sql| other.batch_execute(sql).await.unwrap();
    change(
        "DROP TABLE IF EXISTS pqp_plan_test;
         CREATE TABLE pqp_plan_test (n int); INSERT INTO pqp_plan_test VALUES (7)",
    )
    .await;
    assert_eq!(db.query(&READ, &[]).await.unwrap()[0].get::<_, i32>(0), 7);
    change("ALTER TABLE pqp_plan_test ADD COLUMN later text").await;
    assert_eq!(db.query(&READ, &[]).await.unwrap()[0].get::<_, i32>(0), 7);
    change("ALTER TABLE pqp_plan_test ALTER COLUMN n TYPE bigint").await;
    assert_eq!(db.query(&READ, &[]).await.unwrap()[0].get::<_, i64>(0), 7);
    change("DROP TABLE pqp_plan_test").await;
}

/// Port 1 answers nobody. The pool must not matter once the breaker is open.
#[tokio::test]
async fn an_absent_database_opens_the_breaker_and_then_costs_nothing() {
    let settings = Database {
        url: Secret::new("postgres://nobody@127.0.0.1:1/none"),
        tls: false,
        ca: None,
        pool_max: 1,
        query_timeout: None,
    };
    let db = Arc::new(Db::new(&settings, Arc::new(Breaker::new(true))).unwrap());
    assert!(matches!(
        db.query(&ONE, &[]).await,
        Err(DbError::Connect(_))
    ));
    assert_eq!(
        db.verify(&[&ONE]).await,
        Ok(false),
        "down is not the same as wrong"
    );

    let watcher = tokio::spawn(db.clone().watch());
    let deadline = Instant::now() + Duration::from_secs(10);
    while db.breaker.opened() == 0 {
        assert!(Instant::now() < deadline, "the breaker never opened");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let started = Instant::now();
    assert!(matches!(
        db.query(&ONE, &[]).await,
        Err(DbError::Unavailable)
    ));
    assert!(started.elapsed() < Duration::from_millis(20));
    watcher.abort();
}

/// A server that accepts and never answers: the shape of the 2026-09-17
/// outage, where Postgres had finished and the replies never arrived.
#[tokio::test]
async fn a_reply_that_never_comes_costs_the_connection_and_not_the_pool() {
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        return;
    };
    let upstream: tokio_postgres::Config = url.parse().unwrap();
    let port = upstream.get_ports().first().copied().unwrap_or(5432);
    let host = match upstream.get_hosts().first() {
        Some(tokio_postgres::config::Host::Tcp(host)) => host.clone(),
        _ => "127.0.0.1".into(),
    };
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = proxy.local_addr().unwrap();
    let (mute, muted) = tokio::sync::watch::channel(false);
    tokio::spawn(async move {
        while let Ok((inbound, _)) = proxy.accept().await {
            let outbound = tokio::net::TcpStream::connect((host.as_str(), port))
                .await
                .unwrap();
            let (mut client_read, mut client_write) = inbound.into_split();
            let (mut server_read, mut server_write) = outbound.into_split();
            tokio::spawn(async move {
                let _ = tokio::io::copy(&mut client_read, &mut server_write).await;
            });
            let muted = muted.clone();
            tokio::spawn(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buffer = vec![0; 16 * 1024];
                while let Ok(read @ 1..) = server_read.read(&mut buffer).await {
                    if !*muted.borrow() && client_write.write_all(&buffer[..read]).await.is_err() {
                        break;
                    }
                }
            });
        }
    });

    let mut through = url::Url::parse(&url).unwrap();
    through.set_host(Some("127.0.0.1")).unwrap();
    through.set_port(Some(address.port())).unwrap();
    let settings = Database {
        url: Secret::new(through.to_string()),
        tls: false,
        ca: None,
        pool_max: 1,
        query_timeout: Some(Duration::from_millis(200)),
    };
    let db = Db::new(&settings, Arc::new(Breaker::new(true))).unwrap();
    db.query(&ONE, &[]).await.unwrap();

    mute.send(true).unwrap();
    assert!(matches!(
        db.query(&ONE, &[]).await,
        Err(DbError::NoReply("one"))
    ));
    assert_eq!(db.stats().in_use, 0, "the slot is free again");

    mute.send(false).unwrap();
    db.query(&ONE, &[])
        .await
        .expect("a new connection, not the poisoned one");
}

/// The off switch is for the moment when everything is stuck.
#[tokio::test]
async fn a_flag_arrives_while_every_pooled_connection_is_stuck() {
    const KEY: &str = "rust_test";
    const FLAG: Flag = Flag::off(KEY);
    const SCHEMA: &str = "pqp_flags_test";
    let Ok(url) = std::env::var("TEST_DATABASE_URL") else {
        return;
    };
    let mut through = url::Url::parse(&url).unwrap();
    let path = format!("-c search_path={SCHEMA}");
    through.query_pairs_mut().append_pair("options", &path);
    let through = through.to_string().replace('+', "%20");
    let settings = Database {
        url: Secret::new(through.clone()),
        tls: false,
        ca: None,
        pool_max: 8,
        query_timeout: Some(Duration::from_secs(15)),
    };
    let db = Arc::new(Db::new(&settings, Arc::new(Breaker::new(true))).unwrap());
    let (other, connection) = tokio_postgres::connect(&through, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let change = async |sql: &str| other.batch_execute(sql).await.unwrap();
    change(&format!(
        "DROP SCHEMA IF EXISTS {SCHEMA} CASCADE; CREATE SCHEMA {SCHEMA};
         CREATE TABLE feature_flags (key text, enabled boolean);
         CREATE TABLE feature_flag_overrides (key text, server_id uuid, enabled boolean);
         CREATE TABLE stuck (n int);
         INSERT INTO feature_flags VALUES ('{KEY}', true)"
    ))
    .await;
    // Longer than the test: only the news can be what brings the change.
    let flags = Arc::new(Flags::new(&[FLAG], Duration::from_secs(600), |_| None));
    flags.load(&db).await.unwrap();
    assert!(flags.is_on(&FLAG, None));
    let watching = tokio::spawn({
        let (flags, db) = (flags.clone(), db.clone());
        async move { flags.watch(&db).await }
    });

    static STUCK: Statement = Statement {
        name: "stuck",
        sql: "SELECT n FROM stuck",
        params: &[],
    };
    change("BEGIN; LOCK TABLE stuck IN ACCESS EXCLUSIVE MODE").await;
    for _ in 0..8 {
        let db = db.clone();
        tokio::spawn(async move { db.query(&STUCK, &[]).await.map(drop) });
    }
    while db.stats().in_use < 8 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;

    let (switch, connection) = tokio_postgres::connect(&through, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    let off = "UPDATE feature_flags SET enabled = false";
    switch.batch_execute(off).await.unwrap();
    flags.refresh();
    let started = Instant::now();
    while flags.is_on(&FLAG, None) && started.elapsed() < Duration::from_secs(4) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let (arrived, took) = (!flags.is_on(&FLAG, None), started.elapsed());
    let still_stuck = db.stats().in_use;
    watching.abort();
    change(&format!("ROLLBACK; DROP SCHEMA {SCHEMA} CASCADE")).await;
    assert_eq!(still_stuck, 8, "nothing was stuck, so nothing was tried");
    assert!(arrived && took < Duration::from_secs(1), "{took:?}");
}

/// They cost the database no connection while the bus has one, and a bus that
/// has gone quiet does not keep them from being read.
#[tokio::test]
async fn the_flags_are_read_on_the_bus_connection() {
    let Some(db) = database(1, Some(Duration::from_secs(15))) else {
        return;
    };
    static ASK: Statement = Statement {
        name: "ask",
        sql: "SELECT pg_backend_pid(), pg_sleep($1)",
        params: &[Type::FLOAT8],
    };
    let budget = Duration::from_millis(500);
    let mut line = None;
    let mut ask = async |seconds: f64| {
        let rows = db.query_alone(&mut line, &ASK, &[&seconds], budget).await?;
        Ok::<i32, DbError>(rows[0].get(0))
    };
    let own = ask(0.0).await.unwrap();
    let (send, mut news) = tokio::sync::mpsc::channel(8);
    let bus = db.listen("rust_test_flags", send).await.unwrap();
    let pid = async |client: &tokio_postgres::Client| -> i32 {
        let rows = client.query("SELECT pg_backend_pid()", &[]).await.unwrap();
        rows[0].get(0)
    };
    let theirs = pid(&bus).await;
    assert_ne!(own, theirs);
    assert_eq!(ask(0.0).await.unwrap(), theirs);

    // Late: the session is ended, which the bus hears, and we go on without it.
    assert!(matches!(ask(3.0).await, Err(DbError::NoReply(_))));
    assert!(news.recv().await.is_none(), "the bus has to open another");
    let after = ask(0.0).await.unwrap();
    assert!(after != theirs && after != own, "{after}");
}

/// Giving up on an answer has to stop the work too, and fit in the time given.
#[tokio::test]
async fn a_deadline_covers_the_wait_and_stops_the_statement() {
    static SLEEP: Statement = Statement {
        name: "sleep",
        sql: "SELECT 'a deadline', pg_sleep(9)",
        params: &[],
    };
    static RUNNING: Statement = Statement {
        name: "running",
        sql: "SELECT 1 FROM pg_stat_activity
               WHERE state = 'active' AND query LIKE '%''a deadline''%'
                 AND pid <> pg_backend_pid()",
        params: &[],
    };
    let Some(db) = database(1, Some(Duration::from_secs(15))) else {
        return;
    };
    let Some(other) = database(1, None) else {
        return;
    };
    let running = async || other.query(&RUNNING, &[]).await.unwrap().len();
    let started = Instant::now();
    let deadline = Some(started + Duration::from_millis(1_500));
    let asked = db.query_by(deadline, &SLEEP, &[]);
    // The only connection is taken: this one's time goes by in the queue.
    let queued = db.query_by(deadline, &SLEEP, &[]);
    let seen = async {
        while running().await == 0 && started.elapsed() < Duration::from_secs(1) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        running().await
    };
    let (asked, queued, seen) = tokio::join!(asked, queued, seen);
    assert!(matches!(asked, Err(DbError::NoReply(_))), "{asked:?}");
    assert!(queued.is_err(), "{queued:?}");
    assert!(started.elapsed() < Duration::from_millis(2_000));
    assert_eq!(seen, 1, "nothing ran, so nothing was stopped");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(running().await, 0, "Postgres is still at it");
    assert_eq!(db.stats().in_use, 0);
}

/// Or a trickle of queries keeps everything a burst has opened in use, and
/// `close_idle` never finds anything to close.
#[tokio::test]
async fn after_a_burst_one_connection_does_the_work_and_the_others_rest() {
    static WHO: Statement = Statement {
        name: "who",
        sql: "SELECT pg_backend_pid() FROM pg_sleep(0.1)",
        params: &[],
    };
    let Some(db) = database(4, None) else { return };
    let ask = async || -> i32 { db.query(&WHO, &[]).await.unwrap()[0].get(0) };
    let (a, b, c, d) = tokio::join!(ask(), ask(), ask(), ask());
    assert_eq!(HashSet::from([a, b, c, d]).len(), 4, "a burst opens four");
    let mut after = HashSet::new();
    for _ in 0..8 {
        after.insert(ask().await);
    }
    assert_eq!(after.len(), 1);
}
