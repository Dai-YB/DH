//! Only the per-device credential is remembered, never a user bearer token.
//! The random pointer in this profile has no authority without Windows Credential Manager.
use super::*;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(super) struct Binding {
    pub id: uuid::Uuid,
    pub user: String,
    pub secret: String,
    pub account: String,
    pub control: bool,
}
impl Binding {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.user.is_empty()
                && self.user.len() <= 256
                && !self.user.contains('/')
                && !self.user.chars().any(char::is_control)
                && !self.account.is_empty()
                && self.account.chars().count() <= 240
                && !self.secret.is_empty()
                && self.secret.len() <= 1024,
            "设备授权无效"
        );
        Ok(())
    }
    pub fn restore(&self, core: &Arc<Core>) -> Result<Arc<Link>> {
        self.validate()?;
        let link = Link::new(
            core,
            &json!({"cloud":true,"remember":true,"control":self.control}),
        )?;
        let mut s = link.state.lock().unwrap();
        s.account = Some(self.account.clone());
        s.approved = true;
        s.remembered = true;
        s.reconnecting = true;
        s.expires = None;
        drop(s);
        Ok(link)
    }
}
static GATE: Mutex<()> = Mutex::new(());
fn pointer(core: &Core) -> Result<Option<String>> {
    let db = core.conn();
    if !db.table_exists(None, "phone_device")? {
        return Ok(None);
    }
    Ok(db
        .query_row("SELECT credential FROM phone_device WHERE id=1", [], |r| {
            r.get(0)
        })
        .optional()?)
}
fn entry(key: &str) -> Result<keyring::Entry> {
    uuid::Uuid::parse_str(key)?;
    Ok(keyring::Entry::new("DH.Phone.Device", key)?)
}
pub fn load(core: &Core) -> Result<Option<Binding>> {
    let _guard = GATE.lock().unwrap();
    let Some(key) = pointer(core)? else {
        return Ok(None);
    };
    let bytes = entry(&key)?.get_secret()?;
    let binding: Binding = serde_json::from_slice(&bytes)?;
    binding.validate()?;
    Ok(Some(binding))
}
#[cfg(dh_phone)]
pub fn save(link: &Link, binding: &Binding) -> Result<()> {
    binding.validate()?;
    let _guard = GATE.lock().unwrap();
    let core = link.core.upgrade().context("已关闭")?;
    {
        let s = link.state.lock().unwrap();
        ensure!(
            link.remember
                && s.approved
                && !s.paired
                && !s.remembered
                && s.account.as_deref() == Some(&binding.account)
                && link.control == binding.control
                && !s.expired()
                && !link.cancel.is_cancelled(),
            "未授权"
        );
    }
    ensure!(pointer(&core)?.is_none(), "已有设备绑定");
    let key = id();
    let credential = entry(&key)?;
    credential.set_secret(&serde_json::to_vec(binding)?)?;
    let result = (|| -> Result<()> {
        let db = core.conn();
        db.execute_batch("CREATE TABLE IF NOT EXISTS phone_device(id INTEGER PRIMARY KEY CHECK(id=1), credential TEXT NOT NULL)")?;
        ensure!(!link.cancel.is_cancelled(), "授权已取消");
        db.execute("INSERT INTO phone_device VALUES(1,?)", [key])?;
        Ok(())
    })();
    if result.is_err() {
        let _ = credential.delete_credential();
    }
    result
}
#[cfg(dh_phone)]
pub fn forget_if_active(core: &Core, link: &Link) -> Result<()> {
    let _guard = GATE.lock().unwrap();
    if link.cancel.is_cancelled() {
        return Ok(());
    }
    clear(core)
}
pub fn forget(core: &Core) -> Result<()> {
    let _guard = GATE.lock().unwrap();
    clear(core)
}
fn clear(core: &Core) -> Result<()> {
    if let Some(key) = pointer(core)? {
        core.conn()
            .execute("DELETE FROM phone_device WHERE id=1", [])?;
        match entry(&key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(_) => anyhow::bail!("自动重连已关闭，请在 Windows 凭据管理器移除 DH.Phone.Device"),
        }
    }
    Ok(())
}
