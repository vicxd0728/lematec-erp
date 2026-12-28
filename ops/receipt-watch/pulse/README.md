# ERP receipt pulse V1

Deploy only this directory's wrangler.toml as an independent Worker. No Cron, public writes, business data, credentials or runtime changes to ERP Pages. Node check: node --test signal.test.mjs. Verify the compiled service binding with a local workerd fixture before release. Only GET /v1/health is implemented. No redirects. The private ERP service retains all details.

Read ERP_SIGNAL_V1 followed by OK, UNKNOWN or ALERT-<incident-set tag> and UTC observation time. OK means no current issues in scope, including during the 35-minute grace period. Do not report it as proof of completion. An unreadable or stale signal is a monitoring issue. Do not forward credentials or incident details. The separate ChatGPT cloud task checks this signal and suppresses repeat alerts. To roll back, pause the cloud task and disable only this Worker's public route. Keep original ERP Cron jobs and ERP site notifications.
