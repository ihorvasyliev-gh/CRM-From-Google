// ==========================================
// CONFIGURATION
// To set your credentials, go to:
// Project Settings → Script Properties → Add:
//   SUPABASE_URL = https://your-project.supabase.co
//   SUPABASE_KEY = your-service-role-or-sb_secret-key
//   ALERT_EMAIL  = (optional) email address for throttled ERROR alerts
// ==========================================

var CONFIG_ = null; // read once per execution, not on every request

function getConfig_() {
  if (CONFIG_) return CONFIG_;
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  var key = (props.getProperty('SUPABASE_KEY') || '').trim();
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_KEY must be set in Script Properties.');
  }
  CONFIG_ = { url: url, key: key };
  return CONFIG_;
}

var BATCH_SIZE = 150;
var SOURCE_SHEET_NAME = 'Form responses 1'; // Google Form answers → Supabase
var MIRROR_SHEET_NAME = 'CRM Mirror';       // Supabase → read-only sheet
var MIRROR_SCHEMA_VERSION = '2.10';         // Bump whenever MIRROR_COLUMNS or formatting rules change

// Limits for execution
var MAX_EXECUTION_TIME = 4.5 * 60 * 1000; // 4.5 minutes in milliseconds
var START_TIME = Date.now();
var SCRIPT_LOCK_TIMEOUT_MS = 30000;       // 30 seconds lock wait for Form → Supabase writes
var MIRROR_DOC_LOCK_TIMEOUT_MS = 10000;   // 10 seconds brief lock only for CRM Mirror sheet writes
var MIRROR_LOCK_CACHE_KEY_ = 'CRM_MIRROR_SYNC_IN_PROGRESS';
var MIRROR_LOCK_TTL_SEC_ = 180;           // Self-healing logical lock for mirror refresh

// Retry & concurrency settings for API calls
var MAX_RETRIES = 3;
var RETRY_BASE_DELAY_MS = 1000; // 1 second base, doubles on each retry
var FETCH_ALL_CONCURRENCY_ = 4; // Parallel pages in _fetchAll via UrlFetchApp.fetchAll

// Course cache settings (CacheService avoids downloading courses on every onFormSubmit)
var COURSE_CACHE_KEY_ = 'CRM_COURSES_CACHE_V1';
var COURSE_CACHE_TTL_SEC_ = 600; // 10 minutes

// In-memory per-execution caches
var COURSE_CACHE = {};
var COURSE_META_CACHE = {};
var WARNED_ARCHIVED_COURSES_ = {};

/**
 * Runs fn() while holding the script-wide lock for Form → Supabase write jobs so
 * overlapping form submits or batch uploads never race on Supabase writes.
 * CRM Mirror refresh (syncFromSupabase) uses a separate logical guard so hourly
 * mirror runs NEVER block incoming Google Form submissions.
 */
function withScriptLock_(name, fn, options) {
  var opts = options || {};
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(SCRIPT_LOCK_TIMEOUT_MS)) {
    log_(name + ': could not acquire script lock within ' + (SCRIPT_LOCK_TIMEOUT_MS / 1000) + 's; skipping overlapping run.', opts.errorOnSkip ? 'ERROR' : 'WARN');
    if (typeof opts.onSkip === 'function') {
      try { opts.onSkip(); } catch (ignore) {}
    }
    if (opts.toastOnSkip) {
      try {
        SpreadsheetApp.getActiveSpreadsheet().toast('Another CRM Sync upload job is already running. Please try again shortly.', 'CRM Sync');
      } catch (ignore) {}
    }
    return false;
  }
  try {
    fn();
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Prevents overlapping CRM Mirror refreshes without holding LockService.getScriptLock(),
 * so incoming onFormSubmit triggers run immediately with zero lock contention.
 */
function withMirrorGuard_(fn, options) {
  var opts = options || {};
  var cache = CacheService.getScriptCache();
  if (cache.get(MIRROR_LOCK_CACHE_KEY_)) {
    log_('syncFromSupabase: another CRM Mirror refresh is already in progress; skipping overlapping run.', 'WARN');
    if (opts.toastOnSkip) {
      try {
        SpreadsheetApp.getActiveSpreadsheet().toast('A CRM Mirror refresh is already running. Please wait a moment.', 'CRM Mirror');
      } catch (ignore) {}
    }
    return false;
  }
  cache.put(MIRROR_LOCK_CACHE_KEY_, String(Date.now()), MIRROR_LOCK_TTL_SEC_);
  try {
    fn();
    return true;
  } finally {
    try { cache.remove(MIRROR_LOCK_CACHE_KEY_); } catch (ignore) {}
  }
}

/**
 * Schedules a single deduplicated 2-minute catch-up trigger when onFormSubmit
 * hits a lock timeout (e.g. during a manual full export).
 */
function scheduleRecentRetry_() {
  try {
    var existing = ScriptApp.getProjectTriggers();
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === 'syncAllRecentRetry_') return;
    }
    ScriptApp.newTrigger('syncAllRecentRetry_')
      .timeBased()
      .after(2 * 60 * 1000)
      .create();
    log_('Scheduled one-shot syncAllRecentRetry_ in 2 minutes after lock contention.', 'WARN');
  } catch (err) {
    log_('Failed to schedule syncAllRecentRetry_: ' + err, 'ERROR');
  }
}

/**
 * One-shot retry handler created by scheduleRecentRetry_(). Cleans up its own trigger.
 */
function syncAllRecentRetry_(e) {
  try {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if ((e && e.triggerUid && triggers[i].getUniqueId() === e.triggerUid) ||
          triggers[i].getHandlerFunction() === 'syncAllRecentRetry_') {
        ScriptApp.deleteTrigger(triggers[i]);
      }
    }
  } catch (ignore) {}
  syncAllRecent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🔄 CRM Sync (v2.10)')
    .addItem('⬇️ Refresh CRM Mirror now', 'syncFromSupabase')
    .addItem('♻️ Force Rebuild CRM Mirror', 'forceRebuildMirror')
    .addItem('🩺 Sync Health Check', 'runSyncHealthCheck')
    .addSeparator()
    .addItem('📞 Sync Missing Phone Numbers', 'syncMissingPhoneNumbers')
    .addItem('⬆️ Upload the last 20 to Supabase', 'syncAllRecent')
    .addItem('⬆️ Export ALL answers to Supabase', 'startFullSync')
    .addSeparator()
    .addItem('🌐 Find missing languages (preview)', 'previewMissingLanguages')
    .addItem('🌐 Add missing languages', 'addMissingLanguages')
    .addSeparator()
    .addItem('📍 Check who lives in Cork City now', 'checkStudentAreasNow')
    .addItem('📍 Re-check every address', 'recheckAllStudentAreas')
    .addSeparator()
    .addItem('🛠 Settings: Triggers (Automation)', 'setupTriggers')
    .addToUi();
}

// ==========================================
// FORM → SUPABASE (Upload)
// ==========================================

/**
 * Helper to identify phone/mobile header names in English, Russian, Ukrainian, etc.
 * Rejects non-phone headers containing generic words like "number" or "contact"
 * (e.g. "House number", "Reference number", "Emergency contact name").
 */
function isPhoneHeader_(h) {
  if (!h) return false;
  var s = String(h).trim().toLowerCase();
  if (
    /\b(ppsn?|eircode|score|house|flat|apt|apartment|street|address|reference|ref|passport|account|card|order|serial|ticket|emergency|method|preference|consent|email|name)\b/.test(s) ||
    /(дома|квартир|паспорт|адрес|почт|имя|ім'я)/.test(s)
  ) {
    return false;
  }
  return (
    s.indexOf('phone') !== -1 ||
    s.indexOf('mobile') !== -1 ||
    s.indexOf('cell') !== -1 ||
    s.indexOf('whatsapp') !== -1 ||
    s.indexOf('телефон') !== -1 ||
    s.indexOf('мобильн') !== -1 ||
    s.indexOf('мобільн') !== -1 ||
    /\btel\.?(?:ephone)?\b/.test(s) ||
    /(^|[\s(\/.,_-])тел\.?($|[\s)\/.,_-])/.test(s) ||
    /\bcontact\s*(no\.?|num(?:ber)?)\b/.test(s) ||
    /контакт\S*\s+номер/.test(s)
  );
}

/**
 * Helper to compare first/last names flexibly (ignoring punctuation, case, order).
 */
function areNamesSimilar_(firstName1, lastName1, firstName2, lastName2) {
  var f1 = String(firstName1 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var l1 = String(lastName1 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var f2 = String(firstName2 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  var l2 = String(lastName2 || "").trim().toLowerCase().replace(/[^a-z0-9\u0400-\u04FF]/g, '');
  
  if (!f1 || !l1 || !f2 || !l2) return false;
  if (f1 === f2 && l1 === l2) return true;
  if (f1 === l2 && l1 === f2) return true;
  
  var full1 = f1 + l1;
  var full2 = f2 + l2;
  var full2Swap = l2 + f2;
  if (full1 === full2 || full1 === full2Swap) return true;
  
  return false;
}

// Student fields in the registration form, checked in this order (lower-cased header).
var FIELD_MATCHERS_ = [
  ['email',     function (h) { return /mail|почта/.test(h) || h === 'username'; }],
  ['timestamp', function (h) { return /timestamp|отметка|дата подачи|submission/.test(h); }],
  ['firstName', function (h) { return /first name|first_name/.test(h) || h === 'имя' || h === 'firstname' || h === 'first-name'; }],
  ['lastName',  function (h) { return /last name|last_name|surname/.test(h) || h === 'фамилия' || h === 'lastname' || h === 'last-name'; }],
  ['phone',     isPhoneHeader_],
  ['dob',       function (h) { return /dob|birth|рождения/.test(h); }],
  ['eircode',   function (h) { return /eircode|postcode|zip|индекс|postal/.test(h); }],
  ['address',   function (h) { return /address|адрес|street/.test(h); }],
  // "How did you hear about us?" (v2.9): stored on the student, never a course
  ['heardAbout', function (h) { return /hear about|heard about|how did you (hear|find|learn)|звідки ви|откуда вы|як ви дізна|как вы узна/.test(h); }]
];
// Other questions that are not courses. The second list matches whole words only: "age" must not
// swallow a course like "English Language" or "Waste Management" (\b does not know Cyrillic).
var OTHER_NON_COURSE_RE_ = /@|full ?name|consent|gdpr|agreement|согласие|комментар|feedback|nationality|гражданство/;
var OTHER_NON_COURSE_WORD_RE_ = /(^|[^a-zа-яёіїєґ])(scores?|балл(ы|ов)?|gender|пол|age|возраст|ppsn?|comments?|notes?)(?![a-zа-яёіїєґ])/;

function matchField_(h) {
  for (var i = 0; i < FIELD_MATCHERS_.length; i++) {
    if (FIELD_MATCHERS_[i][1](h)) return FIELD_MATCHERS_[i][0];
  }
  return null;
}

/**
 * True when a header is a student field or other metadata rather than a course.
 */
function isNonCourseHeader_(header) {
  var h = String(header || '').trim().toLowerCase();
  return !h || h === 'фио' || !!matchField_(h) || OTHER_NON_COURSE_RE_.test(h) || OTHER_NON_COURSE_WORD_RE_.test(h);
}

/**
 * Finds the column index of each student field, plus the course columns.
 */
function getSourceHeaderMap_(headers) {
  var map = {
    timestamp: -1, firstName: -1, lastName: -1, phone: -1, email: -1,
    address: -1, eircode: -1, dob: -1, heardAbout: -1, emailIndices: [], courseIndices: []
  };
  var known = {};

  for (var c = 0; c < headers.length; c++) {
    var h = String(headers[c] || '').trim().toLowerCase();
    if (!h) continue;
    var field = matchField_(h);
    if (field) {
      if (map[field] === -1) map[field] = c;
      if (field === 'email') map.emailIndices.push(c);
      known[c] = true;
    } else if (isNonCourseHeader_(h)) {
      known[c] = true;
    }
  }

  // Default Google Form layout as a fallback, only for columns nothing else claimed.
  ['timestamp', 'firstName', 'lastName', 'phone', 'email', 'address', 'eircode', 'dob'].forEach(function (field, i) {
    if (map[field] === -1 && i < headers.length && !known[i]) {
      map[field] = i;
      if (field === 'email') map.emailIndices.push(i);
    }
    if (map[field] !== -1) known[map[field]] = true;
  });

  for (var i = 0; i < headers.length; i++) {
    if (!known[i] && !isNonCourseHeader_(headers[i])) map.courseIndices.push(i);
  }
  return map;
}

/**
 * First non-empty email in the row (lower-cased), or ''.
 */
function getRowEmail_(row, headerMap) {
  for (var i = 0; i < headerMap.emailIndices.length; i++) {
    var v = String(row[headerMap.emailIndices[i]] || '').trim();
    if (v) return v.toLowerCase();
  }
  return '';
}

/**
 * Triggered on Form Submit. Syncs just the new row.
 * If another job holds the script lock, schedules a 2-minute one-shot retry so the submission is never missed.
 */
function onFormSubmit(e) {
  var startedAt = new Date().toISOString();
  withScriptLock_('onFormSubmit', function () {
    try {
      if (!e || !e.range) {
        log_('onFormSubmit: Event object or range is missing', 'WARN');
        recordSyncRun_('onFormSubmit', 'warn', startedAt, { errorMessage: 'Missing event object or range' });
        return;
      }
      var sheet = e.range.getSheet();
      if (sheet.getName() !== SOURCE_SHEET_NAME) {
        Logger.log('onFormSubmit: sheet "' + sheet.getName() + '" is not "' + SOURCE_SHEET_NAME + '", skipping.');
        return;
      }

      warmUpCourseCache();
      var row = e.range.getRow();
      var stats = syncRowsRange(sheet, row, row);
      var status = stats.createdCourses.length > 0 ? 'warn' : 'ok';
      log_('onFormSubmit: row ' + row + ' synced (' + stats.processedCount + ' processed)', 'INFO');
      recordSyncRun_('onFormSubmit', status, startedAt, {
        processedCount: stats.processedCount,
        skippedCount: stats.skippedCount,
        createdCourses: stats.createdCourses,
        details: { row: row, enrollmentsUpserted: stats.enrollmentsCount }
      });
    } catch (err) {
      log_('onFormSubmit error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('onFormSubmit', 'error', startedAt, { errorMessage: String(err) });
    }
  }, {
    errorOnSkip: false,
    onSkip: function () {
      scheduleRecentRetry_();
      recordSyncRun_('onFormSubmit', 'warn', startedAt, {
        skippedCount: 1,
        errorMessage: 'Lock busy; scheduled 2-minute catch-up retry'
      });
    }
  });

  // Cork City check for the new registration (outside the lock; the 10-minute trigger catches anything left)
  try {
    checkPendingAreas_({ budgetMs: AREA_FORM_SUBMIT_BUDGET_MS_ });
  } catch (areaErr) {
    log_('onFormSubmit: Cork City check failed: ' + areaErr, 'WARN');
  }
}

/**
 * Triggers periodically (hourly safety net) or manually. Syncs the last 20 entries.
 */
function syncAllRecent() {
  var startedAt = new Date().toISOString();
  withScriptLock_('syncAllRecent', function () {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
      if (!sheet) {
        ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
        recordSyncRun_('syncAllRecent', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
        return;
      }

      var lastRow = sheet.getLastRow();
      if (lastRow < 2) {
        recordSyncRun_('syncAllRecent', 'ok', startedAt, { processedCount: 0 });
        return;
      }
      warmUpCourseCache();
      var startRow = Math.max(2, lastRow - 19);
      var stats = syncRowsRange(sheet, startRow, lastRow);
      var status = stats.createdCourses.length > 0 ? 'warn' : 'ok';
      recordSyncRun_('syncAllRecent', status, startedAt, {
        processedCount: stats.processedCount,
        skippedCount: stats.skippedCount,
        createdCourses: stats.createdCourses,
        details: { startRow: startRow, endRow: lastRow, enrollmentsUpserted: stats.enrollmentsCount }
      });
      ss.toast('The last rows have been uploaded to Supabase!', 'CRM Sync');
    } catch (err) {
      log_('syncAllRecent error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('syncAllRecent', 'error', startedAt, { errorMessage: String(err) });
      throw err;
    }
  }, { toastOnSkip: true });
}

/**
 * Entry point for full sync to reset properties.
 */
function startFullSync() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty('SYNC_START_ROW');
  props.deleteProperty('SYNC_FAILED_ROWS');
  props.deleteProperty('SYNC_RETRY_COUNT');
  syncAllRowsBatched();
}

/**
 * Resume function for the time-based trigger.
 */
function resumeSyncAllRowsBatched(e) {
  if (e && e.triggerUid) {
    var triggers = ScriptApp.getProjectTriggers();
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getUniqueId() === e.triggerUid) {
        ScriptApp.deleteTrigger(triggers[i]);
      }
    }
  }
  syncAllRowsBatched();
}

/**
 * Manual/Resumable Trigger. Syncs ALL rows in batches safely (150 rows/batch).
 * Reads headers and email_opt_outs once per execution instead of per batch.
 */
function syncAllRowsBatched() {
  var startedAt = new Date().toISOString();
  var runStartMs = Date.now();
  withScriptLock_('syncAllRowsBatched', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);

    if (!sheet) {
      ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
      recordSyncRun_('syncAllRowsBatched', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
      return;
    }

    var lastRow = sheet.getLastRow();
    var numCols = sheet.getLastColumn();
    if (lastRow < 2 || numCols < 3) {
      ss.toast('No data to download.', 'CRM Sync');
      recordSyncRun_('syncAllRowsBatched', 'ok', startedAt, { processedCount: 0 });
      return;
    }

    var scriptProps = PropertiesService.getScriptProperties();
    var savedRow = scriptProps.getProperty('SYNC_START_ROW');
    var startRow = savedRow ? parseInt(savedRow, 10) : 2;

    if (startRow === 2) {
      ss.toast('Starting full sync.', 'CRM Sync');
    } else {
      ss.toast('Resume sync from line ' + startRow + '...', 'CRM Sync');
    }

    warmUpCourseCache({ forceRefresh: true });

    // Read headers & opt-out table ONCE per execution instead of on every batch
    var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0].map(String);
    var headerMap = getSourceHeaderMap_(headers);
    var allOptOuts = _fetchAll('email_opt_outs', 'select=email,opted_out_at', 'email');
    var optOutsByEmail = null;
    if (Array.isArray(allOptOuts)) {
      optOutsByEmail = {};
      for (var oi = 0; oi < allOptOuts.length; oi++) {
        var o = allOptOuts[oi];
        if (o && o.email) optOutsByEmail[String(o.email).trim().toLowerCase()] = o.opted_out_at;
      }
    }
    var sharedContext = {
      headers: headers,
      headerMap: headerMap,
      numCols: numCols,
      optOutsByEmail: optOutsByEmail
    };

    var failedBatches = 0;
    var MAX_CONSECUTIVE_FAILURES = 3;
    var MAX_PAUSED_RETRIES = 5;
    var streakStart = 0; // first row of the failures in a row
    // "151-300": rows left out so far, kept across the pauses so the end result names them
    var failedRows = (scriptProps.getProperty('SYNC_FAILED_ROWS') || '').split(', ').filter(String);
    var totalProcessed = 0;
    var totalSkipped = 0;
    var createdMap = {};
    var batchNum = 0;

    for (var r = startRow; r <= lastRow; r += BATCH_SIZE) {
      if (Date.now() - runStartMs > MAX_EXECUTION_TIME) {
        scriptProps.setProperty('SYNC_START_ROW', r.toString());
        scriptProps.setProperty('SYNC_FAILED_ROWS', failedRows.join(', '));

        ScriptApp.newTrigger('resumeSyncAllRowsBatched')
          .timeBased()
          .after(60 * 1000) // Resume in 1 minute
          .create();

        recordSyncRun_('syncAllRowsBatched', 'ok', startedAt, {
          processedCount: totalProcessed,
          skippedCount: totalSkipped,
          createdCourses: Object.keys(createdMap),
          details: { pausedAtRow: r, lastRow: lastRow }
        });
        ss.toast('Pause on line ' + r + ' — will continue in 1 min', 'CRM Sync Pause');
        return;
      }

      var endRow = Math.min(r + BATCH_SIZE - 1, lastRow);
      try {
        var batchStats = syncRowsRange(sheet, r, endRow, sharedContext);
        totalProcessed += batchStats.processedCount;
        totalSkipped += batchStats.skippedCount;
        for (var ci = 0; ci < batchStats.createdCourses.length; ci++) {
          createdMap[batchStats.createdCourses[ci]] = true;
        }
        batchNum++;
        if (batchNum === 1 || batchNum % 3 === 0 || endRow === lastRow) {
          ss.toast('Lines ' + r + ' – ' + endRow + ' of ' + lastRow, 'CRM Sync');
        }
        failedBatches = 0;
        scriptProps.deleteProperty('SYNC_RETRY_COUNT');
      } catch (err) {
        failedBatches++;
        if (failedBatches === 1) streakStart = r;
        failedRows.push(r + '-' + endRow);
        log_('Error syncing batch ' + r + '-' + endRow + ': ' + err, 'ERROR');
        ss.toast('Error on line ' + r + ': ' + String(err).substring(0, 80), 'CRM Sync Error');

        if (failedBatches >= MAX_CONSECUTIVE_FAILURES) {
          var retries = Number(scriptProps.getProperty('SYNC_RETRY_COUNT') || 0) + 1;
          if (retries > MAX_PAUSED_RETRIES) {
            // Something is broken: stop instead of failing every 2 minutes forever
            scriptProps.deleteProperty('SYNC_START_ROW');
            scriptProps.deleteProperty('SYNC_FAILED_ROWS');
            scriptProps.deleteProperty('SYNC_RETRY_COUNT');
            recordSyncRun_('syncAllRowsBatched', 'error', startedAt, {
              processedCount: totalProcessed,
              skippedCount: totalSkipped,
              createdCourses: Object.keys(createdMap),
              errorMessage: 'Stopped at row ' + streakStart + ' after ' + MAX_PAUSED_RETRIES + ' retries: ' + String(err)
            });
            ss.toast('Stopped at line ' + streakStart + ': it keeps failing. Run the export again later.', 'CRM Sync Error');
            return;
          }
          // Go on from the first row that failed, not from the last: these batches are read again
          failedRows = failedRows.slice(0, -failedBatches);
          scriptProps.setProperty('SYNC_START_ROW', streakStart.toString());
          scriptProps.setProperty('SYNC_FAILED_ROWS', failedRows.join(', '));
          scriptProps.setProperty('SYNC_RETRY_COUNT', retries.toString());
          ScriptApp.newTrigger('resumeSyncAllRowsBatched')
            .timeBased()
            .after(2 * 60 * 1000)
            .create();
          recordSyncRun_('syncAllRowsBatched', 'error', startedAt, {
            processedCount: totalProcessed,
            skippedCount: totalSkipped,
            createdCourses: Object.keys(createdMap),
            errorMessage: 'Paused after 3 consecutive errors, from row ' + streakStart + ': ' + String(err)
          });
          ss.toast('Too many errors. Will go on from line ' + streakStart + ', will retry in 2 min.', 'CRM Sync Error');
          return;
        }
      }
    }

    scriptProps.deleteProperty('SYNC_START_ROW');
    scriptProps.deleteProperty('SYNC_FAILED_ROWS');
    scriptProps.deleteProperty('SYNC_RETRY_COUNT');
    var allCreated = Object.keys(createdMap);
    recordSyncRun_('syncAllRowsBatched', failedRows.length > 0 ? 'error' : allCreated.length > 0 ? 'warn' : 'ok', startedAt, {
      processedCount: totalProcessed,
      skippedCount: totalSkipped,
      createdCourses: allCreated,
      errorMessage: failedRows.length > 0 ? 'Rows not synced: ' + failedRows.join(', ') : null,
      details: { startRow: startRow, lastRow: lastRow }
    });
    if (failedRows.length > 0) {
      ss.toast('Finished, but these rows were not synced: ' + failedRows.join(', ') + '. Run the export again.', 'CRM Sync Error');
    } else {
      ss.toast('Finished! All ' + (lastRow - 1) + ' answers synced.', 'CRM Sync ✅');
    }
  }, { toastOnSkip: true });
}

/**
 * Core Logic: Syncs a range of rows using Batch Upserts and 1-call bulk student patching.
 * Accepts optional sharedContext { headers, headerMap, numCols, optOutsByEmail } from
 * syncAllRowsBatched() to avoid re-reading headers and opt-outs on every batch.
 * Returns { processedCount, skippedCount, enrollmentsCount, createdCourses }.
 */
function syncRowsRange(sheet, startRow, endRow, sharedContext) {
  var emptyStats = { processedCount: 0, skippedCount: 0, enrollmentsCount: 0, createdCourses: [] };
  if (startRow > endRow) return emptyStats;

  var ctx = sharedContext || null;
  var numRows = endRow - startRow + 1;
  var numCols = ctx ? ctx.numCols : sheet.getLastColumn();
  if (numCols < 3) return emptyStats;

  var rangeValues = sheet.getRange(startRow, 1, numRows, numCols).getValues();
  var headers = ctx ? ctx.headers : sheet.getRange(1, 1, 1, numCols).getValues()[0].map(String);
  var headerMap = ctx ? ctx.headerMap : getSourceHeaderMap_(headers);

  var studentsToUpsert = [];
  var rowMap = [];
  var skippedCount = 0;
  var nowIso = new Date().toISOString();

  for (var i = 0; i < rangeValues.length; i++) {
    var rowData = rangeValues[i];
    var eMail = getRowEmail_(rowData, headerMap);
    if (!eMail) {
      skippedCount++;
      continue;
    }

    var fName = headerMap.firstName !== -1 ? String(rowData[headerMap.firstName] || "").trim() : "";
    var lName = headerMap.lastName !== -1 ? String(rowData[headerMap.lastName] || "").trim() : "";
    var rawPhone = headerMap.phone !== -1 ? rowData[headerMap.phone] : "";
    var rawAddress = headerMap.address !== -1 ? rowData[headerMap.address] : "";
    var rawEircode = headerMap.eircode !== -1 ? rowData[headerMap.eircode] : "";
    var rawDob = headerMap.dob !== -1 ? rowData[headerMap.dob] : "";
    var rawTimestamp = headerMap.timestamp !== -1 ? rowData[headerMap.timestamp] : "";
    var heardAbout = headerMap.heardAbout !== -1 ? String(rowData[headerMap.heardAbout] || "").trim() : "";

    studentsToUpsert.push({
      first_name: fName,
      last_name: lName,
      phone: normalizePhone(rawPhone),
      email: eMail,
      address: rawAddress || "",
      eircode: rawEircode || "",
      dob: formatDate(rawDob),
      last_synced_at: nowIso,
      created_at: formatIsoDateTime(rawTimestamp)
    });

    rowMap.push({
      key: fName.toLowerCase() + "|" + lName.toLowerCase() + "|" + eMail,
      rowData: rowData,
      rawTimestamp: rawTimestamp,
      heardAbout: heardAbout
    });
  }

  if (studentsToUpsert.length === 0) {
    return { processedCount: 0, skippedCount: skippedCount, enrollmentsCount: 0, createdCourses: [] };
  }

  resubscribeReRegisteredEmails_(rowMap, ctx ? ctx.optOutsByEmail : null);

  // Deduplicate within the batch before sending to Supabase
  var uniqueStudents = [];
  var seenKeys = {};
  for (var k = 0; k < studentsToUpsert.length; k++) {
    var s = studentsToUpsert[k];
    var key = s.first_name.toLowerCase() + "|" + s.last_name.toLowerCase() + "|" + s.email;
    if (!seenKeys[key]) {
      uniqueStudents.push(s);
      seenKeys[key] = true;
    }
  }

  // Get list of emails in this batch to fetch existing records (chunked so URL stays compact)
  var batchEmails = uniqueStudents.map(function(s) { return s.email; });
  var existingStudents = [];
  for (var eOff = 0; eOff < batchEmails.length; eOff += 75) {
    var emailSlice = batchEmails.slice(eOff, eOff + 75);
    var queryParams = 'select=id,first_name,last_name,email,phone,address,eircode,dob&email=in.' + pgrstInList_(emailSlice);
    var fetchedStudents = _fetch('students?' + queryParams, 'get');
    if (fetchedStudents === null) {
      throw new Error('Failed to fetch existing students for rows ' + startRow + '-' + endRow + '.');
    }
    existingStudents = existingStudents.concat(fetchedStudents);
  }

  var existingByEmail = {};
  for (var j = 0; j < existingStudents.length; j++) {
    var ext = existingStudents[j];
    var emailKey = String(ext.email || "").trim().toLowerCase();
    if (!existingByEmail[emailKey]) existingByEmail[emailKey] = [];
    existingByEmail[emailKey].push(ext);
  }

  var keyToIdMap = {};
  var studentsToInsert = [];
  var studentPatches = [];

  for (var k = 0; k < uniqueStudents.length; k++) {
    var s = uniqueStudents[k];
    var matches = existingByEmail[s.email] || [];
    var matchedStudent = null;

    for (var m = 0; m < matches.length; m++) {
      var ext = matches[m];
      if (areNamesSimilar_(s.first_name, s.last_name, ext.first_name, ext.last_name)) {
        matchedStudent = ext;
        break;
      }
    }

    var compositeKey = s.first_name.toLowerCase() + "|" + s.last_name.toLowerCase() + "|" + s.email;

    if (matchedStudent) {
      var patchPayload = {};
      if (!matchedStudent.first_name && s.first_name) patchPayload.first_name = s.first_name;
      if (!matchedStudent.last_name && s.last_name) patchPayload.last_name = s.last_name;
      if ((!matchedStudent.phone || String(matchedStudent.phone).trim() === '' || matchedStudent.phone === '+0000000') && s.phone) patchPayload.phone = s.phone;
      if (!matchedStudent.address && s.address) patchPayload.address = s.address;
      if (!matchedStudent.eircode && s.eircode) patchPayload.eircode = s.eircode;
      if (!matchedStudent.dob && s.dob) patchPayload.dob = s.dob;

      if (Object.keys(patchPayload).length > 0) {
        patchPayload.id = matchedStudent.id;
        patchPayload.last_synced_at = nowIso;
        studentPatches.push(patchPayload);
        for (var f in patchPayload) {
          if (f !== 'id') matchedStudent[f] = patchPayload[f];
        }
      }

      keyToIdMap[compositeKey] = matchedStudent.id;
    } else {
      studentsToInsert.push(s);
    }
  }

  // Apply all missing-field patches in 1 single RPC call (with parallel fallback pre-migration 111)
  if (studentPatches.length > 0) {
    var patchResult = bulkPatchStudents_(studentPatches);
    if (!patchResult.ok) {
      log_('Failed to bulk-patch ' + studentPatches.length + ' existing student(s) for rows ' + startRow + '-' + endRow, 'ERROR');
      throw new Error('Failed to patch existing student records for rows ' + startRow + '-' + endRow + '.');
    }
  }

  if (studentsToInsert.length > 0) {
    var upsertedStudents = _fetch('students?on_conflict=first_name,last_name,email', 'post', studentsToInsert, {
      'Prefer': 'resolution=merge-duplicates,return=representation'
    });
    if (!upsertedStudents) throw new Error("Failed to insert/upsert new students.");

    for (var k = 0; k < upsertedStudents.length; k++) {
      var s = upsertedStudents[k];
      var compositeKey = String(s.first_name || "").toLowerCase() + "|" + String(s.last_name || "").toLowerCase() + "|" + String(s.email || "").toLowerCase();
      keyToIdMap[compositeKey] = s.id;
    }
  }

  recordHeardAbout_(rowMap, keyToIdMap);

  // Build Enrollments: one per language ticked. A student can queue in several languages of a
  // course at once, each enrollment with the date of the answer that asked for it; a language
  // they already have an active (not withdrawn/rejected) enrollment in is left as it is, and a
  // course they are already invited to or further along in gets nothing new.
  var batchStudentIds = {};
  for (var k in keyToIdMap) {
    if (keyToIdMap[k]) batchStudentIds[keyToIdMap[k]] = true;
  }
  batchStudentIds = Object.keys(batchStudentIds);

  var activeEnrollment = {}; // "studentId_courseId" → { movedOn: invited or further, variants: [...] }
  for (var idOff = 0; idOff < batchStudentIds.length; idOff += 75) {
    var idSlice = batchStudentIds.slice(idOff, idOff + 75);
    var enrData = _fetch('enrollments?select=student_id,course_id,status,course_variant&student_id=in.' + pgrstInList_(idSlice), 'get');
    if (enrData === null) {
      throw new Error('Failed to fetch existing enrollments for rows ' + startRow + '-' + endRow + '.');
    }
    for (var eIdx = 0; eIdx < enrData.length; eIdx++) {
      var enr = enrData[eIdx];
      if (enr.status === 'withdrawn' || enr.status === 'rejected') continue;
      var activeKey = enr.student_id + "_" + enr.course_id;
      var active = activeEnrollment[activeKey] || (activeEnrollment[activeKey] = { movedOn: false, variants: [] });
      if (enr.status !== 'requested') active.movedOn = true;
      active.variants.push(enr.course_variant);
    }
  }

  var enrollmentsToUpsert = [];
  var enrollmentKeys = {};
  var createdCoursesMap = {};

  for (var m = 0; m < rowMap.length; m++) {
    var mapItem = rowMap[m];
    var sId = keyToIdMap[mapItem.key];
    if (!sId) continue;

    var rowTimestampIso = formatIsoDateTime(mapItem.rawTimestamp);

    for (var cIdx = 0; cIdx < headerMap.courseIndices.length; cIdx++) {
      var col = headerMap.courseIndices[cIdx];
      var courseName = headers[col];
      var strVal = String(mapItem.rowData[col] || '').trim();
      if (!strVal || strVal.indexOf('@') !== -1) continue; // empty, or an email typed into a course column

      var cId = getCourseId(courseName, createdCoursesMap);
      if (!cId) continue;
      var activeInCourse = activeEnrollment[sId + "_" + cId];
      if (activeInCourse && activeInCourse.movedOn) {
        continue;
      }
      var queuedLanguages = {};
      if (activeInCourse) {
        for (var a = 0; a < activeInCourse.variants.length; a++) {
          queuedLanguages[cleanVariant_(courseName, activeInCourse.variants[a]).toLowerCase()] = true;
        }
      }

      var variants = strVal.split(',');
      for (var v = 0; v < variants.length; v++) {
        var varText = variants[v].trim();
        if (!varText) continue;
        var cleanedVariant = cleanVariant_(courseName, varText);
        if (queuedLanguages[cleanedVariant.toLowerCase()]) continue;
        var uniqueKey = sId + "_" + cId + "_" + cleanedVariant;
        if (!enrollmentKeys[uniqueKey]) {
          enrollmentsToUpsert.push({
            student_id: sId,
            course_id: cId,
            course_variant: cleanedVariant,
            status: 'requested',
            created_at: rowTimestampIso
          });
          enrollmentKeys[uniqueKey] = true;
        }
      }
    }
  }

  // Upsert Enrollments (ignores duplicates to keep existing statuses intact)
  if (enrollmentsToUpsert.length > 0) {
    var enrUpsertRes = _fetch('enrollments?on_conflict=student_id,course_id,course_variant', 'post', enrollmentsToUpsert, {
      'Prefer': 'resolution=ignore-duplicates'
    });
    if (enrUpsertRes === null) {
      log_('Failed to upsert ' + enrollmentsToUpsert.length + ' enrollment(s) for rows ' + startRow + '-' + endRow, 'ERROR');
      throw new Error('Failed to upsert enrollments for rows ' + startRow + '-' + endRow + '.');
    }
  }

  return {
    processedCount: rowMap.length,
    skippedCount: skippedCount,
    enrollmentsCount: enrollmentsToUpsert.length,
    createdCourses: Object.keys(createdCoursesMap)
  };
}

/**
 * "How did you hear about us?" → students.heard_about (migration 116), first answer kept.
 * Best effort: before migration 116 (or on any error) the registration still syncs as usual.
 */
var HEARD_ABOUT_WARNED_ = false;
function recordHeardAbout_(rowMap, keyToIdMap) {
  var rows = [];
  var seen = {};
  for (var i = 0; i < rowMap.length; i++) {
    var answer = rowMap[i].heardAbout;
    var id = keyToIdMap[rowMap[i].key];
    if (!answer || !id || seen[id]) continue;
    seen[id] = true;
    rows.push({ id: id, heard_about: answer.slice(0, 200) });
  }
  if (rows.length === 0) return;
  for (var off = 0; off < rows.length; off += 500) {
    var res = _fetch('rpc/record_students_heard_about', 'post', { p_rows: rows.slice(off, off + 500) });
    if (res === null) {
      if (!HEARD_ABOUT_WARNED_) {
        HEARD_ABOUT_WARNED_ = true;
        log_('Could not store "How did you hear about us?" answers. Run supabase/116_eligibility.sql.', 'WARN');
      }
      return;
    }
  }
}

/**
 * Unsubscribe list (migration 62): an email that registers again through
 * the Google Form gets emails turned back on. Only a form submission made
 * AFTER the opt-out counts, so re-syncing old rows never undoes an unsubscribe.
 * Deletes all eligible re-registered emails in 1 batch DELETE request.
 */
function resubscribeReRegisteredEmails_(rowMap, sharedOptOutsByEmail) {
  var latestByEmail = {};
  for (var i = 0; i < rowMap.length; i++) {
    var raw = rowMap[i].rawTimestamp;
    if (!raw || String(raw).trim() === "") continue; // no timestamp → can't tell if it's a new registration
    var email = rowMap[i].key.split("|").pop();
    var ts = formatIsoDateTime(raw);
    if (!latestByEmail[email] || ts > latestByEmail[email]) latestByEmail[email] = ts;
  }

  var emails = Object.keys(latestByEmail);
  if (emails.length === 0) return;

  var optOuts = [];
  if (sharedOptOutsByEmail) {
    for (var ei = 0; ei < emails.length; ei++) {
      var em = emails[ei];
      if (sharedOptOutsByEmail[em]) {
        optOuts.push({ email: em, opted_out_at: sharedOptOutsByEmail[em] });
      }
    }
  } else {
    for (var off = 0; off < emails.length; off += 75) {
      var slice = emails.slice(off, off + 75);
      var fetched = _fetch('email_opt_outs?select=email,opted_out_at&email=in.' + pgrstInList_(slice), 'get');
      if (Array.isArray(fetched)) optOuts = optOuts.concat(fetched);
    }
  }
  if (!optOuts.length) return;

  var emailsToDelete = [];
  for (var j = 0; j < optOuts.length; j++) {
    var optOut = optOuts[j];
    var submittedAt = latestByEmail[optOut.email];
    if (!submittedAt || new Date(submittedAt).getTime() <= new Date(optOut.opted_out_at).getTime()) continue;
    emailsToDelete.push(optOut.email);
  }
  if (!emailsToDelete.length) return;

  var delRes = _fetch('email_opt_outs?email=in.' + pgrstInList_(emailsToDelete), 'delete');
  if (delRes === null) {
    log_('Failed to remove email_opt_outs entries for: ' + emailsToDelete.join(', '), 'ERROR');
  } else {
    if (sharedOptOutsByEmail) {
      for (var d = 0; d < emailsToDelete.length; d++) {
        delete sharedOptOutsByEmail[emailsToDelete[d]];
      }
    }
    log_('Re-registered via Google Form, emails turned back on for ' + emailsToDelete.length + ' address(es): ' + emailsToDelete.join(', '), 'INFO');
  }
}

// ==========================================
// API HELPERS (with retry & resilience)
// ==========================================

/**
 * Best-effort write to public.sync_runs (migration 107) for CRM observability.
 * Never throws so missing migration 107 or transient issues never break sync.
 */
function recordSyncRun_(jobName, status, startedAt, metrics) {
  try {
    var m = metrics || {};
    var payload = {
      job_name: jobName,
      status: status || 'ok',
      started_at: startedAt || new Date().toISOString(),
      finished_at: new Date().toISOString(),
      processed_count: m.processedCount || 0,
      skipped_count: m.skippedCount || 0,
      error_message: m.errorMessage ? String(m.errorMessage).substring(0, 1000) : null,
      created_courses: Array.isArray(m.createdCourses) ? m.createdCourses : [],
      details: m.details || {}
    };
    _fetch('sync_runs', 'post', payload, { 'Prefer': 'return=minimal' });
  } catch (ignore) {}
}

/**
 * Sends a throttled warning email to ALERT_EMAIL (if configured) for notable events
 * such as auto-creating a course from a renamed Google Form header.
 */
function sendWarnAlert_(tag, message) {
  try {
    var props = PropertiesService.getScriptProperties();
    var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
    if (!alertEmail) return;
    var key = 'LAST_WARN_ALERT_' + String(tag || 'GEN').replace(/[^A-Z0-9_]/gi, '_').toUpperCase();
    var nowMs = Date.now();
    var lastRaw = props.getProperty(key);
    var lastMs = lastRaw ? parseInt(lastRaw, 10) : 0;
    if (lastMs && !isNaN(lastMs) && (nowMs - lastMs) < 30 * 60 * 1000) return;
    props.setProperty(key, String(nowMs));
    var ssName = '';
    try { ssName = SpreadsheetApp.getActiveSpreadsheet().getName(); } catch (ignore) {}
    MailApp.sendEmail({
      to: alertEmail,
      subject: '[CRM Sync NOTICE: ' + tag + ']' + (ssName ? ' ' + ssName : ''),
      body: message + '\n\n(Generated at ' + new Date().toISOString() + '. Further notices for this category are throttled for 30 minutes.)'
    });
  } catch (ignore) {}
}

/**
 * Builds a URL-encoded PostgREST in.(...) list. Every value is double-quoted,
 * so a comma, parenthesis or quote typed into a form field can't break the filter.
 */
function pgrstInList_(values) {
  return '(' + values.map(function(v) {
    return encodeURIComponent('"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"');
  }).join(',') + ')';
}

/**
 * Builds a UrlFetchApp request descriptor for PostgREST / RPC endpoints.
 */
function buildRequest_(endpoint, method, payload, extraHeaders) {
  var config = getConfig_();
  var headers = {
    'apikey': config.key,
    'Content-Type': 'application/json'
  };
  // New sb_secret_ keys authenticate via apikey only; legacy JWT service_role keys also send Bearer
  if (config.key.indexOf('sb_secret_') !== 0) {
    headers['Authorization'] = 'Bearer ' + config.key;
  }
  if (extraHeaders) {
    for (var k in extraHeaders) headers[k] = extraHeaders[k];
  }
  var req = {
    url: config.url + '/rest/v1/' + endpoint,
    method: method,
    headers: headers,
    muteHttpExceptions: true
  };
  if (payload !== undefined && payload !== null) {
    req.payload = JSON.stringify(payload);
  }
  return req;
}

/**
 * Extracts total row count from PostgREST Content-Range header (e.g. "0-999/4250" -> 4250).
 * Returns -1 when unknown.
 */
function parseContentRangeTotal_(headers) {
  if (!headers) return -1;
  var range = headers['Content-Range'] || headers['content-range'] || '';
  var slash = String(range).indexOf('/');
  if (slash === -1) return -1;
  var totalStr = String(range).slice(slash + 1).trim();
  if (!totalStr || totalStr === '*') return -1;
  var total = parseInt(totalStr, 10);
  return isNaN(total) ? -1 : total;
}

/**
 * Fetches page 0 with Prefer: count=exact so _fetchAll knows the exact total row count
 * and can download all remaining pages in parallel via UrlFetchApp.fetchAll().
 */
function fetchPageWithCount_(endpoint, offset, limit) {
  var req = buildRequest_(endpoint, 'get', null, {
    'Prefer': 'count=exact',
    'Range-Unit': 'items',
    'Range': offset + '-' + (offset + limit - 1)
  });

  for (var attempt = 0; attempt < MAX_RETRIES; attempt++) {
    var retryDelayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
    try {
      var response = UrlFetchApp.fetch(req.url, req);
      var code = response.getResponseCode();
      var content = response.getContentText();
      if (code >= 200 && code < 300) {
        var data = (!content || String(content).trim() === '') ? [] : JSON.parse(content);
        var respHeaders = response.getHeaders ? response.getHeaders() : {};
        return { data: data, total: parseContentRangeTotal_(respHeaders) };
      }
      if (code >= 400 && code < 500 && code !== 429) {
        Logger.log('Supabase Client Error [GET ' + endpoint + '] (' + code + '): ' + content);
        return null;
      }
      if (code === 429) {
        var rh = response.getHeaders ? response.getHeaders() : {};
        var retryAfter = rh['Retry-After'] || rh['retry-after'];
        var retryAfterSec = retryAfter ? parseInt(retryAfter, 10) : NaN;
        if (!isNaN(retryAfterSec) && retryAfterSec > 0) {
          retryDelayMs = Math.min(retryAfterSec * 1000, 10000);
        }
      }
    } catch (networkErr) {
      Logger.log('Network Error (attempt ' + (attempt + 1) + '/' + MAX_RETRIES + ') [GET ' + endpoint + ']: ' + String(networkErr).substring(0, 200));
    }
    if (attempt < MAX_RETRIES - 1) Utilities.sleep(retryDelayMs);
  }
  return null;
}

/**
 * Fetches every row of a table, 1000 at a time, ordered deterministically by orderBy.
 * Uses Prefer: count=exact on page 0 and UrlFetchApp.fetchAll() in parallel waves of 4
 * for remaining pages (no empty tail requests). Returns null if any page fails.
 */
function _fetchAll(endpoint, selectQuery, orderBy) {
  var orderCol = orderBy || 'id';
  var limit = 1000;
  var baseEndpoint = endpoint + '?' + selectQuery + '&order=' + encodeURIComponent(orderCol);

  var page0 = fetchPageWithCount_(baseEndpoint, 0, limit);
  if (!page0 || !Array.isArray(page0.data)) return null;

  var allData = page0.data;
  if (allData.length < limit) return allData;
  if (page0.total >= 0 && allData.length >= page0.total) return allData;

  if (page0.total > allData.length) {
    var offsets = [];
    for (var off = limit; off < page0.total; off += limit) {
      offsets.push(off);
    }

    for (var w = 0; w < offsets.length; w += FETCH_ALL_CONCURRENCY_) {
      var wave = offsets.slice(w, w + FETCH_ALL_CONCURRENCY_);
      var requests = wave.map(function (o) {
        return buildRequest_(baseEndpoint, 'get', null, {
          'Range-Unit': 'items',
          'Range': o + '-' + (o + limit - 1)
        });
      });

      var responses;
      try {
        responses = UrlFetchApp.fetchAll(requests);
      } catch (batchErr) {
        responses = null;
      }

      for (var ri = 0; ri < wave.length; ri++) {
        var pageRows = null;
        if (responses && responses[ri]) {
          var code = responses[ri].getResponseCode();
          if (code >= 200 && code < 300) {
            try {
              var body = responses[ri].getContentText();
              pageRows = (!body || String(body).trim() === '') ? [] : JSON.parse(body);
            } catch (ignore) {
              pageRows = null;
            }
          }
        }
        // Individual fallback retry with full backoff if any parallel page failed
        if (!Array.isArray(pageRows)) {
          pageRows = _fetch(baseEndpoint, 'get', null, {
            'Range-Unit': 'items',
            'Range': wave[ri] + '-' + (wave[ri] + limit - 1)
          });
        }
        if (!Array.isArray(pageRows)) return null;
        allData = allData.concat(pageRows);
      }
    }
    return allData;
  }

  // Fallback when Content-Range total is unavailable: sequential paging
  for (var offset = limit; ; offset += limit) {
    var res = _fetch(baseEndpoint, 'get', null, {
      'Range-Unit': 'items',
      'Range': offset + '-' + (offset + limit - 1)
    });
    if (!Array.isArray(res)) return null;
    allData = allData.concat(res);
    if (res.length < limit) return allData;
  }
}

/**
 * Patches multiple student records in 1 HTTP call via rpc/bulk_patch_students (migration 111),
 * falling back to parallel UrlFetchApp.fetchAll PATCH waves if migration 111 is not yet applied.
 * Returns { ok: boolean, updatedCount: number, failedCount: number }.
 */
function bulkPatchStudents_(patches) {
  if (!patches || !patches.length) return { ok: true, updatedCount: 0, failedCount: 0 };

  var rpcRes = _fetch('rpc/bulk_patch_students', 'post', { p_patches: patches });
  if (rpcRes !== null) {
    var updated = typeof rpcRes === 'number' ? rpcRes : patches.length;
    return { ok: true, updatedCount: updated, failedCount: 0 };
  }

  // Graceful fallback pre-migration 111: parallel PATCH waves of 20
  var updatedCount = 0;
  var failedCount = 0;
  var waveSize = 20;
  for (var i = 0; i < patches.length; i += waveSize) {
    var wave = patches.slice(i, i + waveSize);
    var reqs = wave.map(function (p) {
      var body = {};
      for (var key in p) {
        if (key !== 'id') body[key] = p[key];
      }
      return buildRequest_('students?id=eq.' + encodeURIComponent(p.id), 'patch', body);
    });

    var resps;
    try {
      resps = UrlFetchApp.fetchAll(reqs);
    } catch (ignore) {
      resps = null;
    }

    for (var r = 0; r < wave.length; r++) {
      var ok = resps && resps[r] && resps[r].getResponseCode() >= 200 && resps[r].getResponseCode() < 300;
      if (!ok) {
        var retryBody = {};
        for (var rk in wave[r]) {
          if (rk !== 'id') retryBody[rk] = wave[r][rk];
        }
        ok = _fetch('students?id=eq.' + encodeURIComponent(wave[r].id), 'patch', retryBody) !== null;
      }
      if (ok) updatedCount++;
      else failedCount++;
    }
  }
  return { ok: failedCount === 0, updatedCount: updatedCount, failedCount: failedCount };
}

/**
 * Aggressively normalizes a course name to prevent duplicates.
 */
function normalizeCourseName_(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/[\s\u00A0\u200B\u200C\u200D\uFEFF\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * Normalizes course variant to match CRM frontend cleanVariant logic.
 * E.g. "SNA (English)" -> "English", "" / null -> "English", "ECDL Ukrainian" -> "Ukrainian"
 */
// Same rules as cleanVariant in frontend/src/lib/types.ts (keep the two in step)
function cleanVariant_(courseName, variant) {
  if (!variant || !String(variant).trim()) return 'English';
  var v = String(variant).trim();
  // Extract text inside parentheses
  var match = v.match(/\((.*?)\)/);
  if (match && match[1].trim()) {
    v = match[1].trim();
  } else {
    // Remove course name from beginning
    var lowerV = v.toLowerCase();
    var lowerName = (courseName || '').toLowerCase();
    if (lowerName && lowerV.indexOf(lowerName) === 0) {
      var stripped = v.substring(courseName.length).trim();
      stripped = stripped.replace(/^[-()_:]+|[-()_:]+$/g, '').trim();
      if (stripped) {
        v = stripped;
      }
    }
  }
  return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
}

function populateCourseCaches_(coursesList) {
  COURSE_CACHE = {};
  COURSE_META_CACHE = {};
  if (!Array.isArray(coursesList)) return;
  for (var i = 0; i < coursesList.length; i++) {
    var c = coursesList[i];
    var norm = normalizeCourseName_(c.name);
    if (!norm) continue;
    var lower = norm.toLowerCase();
    var existing = COURSE_META_CACHE[lower];
    // Active courses always take precedence over archived ones with the same normalized name
    if (!existing || (existing.archived_at && !c.archived_at)) {
      COURSE_CACHE[norm] = c.id;
      COURSE_META_CACHE[lower] = { id: c.id, name: c.name, archived_at: c.archived_at || null };
    }
  }
}

/**
 * Warms in-memory course caches, reading from CacheService (10-minute TTL) first
 * so onFormSubmit makes 0 HTTP requests to fetch courses.
 */
function warmUpCourseCache(options) {
  var forceRefresh = options && options.forceRefresh;
  var cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    try {
      var cachedJson = cache.get(COURSE_CACHE_KEY_);
      if (cachedJson) {
        var parsed = JSON.parse(cachedJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          populateCourseCaches_(parsed);
          return;
        }
      }
    } catch (ignore) {}
  }

  var allCourses = _fetchAll('courses', 'select=id,name,archived_at');
  if (allCourses === null) {
    // Pre-migration 100 fallback (archived_at column not yet present)
    allCourses = _fetchAll('courses', 'select=id,name');
  }
  populateCourseCaches_(allCourses || []);
  if (Array.isArray(allCourses) && allCourses.length > 0) {
    try {
      cache.put(COURSE_CACHE_KEY_, JSON.stringify(allCourses), COURSE_CACHE_TTL_SEC_);
    } catch (ignore) {}
  }
}

/**
 * Gets a course ID by name (matching active courses case-insensitively first),
 * warning once per execution if matching an archived course, and alerting if auto-creating a new course.
 */
function getCourseId(name, createdCoursesOut) {
  var normalized = normalizeCourseName_(name);
  // Re-check after whitespace cleanup so an odd "First Name" header never becomes a course.
  if (isNonCourseHeader_(normalized)) return null;
  var lower = normalized.toLowerCase();

  var cachedMeta = COURSE_META_CACHE[lower];
  if (cachedMeta) {
    if (cachedMeta.archived_at && !WARNED_ARCHIVED_COURSES_[cachedMeta.id]) {
      WARNED_ARCHIVED_COURSES_[cachedMeta.id] = true;
      log_('Form column "' + normalized + '" matched ARCHIVED course "' + cachedMeta.name + '" (id: ' + cachedMeta.id + '). Update the Google Form or restore the course.', 'WARN');
      sendWarnAlert_('ARCHIVED COURSE', 'Google Form column "' + normalized + '" matched archived course "' + cachedMeta.name + '". Check if the form still lists an archived course.');
    }
    return cachedMeta.id;
  }
  if (COURSE_CACHE[normalized]) return COURSE_CACHE[normalized];

  var res = _fetch('courses?select=id,name,archived_at&name=eq.' + encodeURIComponent(normalized), 'get');
  if (res === null) {
    // Fallback if archived_at column doesn't exist
    res = _fetch('courses?select=id,name&name=eq.' + encodeURIComponent(normalized), 'get');
  }
  if (res && res.length > 0) {
    var exact = res.filter(function (c) { return !c.archived_at; })[0] || res[0];
    COURSE_CACHE[normalized] = exact.id;
    COURSE_META_CACHE[lower] = { id: exact.id, name: exact.name, archived_at: exact.archived_at || null };
    return exact.id;
  }

  if (res === null) {
    Logger.log('ERROR: API failed looking up course "' + normalized + '". Refusing to create to prevent duplicates.');
    return null;
  }

  var fuzzyRes = _fetch('courses?select=id,name,archived_at&name=ilike.' + encodeURIComponent(normalized), 'get');
  if (fuzzyRes === null) {
    fuzzyRes = _fetch('courses?select=id,name&name=ilike.' + encodeURIComponent(normalized), 'get');
  }
  if (fuzzyRes && fuzzyRes.length > 0) {
    var matched = fuzzyRes.filter(function (c) { return !c.archived_at; })[0] || fuzzyRes[0];
    COURSE_CACHE[normalized] = matched.id;
    COURSE_META_CACHE[lower] = { id: matched.id, name: matched.name, archived_at: matched.archived_at || null };
    Logger.log('Fuzzy-matched course "' + normalized + '" → existing "' + matched.name + '" (id: ' + matched.id + ')');
    return matched.id;
  }

  if (fuzzyRes === null) {
    Logger.log('ERROR: API failed on ilike lookup for course "' + normalized + '". Refusing to create to prevent duplicates.');
    return null;
  }

  log_('Creating NEW course from Google Form header: "' + normalized + '" (no existing match found)', 'WARN');
  var newCourse = _fetch('courses', 'post', { name: normalized }, { 'Prefer': 'return=representation' });
  var id = newCourse && newCourse.length > 0 ? newCourse[0].id : null;
  if (id) {
    COURSE_CACHE[normalized] = id;
    COURSE_META_CACHE[lower] = { id: id, name: normalized, archived_at: null };
    try { CacheService.getScriptCache().remove(COURSE_CACHE_KEY_); } catch (ignore) {}
    if (createdCoursesOut) createdCoursesOut[normalized] = true;
    sendWarnAlert_(
      'NEW COURSE CREATED',
      'CRM Sync auto-created a new course from a Google Form header:\n\n  "' + normalized + '"\n\n' +
      'If someone renamed a Google Form question, merge or rename this course in the CRM Courses tab.'
    );
  }
  return id;
}

/**
 * Core HTTP helper with exponential backoff retry (retries 429, 5xx, and network errors).
 */
function _fetch(endpoint, method, payload, extraHeaders) {
  var req = buildRequest_(endpoint, method, payload, extraHeaders);
  var lastError = null;

  for (var attempt = 0; attempt < MAX_RETRIES; attempt++) {
    var retryDelayMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
    try {
      var response = UrlFetchApp.fetch(req.url, req);
      var code = response.getResponseCode();
      var content = response.getContentText();

      if (code >= 200 && code < 300) {
        if (!content || String(content).trim() === '') return { success: true };
        try {
          return JSON.parse(content);
        } catch (parseErr) {
          return { success: true, raw: content };
        }
      }

      if (code >= 400 && code < 500 && code !== 429) {
        Logger.log("Supabase Client Error [" + method.toUpperCase() + " " + endpoint + "] (" + code + "): " + content);
        return null;
      }

      if (code === 429) {
        var respHeaders = response.getHeaders ? response.getHeaders() : {};
        var retryAfter = respHeaders['Retry-After'] || respHeaders['retry-after'];
        var retryAfterSec = retryAfter ? parseInt(retryAfter, 10) : NaN;
        if (!isNaN(retryAfterSec) && retryAfterSec > 0) {
          retryDelayMs = Math.min(retryAfterSec * 1000, 10000);
        }
      }

      lastError = "HTTP " + code + ": " + content;
      Logger.log("Supabase Retryable Error (attempt " + (attempt + 1) + "/" + MAX_RETRIES + ") [" + method.toUpperCase() + " " + endpoint + "] (" + code + "): " + content.substring(0, 200));

    } catch (networkErr) {
      lastError = String(networkErr);
      Logger.log("Network Error (attempt " + (attempt + 1) + "/" + MAX_RETRIES + ") [" + method.toUpperCase() + " " + endpoint + "]: " + lastError.substring(0, 200));
    }

    if (attempt < MAX_RETRIES - 1) {
      Utilities.sleep(retryDelayMs);
    }
  }

  Logger.log("All " + MAX_RETRIES + " retries exhausted for [" + method.toUpperCase() + " " + endpoint + "]. Last error: " + lastError);
  return null;
}

// ==========================================
// DATA FORMATTERS (Robust Date & Phone Parsers)
// ==========================================

/**
 * Formats Date of Birth (DOB) safely as 'yyyy-MM-dd' for Supabase.
 * Corrects 2-digit birth years (e.g. 75 -> 1975, 94 -> 1994, 36 -> 1936, 02 -> 2002).
 */
function formatDate(dateObj) {
  if (!dateObj || String(dateObj).trim() === "") return null;
  
  if (dateObj instanceof Date) {
    if (isNaN(dateObj.getTime())) return null;
    return Utilities.formatDate(dateObj, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }

  var str = String(dateObj).trim();
  
  // Check ISO format YYYY-MM-DD
  var isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return isoMatch[1] + "-" + isoMatch[2] + "-" + isoMatch[3];

  // Check DD/MM/YYYY or DD.MM.YYYY or DD-MM-YYYY
  var dmyMatch = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})/);
  if (dmyMatch) {
    var day = parseInt(dmyMatch[1], 10);
    var month = parseInt(dmyMatch[2], 10);
    var year = parseInt(dmyMatch[3], 10);

    // If 2-digit birth year: 00..currentTwoDigitYear -> 2000..currentYear; above -> 19xx
    if (year < 100) {
      var currentTwoDigitYear = new Date().getFullYear() % 100;
      year = (year > currentTwoDigitYear) ? 1900 + year : 2000 + year;
    }

    var mStr = month < 10 ? "0" + month : "" + month;
    var dStr = day < 10 ? "0" + day : "" + day;
    return year + "-" + mStr + "-" + dStr;
  }

  try {
    var d = new Date(str);
    if (!isNaN(d.getTime())) {
      return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd");
    }
  } catch (e) {}

  return null;
}

/**
 * Converts Google Sheets Timestamp to ISO String for Supabase.
 * Handles Date instances and European/Irish DD/MM/YYYY HH:mm:ss strings accurately.
 */
function formatIsoDateTime(dateObj) {
  if (!dateObj || String(dateObj).trim() === "") return new Date().toISOString();
  
  if (dateObj instanceof Date) {
    if (!isNaN(dateObj.getTime())) return dateObj.toISOString();
    return new Date().toISOString();
  }

  var str = String(dateObj).trim();

  // Check if string is DD/MM/YYYY HH:mm:ss
  var dmyMatch = str.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (dmyMatch) {
    var day = parseInt(dmyMatch[1], 10);
    var month = parseInt(dmyMatch[2], 10) - 1; // 0-based
    var year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;

    var hours = dmyMatch[4] ? parseInt(dmyMatch[4], 10) : 0;
    var minutes = dmyMatch[5] ? parseInt(dmyMatch[5], 10) : 0;
    var seconds = dmyMatch[6] ? parseInt(dmyMatch[6], 10) : 0;

    var parsedDate = new Date(year, month, day, hours, minutes, seconds);
    if (!isNaN(parsedDate.getTime())) return parsedDate.toISOString();
  }

  try {
    var d = new Date(str);
    if (!isNaN(d.getTime())) return d.toISOString();
  } catch (e) {}
  
  return new Date().toISOString();
}

// Same rules as normalizePhone in frontend/src/lib/contactUtils.ts: keep the two in step,
// or a number typed in the CRM and the same number from the form are stored differently.
function normalizePhone(phone) {
  if (!phone) return "";
  var cleaned = String(phone).replace(/[^\d+]/g, '');
  if (!cleaned) return "";

  if (cleaned.startsWith('+')) return cleaned;
  if (cleaned.startsWith('00')) return '+' + cleaned.substring(2);

  if (cleaned.startsWith('353')) return '+' + cleaned;
  if (cleaned.startsWith('380')) return '+' + cleaned;
  if (cleaned.startsWith('44')) return '+' + cleaned;

  if (cleaned.startsWith('8') && cleaned.length === 9) return '+353' + cleaned;
  if (cleaned.startsWith('08')) return '+353' + cleaned.substring(1);
  if (cleaned.startsWith('07') && cleaned.length === 11) return '+44' + cleaned.substring(1);

  var uaCodes = ['050', '066', '095', '099', '067', '068', '096', '097', '098', '063', '073', '093', '091', '092', '094'];
  for (var i = 0; i < uaCodes.length; i++) {
    if (cleaned.startsWith(uaCodes[i]) && cleaned.length === 10) {
      return '+38' + cleaned;
    }
  }

  if (cleaned.startsWith('0')) return '+353' + cleaned.substring(1);
  if (cleaned.length >= 10) return '+' + cleaned;

  return cleaned;
}

// ==========================================
// MIRROR SYNC (SUPABASE → GOOGLE SHEETS)
// ==========================================

// One row per enrollment; students with no enrollments get one row too.
// This list is the single source of truth for column order, header, width and format.
// r = { s: student, e: enrollment ({} when none), courseName: string, flags: [...], courseNameById: {...}, unsubscribed: bool, session: {...}|null, nowMs: number, today: sheet date, tz: spreadsheet time zone }
var MIRROR_COLUMNS = [
  { title: 'Course',                width: 200, value: function (r) { return r.courseName || ''; } },
  { title: 'Variant',               width: 90,  center: true, value: function (r) { return r.e.course_variant || ''; } },
  { title: 'Status',                width: 110, center: true, value: function (r) { return statusLabel_(r.e.status); } },
  { title: 'Priority',              width: 70,  center: true, value: function (r) { return r.e.is_priority ? '⭐' : ''; } },
  { title: 'First Name',            width: 120, bold: true,   value: function (r) { return r.s.first_name || ''; } },
  { title: 'Last Name',             width: 130, bold: true,   value: function (r) { return r.s.last_name || ''; } },
  { title: 'Email',                 width: 220, value: function (r) { return r.s.email || ''; } },
  { title: 'Unsubscribed',          width: 100, center: true, value: function (r) { return r.unsubscribed ? 'Yes' : ''; } },
  { title: 'Mobile',                width: 130, value: function (r) { return r.s.phone || ''; } },
  { title: 'Flags',                 width: 200, value: function (r) { return buildFlagsSummary_(r.flags, r.courseNameById); } },
  { title: 'Notes',                 width: 220, value: function (r) { return r.e.notes || ''; } },
  { title: 'Course Date',           width: 105, date: true, value: function (r) { return toSheetDate_(r.e.invited_date, r.tz); } },
  { title: 'Invited Dates',         width: 170, value: function (r) { return formatInvitedDates_(r.e.invited_dates); } },
  { title: 'Invite Expiry',         width: 130, center: true, value: function (r) { return formatInviteExpiry_(r.e, r.nowMs, r.today, r.tz); } },
  { title: 'Confirmed',             width: 105, date: true, value: function (r) { return toSheetDate_(r.e.confirmed_date, r.tz); } },
  { title: 'Session Time & Venue',  width: 220, value: function (r) { return formatSessionVenue_(r.session); } },
  { title: 'Completed',             width: 105, date: true, value: function (r) { return toSheetDate_(r.e.completed_date, r.tz); } },
  { title: 'Completion Request',    width: 125, center: true, value: function (r) { return formatCompletionRequest_(r.e.completion_request_status); } },
  { title: 'Excluded from Reports', width: 120, center: true, value: function (r) { return r.e.exclude_from_reports ? 'Yes' : ''; } },
  { title: 'Registered',            width: 105, date: true, value: function (r) { return toSheetDate_(r.e.created_at || r.s.created_at, r.tz); } },
  { title: 'DOB',                   width: 100, date: true, value: function (r) { return toSheetDate_(r.s.dob, r.tz); } },
  { title: 'Address',               width: 220, value: function (r) { return r.s.address || ''; } },
  { title: 'Eircode',               width: 90,  center: true, value: function (r) { return r.s.eircode || ''; } },
  { title: 'Enrollment ID',         width: 60,  hidden: true, value: function (r) { return r.e.id || ''; } },
  { title: 'Student ID',            width: 60,  hidden: true, value: function (r) { return r.s.id || r.e.student_id || ''; } }
];

// Board order, used to sort rows inside a course. [background, text colour]
var STATUS_STYLES_ = {
  Requested: ['#eeeeee', '#424242'],
  Invited:   ['#fff9c4', '#f57f17'],
  Confirmed: ['#c8e6c9', '#1b5e20'],
  Completed: ['#bbdefb', '#0d47a1'],
  Withdrawn: ['#ffcdd2', '#b71c1c'],
  Rejected:  ['#f8bbd0', '#880e4f']
};
var STATUS_RANK_ = {
  requested: 0,
  invited: 1,
  confirmed: 2,
  completed: 3,
  withdrawn: 4,
  rejected: 5
};
var NO_ENROLLMENT_LABEL_ = 'No enrollments';

function statusLabel_(status) {
  if (!status) return NO_ENROLLMENT_LABEL_;
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function formatInvitedDates_(dates) {
  if (!Array.isArray(dates) || !dates.length) return '';
  return dates.map(function (d) {
    var parts = String(d || '').split('-');
    return parts.length === 3 ? (parts[2] + '/' + parts[1] + '/' + parts[0]) : String(d || '');
  }).filter(Boolean).join(', ');
}

function formatCompletionRequest_(status) {
  if (!status || status === 'none') return '';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * How long an invited person still has to answer, in days: the mirror is rewritten when the CRM
 * changes and at least once a day, so hours would be wrong by the time somebody reads them.
 */
function formatInviteExpiry_(e, nowMs, today, tz) {
  if (!e || e.status !== 'invited' || !e.invited_at) return '';
  var invitedMs = Date.parse(e.invited_at);
  if (isNaN(invitedMs)) return '';
  var limitDays = (e.response_days != null && Number(e.response_days) > 0) ? Number(e.response_days) : 7;
  var deadlineMs = invitedMs + limitDays * 24 * 60 * 60 * 1000;
  var daysLeft = toSheetDate_(new Date(deadlineMs).toISOString(), tz) - today;
  if (deadlineMs <= nowMs) return daysLeft === 0 ? 'Expired today' : 'Expired (' + -daysLeft + 'd ago)';
  if (daysLeft === 0) return 'Due today';
  if (daysLeft === 1) return 'Due tomorrow';
  return daysLeft + 'd left';
}

function formatSessionVenue_(session) {
  if (!session) return '';
  var parts = [];
  var st = session.start_time ? String(session.start_time).slice(0, 5) : '';
  var en = session.end_time ? String(session.end_time).slice(0, 5) : '';
  if (st && en) parts.push(st + '–' + en);
  else if (st) parts.push(st);
  if (session.location) parts.push(String(session.location).trim());
  if (Array.isArray(session.days) && session.days.length > 1) {
    parts.push(session.days.length + ' days');
  }
  return parts.join(' · ');
}

/**
 * Supabase date ('2026-09-25') or timestamp → Sheets date serial number.
 * A real date (not text) sorts and filters correctly and never shifts a day between time zones.
 */
function toSheetDate_(val, tz) {
  if (!val) return '';
  var ymd = String(val);
  if (ymd.length !== 10) {
    var d = new Date(ymd);
    if (isNaN(d.getTime())) return '';
    ymd = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }
  var p = ymd.split('-');
  return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000 + 25569; // 25569 = serial of 1970-01-01
}

function buildFlagsSummary_(flags, courseNameById) {
  if (!flags || !flags.length) return '';
  return '⚠ ' + flags.map(function (f) {
    var name = (courseNameById && f.course_id && courseNameById[f.course_id]) || (f.course ? f.course.name : '') || 'Unknown';
    return name + (f.comment ? ' — ' + f.comment : '');
  }).join('; ');
}

/**
 * Menu entry point: clears cached watermark & schema version so the next refresh
 * performs a full CRM Mirror format rebuild.
 */
function forceRebuildMirror() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty('LAST_MIRROR_WATERMARK');
  props.deleteProperty('MIRROR_SCHEMA_VERSION');
  props.deleteProperty('MIRROR_FORMATTED_ROWS');
  syncFromSupabase({ force: true });
}

/**
 * Refreshes the CRM Mirror sheet from Supabase. Runs hourly and from the menu.
 * - Never holds LockService.getScriptLock(), so incoming onFormSubmit triggers are never blocked.
 * - Checks rpc/get_mirror_watermark() first and finishes in < 300 ms when nothing changed.
 * - Uses 2–3 Sheets API RPCs on routine refreshes (rebuilds formatting only on schema change / growth).
 * - If any download fails, the sheet is left unchanged.
 */
function syncFromSupabase(options) {
  var startedAt = new Date().toISOString();
  var forceRebuild = Boolean(options && options.force === true);

  withMirrorGuard_(function () {
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var tz = ss.getSpreadsheetTimeZone();
      var props = PropertiesService.getScriptProperties();
      var sheet = ss.getSheetByName(MIRROR_SHEET_NAME);

      // 1. Fast watermark check (migration 111): skip downloading all tables when unchanged
      var todayYmd = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
      var wm = _fetch('rpc/get_mirror_watermark', 'post', {});
      var watermarkSig = (wm && wm.watermark)
        ? (wm.watermark + '|v' + MIRROR_SCHEMA_VERSION + '|' + todayYmd)
        : null;

      if (!forceRebuild && watermarkSig && sheet && sheet.getLastRow() >= 2) {
        var lastWatermark = props.getProperty('LAST_MIRROR_WATERMARK');
        if (lastWatermark === watermarkSig) {
          recordSyncRun_('syncFromSupabase', 'ok', startedAt, {
            processedCount: 0,
            skippedCount: 0,
            details: { skipped: 'unchanged', watermark: wm.watermark }
          });
          try { ss.toast('CRM Mirror is already up to date.', 'CRM Mirror'); } catch (ignore) {}
          return;
        }
      }

      if (!sheet) sheet = ss.insertSheet(MIRROR_SHEET_NAME);
      try { ss.toast('Downloading data from Supabase...', 'CRM Mirror'); } catch (ignore) {}

      // 2. Download tables in parallel pages WITHOUT nested course:courses(name) joins
      var courses = _fetchAll('courses', 'select=id,name');
      var students = courses && _fetchAll('students', 'select=id,first_name,last_name,email,phone,address,eircode,dob,created_at');
      var enrollments = students && _fetchAll('enrollments',
        'select=id,student_id,course_id,status,course_variant,is_priority,notes,invited_date,invited_dates,invited_at,response_days,confirmed_date,completed_date,completion_request_status,exclude_from_reports,created_at');
      var flags = enrollments && _fetchAll('student_flags', 'select=id,student_id,course_id,comment');
      if (!flags) {
        log_('CRM Mirror: download from Supabase failed, sheet left unchanged', 'ERROR');
        recordSyncRun_('syncFromSupabase', 'error', startedAt, { errorMessage: 'Failed to download courses, students, enrollments, or flags from Supabase' });
        try { ss.toast('Could not download from Supabase. The sheet was left unchanged; details in SystemLogs.', 'CRM Mirror ❌'); } catch (ignore) {}
        return;
      }

      // Optional enrichment tables (gracefully empty if older migrations haven't been run)
      var optOuts = _fetchAll('email_opt_outs', 'select=email', 'email') || [];
      var inviteDates = _fetchAll('invite_dates', 'select=course_id,invite_date,start_time,end_time,location,days') || [];

      var courseNameById = {};
      for (var ci = 0; ci < courses.length; ci++) {
        courseNameById[courses[ci].id] = courses[ci].name || '';
      }

      var optOutSet = {};
      for (var oi = 0; oi < optOuts.length; oi++) {
        var o = optOuts[oi];
        if (o && o.email) optOutSet[String(o.email).trim().toLowerCase()] = true;
      }

      var sessionByKey = {};
      for (var si = 0; si < inviteDates.length; si++) {
        var sess = inviteDates[si];
        if (sess && sess.course_id && sess.invite_date) {
          sessionByKey[sess.course_id + '|' + String(sess.invite_date).slice(0, 10)] = sess;
        }
      }

      var nowMs = Date.now();
      var today = toSheetDate_(new Date(nowMs).toISOString(), tz);
      var studentById = {};
      var flagsByStudent = {};
      var enrolled = {};
      for (var stIdx = 0; stIdx < students.length; stIdx++) {
        studentById[students[stIdx].id] = students[stIdx];
      }
      for (var flIdx = 0; flIdx < flags.length; flIdx++) {
        var f = flags[flIdx];
        (flagsByStudent[f.student_id] = flagsByStudent[f.student_id] || []).push(f);
      }

      // Course A→Z, then board order (O(1) STATUS_RANK_), then newest first.
      enrollments.sort(function (a, b) {
        var an = courseNameById[a.course_id] || '';
        var bn = courseNameById[b.course_id] || '';
        if (an !== bn) return an.localeCompare(bn);
        var ar = STATUS_RANK_[a.status] !== undefined ? STATUS_RANK_[a.status] : 99;
        var br = STATUS_RANK_[b.status] !== undefined ? STATUS_RANK_[b.status] : 99;
        if (ar !== br) return ar - br;
        var ac = String(a.created_at || '');
        var bc = String(b.created_at || '');
        return bc < ac ? -1 : (bc > ac ? 1 : 0);
      });

      var records = new Array(enrollments.length);
      for (var ei = 0; ei < enrollments.length; ei++) {
        var enr = enrollments[ei];
        enrolled[enr.student_id] = true;
        records[ei] = {
          s: studentById[enr.student_id] || {},
          e: enr,
          courseName: courseNameById[enr.course_id] || ''
        };
      }
      for (var uIdx = 0; uIdx < students.length; uIdx++) {
        if (!enrolled[students[uIdx].id]) {
          records.push({ s: students[uIdx], e: {}, courseName: '' });
        }
      }

      var rows = new Array(records.length);
      var numCols = MIRROR_COLUMNS.length;
      for (var ri = 0; ri < records.length; ri++) {
        var rec = records[ri];
        rec.flags = flagsByStudent[rec.s.id || rec.e.student_id];
        rec.courseNameById = courseNameById;
        rec.unsubscribed = Boolean(rec.s.email && optOutSet[String(rec.s.email).trim().toLowerCase()]);
        var sessDate = rec.e.confirmed_date || rec.e.invited_date || rec.e.completed_date || '';
        rec.session = (rec.e.course_id && sessDate) ? (sessionByKey[rec.e.course_id + '|' + String(sessDate).slice(0, 10)] || null) : null;
        rec.nowMs = nowMs;
        rec.today = today;
        rec.tz = tz;
        var outRow = new Array(numCols);
        for (var colIdx = 0; colIdx < numCols; colIdx++) {
          outRow[colIdx] = MIRROR_COLUMNS[colIdx].value(rec);
        }
        rows[ri] = outRow;
      }

      // 3. Brief document lock ONLY around writing the sheet (never blocks onFormSubmit!)
      var docLock = LockService.getDocumentLock();
      var gotDocLock = docLock.tryLock(MIRROR_DOC_LOCK_TIMEOUT_MS);
      var writeMode = 'fast';
      try {
        writeMode = writeMirror_(sheet, rows, tz, forceRebuild);
      } finally {
        if (gotDocLock) docLock.releaseLock();
      }

      if (watermarkSig) {
        props.setProperty('LAST_MIRROR_WATERMARK', watermarkSig);
      }

      recordSyncRun_('syncFromSupabase', 'ok', startedAt, {
        processedCount: rows.length,
        details: {
          enrollments: enrollments.length,
          students: students.length,
          optOuts: optOuts.length,
          sessions: inviteDates.length,
          writeMode: writeMode
        }
      });
      try { ss.toast('✅ ' + enrollments.length + ' enrollments, ' + students.length + ' students', 'CRM Mirror'); } catch (ignore) {}
    } catch (err) {
      log_('syncFromSupabase error: ' + err + (err.stack ? '\nStack: ' + err.stack : ''), 'ERROR');
      recordSyncRun_('syncFromSupabase', 'error', startedAt, { errorMessage: String(err) });
      throw err;
    }
  }, { toastOnSkip: true });
}

function mirrorNoteText_(tz) {
  return 'Last synced: ' + Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy HH:mm') + '\n\n' +
    'Read-only copy of the CRM, refreshed every hour. Make changes in the CRM app: ' +
    'anything typed here is overwritten on the next sync.\n\n' +
    'Tip: use Data → Filter views for your own filters that don\'t affect other people.';
}

function writeMirror_(sheet, rows, tz, forceRebuild) {
  var numCols = MIRROR_COLUMNS.length;
  var titles = MIRROR_COLUMNS.map(function (c) { return c.title; });
  var props = PropertiesService.getScriptProperties();

  // Fast incremental path (2–3 Sheets API RPCs): when schema version & headers match and
  // existing formatted capacity covers rows.length, update values + clear excess rows + note only.
  var savedSchema = props.getProperty('MIRROR_SCHEMA_VERSION');
  var formattedRows = parseInt(props.getProperty('MIRROR_FORMATTED_ROWS') || '0', 10) || 0;
  var canUseFastPath = false;

  if (!forceRebuild && savedSchema === MIRROR_SCHEMA_VERSION && formattedRows >= Math.max(rows.length, 1) && sheet.getLastColumn() >= numCols) {
    var existingHeaders = sheet.getRange(1, 1, 1, numCols).getValues()[0];
    var headersMatch = true;
    for (var hi = 0; hi < numCols; hi++) {
      if (String(existingHeaders[hi]) !== titles[hi]) {
        headersMatch = false;
        break;
      }
    }
    canUseFastPath = headersMatch;
  }

  if (canUseFastPath) {
    var prevLastRow = sheet.getLastRow();
    if (rows.length > 0) {
      sheet.getRange(2, 1, rows.length, numCols).setValues(rows);
    }
    var newLastRow = rows.length + 1;
    if (prevLastRow > newLastRow) {
      sheet.getRange(newLastRow + 1, 1, prevLastRow - newLastRow, numCols).clearContent();
    }
    sheet.getRange(1, 1).setNote(mirrorNoteText_(tz));
    return 'fast';
  }

  // Full format rebuild (first build, schema change, forceRebuild, or row count grew past buffer)
  // Keep whatever filter people had set, matched by column title.
  var savedCriteria = {};
  var oldFilter = sheet.getFilter();
  if (oldFilter) {
    var fr = oldFilter.getRange();
    sheet.getRange(1, fr.getColumn(), 1, fr.getNumColumns()).getValues()[0].forEach(function (title, i) {
      var cr = oldFilter.getColumnFilterCriteria(fr.getColumn() + i);
      if (cr && title) savedCriteria[title] = cr;
    });
    oldFilter.remove();
  }

  sheet.clear(); // content + formats; column widths, protection and notes stay
  sheet.clearConditionalFormatRules();
  sheet.getBandings().forEach(function (b) { b.remove(); });
  sheet.showColumns(1, sheet.getMaxColumns());

  // Pre-format a modest buffer (+500 rows) so daily growth uses the 2-RPC fast path,
  // while scoping conditional format formulas strictly to bodyRows instead of 50k blank rows.
  var bodyRows = Math.max(rows.length + 500, 100);
  var needRows = bodyRows + 1;
  if (sheet.getMaxRows() < needRows) {
    sheet.insertRowsAfter(sheet.getMaxRows(), needRows - sheet.getMaxRows());
  }

  // Formats go on before the values: text columns are plain text, so '+353…' keeps
  // its plus, '0871…' its zero, and a form answer starting with '=' is never run as a formula.
  MIRROR_COLUMNS.forEach(function (col, i) {
    var body = sheet.getRange(2, i + 1, bodyRows, 1);
    body.setNumberFormat(col.date ? 'dd/mm/yyyy' : '@');
    if (col.center) body.setHorizontalAlignment('center');
    if (col.bold) body.setFontWeight('bold');
    sheet.setColumnWidth(i + 1, col.width);
  });
  sheet.getRange(2, 1, bodyRows, numCols)
    .setFontSize(10)
    .setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);

  sheet.getRange(1, 1, 1, numCols).setValues([titles])
    .setFontWeight('bold').setFontSize(10).setFontColor('#ffffff').setBackground('#1a237e')
    .setHorizontalAlignment('center').setVerticalAlignment('middle')
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.WRAP);
  sheet.setRowHeight(1, 32);
  if (rows.length) sheet.getRange(2, 1, rows.length, numCols).setValues(rows);

  sheet.getRange(1, 1, bodyRows + 1, numCols)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor('#1a237e').setFirstRowColor('#ffffff').setSecondRowColor('#f5f7fa');
  sheet.setFrozenRows(1);
  MIRROR_COLUMNS.forEach(function (col, i) { if (col.hidden) sheet.hideColumns(i + 1); });

  var filter = sheet.getRange(1, 1, bodyRows + 1, numCols).createFilter();
  titles.forEach(function (title, i) {
    if (savedCriteria[title]) filter.setColumnFilterCriteria(i + 1, savedCriteria[title]);
  });

  applyMirrorRules_(sheet, bodyRows);
  sheet.getRange(1, 1).setNote(mirrorNoteText_(tz));

  if (!sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
    sheet.protect().setWarningOnly(true)
      .setDescription('CRM Mirror is overwritten every hour. Edit in the CRM app instead.');
  }

  props.setProperty('MIRROR_SCHEMA_VERSION', MIRROR_SCHEMA_VERSION);
  props.setProperty('MIRROR_FORMATTED_ROWS', String(bodyRows));
  return 'full';
}

function applyMirrorRules_(sheet, bodyRows) {
  var col = function (title) {
    for (var i = 0; i < MIRROR_COLUMNS.length; i++) if (MIRROR_COLUMNS[i].title === title) return i + 1;
  };
  var body = function (title) { return sheet.getRange(2, col(title), bodyRows, 1); };
  var statusLetter = sheet.getRange(1, col('Status')).getA1Notation().replace(/\d+/g, '');
  var rules = [];

  // Sheets applies the first matching rule per cell, so cell rules come before the row rule.
  Object.keys(STATUS_STYLES_).forEach(function (label) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(label)
      .setBackground(STATUS_STYLES_[label][0]).setFontColor(STATUS_STYLES_[label][1]).setBold(true)
      .setRanges([body('Status')]).build());
  });
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(NO_ENROLLMENT_LABEL_)
    .setFontColor('#9e9e9e').setItalic(true).setRanges([body('Status')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()
    .setBackground('#fff3e0').setFontColor('#e65100').setBold(true).setRanges([body('Flags')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()
    .setBackground('#fff8e1').setRanges([body('Priority')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('Yes')
    .setBackground('#ffebee').setFontColor('#c62828').setBold(true).setRanges([body('Unsubscribed')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('Expired')
    .setBackground('#ffebee').setFontColor('#c62828').setBold(true).setRanges([body('Invite Expiry')]).build());
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith('Due ')
    .setBackground('#fff8e1').setFontColor('#e65100').setBold(true).setRanges([body('Invite Expiry')]).build());

  // Fade rows that are no longer active so the live pipeline stands out.
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=OR($' + statusLetter + '2="Withdrawn",$' + statusLetter + '2="Rejected",$' + statusLetter + '2="' + NO_ENROLLMENT_LABEL_ + '")')
    .setFontColor('#9e9e9e')
    .setRanges([sheet.getRange(2, 1, bodyRows, MIRROR_COLUMNS.length)]).build());

  sheet.setConditionalFormatRules(rules);
}


// ==========================================
// SETUP, TRIGGERS & HEALTH CHECK
// ==========================================

var MANAGED_TRIGGERS_ = {
  syncFromSupabase: true,
  onFormSubmit: true,
  syncAllRecent: true,
  syncAllRecentRetry_: true,
  checkStudentAreas: true
};

function setupTriggers() {
  var triggers = ScriptApp.getProjectTriggers();
  // Only delete known managed triggers so an in-progress resumeSyncAllRowsBatched trigger is preserved.
  for (var i = 0; i < triggers.length; i++) {
    if (MANAGED_TRIGGERS_[triggers[i].getHandlerFunction()]) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  
  // Supabase → CRM Mirror every hour
  ScriptApp.newTrigger('syncFromSupabase').timeBased().everyHours(1).create();

  // Hourly Form → Supabase safety net for the last 20 responses
  ScriptApp.newTrigger('syncAllRecent').timeBased().everyHours(1).create();

  // Form → Supabase on every new answer
  ScriptApp.newTrigger('onFormSubmit').forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet()).onFormSubmit().create();

  // Cork City check for new and edited students (migration 115)
  ScriptApp.newTrigger('checkStudentAreas').timeBased().everyMinutes(10).create();

  SpreadsheetApp.getActiveSpreadsheet().toast('Hourly mirror refresh, hourly catch-up, form-submit sync and the 10-minute Cork City check are on.', 'CRM Setup ✅');
}

/**
 * Interactive diagnostic check from the CRM Sync menu: verifies Script Properties,
 * active triggers, Supabase connectivity, latest sync_runs telemetry, and recent SystemLogs errors.
 */
function runSyncHealthCheck() {
  var startedAt = new Date().toISOString();
  var ui = SpreadsheetApp.getUi();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var lines = [];
  var hasErrors = false;
  var hasWarnings = false;

  // 1. Script Properties
  var url = (props.getProperty('SUPABASE_URL') || '').trim();
  var key = (props.getProperty('SUPABASE_KEY') || '').trim();
  var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
  if (url && key) {
    lines.push('✅ Script Properties: SUPABASE_URL & SUPABASE_KEY configured');
  } else {
    hasErrors = true;
    lines.push('❌ Script Properties: Missing ' + (!url ? 'SUPABASE_URL ' : '') + (!key ? 'SUPABASE_KEY' : ''));
  }
  lines.push(alertEmail ? '✅ Alert email: ' + alertEmail : '⚠️ Alert email (ALERT_EMAIL) not set');
  if (!alertEmail) hasWarnings = true;

  // 2. Active triggers
  var triggers = ScriptApp.getProjectTriggers();
  var activeHandlers = {};
  for (var i = 0; i < triggers.length; i++) {
    activeHandlers[triggers[i].getHandlerFunction()] = true;
  }
  var requiredTriggers = ['onFormSubmit', 'syncFromSupabase', 'syncAllRecent', 'checkStudentAreas'];
  var missingTriggers = requiredTriggers.filter(function (fn) { return !activeHandlers[fn]; });
  if (missingTriggers.length === 0) {
    lines.push('✅ Automation triggers: all ' + requiredTriggers.length + ' active (' + requiredTriggers.join(', ') + ')');
  } else {
    hasWarnings = true;
    lines.push('⚠️ Missing triggers: ' + missingTriggers.join(', ') + ' — run Settings: Triggers');
  }

  // 3. Supabase connectivity + sync_runs observability
  var dbConnected = false;
  var syncRunsAvailable = false;
  if (url && key) {
    try {
      var probe = _fetch('courses?select=id&limit=1', 'get');
      if (Array.isArray(probe)) {
        dbConnected = true;
        lines.push('✅ Supabase connection: reachable');
      } else {
        hasErrors = true;
        lines.push('❌ Supabase connection: request failed (check SUPABASE_URL / SUPABASE_KEY)');
      }
    } catch (connErr) {
      hasErrors = true;
      lines.push('❌ Supabase connection error: ' + String(connErr).substring(0, 120));
    }

    if (dbConnected) {
      var recentRuns = _fetch('sync_runs?select=job_name,status,started_at&order=started_at.desc&limit=3', 'get');
      if (Array.isArray(recentRuns)) {
        syncRunsAvailable = true;
        if (recentRuns.length > 0) {
          lines.push('✅ Sync telemetry (sync_runs): active (latest: ' + recentRuns[0].job_name + ' · ' + recentRuns[0].status + ')');
        } else {
          lines.push('✅ Sync telemetry (sync_runs): ready (first run will be logged now)');
        }
      } else {
        hasWarnings = true;
        lines.push('⚠️ Sync telemetry table (sync_runs) not found — run supabase/107_sync_runs_observability.sql');
      }
    }
  }

  // 3b. Cork City check queue (migration 115)
  if (dbConnected) {
    var areaQueue = _fetch('rpc/get_area_check_queue', 'post', { p_limit: 1 });
    if (Array.isArray(areaQueue)) {
      var waiting = areaQueue.length ? Number(areaQueue[0].pending_total) || 1 : 0;
      lines.push(waiting === 0
        ? '✅ Cork City check: nobody waiting'
        : '📍 Cork City check: ' + waiting + ' student(s) waiting (checked every 10 minutes)');
    } else {
      hasWarnings = true;
      lines.push('⚠️ Cork City check not set up — run supabase/115_service_area.sql');
    }
  }

  // 4. Recent ERROR rows in SystemLogs (last 24h)
  var recentErrors = 0;
  try {
    var logSheet = ss.getSheetByName('SystemLogs');
    if (logSheet && logSheet.getLastRow() > 1) {
      var start = Math.max(2, logSheet.getLastRow() - 100);
      var rows = logSheet.getRange(start, 1, logSheet.getLastRow() - start + 1, 2).getValues();
      var cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (var r = 0; r < rows.length; r++) {
        var ts = rows[r][0] instanceof Date ? rows[r][0].getTime() : Date.parse(String(rows[r][0]));
        if (String(rows[r][1]) === 'ERROR' && !isNaN(ts) && ts >= cutoff) recentErrors++;
      }
    }
  } catch (ignore) {}
  if (recentErrors > 0) {
    hasWarnings = true;
    lines.push('⚠️ SystemLogs: ' + recentErrors + ' ERROR entry/entries in the last 24h');
  } else {
    lines.push('✅ SystemLogs: 0 errors in the last 24h');
  }

  var overall = hasErrors ? 'error' : hasWarnings ? 'warn' : 'ok';
  if (dbConnected && syncRunsAvailable) {
    recordSyncRun_('healthCheck', overall, startedAt, {
      processedCount: 1,
      errorMessage: hasErrors ? lines.filter(function (l) { return l.indexOf('❌') === 0; }).join('; ') : null,
      details: { missingTriggers: missingTriggers, recentErrors24h: recentErrors }
    });
  }

  ui.alert(
    'CRM Sync Health Check (v2.10)',
    lines.join('\n') + '\n\nOverall: ' + (overall === 'ok' ? 'HEALTHY' : overall === 'warn' ? 'ATTENTION NEEDED' : 'ERROR'),
    ui.ButtonSet.OK
  );
}

/**
 * Logs a message to the execution log and the SystemLogs sheet (last ~1000 entries).
 * When level === 'ERROR' and ALERT_EMAIL is set in Script Properties, sends a
 * throttled email alert (at most once every 30 minutes).
 */
function log_(message, level) {
  level = level || 'INFO';
  var timestamp = new Date();
  if (level === 'ERROR') console.error('[ERROR] ' + message);
  else console.log('[' + level + '] ' + message);

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName('SystemLogs');
    if (!sheet) {
      sheet = ss.insertSheet('SystemLogs');
      sheet.appendRow(['Timestamp', 'Level', 'Message']);
      sheet.getRange('A1:C1').setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    
    sheet.appendRow([timestamp, level, message]);

    // Trim in one go every ~100 entries instead of deleting a row on every call.
    var lastRow = sheet.getLastRow();
    if (lastRow > 1100) {
      sheet.deleteRows(2, lastRow - 1000);
    }
  } catch (e) {
    console.error('Failed to write log to SystemLogs sheet: ' + e);
  }

  if (level === 'ERROR') {
    try {
      var props = PropertiesService.getScriptProperties();
      var alertEmail = (props.getProperty('ALERT_EMAIL') || '').trim();
      if (alertEmail) {
        var ALERT_THROTTLE_MS = 30 * 60 * 1000; // 30 minutes
        var nowMs = Date.now();
        var lastAlertRaw = props.getProperty('LAST_ALERT_AT');
        var lastAlertMs = lastAlertRaw ? parseInt(lastAlertRaw, 10) : 0;
        if (!lastAlertMs || isNaN(lastAlertMs) || (nowMs - lastAlertMs) >= ALERT_THROTTLE_MS) {
          props.setProperty('LAST_ALERT_AT', String(nowMs));
          var ssName = '';
          try { ssName = SpreadsheetApp.getActiveSpreadsheet().getName(); } catch (ignore) {}
          MailApp.sendEmail({
            to: alertEmail,
            subject: '[CRM Sync ERROR]' + (ssName ? ' ' + ssName : ''),
            body: 'An error occurred in CRM Sync (' + timestamp.toISOString() + '):\n\n' +
              message + '\n\n(Further error emails are throttled for 30 minutes. Check the SystemLogs sheet for full details.)'
          });
        }
      }
    } catch (alertErr) {
      console.error('Failed to send error alert email: ' + alertErr);
    }
  }
}

// ==========================================
// PHONE NUMBERS SYNC
// ==========================================

/**
 * Fast dedicated function to scan the Google Sheet for students whose phone number
 * is missing in Supabase, and update them in batched bulk_patch_students RPC calls.
 * Filters missing-phone students server-side and respects MAX_EXECUTION_TIME.
 */
function syncMissingPhoneNumbers() {
  var startedAt = new Date().toISOString();
  var runStartMs = Date.now();
  withScriptLock_('syncMissingPhoneNumbers', function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
    if (!sheet) {
      ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Source sheet not found: ' + SOURCE_SHEET_NAME });
      return;
    }

    var lastRow = sheet.getLastRow();
    var numCols = sheet.getLastColumn();
    if (lastRow < 2 || numCols < 3) {
      ss.toast('No data in ' + SOURCE_SHEET_NAME, 'CRM Sync');
      recordSyncRun_('syncMissingPhoneNumbers', 'ok', startedAt, { processedCount: 0 });
      return;
    }

    ss.toast('Fetching students missing a phone number from Supabase...', 'Phone Sync');
    // Server-side filter: only fetch students whose phone is null, empty, or '+0000000'
    var missingPhoneStudents = _fetchAll(
      'students',
      'select=id,first_name,last_name,email,phone&or=(phone.is.null,phone.eq.,phone.eq.%2B0000000)'
    );
    if (missingPhoneStudents === null) {
      ss.toast('Could not read students from Supabase.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Could not read students from Supabase' });
      return;
    }
    if (missingPhoneStudents.length === 0) {
      recordSyncRun_('syncMissingPhoneNumbers', 'ok', startedAt, { processedCount: 0, details: { missingInDb: 0 } });
      ss.toast('✅ All CRM students already have a phone number!', 'Phone Sync Complete');
      return;
    }

    var studentsByEmail = {};
    var studentsByName = {};
    for (var i = 0; i < missingPhoneStudents.length; i++) {
      var st = missingPhoneStudents[i];
      if (st.email) {
        var emKey = String(st.email).trim().toLowerCase();
        if (!studentsByEmail[emKey]) studentsByEmail[emKey] = [];
        studentsByEmail[emKey].push(st);
      }
      var nameKey = (String(st.first_name || '').trim().toLowerCase() + '|' + String(st.last_name || '').trim().toLowerCase()).replace(/\s+/g, '');
      if (nameKey !== '|') {
        studentsByName[nameKey] = st;
      }
    }

    var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0];
    var headerMap = getSourceHeaderMap_(headers);

    if (headerMap.phone === -1) {
      ss.toast('Could not detect Phone column in ' + SOURCE_SHEET_NAME + '. Check column headers.', 'Error');
      recordSyncRun_('syncMissingPhoneNumbers', 'error', startedAt, { errorMessage: 'Could not detect Phone column' });
      return;
    }

    // Read only up to the rightmost identity/phone column instead of all course columns
    var maxNeededIdx = Math.max(headerMap.phone, headerMap.firstName, headerMap.lastName);
    for (var ei = 0; ei < headerMap.emailIndices.length; ei++) {
      if (headerMap.emailIndices[ei] > maxNeededIdx) maxNeededIdx = headerMap.emailIndices[ei];
    }
    var readCols = Math.min(numCols, maxNeededIdx + 1);
    var values = sheet.getRange(2, 1, lastRow - 1, readCols).getValues();

    var nowIso = new Date().toISOString();
    var patchesToApply = [];
    var patchedById = {};
    var timedOut = false;

    for (var r = 0; r < values.length; r++) {
      if (Date.now() - runStartMs > MAX_EXECUTION_TIME) {
        timedOut = true;
        break;
      }
      var row = values[r];
      var normalizedPhone = normalizePhone(row[headerMap.phone]);
      if (!normalizedPhone) continue;

      var email = getRowEmail_(row, headerMap);
      var fName = headerMap.firstName !== -1 ? String(row[headerMap.firstName] || '').trim() : '';
      var lName = headerMap.lastName !== -1 ? String(row[headerMap.lastName] || '').trim() : '';

      var targetStudent = null;
      if (email && studentsByEmail[email]) {
        var candidates = studentsByEmail[email];
        for (var c = 0; c < candidates.length; c++) {
          if (areNamesSimilar_(fName, lName, candidates[c].first_name, candidates[c].last_name)) {
            targetStudent = candidates[c];
            break;
          }
        }
        if (!targetStudent && candidates.length === 1) {
          targetStudent = candidates[0];
        }
      }

      if (!targetStudent) {
        var nKey = (fName.toLowerCase() + '|' + lName.toLowerCase()).replace(/\s+/g, '');
        if (studentsByName[nKey]) {
          targetStudent = studentsByName[nKey];
        }
      }

      if (!targetStudent || patchedById[targetStudent.id]) continue;

      var currPhone = targetStudent.phone ? String(targetStudent.phone).trim() : '';
      if (!currPhone || currPhone === '' || currPhone === '+0000000') {
        patchedById[targetStudent.id] = true;
        targetStudent.phone = normalizedPhone;
        patchesToApply.push({
          id: targetStudent.id,
          phone: normalizedPhone,
          last_synced_at: nowIso
        });
      }
    }

    var updatedCount = 0;
    var failedCount = 0;
    for (var pOff = 0; pOff < patchesToApply.length; pOff += BATCH_SIZE) {
      if (Date.now() - runStartMs > MAX_EXECUTION_TIME) {
        timedOut = true;
        break;
      }
      var slice = patchesToApply.slice(pOff, pOff + BATCH_SIZE);
      var res = bulkPatchStudents_(slice);
      updatedCount += res.updatedCount;
      failedCount += res.failedCount;
      if (!res.ok) {
        log_('syncMissingPhoneNumbers: batch patch had ' + res.failedCount + ' failure(s) at offset ' + pOff, 'ERROR');
      }
    }

    var remaining = Math.max(0, missingPhoneStudents.length - updatedCount);
    var summary = '✅ Done! Updated ' + updatedCount + ' phone number(s) (checked ' + missingPhoneStudents.length + ' missing in CRM).';
    if (failedCount > 0) summary += ' (' + failedCount + ' failed — check SystemLogs)';
    if (timedOut) summary += ' (paused near time limit — re-run to finish remaining)';
    recordSyncRun_('syncMissingPhoneNumbers', (failedCount > 0 || timedOut) ? 'warn' : 'ok', startedAt, {
      processedCount: updatedCount,
      skippedCount: remaining,
      errorMessage: failedCount > 0 ? failedCount + ' phone update(s) failed' : (timedOut ? 'Paused near execution time limit' : null),
      details: { updated: updatedCount, missingInDb: missingPhoneStudents.length, failed: failedCount, timedOut: timedOut }
    });
    ss.toast(summary, 'Phone Sync Complete');
  }, { toastOnSkip: true });
}

// ==========================================
// MISSING LANGUAGES (one-off catch-up)
// ==========================================
// Before migration 81 a student got one enrollment per course: a second language ticked in the
// form, or asked for in a later answer, was dropped. These add those languages for students who
// are still only queued in the course (every enrollment "requested"), each with the date of the
// earliest answer that asked for it, so the place in that language's queue is the fair one.
// Students invited, confirmed, finished, withdrawn or rejected in the course are left alone.

var MISSING_LANGUAGES_SHEET_NAME = 'Missing languages';

/** Lists the languages that would be added, on the "Missing languages" sheet. Changes nothing. */
function previewMissingLanguages() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var found = findMissingLanguages_();
  if (!found) return;
  writeMissingLanguagesSheet_(found);
  ss.toast(found.length + ' language(s) to add — see the "' + MISSING_LANGUAGES_SHEET_NAME + '" sheet.', 'Missing languages');
}

/** Adds the languages previewMissingLanguages() lists, after a confirmation. */
function addMissingLanguages() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var found = findMissingLanguages_();
  if (!found) return;
  writeMissingLanguagesSheet_(found);
  if (found.length === 0) {
    ss.toast('Nothing to add: every language asked for is already in the CRM.', 'Missing languages');
    return;
  }

  var answer = ui.alert('Add missing languages',
    'Add ' + found.length + ' enrollment(s) as Requested, each with the date of the form answer that asked for it?\n' +
    'The list is on the "' + MISSING_LANGUAGES_SHEET_NAME + '" sheet.', ui.ButtonSet.YES_NO);
  if (answer !== ui.Button.YES) return;

  // Acquire script lock after the modal confirmation so an idle prompt never blocks onFormSubmit
  withScriptLock_('addMissingLanguages', function () {
    var rows = found.map(function (m) {
      return { student_id: m.studentId, course_id: m.courseId, course_variant: m.language, status: 'requested', created_at: m.registered };
    });

    // Prefer: resolution=ignore-duplicates,return=representation returns ONLY rows actually inserted,
    // avoiding a second full-database dump via findMissingLanguages_().
    var insertedKeys = {};
    for (var i = 0; i < rows.length; i += BATCH_SIZE) {
      var batchRes = _fetch('enrollments?on_conflict=student_id,course_id,course_variant&select=student_id,course_id,course_variant', 'post', rows.slice(i, i + BATCH_SIZE), {
        'Prefer': 'resolution=ignore-duplicates,return=representation'
      });
      if (batchRes === null) {
        log_('addMissingLanguages: failed to upsert batch starting at index ' + i, 'ERROR');
        throw new Error('Failed to upsert missing languages batch at index ' + i + '.');
      }
      if (Array.isArray(batchRes)) {
        for (var bi = 0; bi < batchRes.length; bi++) {
          var ins = batchRes[bi];
          insertedKeys[ins.student_id + '_' + ins.course_id + '_' + String(ins.course_variant || '').toLowerCase()] = true;
        }
      }
    }

    var left = found.filter(function (m) {
      return !insertedKeys[m.studentId + '_' + m.courseId + '_' + String(m.language || '').toLowerCase()];
    });
    writeMissingLanguagesSheet_(left);
    var added = found.length - left.length;
    log_('Missing languages: added ' + added + ' of ' + found.length, 'INFO');
    if (added === 0) {
      ui.alert('Nothing was added. Run supabase/81_language_queues.sql in Supabase first: without it the database skips a second language on a course.');
    } else {
      ss.toast('✅ Added ' + added + ' language(s)' + (left.length ? ', ' + left.length + ' not added (still on the sheet)' : '') + '.', 'Missing languages');
    }
  }, { toastOnSkip: true });
}

/**
 * The languages students asked for in the form but don't queue in, for courses where they are only
 * queued: [{ studentId, name, email, courseId, courseName, language, registered, queued }].
 * Returns null (after a toast) if Supabase could not be read.
 */
function findMissingLanguages_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SOURCE_SHEET_NAME);
  if (!sheet) {
    ss.toast('Sheet "' + SOURCE_SHEET_NAME + '" not found.', 'Error');
    return null;
  }
  var lastRow = sheet.getLastRow();
  var numCols = sheet.getLastColumn();
  if (lastRow < 2 || numCols < 3) return [];

  warmUpCourseCache();
  var students = _fetchAll('students', 'select=id,first_name,last_name,email');
  var enrollments = _fetchAll('enrollments', 'select=id,student_id,course_id,status,course_variant');
  if (!students || !enrollments) {
    ss.toast('Could not read students or enrollments from Supabase.', 'Error');
    return null;
  }

  var studentsByEmail = {};
  students.forEach(function (st) {
    var email = String(st.email || '').trim().toLowerCase();
    if (!email) return;
    (studentsByEmail[email] = studentsByEmail[email] || []).push(st);
  });
  var enrollmentsByStudentCourse = {};
  enrollments.forEach(function (e) {
    var key = e.student_id + '_' + e.course_id;
    (enrollmentsByStudentCourse[key] = enrollmentsByStudentCourse[key] || []).push(e);
  });
  // Course columns by name, without creating courses the CRM doesn't have
  var courseIdByLowerName = {};
  for (var name in COURSE_CACHE) courseIdByLowerName[name.toLowerCase()] = COURSE_CACHE[name];

  var headers = sheet.getRange(1, 1, 1, numCols).getValues()[0].map(String);
  var headerMap = getSourceHeaderMap_(headers);
  var values = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();

  // Every language each student asked for per course, with the earliest answer that asked for it
  var asked = {};
  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var email = getRowEmail_(row, headerMap);
    if (!email) continue;
    var fName = headerMap.firstName !== -1 ? String(row[headerMap.firstName] || '').trim() : '';
    var lName = headerMap.lastName !== -1 ? String(row[headerMap.lastName] || '').trim() : '';
    var student = null;
    var candidates = studentsByEmail[email] || [];
    for (var c = 0; c < candidates.length && !student; c++) {
      var cand = candidates[c];
      var sameName = String(cand.first_name || '').toLowerCase() === fName.toLowerCase() &&
        String(cand.last_name || '').toLowerCase() === lName.toLowerCase();
      if (sameName || areNamesSimilar_(fName, lName, cand.first_name, cand.last_name)) student = cand;
    }
    if (!student) continue;
    var registered = formatIsoDateTime(headerMap.timestamp !== -1 ? row[headerMap.timestamp] : '');

    for (var ci = 0; ci < headerMap.courseIndices.length; ci++) {
      var col = headerMap.courseIndices[ci];
      var courseName = headers[col];
      var strVal = String(row[col] || '').trim();
      if (!strVal || strVal.indexOf('@') !== -1) continue;
      var courseId = courseIdByLowerName[normalizeCourseName_(courseName).toLowerCase()];
      if (!courseId) continue;
      var parts = strVal.split(',');
      for (var p = 0; p < parts.length; p++) {
        if (!parts[p].trim()) continue;
        var language = cleanVariant_(courseName, parts[p].trim());
        var key = student.id + '_' + courseId + '_' + language.toLowerCase();
        if (asked[key] && asked[key].registered <= registered) continue;
        asked[key] = {
          studentId: student.id,
          name: (String(student.first_name || '') + ' ' + String(student.last_name || '')).trim(),
          email: email,
          courseId: courseId,
          courseName: normalizeCourseName_(courseName),
          language: language,
          registered: registered
        };
      }
    }
  }

  var missing = [];
  for (var k in asked) {
    var m = asked[k];
    var current = enrollmentsByStudentCourse[m.studentId + '_' + m.courseId] || [];
    // Only students who are still just queued in the course
    if (current.length === 0) continue;
    if (current.some(function (e) { return e.status !== 'requested'; })) continue;
    var queued = current.map(function (e) { return cleanVariant_(m.courseName, e.course_variant); });
    var hasIt = queued.some(function (q) { return q.toLowerCase() === m.language.toLowerCase(); });
    if (hasIt) continue;
    m.queued = queued.join(', ');
    missing.push(m);
  }
  missing.sort(function (a, b) {
    return a.courseName.localeCompare(b.courseName) || a.name.localeCompare(b.name) || a.language.localeCompare(b.language);
  });
  return missing;
}

function writeMissingLanguagesSheet_(missing) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(MISSING_LANGUAGES_SHEET_NAME) || ss.insertSheet(MISSING_LANGUAGES_SHEET_NAME);
  sheet.clear();
  var rows = [['Student', 'Email', 'Course', 'Add language', 'Registered (form)', 'Already queued for']];
  missing.forEach(function (m) {
    rows.push([m.name, m.email, m.courseName, m.language, new Date(m.registered), m.queued]);
  });
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  sheet.getRange(1, 1, 1, rows[0].length).setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (missing.length) sheet.getRange(2, 5, missing.length, 1).setNumberFormat('dd/MM/yyyy HH:mm');
}

// ==========================================
// SERVICE AREA: WHO LIVES INSIDE CORK CITY (migration 115)
// ==========================================
//
// The database answers at once for routing keys far from the city (D08, V94, P51...).
// Everyone else waits in a queue (students.area_auto IS NULL) until this script finds
// their Eircode (or, failing that, their address) on Google Maps and sends the point
// back; the database then tests it against the Cork City Council boundary.
//
// Uses Apps Script's built-in Maps service: no API key and no billing, but a daily
// limit (1,000 lookups on a gmail.com account, 10,000 on Google Workspace). Only the
// Eircode or the address goes to Google, never a name.
//
// Runs every 10 minutes (Settings: Triggers), right after each form submission, and
// from the menu. New, edited and hand-added students are all picked up, since the
// queue lives in the database, not in this sheet.

var AREA_QUEUE_BATCH_ = 100;
var AREA_RECORD_BATCH_ = 25;                      // answers stored together: open CRM pages reload once per batch
var AREA_RUN_BUDGET_MS_ = 4 * 60 * 1000;         // stay well under the 6-minute limit
var AREA_FORM_SUBMIT_BUDGET_MS_ = 30 * 1000;      // a quick look right after a registration
var AREA_LOOKUP_PAUSE_MS_ = 100;                  // gentle with Google Maps
var AREA_GUARD_CACHE_KEY_ = 'CRM_AREA_CHECK_RUNNING';
var AREA_GUARD_TTL_SEC_ = 300;
var AREA_QUOTA_PROP_ = 'AREA_GEOCODE_QUOTA_HIT_AT';
var AREA_QUOTA_PAUSE_MS_ = 3 * 60 * 60 * 1000;    // after Google's daily limit, try again in 3 hours

// Leans lookups towards Cork (a bias, not a fence: "Dublin 8" still finds Dublin)
var AREA_BIAS_BOUNDS_ = { south: 51.70, west: -8.90, north: 52.05, east: -8.10 };

// Result types precise enough to place someone on the right side of the boundary
var AREA_PRECISE_TYPES_ = [
  'street_address', 'premise', 'subpremise', 'route', 'intersection', 'establishment',
  'point_of_interest', 'neighborhood', 'sublocality', 'sublocality_level_1',
  'sublocality_level_2', 'locality', 'postal_town', 'colloquial_area', 'postal_code',
  'townland'
];

// "Cork" on its own is the whole city (or county): too vague to tell
var AREA_VAGUE_PLACE_RE_ = /^(cork|cork city|county cork|co\.? cork|corcaigh)$/i;

// What people type when they don't want to give an address
var AREA_NOT_AN_ADDRESS_RE_ = /^(yes|yeah|no|none|nope|n\/?a|na|-+|\.+|x+|ok|okay|test|cork|cork city|co\.? cork|county cork|ireland|cork,? ireland)$/i;

function AreaQuotaError_(message) {
  this.name = 'AreaQuotaError_';
  this.message = message;
}

/** Time trigger (every 10 minutes): checks everyone waiting in the queue. */
function checkStudentAreas() {
  checkPendingAreas_({ budgetMs: AREA_RUN_BUDGET_MS_ });
}

/** Menu: check now and say what happened. */
function checkStudentAreasNow() {
  var stats = checkPendingAreas_({ budgetMs: AREA_RUN_BUDGET_MS_, ignoreQuotaPause: true });
  SpreadsheetApp.getActiveSpreadsheet().toast(describeAreaStats_(stats), 'Cork City check', 15);
}

/** Menu: put everyone checked on the map back in the queue, then start checking. */
function recheckAllStudentAreas() {
  var ui = SpreadsheetApp.getUi();
  var answer = ui.alert(
    'Re-check every address?',
    'Everyone whose area was found on the map is checked again, a few hundred at a time ' +
    '(Google allows 1,000 lookups a day on a gmail.com account). Hand-set answers stay as they are.',
    ui.ButtonSet.YES_NO
  );
  if (answer !== ui.Button.YES) return;
  var queued = _fetch('rpc/requeue_student_area_checks', 'post', {});
  if (queued === null) {
    ui.alert('Could not reach the database. Is migration 115 applied?');
    return;
  }
  log_('Cork City check: ' + queued + ' student(s) queued for a new check.', 'INFO');
  checkStudentAreasNow();
}

function describeAreaStats_(stats) {
  if (stats.error) return 'Could not check: ' + stats.error;
  if (stats.busy) return 'A check is already running. Try again in a few minutes.';
  if (stats.quotaPaused) return 'Google\'s daily limit was reached. Checking continues later today.';
  var parts = [];
  if (stats.processed === 0) parts.push('Nobody was waiting for a check.');
  else parts.push('Checked ' + stats.processed + ': ' + stats.inside + ' in Cork City, ' + stats.outside + ' outside, ' + stats.unknown + ' unknown.');
  if (stats.quotaReached) parts.push('Google\'s daily limit was reached; the rest continue later.');
  if (stats.pendingLeft > 0) parts.push(stats.pendingLeft + ' still waiting (checked every 10 minutes).');
  return parts.join(' ');
}

/**
 * Works through the queue until it is empty, the time budget runs out or Google's daily
 * limit is reached. Overlapping runs are skipped, not queued.
 */
function checkPendingAreas_(options) {
  var opts = options || {};
  var startedAt = new Date().toISOString();
  var startMs = Date.now();
  var budgetMs = opts.budgetMs || AREA_RUN_BUDGET_MS_;
  var stats = { processed: 0, inside: 0, outside: 0, unknown: 0, stale: 0, failed: 0, pendingLeft: 0, quotaReached: false };

  var props = PropertiesService.getScriptProperties();
  if (!opts.ignoreQuotaPause) {
    var hitAt = parseInt(props.getProperty(AREA_QUOTA_PROP_) || '0', 10);
    if (hitAt && Date.now() - hitAt < AREA_QUOTA_PAUSE_MS_) {
      stats.quotaPaused = true;
      return stats;
    }
  }

  var cache = CacheService.getScriptCache();
  if (cache.get(AREA_GUARD_CACHE_KEY_)) {
    stats.busy = true;
    return stats;
  }
  cache.put(AREA_GUARD_CACHE_KEY_, String(Date.now()), AREA_GUARD_TTL_SEC_);

  // Answers waiting to be stored; stored AREA_RECORD_BATCH_ at a time
  var answers = [];
  var storeAnswers = function () {
    if (!answers.length) return true;
    var sent = answers;
    answers = [];
    var results = _fetch('rpc/record_student_areas', 'post', { p_results: sent });
    if (!Array.isArray(results) || results.length !== sent.length) {
      stats.error = 'the answers could not be stored (is migration 115 applied?)';
      return false;
    }
    for (var r = 0; r < results.length; r++) {
      stats.processed++;
      stats.pendingLeft = Math.max(0, stats.pendingLeft - 1);
      if (results[r] === 'inside') stats.inside++;
      else if (results[r] === 'outside') stats.outside++;
      else if (results[r] === 'unknown') stats.unknown++;
      else stats.stale++;
    }
    return true;
  };

  try {
    var seen = {};
    while (Date.now() - startMs < budgetMs && !stats.quotaReached) {
      var queue = _fetch('rpc/get_area_check_queue', 'post', { p_limit: AREA_QUEUE_BATCH_ });
      if (!Array.isArray(queue)) {
        stats.error = 'the area check queue could not be read (is migration 115 applied?)';
        break;
      }
      if (!queue.length) {
        stats.pendingLeft = 0;
        break;
      }
      stats.pendingLeft = Number(queue[0].pending_total) || queue.length;

      var looked = 0;
      var stored = true;
      for (var i = 0; i < queue.length; i++) {
        if (Date.now() - startMs >= budgetMs) break;
        var row = queue[i];
        // A student whose lookup failed is not tried again in this run
        var seenKey = row.id + '|' + (row.eircode || '') + '|' + (row.address || '');
        if (seen[seenKey]) continue;
        seen[seenKey] = true;

        var point = null;
        try {
          point = locateForArea_(row);
        } catch (err) {
          if (err instanceof AreaQuotaError_) {
            stats.quotaReached = true;
            props.setProperty(AREA_QUOTA_PROP_, String(Date.now()));
            log_('Cork City check: Google Maps daily limit reached (' + err.message + '). Continuing later.', 'WARN');
            break;
          }
          stats.failed++;
          log_('Cork City check: lookup failed for student ' + row.id + ': ' + err, 'WARN');
          if (stats.failed >= 5) break;
          continue;
        }

        looked++;
        answers.push({
          student_id: row.id,
          eircode: row.eircode,
          address: row.address,
          lat: point ? point.lat : null,
          lng: point ? point.lng : null,
          source: point ? point.source : null
        });
        if (answers.length >= AREA_RECORD_BATCH_ && !(stored = storeAnswers())) break;
      }

      // Whatever was found before a stop is stored too
      if (stored) stored = storeAnswers();
      // Checked students leave the queue, so the next read brings the next ones
      if (!stored || !looked || stats.failed >= 5) break;
    }
  } finally {
    try { cache.remove(AREA_GUARD_CACHE_KEY_); } catch (ignore) {}
  }

  if (stats.processed > 0 || stats.error || stats.failed > 0) {
    recordSyncRun_('checkStudentAreas', stats.error || stats.failed > 0 ? 'warn' : 'ok', startedAt, {
      processedCount: stats.processed,
      skippedCount: stats.stale + stats.failed,
      errorMessage: stats.error || (stats.failed > 0 ? stats.failed + ' lookup(s) failed' : null),
      details: {
        inside: stats.inside,
        outside: stats.outside,
        unknown: stats.unknown,
        pendingLeft: stats.pendingLeft,
        quotaReached: stats.quotaReached
      }
    });
  }
  return stats;
}

/**
 * Where does this student live? Tries the Eircode, then the address.
 * Returns { lat, lng, source } or null when neither can be placed precisely.
 * Throws AreaQuotaError_ when Google's daily limit is reached.
 */
function locateForArea_(row) {
  var eircode = String(row.eircode_found || '').toUpperCase();
  if (eircode.length === 7) {
    var spaced = eircode.slice(0, 3) + ' ' + eircode.slice(3);
    var byCode = geocodeForArea_(spaced + ', Ireland', function (result) {
      return resultHasEircode_(result, eircode);
    });
    if (byCode) return { lat: byCode.lat, lng: byCode.lng, source: 'eircode' };
  }

  // A sane length for Google (an address is never this long; a pasted note might be)
  var address = String(row.address || '').replace(/\s+/g, ' ').trim().substring(0, 200);
  if (looksLikeAddress_(address)) {
    var byAddress = geocodeForArea_(address, isPreciseAreaResult_);
    if (byAddress) return { lat: byAddress.lat, lng: byAddress.lng, source: 'address' };
  }
  return null;
}

function looksLikeAddress_(text) {
  if (!text || text.length < 4) return false;
  if (!/[A-Za-z\u00C0-\u024F\u0400-\u04FF]{3}/.test(text)) return false;
  return !AREA_NOT_AN_ADDRESS_RE_.test(text.replace(/[.,!]+$/, '').trim());
}

/** First result that `accept` takes, as { lat, lng }; null when there is none. */
function geocodeForArea_(query, accept) {
  var response;
  try {
    response = Maps.newGeocoder()
      .setRegion('ie')
      .setLanguage('en')
      .setBounds(AREA_BIAS_BOUNDS_.south, AREA_BIAS_BOUNDS_.west, AREA_BIAS_BOUNDS_.north, AREA_BIAS_BOUNDS_.east)
      .geocode(query);
  } catch (err) {
    if (/too many times|quota|rate limit|OVER_QUERY_LIMIT/i.test(String(err))) {
      throw new AreaQuotaError_(String(err).substring(0, 200));
    }
    throw err;
  } finally {
    Utilities.sleep(AREA_LOOKUP_PAUSE_MS_);
  }

  var status = response && response.status;
  if (status === 'OVER_QUERY_LIMIT' || status === 'OVER_DAILY_LIMIT') {
    throw new AreaQuotaError_(status);
  }
  if (status !== 'OK' || !response.results) return null;

  for (var i = 0; i < response.results.length; i++) {
    var result = response.results[i];
    var loc = result.geometry && result.geometry.location;
    if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') continue;
    if (accept(result)) return { lat: loc.lat, lng: loc.lng };
  }
  return null;
}

/** Google found exactly this Eircode (not just its routing area). */
function resultHasEircode_(result, compactEircode) {
  var parts = result.address_components || [];
  for (var i = 0; i < parts.length; i++) {
    var types = parts[i].types || [];
    if (types.indexOf('postal_code') === -1) continue;
    var code = String(parts[i].long_name || parts[i].short_name || '').replace(/\s+/g, '').toUpperCase();
    if (code === compactEircode) return true;
  }
  return false;
}

/** A street, building, estate, neighbourhood or town: precise enough; "Cork" or a county is not. */
function isPreciseAreaResult_(result) {
  var types = result.types || [];
  var precise = false;
  for (var i = 0; i < types.length; i++) {
    if (AREA_PRECISE_TYPES_.indexOf(types[i]) !== -1) { precise = true; break; }
  }
  if (!precise) return false;

  var isTownLevel = types.indexOf('locality') !== -1 || types.indexOf('postal_town') !== -1 || types.indexOf('colloquial_area') !== -1;
  if (isTownLevel) {
    var name = '';
    var parts = result.address_components || [];
    for (var j = 0; j < parts.length; j++) {
      var t = parts[j].types || [];
      if (t.indexOf('locality') !== -1 || t.indexOf('postal_town') !== -1 || t.indexOf('colloquial_area') !== -1) {
        name = String(parts[j].long_name || '');
        break;
      }
    }
    if (AREA_VAGUE_PLACE_RE_.test(name.trim())) return false;
  }
  return true;
}
