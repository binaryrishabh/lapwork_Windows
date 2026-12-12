/**
 * lapwork — Google Sheets Daily Sync Webhook (Google Apps Script)
 * Deploy as Web App: Execute as "Me", Who has access "Anyone".
 */

const SHARED_SECRET = '';

const DAILY_SUMMARY_SHEET = 'DailySummary';
const SESSIONS_SHEET = 'Sessions';

const DAILY_HEADERS = [
  'Date',
  'TotalMinutes',
  'TotalFormatted',
  'DailyGoalMinutes',
  'GoalMet',
  'LectureCount',
  'SubjectBreakdownJSON',
  'LecturesSummary',
  'UpdatedAtIST',
];

const SESSIONS_HEADERS = [
  'Date',
  'SessionID',
  'Subject',
  'LectureName',
  'StartTime',
  'EndTime',
  'RawMinutes',
  'SubtractedMinutes',
  'NetMinutes',
  'NetFormatted',
  'Note',
  'DeviceID',
  'UpdatedAt',
];

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isAuthorized(secret) {
  if (!SHARED_SECRET) return true;
  return String(secret || '') === SHARED_SECRET;
}

function ensureSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  } else {
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function normalizeDateCell(val, tz) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, tz || 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  const str = String(val || '').trim();
  return str.length >= 10 ? str.slice(0, 10) : str;
}

function upsertDailySummary(ss, payload) {
  const sheet = ensureSheet(ss, DAILY_SUMMARY_SHEET, DAILY_HEADERS);
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';
  const targetDate = String(payload.date || '').trim();
  const goalMinutes = Number(payload.dailyGoalMinutes || 0);
  const totalMinutes = Number(payload.totalMinutes || 0);
  const goalMet = goalMinutes > 0 && totalMinutes >= goalMinutes ? 'YES' : 'NO';

  const rowValues = [
    targetDate,
    totalMinutes,
    String(payload.totalFormatted || '0m'),
    goalMinutes,
    goalMet,
    Number(payload.lectureCount || 0),
    JSON.stringify(payload.subjectBreakdown || {}),
    String(payload.lecturesSummary || ''),
    String(payload.updatedAtIst || new Date().toISOString()),
  ];

  const lastRow = sheet.getLastRow();
  let matchedRowIndex = -1;

  if (lastRow > 1) {
    const dateCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < dateCol.length; i++) {
      if (normalizeDateCell(dateCol[i][0], tz) === targetDate) {
        matchedRowIndex = i + 2;
        break;
      }
    }
  }

  if (matchedRowIndex !== -1) {
    const range = sheet.getRange(matchedRowIndex, 1, 1, DAILY_HEADERS.length);
    sheet.getRange(matchedRowIndex, 1).setNumberFormat('@');
    range.setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
    const newRow = sheet.getLastRow();
    sheet.getRange(newRow, 1).setNumberFormat('@');
  }

  // Sort data rows by Date descending (newest at top)
  const updatedLastRow = sheet.getLastRow();
  if (updatedLastRow > 2) {
    sheet
      .getRange(2, 1, updatedLastRow - 1, DAILY_HEADERS.length)
      .sort({ column: 1, ascending: false });
  }
}

function replaceDaySessions(ss, payload) {
  const sheet = ensureSheet(ss, SESSIONS_SHEET, SESSIONS_HEADERS);
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';
  const targetDate = String(payload.date || '').trim();
  const sessions = Array.isArray(payload.sessions) ? payload.sessions : [];

  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const allValues = sheet.getRange(2, 1, lastRow - 1, SESSIONS_HEADERS.length).getValues();
    const keptRows = allValues.filter(function (row) {
      return normalizeDateCell(row[0], tz) !== targetDate;
    });

    if (keptRows.length !== allValues.length) {
      sheet.getRange(2, 1, lastRow - 1, SESSIONS_HEADERS.length).clearContent();
      if (keptRows.length > 0) {
        sheet.getRange(2, 1, keptRows.length, SESSIONS_HEADERS.length).setValues(keptRows);
      }
    }
  }

  if (sessions.length > 0) {
    const newRows = sessions.map(function (s) {
      return [
        targetDate,
        String(s.sessionId || s.id || ''),
        String(s.subject || 'General'),
        String(s.lectureName || s.name || 'Untitled Lecture'),
        String(s.startTime || ''),
        String(s.endTime || ''),
        Number(s.rawMinutes || 0),
        Number(s.subtractedMinutes || 0),
        Number(s.netMinutes || 0),
        String(s.netFormatted || '0m'),
        String(s.note || ''),
        String(s.deviceId || ''),
        String(s.updatedAt || ''),
      ];
    });

    const insertStart = sheet.getLastRow() + 1;
    const range = sheet.getRange(insertStart, 1, newRows.length, SESSIONS_HEADERS.length);
    sheet.getRange(insertStart, 1, newRows.length, 1).setNumberFormat('@');
    sheet.getRange(insertStart, 5, newRows.length, 2).setNumberFormat('@');
    range.setValues(newRows);
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return jsonResponse({ ok: false, error: 'Server busy, lock timeout' });
  }

  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const payload = JSON.parse(rawBody);

    if (!isAuthorized(payload.secret)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    if (payload.action === 'ping') {
      return jsonResponse({
        ok: true,
        service: 'lapwork-sheets-sync',
        timestamp: new Date().toISOString(),
      });
    }

    if (payload.action === 'sync_day') {
      if (!payload.date) {
        return jsonResponse({ ok: false, error: 'Missing required field: date' });
      }
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      upsertDailySummary(ss, payload);
      replaceDaySessions(ss, payload);

      return jsonResponse({
        ok: true,
        date: payload.date,
        sessionCount: Array.isArray(payload.sessions) ? payload.sessions.length : 0,
        totalMinutes: Number(payload.totalMinutes || 0),
      });
    }

    return jsonResponse({ ok: false, error: 'Unknown action: ' + String(payload.action || '') });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  } finally {
    lock.releaseLock();
  }
}

function rowToObject(headers, row) {
  const obj = {};
  for (let i = 0; i < headers.length; i++) {
    obj[headers[i]] = row[i];
  }
  return obj;
}

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const targetDate = params.date ? String(params.date).trim() : '';

    if (!targetDate) {
      return jsonResponse({ ok: true, service: 'lapwork-sheets-sync' });
    }

    if (!isAuthorized(params.secret)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';

    let dailySummary = null;
    const summarySheet = ss.getSheetByName(DAILY_SUMMARY_SHEET);
    if (summarySheet && summarySheet.getLastRow() > 1) {
      const rows = summarySheet
        .getRange(2, 1, summarySheet.getLastRow() - 1, DAILY_HEADERS.length)
        .getValues();
      for (let i = 0; i < rows.length; i++) {
        if (normalizeDateCell(rows[i][0], tz) === targetDate) {
          dailySummary = rowToObject(DAILY_HEADERS, rows[i]);
          dailySummary.Date = targetDate;
          break;
        }
      }
    }

    const daySessions = [];
    const sessionsSheet = ss.getSheetByName(SESSIONS_SHEET);
    if (sessionsSheet && sessionsSheet.getLastRow() > 1) {
      const sRows = sessionsSheet
        .getRange(2, 1, sessionsSheet.getLastRow() - 1, SESSIONS_HEADERS.length)
        .getValues();
      for (let i = 0; i < sRows.length; i++) {
        if (normalizeDateCell(sRows[i][0], tz) === targetDate) {
          const item = rowToObject(SESSIONS_HEADERS, sRows[i]);
          item.Date = targetDate;
          daySessions.push(item);
        }
      }
    }

    return jsonResponse({
      ok: true,
      date: targetDate,
      dailySummary: dailySummary,
      sessions: daySessions,
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}
