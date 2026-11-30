use crate::{now_ms, AppState};
use reqwest::{
    cookie::{CookieStore, Jar},
    Client, Url,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub status: String,
    pub base_url: String,
    pub user: Option<Value>,
    pub wallet: Option<Value>,
    pub display: Value,
    pub subscriptions: Vec<Value>,
    pub subscription_error: Option<String>,
    pub error: Option<String>,
    pub fetched_at: Option<i64>,
}
impl Default for AccountView {
    fn default() -> Self {
        Self {
            status: "signed_out".into(),
            base_url: "https://www.dlowapi.me".into(),
            user: None,
            wallet: None,
            display: json!({"kind":"QUOTA","quotaPerUnit":null,"symbol":"","rate":1}),
            subscriptions: vec![],
            subscription_error: None,
            error: None,
            fetched_at: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct AccountCredential {
    base_url: String,
    user_id: i64,
    cookie: Option<String>,
    access_token: Option<String>,
}
struct PendingLogin {
    base_url: String,
    client: Client,
    jar: Arc<Jar>,
    started_at: i64,
}
pub struct AccountState {
    service: String,
    credential: Mutex<Option<AccountCredential>>,
    pub view: Mutex<AccountView>,
    pending: tokio::sync::Mutex<Option<PendingLogin>>,
    pub admission: tokio::sync::Mutex<()>,
}
impl AccountState {
    pub fn new(service: String) -> Self {
        // Account restoration is explicit; opening the app must never read Keychain.
        Self {
            service,
            view: Mutex::new(AccountView::default()),
            credential: Mutex::new(None),
            pending: tokio::sync::Mutex::new(None),
            admission: tokio::sync::Mutex::new(()),
        }
    }
}

fn entry(service: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, "newapi-account")
        .map_err(|_| "System credential storage is unavailable".into())
}

pub fn account_base(value: &str) -> Result<String, String> {
    let url =
        Url::parse(value.trim().trim_end_matches('/')).map_err(|_| "Invalid account server URL")?;
    if (url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Use an HTTPS account URL without credentials or query parameters".into());
    }
    Ok(url.as_str().trim_end_matches('/').into())
}

fn client(jar: Arc<Jar>) -> Result<Client, String> {
    Client::builder()
        .cookie_provider(jar)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(18))
        .user_agent("DlowPet/0.3")
        .default_headers({
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert(
                reqwest::header::ACCEPT_LANGUAGE,
                reqwest::header::HeaderValue::from_static("en"),
            );
            headers
        })
        .build()
        .map_err(|_| "Cannot initialize account connection".into())
}

async fn response(mut response: reqwest::Response) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(format!(
            "Account service returned HTTP {}",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Account connection interrupted")?
    {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return Err("Account response exceeded its size limit".into());
        }
        bytes.extend(chunk);
    }
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| "Account service returned invalid JSON")?;
    if value["success"] == false || value["code"] == false {
        return Err(value["message"]
            .as_str()
            .unwrap_or("Account request failed")
            .chars()
            .take(300)
            .collect());
    }
    value
        .get("data")
        .cloned()
        .ok_or("Account response is missing data".into())
}

/// Map actual per-instance snapshots; do not combine percentages across subscriptions.
pub fn account_view(
    base: &str,
    user: &Value,
    subscriptions: Result<Value, String>,
    status: Option<Value>,
) -> Result<AccountView, String> {
    let user_id = user["id"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or("The account response is missing its user ID")?;
    let remaining = user["quota"]
        .as_i64()
        .ok_or("The account response is missing its wallet quota")?;
    let mut view = AccountView {
        status: "signed_in".into(),
        base_url: base.into(),
        user: Some(
            json!({"id":user_id,"username":user["username"],"displayName":user["display_name"]}),
        ),
        wallet: Some(
            json!({"remainingQuota":remaining,"usedQuota":user["used_quota"],"requestCount":user["request_count"]}),
        ),
        fetched_at: Some(now_ms()),
        ..AccountView::default()
    };
    view.display = quota_display(status.as_ref());
    match subscriptions {
        Err(error) => view.subscription_error = Some(error),
        Ok(data) => {
            let Some(items) = data
                .get("all_subscriptions")
                .or_else(|| data.get("subscriptions"))
                .and_then(Value::as_array)
            else {
                view.subscription_error =
                    Some("Subscription service returned an invalid instance list".into());
                return Ok(view);
            };
            let plans = data["plans"].as_array();
            for summary in items.iter().take(200) {
                let instance = summary.get("subscription").unwrap_or(summary);
                let (Some(id), Some(total), Some(used)) = (
                    instance["id"].as_i64(),
                    instance["amount_total"].as_i64(),
                    instance["amount_used"].as_i64(),
                ) else {
                    view.subscription_error =
                        Some("Some subscriptions have incomplete usage snapshots".into());
                    continue;
                };
                let plan = plans
                    .and_then(|plans| plans.iter().find(|plan| plan["id"] == instance["plan_id"]));
                let period = plan
                    .and_then(|plan| plan["quota_reset_period"].as_str())
                    .unwrap_or("unknown");
                let title = instance["plan_title"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| plan.and_then(|plan| plan["title"].as_str()))
                    .unwrap_or("Subscription");
                let reset = if !matches!(period, "never" | "unknown") {
                    instance["next_reset_time"]
                        .as_i64()
                        .filter(|time| *time > 0)
                        .and_then(|time| time.checked_mul(1000))
                } else {
                    None
                };
                let remaining = if total > 0 {
                    Some(total.saturating_sub(used).max(0))
                } else {
                    None
                };
                view.subscriptions.push(json!({"id":id,"title":title,"status":instance["status"],"totalQuota":total,"usedQuota":used,"remainingQuota":remaining,"remainingPercent":if total>0{Some((remaining.unwrap_or(0) as f64/total as f64*100.0).clamp(0.0,100.0))}else{None},"unlimited":total<=0,"endsAt":instance["end_time"].as_i64().filter(|time|*time>0).and_then(|time|time.checked_mul(1000)),"resetPeriod":period,"nextResetAt":reset}));
            }
        }
    }
    Ok(view)
}

pub fn quota_display(metadata: Option<&Value>) -> Value {
    let mut display = json!({"kind":"QUOTA","quotaPerUnit":null,"symbol":"","rate":1});
    if let Some(metadata) = metadata {
        let unit = metadata["quota_per_unit"]
            .as_f64()
            .filter(|n| n.is_finite() && *n > 0.0);
        let kind = metadata["quota_display_type"].as_str().unwrap_or("QUOTA");
        let (symbol, rate) = match kind {
            "USD" => ("$".to_string(), Some(1.0)),
            "CNY" => ("¥".to_string(), metadata["usd_exchange_rate"].as_f64()),
            "CUSTOM" => (
                metadata["custom_currency_symbol"]
                    .as_str()
                    .unwrap_or("¤")
                    .to_string(),
                metadata["custom_currency_exchange_rate"].as_f64(),
            ),
            _ => (String::new(), None),
        };
        if let (Some(unit), Some(rate)) =
            (unit, rate.filter(|rate| rate.is_finite() && *rate > 0.0))
        {
            display = json!({"kind":kind,"quotaPerUnit":unit,"symbol":symbol,"rate":rate});
        }
    }
    display
}

async fn fetch_view(credentials: &AccountCredential) -> Result<AccountView, String> {
    let jar = Arc::new(Jar::default());
    let url = Url::parse(&credentials.base_url).map_err(|_| "Invalid stored account URL")?;
    if let Some(cookie) = &credentials.cookie {
        for item in cookie.split(';') {
            jar.add_cookie_str(item.trim(), &url);
        }
    }
    let client = client(jar)?;
    let request = |path: &str| {
        let mut request = client
            .get(format!("{}{path}", credentials.base_url))
            .header("New-Api-User", credentials.user_id.to_string());
        if let Some(token) = &credentials.access_token {
            request = request.bearer_auth(token);
        }
        request
    };
    let user = response(
        request("/api/user/self")
            .send()
            .await
            .map_err(|_| "Cannot reach the account service")?,
    )
    .await?;
    if user["id"] != credentials.user_id {
        return Err("Account identity changed; sign in again".into());
    }
    let subscriptions = match request("/api/subscription/self").send().await {
        Ok(result) => response(result).await,
        Err(_) => Err("Cannot load subscription usage".into()),
    };
    let status = match client
        .get(format!("{}/api/status", credentials.base_url))
        .send()
        .await
    {
        Ok(result) => response(result).await.ok(),
        Err(_) => None,
    };
    account_view(&credentials.base_url, &user, subscriptions, status)
}

impl AppState {
    async fn finish_account_login(
        &self,
        base: String,
        client: Client,
        jar: Arc<Jar>,
        data: Value,
    ) -> Result<AccountView, String> {
        let user_id = data["id"]
            .as_i64()
            .filter(|id| *id > 0)
            .ok_or("Login response is missing its user ID")?;
        let cookie = jar
            .cookies(&Url::parse(&base).map_err(|_| "Invalid account URL")?)
            .and_then(|header| header.to_str().ok().map(str::to_string))
            .ok_or("The service did not issue an account session")?;
        let credentials = AccountCredential {
            base_url: base,
            user_id,
            cookie: Some(cookie),
            access_token: None,
        };
        let view = fetch_view(&credentials).await?;
        entry(&self.account.service)?
            .set_password(
                &serde_json::to_string(&credentials)
                    .map_err(|_| "Cannot encode account session")?,
            )
            .map_err(|_| "Cannot store the account session securely")?;
        *self.account.credential.lock().unwrap() = Some(credentials);
        *self.account.view.lock().unwrap() = view.clone();
        drop(client);
        Ok(view)
    }
}

#[tauri::command]
pub async fn account_login(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    base_url: String,
    username: String,
    password: String,
) -> Result<AccountView, String> {
    let _admission = state.account.admission.lock().await;
    let base = account_base(&base_url)?;
    if username.trim().is_empty()
        || username.len() > 200
        || password.is_empty()
        || password.len() > 8192
    {
        return Err("Enter your account username and password".into());
    }
    let jar = Arc::new(Jar::default());
    let client = client(jar.clone())?;
    let result = client
        .post(format!("{base}/api/user/login"))
        .json(&json!({"username":username.trim(),"password":password}))
        .send()
        .await
        .map_err(|_| "Cannot reach the account login service")?;
    let data = response(result)
        .await
        .map_err(|error| error.replace(&password, "[redacted]"))?;
    let view = if data["require_2fa"] == true {
        *state.account.pending.lock().await = Some(PendingLogin {
            base_url: base.clone(),
            client,
            jar,
            started_at: now_ms(),
        });
        let view = AccountView {
            status: "needs_2fa".into(),
            base_url: base,
            ..AccountView::default()
        };
        *state.account.view.lock().unwrap() = view.clone();
        view
    } else {
        state.finish_account_login(base, client, jar, data).await?
    };
    let _ = app.emit("host-changed", ());
    Ok(view)
}

#[tauri::command]
pub async fn account_verify(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    code: String,
) -> Result<AccountView, String> {
    let _admission = state.account.admission.lock().await;
    if code.is_empty() || code.len() > 40 {
        return Err("Enter a valid verification or recovery code".into());
    }
    let mut pending = state.account.pending.lock().await;
    let login = pending
        .as_ref()
        .filter(|login| now_ms() - login.started_at < 600000)
        .ok_or("Login verification expired; sign in again")?;
    let data = response(
        login
            .client
            .post(format!("{}/api/user/login/2fa", login.base_url))
            .json(&json!({"code":code}))
            .send()
            .await
            .map_err(|_| "Cannot reach account verification")?,
    )
    .await?;
    let view = state
        .finish_account_login(
            login.base_url.clone(),
            login.client.clone(),
            login.jar.clone(),
            data,
        )
        .await?;
    pending.take();
    let _ = app.emit("host-changed", ());
    Ok(view)
}

#[tauri::command]
pub async fn account_connect(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    base_url: String,
    user_id: i64,
    access_token: String,
) -> Result<AccountView, String> {
    let _admission = state.account.admission.lock().await;
    if user_id <= 0 || access_token.trim().is_empty() || access_token.len() > 8192 {
        return Err("Enter your user ID and account access token, not a model API key".into());
    }
    let credentials = AccountCredential {
        base_url: account_base(&base_url)?,
        user_id,
        cookie: None,
        access_token: Some(access_token.trim().into()),
    };
    let view = fetch_view(&credentials).await?;
    entry(&state.account.service)?
        .set_password(
            &serde_json::to_string(&credentials).map_err(|_| "Cannot encode account session")?,
        )
        .map_err(|_| "Cannot store account credentials securely")?;
    *state.account.credential.lock().unwrap() = Some(credentials);
    *state.account.view.lock().unwrap() = view.clone();
    let _ = app.emit("host-changed", ());
    Ok(view)
}

#[tauri::command]
pub async fn account_refresh(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<AccountView, String> {
    let _admission = state.account.admission.lock().await;
    let cached = state.account.credential.lock().unwrap().clone();
    let credentials = if let Some(credentials) = cached {
        credentials
    } else {
        let data = entry(&state.account.service)?
            .get_password()
            .map_err(|_| "No saved account session; sign in first")?;
        let credentials: AccountCredential = serde_json::from_str(&data)
            .map_err(|_| "Stored account session is invalid; sign in again")?;
        *state.account.credential.lock().unwrap() = Some(credentials.clone());
        credentials
    };
    match fetch_view(&credentials).await {
        Ok(view) => {
            *state.account.view.lock().unwrap() = view.clone();
            let _ = app.emit("host-changed", ());
            Ok(view)
        }
        Err(error) => {
            let mut view = state.account.view.lock().unwrap();
            let expired = error.contains("401")
                || error.contains("403")
                || error.to_lowercase().contains("token")
                || error.to_lowercase().contains("expired")
                || error.to_lowercase().contains("logged in");
            view.status = if view.wallet.is_some() && !expired {
                "signed_in"
            } else {
                "error"
            }
            .into();
            view.error = Some(error.clone());
            let _ = app.emit("host-changed", ());
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn account_logout(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let _admission = state.account.admission.lock().await;
    match entry(&state.account.service)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(_) => return Err("Cannot remove the account session from secure storage".into()),
    }
    state.account.pending.lock().await.take();
    state.account.credential.lock().unwrap().take();
    *state.account.view.lock().unwrap() = AccountView::default();
    let _ = app.emit("host-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn provider_usage(state: State<'_, Arc<AppState>>) -> Result<Value, String> {
    let settings = state.settings()?;
    let base = settings["provider"]["baseUrl"]
        .as_str()
        .ok_or("Model URL is missing")?
        .trim_end_matches('/')
        .trim_end_matches("/v1")
        .to_owned();
    let key = state.credentials.load(
        settings["provider"]["baseUrl"]
            .as_str()
            .ok_or("Missing model URL")?,
        settings["provider"]["keyStorage"]
            .as_str()
            .unwrap_or(crate::credentials::SYSTEM),
    )?;
    let client = client(Arc::new(Jar::default()))?;
    let result = client
        .get(format!("{base}/api/usage/token/"))
        .bearer_auth(&key)
        .send()
        .await
        .map_err(|_| "Cannot reach the Key usage service")?;
    if !result.status().is_success() {
        return Ok(json!({"available":false,"source":base}));
    }
    let data = match response(result).await {
        Ok(data) => data,
        Err(_) => return Ok(json!({"available":false,"source":base})),
    };
    let (Some(remaining), Some(used), Some(granted), Some(unlimited)) = (
        data["total_available"].as_i64(),
        data["total_used"].as_i64(),
        data["total_granted"].as_i64(),
        data["unlimited_quota"].as_bool(),
    ) else {
        return Ok(json!({"available":false,"source":base}));
    };
    let metadata = match client.get(format!("{base}/api/status")).send().await {
        Ok(result) => response(result).await.ok(),
        Err(_) => None,
    };
    Ok(
        json!({"available":true,"source":base,"remainingQuota":remaining,"usedQuota":used,"grantedQuota":granted,"unlimited":unlimited,"remainingPercent":if !unlimited&&granted>0{Some((remaining as f64/granted as f64*100.0).clamp(0.0,100.0))}else{None},"display":quota_display(metadata.as_ref()),"fetchedAt":now_ms()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authenticated_self_reads_use_the_same_cookie_or_user_token_and_never_admin_routes() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
            thread,
        };
        for token_mode in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let server = thread::spawn(move || {
                let mut paths = Vec::new();
                for _ in 0..3 {
                    let (mut socket, _) = listener.accept().unwrap();
                    socket
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut request = Vec::new();
                    let mut buffer = [0; 1024];
                    while !request.windows(4).any(|part| part == b"\r\n\r\n") {
                        let n = socket.read(&mut buffer).unwrap();
                        assert!(n > 0 && request.len() + n < 8192);
                        request.extend_from_slice(&buffer[..n]);
                    }
                    let text = String::from_utf8(request).unwrap().to_lowercase();
                    let path = text
                        .lines()
                        .next()
                        .unwrap()
                        .split_whitespace()
                        .nth(1)
                        .unwrap()
                        .to_string();
                    paths.push(path.clone());
                    let body=match path.as_str(){
                        "/api/user/self"|"/api/subscription/self"=>{
                            assert!(text.contains("new-api-user: 9"));
                            assert!(text.contains(if token_mode{"authorization: bearer fixture-user-token"}else{"cookie: session=fixture-cookie"}));
                            if path=="/api/user/self"{json!({"success":true,"data":{"id":9,"username":"fixture","quota":1000,"used_quota":200}})}else{json!({"success":true,"data":{"plans":[{"id":4,"title":"Owned plan","quota_reset_period":"never"}],"subscriptions":[{"subscription":{"id":5,"plan_id":4,"amount_total":2000,"amount_used":500,"status":"active","end_time":1900000000}}]}})}
                        },
                        "/api/status"=>json!({"success":true,"data":{"quota_per_unit":100,"quota_display_type":"USD"}}),
                        _=>panic!("Unexpected account route"),
                    }.to_string();
                    write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
                }
                paths
            });
            let credentials = AccountCredential {
                base_url: base,
                user_id: 9,
                cookie: (!token_mode).then(|| "session=fixture-cookie".into()),
                access_token: token_mode.then(|| "fixture-user-token".into()),
            };
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let view = runtime.block_on(fetch_view(&credentials)).unwrap();
            assert_eq!(view.wallet.as_ref().unwrap()["remainingQuota"], 1000);
            assert_eq!(view.subscriptions[0]["remainingPercent"], 75.0);
            assert_eq!(server.join().unwrap().len(), 3);
        }
    }
    #[test]
    fn subscriptions_use_instance_quota_and_hide_stale_never_reset_times() {
        let view=account_view("https://example.com",&json!({"id":1,"username":"test","quota":500,"used_quota":200}),Ok(json!({"plans":[{"id":5,"title":"Monthly","quota_reset_period":"never"}],"all_subscriptions":[{"subscription":{"id":9,"plan_id":5,"amount_total":1000,"amount_used":260,"status":"active","end_time":1900000000,"next_reset_time":1800000000}}]})),Some(json!({"quota_per_unit":100,"quota_display_type":"CNY","usd_exchange_rate":7}))).unwrap();
        assert_eq!(view.subscriptions[0]["remainingPercent"], 74.0);
        assert_eq!(view.subscriptions[0]["remainingQuota"], 740);
        assert_eq!(view.subscriptions[0]["nextResetAt"], Value::Null);
        assert_eq!(view.display["rate"], 7.0);
    }
    #[test]
    fn subscription_failures_do_not_turn_into_empty_account_or_invented_currency() {
        let view = account_view(
            "https://example.com",
            &json!({"id":1,"quota":500}),
            Err("Subscription unavailable".into()),
            None,
        )
        .unwrap();
        assert_eq!(view.status, "signed_in");
        assert!(view.wallet.is_some());
        assert!(view.subscription_error.is_some());
        assert_eq!(view.display["quotaPerUnit"], Value::Null);
        assert!(account_base("https://user:password@example.com").is_err());
        assert!(account_base("http://example.com").is_err());
    }
}
