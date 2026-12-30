use super::*;
use std::time::{Duration, Instant};

fn fixture() -> Result<Connection> {
    crate::store::open(std::path::Path::new(":memory:"))
}

#[test]
fn lifetime_streak_and_heatmap_use_distinct_windows() -> Result<()> {
    let db = fixture()?;
    let empty = summary(&db)?;
    assert_eq!(empty["totals"]["requests"], 0);
    assert_eq!(empty["recent"]["models"], json!([]));
    assert_eq!(empty["peaks"], json!([1, 1, 1]));
    // Omit cache columns, just as migrated records default to no cache report.
    db.execute_batch("INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended) VALUES
      ('2020-01-01','a','old','model',200,1,1,10,20),
      ('2024-02-18','b','p','unreported',0,0,1,20,21),
      ('2024-02-28','a','p','a',15,1,1,100,104),
      ('2024-02-29','a','p','a',6,1,2,101,105),
      ('2024-02-29','b','p','a',7,1,1,25,26),
      ('2024-03-01','a','p','a',4,1,1,110,123);")?;
    let data = summarize(&db, "2024-03-02", 113.0)?;
    assert_eq!(data["count"], 370);
    assert_eq!(
        data["totals"],
        json!({"tokens":232,"requests":7,"reported":5,"peak":200,"streak":3,"longest_streak":3})
    );
    assert_eq!(data["days"].as_array().unwrap().len(), 4);
    assert_eq!(data["weeks"][50], json!([null, null]));
    assert_eq!(data["weeks"][51], json!([0, null]));
    assert_eq!(data["weeks"][52], json!([32, 32]));
    assert_eq!(data["peaks"], json!([15, 32, 32]));
    assert_eq!(
        data["recent"]["models"][0]["points"],
        json!([0, 0, 0, 15, 13, 4, 0])
    );
    assert_eq!(data["models"].as_array().unwrap().len(), 1);
    assert_eq!(data["cache"]["reports"], 0);
    assert_eq!(summarize(&db, "2024-03-03", 113.0)?["totals"]["streak"], 0);
    assert_eq!(summary(&db)?["longest"].as_f64(), Some(113.0));
    Ok(())
}

#[test]
fn ranges_rank_independently_and_group_only_after_eight() -> Result<()> {
    let db = fixture()?;
    for i in 0..8 {
        db.execute(
            "INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended)
        VALUES('2025-01-31','s',?1,'same name',?2,1,1,0,1)",
            params![format!("供应商 {i}"), i],
        )?;
    }
    db.execute_batch("INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended) VALUES
      ('2025-01-02','s','p','winner',88,1,1,0,1),
      ('2025-01-01','s','p','outside',99,1,1,0,1);")?;
    let data = summarize(&db, "2025-01-31", 1.0)?;
    assert_eq!(data["models"][0]["model"], "winner");
    assert_eq!(data["models"][0]["points"][0], 88);
    assert_eq!(data["models"][7]["other"], 2);
    assert_eq!(data["models"][7]["points"][29], 1);
    assert_eq!(data["chart_total"], 116);
    assert_eq!(data["chart_peak"], 88);
    assert_eq!(data["recent"]["chart_total"], 28);
    assert_eq!(data["recent"]["models"][0]["provider"], "供应商 7");
    assert_eq!(data["recent"]["models"][7]["other"], 0);
    assert_eq!(data["recent"]["models"][7]["total"], 0);
    Ok(())
}

// Baseline from before the dashboard aggregation moved into Rust. Both sides
// include the DB work and JSON encoding, excluding WebView parsing/rendering.
fn legacy(db: &Connection) -> Result<Value> {
    let mut stmt = db.prepare("SELECT day,sum(tokens),sum(reported),sum(requests) FROM model_usage GROUP BY day ORDER BY day")?;
    let days = stmt.query_map([], |r| Ok(json!({"day":r.get::<_,String>(0)?,"tokens":r.get::<_,i64>(1)?,"reported":r.get::<_,i64>(2)?,"requests":r.get::<_,i64>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut stmt = db.prepare("SELECT day,provider,model,sum(tokens),sum(reported),sum(requests) FROM model_usage WHERE day>=date('now','localtime','-29 days') GROUP BY day,provider,model ORDER BY day,provider,model")?;
    let models = stmt.query_map([], |r| Ok(json!({"day":r.get::<_,String>(0)?,"provider":r.get::<_,String>(1)?,"model":r.get::<_,String>(2)?,"tokens":r.get::<_,i64>(3)?,"reported":r.get::<_,i64>(4)?,"requests":r.get::<_,i64>(5)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let (today,longest):(String,f64) = db.query_row("SELECT date('now','localtime'),coalesce(max(duration),0) FROM (SELECT max(ended)-min(started) AS duration FROM model_usage GROUP BY sid)", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
    let cache = db.query_row("SELECT coalesce(sum(cache_hits),0),coalesce(sum(cache_input),0),coalesce(sum(cache_reports),0) FROM model_usage", [], |r| Ok(json!({"hits":r.get::<_,i64>(0)?,"input":r.get::<_,i64>(1)?,"reports":r.get::<_,i64>(2)?})))?;
    Ok(json!({"today":today,"days":days,"models":models,"longest":longest.round(),"cache":cache}))
}

#[test]
#[ignore = "manual dashboard payload and elapsed time comparison"]
fn usage_dashboard_benchmark() -> Result<()> {
    let db = fixture()?;
    db.execute_batch(
        "WITH RECURSIVE days(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n<1094),
         models(m) AS (VALUES(0) UNION ALL SELECT m+1 FROM models WHERE m<63)
         INSERT INTO model_usage(day,sid,provider,model,tokens,reported,requests,started,ended)
         SELECT date('now','localtime','-'||n||' days'),'session-'||(n%100),'provider-'||(m%8),
                'test-model-'||m, (m+1)*500+n, 3,4, n*1000,n*1000+500
         FROM days CROSS JOIN models WHERE n<30 OR m<4;",
    )?;
    let measure = |f: fn(&Connection) -> Result<Value>| -> Result<(usize, Duration)> {
        let mut elapsed = Vec::new();
        let mut size = 0;
        for _ in 0..11 {
            let t = Instant::now();
            size = std::hint::black_box(serde_json::to_vec(&f(&db)?)?).len();
            elapsed.push(t.elapsed());
        }
        elapsed.sort_unstable();
        Ok((size, elapsed[5]))
    };
    let (old, time1) = measure(legacy)?;
    let (new, time2) = measure(summary)?;
    println!("usage dashboard: 1095 days, 64 recent models, median of 11 runs. Before {old} bytes {time1:?}, after {new} bytes {time2:?}");
    assert!(new * 4 < old);
    Ok(())
}
