# Google Sheets Sync Setup (Free Apps Script Webhook)

`lapwork` pushes your daily GATE study summaries and individual lecture rows to your own Google Sheet at zero cost using Google Apps Script. Local SQLite always remains the primary source of truth, and failed/offline syncs are queued and retried automatically.

## 5-Step Setup

1. **Create a Google Sheet:** Go to [sheets.new](https://sheets.new) and name it (e.g. `lapwork GATE Study Log`).
2. **Open Apps Script:** In the Sheet menu, click **Extensions -> Apps Script**.
3. **Paste the Webhook Script:** Replace any default `Code.gs` contents with [`scripts/google-sheets-webhook.gs`](./google-sheets-webhook.gs).
   - *(Optional)* Set `const SHARED_SECRET = 'your-secret-here';` on line 6 if you want request authentication.
4. **Deploy as Web App:**
   - Click **Deploy -> New deployment**.
   - Click the gear icon next to *Select type* and choose **Web app**.
   - Set **Execute as:** `Me`.
   - Set **Who has access:** `Anyone`.
   - Click **Deploy**, authorize the script for your spreadsheet, and copy the generated `/exec` Web App URL.
5. **Connect in lapwork:**
   - Open **Settings -> Cloud & Google Sheets Sync** in `lapwork`.
   - Paste the `/exec` URL into **Apps Script Webhook URL** (and enter your Shared Secret if configured).
   - Click **Save Sync Config**, then click **Test Connection** and **Sync Last 7 Days**.

## Sheet Tabs Created Automatically
- `DailySummary`: One row per day (`Date`, `TotalMinutes`, `TotalFormatted`, `DailyGoalMinutes`, `GoalMet`, `LectureCount`, `SubjectBreakdownJSON`, `LecturesSummary`, `UpdatedAtIST`), sorted newest-first.
- `Sessions`: Full per-lecture log (`Date`, `SessionID`, `Subject`, `LectureName`, `StartTime`, `EndTime`, `RawMinutes`, `SubtractedMinutes`, `NetMinutes`, `NetFormatted`, `Note`, `DeviceID`, `UpdatedAt`), replaced idempotently per day on edits/subtractions/deletions.
- **AI / Cron Readout:** Query `GET <WEB_APP_URL>?date=YYYY-MM-DD` (append `&secret=...` if `SHARED_SECRET` is set) to fetch any day's summary and lectures as JSON.
